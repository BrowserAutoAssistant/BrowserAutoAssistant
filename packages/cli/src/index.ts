import { spawn, type ChildProcess } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  watch,
  writeFileSync,
  type FSWatcher
} from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  loadExternalProject,
  resolveProjectDefinition,
  type LoadedProjectRuntime
} from '@browser-auto-assistant/core/project-loader'
import {
  PLUGIN_API_VERSION,
  type ExternalProjectManifest,
  type Pipeline,
  type ResolvedProjectInterface
} from '@browser-auto-assistant/sdk'
import { build as viteBuild } from 'vite'

export const SDK_PACKAGE_NAME = '@browser-auto-assistant/sdk'

interface PackageJsonShape {
  name?: string
  version?: string
  dependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  peerDependencies?: Record<string, string>
  exports?: Record<string, string | { development?: string; import?: string; default?: string }>
}

export interface BuildPluginOptions {
  /** 插件项目根目录，默认为当前工作目录 */
  projectDir?: string
  /** 输出目录，默认为 `<projectDir>/dist-plugin` */
  outDir?: string
  /** 构建后是否立即执行发布态校验（默认 true） */
  validate?: boolean
}

export interface BuildPluginResult {
  outDir: string
  manifest: ExternalProjectManifest
  pluginId: string | null
  taskCount: number
}

export interface ValidatePluginResult {
  project: LoadedProjectRuntime
  pipeline: Pipeline | null
  projectInterface: ResolvedProjectInterface | null
}

export interface RunPluginDevOptions {
  projectDir?: string
  outDir?: string
  /** 预编译 BAA-Shell 可执行文件路径（也可通过 BAA_SHELL_PATH 环境变量指定） */
  shellPath?: string
  /** 是否监听源码与配置变更自动重建 */
  watch?: boolean
}

function readJson<T>(filePath: string): T {
  return JSON.parse(readFileSync(filePath, 'utf-8')) as T
}

/**
 * 在 pnpm/npm node_modules 目录链中解析指定依赖的真实物理路径（绕过 exports 限制）。
 */
export function findDependencyPackageDir(fromDir: string, depName: string): string | null {
  let current = resolve(fromDir)
  while (true) {
    const candidate = join(current, 'node_modules', depName)
    if (existsSync(join(candidate, 'package.json'))) {
      return realpathSync(candidate)
    }
    const parent = dirname(current)
    if (parent === current) {
      return null
    }
    current = parent
  }
}

function copyProjectInterface(projectDir: string, outputDir: string): void {
  if (!existsSync(join(projectDir, 'interface.json'))) {
    return
  }
  cpSync(join(projectDir, 'interface.json'), join(outputDir, 'interface.json'))
  if (existsSync(join(projectDir, 'tasks'))) {
    cpSync(join(projectDir, 'tasks'), join(outputDir, 'tasks'), { recursive: true })
  }
}

/**
 * 递归将指定项目的非 SDK 第三方生产依赖离线复制到目标 node_modules 目录，
 * 解引用所有 pnpm 软链并正确处理传递依赖与版本冲突。
 */
function copyRuntimeDependencies(
  projectDir: string,
  depNames: readonly string[],
  targetNodeModulesDir: string
): void {
  mkdirSync(targetNodeModulesDir, { recursive: true })
  const topLevelMap = new Map<string, string>()

  function copyPackageTree(
    realPkgDir: string,
    depName: string,
    destNodeModulesDir: string,
    ancestry: ReadonlySet<string>
  ): void {
    if (ancestry.has(realPkgDir)) {
      return
    }

    let finalDestDir: string | null
    if (destNodeModulesDir === targetNodeModulesDir) {
      const existing = topLevelMap.get(depName)
      if (existing === realPkgDir) {
        return
      }
      if (!existing) {
        topLevelMap.set(depName, realPkgDir)
        finalDestDir = join(targetNodeModulesDir, depName)
      } else {
        finalDestDir = null
      }
    } else {
      finalDestDir = join(destNodeModulesDir, depName)
    }

    if (!finalDestDir) {
      return
    }

    mkdirSync(dirname(finalDestDir), { recursive: true })
    cpSync(realPkgDir, finalDestDir, {
      recursive: true,
      dereference: true,
      filter: (src) => {
        if (src === realPkgDir) return true
        const rel = src.slice(realPkgDir.length + 1)
        if (
          rel === 'node_modules' ||
          rel.startsWith('node_modules/') ||
          rel.startsWith('node_modules\\')
        ) {
          return false
        }
        return true
      }
    })

    const pkg = readJson<PackageJsonShape>(join(realPkgDir, 'package.json'))
    const deps = Object.keys(pkg.dependencies ?? {})
    const optDeps = Object.keys(pkg.optionalDependencies ?? {})
    const nextAncestry = new Set(ancestry)
    nextAncestry.add(realPkgDir)

    for (const childDep of [...deps, ...optDeps]) {
      const childRealDir = findDependencyPackageDir(realPkgDir, childDep)
      if (!childRealDir) {
        if (deps.includes(childDep)) {
          throw new Error(`无法解析生产依赖 "${childDep}"（来源: ${realPkgDir}）`)
        }
        continue
      }
      const existingTop = topLevelMap.get(childDep)
      if (existingTop === childRealDir) {
        continue
      }
      if (!existingTop) {
        copyPackageTree(childRealDir, childDep, targetNodeModulesDir, nextAncestry)
      } else {
        const nestedNodeModules = join(finalDestDir, 'node_modules')
        copyPackageTree(childRealDir, childDep, nestedNodeModules, nextAncestry)
      }
    }
  }

  for (const depName of depNames) {
    const realPkgDir = findDependencyPackageDir(projectDir, depName)
    if (!realPkgDir) {
      throw new Error(`无法解析生产依赖 "${depName}"（来源: ${projectDir}），请先执行依赖安装`)
    }
    copyPackageTree(realPkgDir, depName, targetNodeModulesDir, new Set())
  }
}

function createSdkAliases(sdkDir: string): Array<{ find: string; replacement: string }> {
  const pkg = readJson<PackageJsonShape>(join(sdkDir, 'package.json'))
  const pkgName = pkg.name
  const exportsField = pkg.exports
  if (!pkgName || !exportsField) {
    return []
  }

  const aliases: Array<{ find: string; replacement: string }> = []
  for (const [subpath, target] of Object.entries(exportsField)) {
    let relTarget: string | null = null
    if (typeof target === 'string') {
      relTarget = target
    } else if (target && typeof target === 'object') {
      const candidates = [target.import, target.default, target.development].filter(
        (v): v is string => typeof v === 'string'
      )
      relTarget =
        candidates.find((rel) => existsSync(resolve(sdkDir, rel))) ?? candidates[0] ?? null
    }
    if (typeof relTarget !== 'string') continue
    const find = subpath === '.' ? pkgName : `${pkgName}/${subpath.replace(/^\.\//, '')}`
    aliases.push({ find, replacement: resolve(sdkDir, relTarget) })
  }
  aliases.sort((a, b) => b.find.length - a.find.length || a.find.localeCompare(b.find))
  return aliases
}

function resolveSdkInfo(projectDir: string): {
  sdkDir: string | null
  sdkVersion: string
  apiVersion: number
} {
  const sdkDir =
    findDependencyPackageDir(projectDir, SDK_PACKAGE_NAME) ??
    findDependencyPackageDir(dirname(fileURLToPath(import.meta.url)), SDK_PACKAGE_NAME)

  if (!sdkDir) {
    return { sdkDir: null, sdkVersion: '0.0.0', apiVersion: PLUGIN_API_VERSION }
  }

  const sdkPkg = readJson<PackageJsonShape>(join(sdkDir, 'package.json'))
  return {
    sdkDir,
    sdkVersion: sdkPkg.version ?? '0.0.0',
    apiVersion: PLUGIN_API_VERSION
  }
}

export async function validatePlugin(pluginDir: string): Promise<ValidatePluginResult> {
  const absDir = resolve(pluginDir)
  const project = await loadExternalProject(absDir, { release: true })
  const { pipeline, projectInterface } = resolveProjectDefinition(project)
  return { project, pipeline, projectInterface }
}

async function compilePluginToDir(
  projectDir: string,
  targetDir: string
): Promise<ExternalProjectManifest> {
  const pkgPath = join(projectDir, 'package.json')
  if (!existsSync(pkgPath)) {
    throw new Error(`未找到插件 package.json: ${pkgPath}`)
  }

  const projectPkg = readJson<PackageJsonShape>(pkgPath)
  const entryPath = join(projectDir, 'src/index.ts')
  if (!existsSync(entryPath)) {
    throw new Error(`未找到业务插件入口: ${entryPath}`)
  }

  const { sdkDir, sdkVersion, apiVersion } = resolveSdkInfo(projectDir)

  // @browser-auto-assistant/sdk 需要内联进 plugin.mjs（宿主壳运行期不对外暴露 SDK 模块）；
  // 其他第三方生产依赖与 peerDependencies 保持 external，并将第三方生产依赖复制到 dist-plugin/node_modules。
  const runtimeDeps = Object.entries(projectPkg.dependencies ?? {})
    .filter(
      ([name, spec]) =>
        name !== SDK_PACKAGE_NAME && typeof spec === 'string' && !spec.startsWith('workspace:')
    )
    .map(([name]) => name)
  const peerDeps = Object.keys(projectPkg.peerDependencies ?? {}).filter(
    (name) => name !== SDK_PACKAGE_NAME
  )
  const externalDeps = [...new Set([...runtimeDeps, ...peerDeps])]

  const nodeBuiltins = new Set([...builtinModules, ...builtinModules.map((mod) => `node:${mod}`)])

  await viteBuild({
    configFile: false,
    root: projectDir,
    logLevel: 'warn',
    resolve: sdkDir ? { alias: createSdkAliases(sdkDir) } : undefined,
    build: {
      outDir: targetDir,
      emptyOutDir: false,
      minify: true,
      target: 'node22',
      lib: {
        entry: entryPath,
        formats: ['es'],
        fileName: () => 'plugin.mjs'
      },
      rolldownOptions: {
        external: (id) => {
          if (nodeBuiltins.has(id)) return true
          return externalDeps.some((dep) => id === dep || id.startsWith(`${dep}/`))
        }
      }
    }
  })

  copyProjectInterface(projectDir, targetDir)

  const iconSrc = join(projectDir, 'assets/icon.png')
  const hasIcon = existsSync(iconSrc)
  if (hasIcon) {
    cpSync(iconSrc, join(targetDir, 'icon.png'))
  }

  if (runtimeDeps.length > 0) {
    copyRuntimeDependencies(projectDir, runtimeDeps, join(targetDir, 'node_modules'))
  }

  const manifest: ExternalProjectManifest = {
    apiVersion,
    sdkVersion,
    entry: 'plugin.mjs',
    ...(hasIcon ? { icon: 'icon.png' } : {})
  }
  writeFileSync(join(targetDir, 'project.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8')
  return manifest
}

export async function buildPlugin(options: BuildPluginOptions = {}): Promise<BuildPluginResult> {
  const projectDir = resolve(options.projectDir ?? process.cwd())
  const outDir = resolve(options.outDir ?? join(projectDir, 'dist-plugin'))
  const shouldValidate = options.validate ?? true

  const stagingDir = mkdtempSync(join(projectDir, '.dist-plugin-'))
  try {
    const manifest = await compilePluginToDir(projectDir, stagingDir)
    let pluginId: string | null = null
    let taskCount = 0

    if (shouldValidate) {
      const validated = await validatePlugin(stagingDir)
      pluginId = validated.project.plugin?.id ?? null
      taskCount = validated.projectInterface?.task.length ?? 0
    }

    rmSync(outDir, { recursive: true, force: true })
    mkdirSync(dirname(outDir), { recursive: true })
    renameSync(stagingDir, outDir)

    return { outDir, manifest, pluginId, taskCount }
  } finally {
    rmSync(stagingDir, { recursive: true, force: true })
  }
}

export async function runPluginDev(options: RunPluginDevOptions = {}): Promise<void> {
  const projectDir = resolve(options.projectDir ?? process.cwd())
  const outDir = resolve(options.outDir ?? join(projectDir, 'dist-plugin'))
  const shellPath = options.shellPath?.trim() || process.env.BAA_SHELL_PATH?.trim() || ''

  const initial = await buildPlugin({ projectDir, outDir, validate: true })
  console.log(`插件构建并校验通过: ${initial.outDir}`)

  let shellProc: ChildProcess | null = null
  const launchShell = (): void => {
    if (!shellPath) return
    if (!existsSync(shellPath)) {
      throw new Error(`指定的 BAA-Shell 可执行文件不存在: ${shellPath}`)
    }
    shellProc = spawn(shellPath, [`--project-dir=${outDir}`], {
      stdio: 'inherit'
    })
    shellProc.on('exit', (code) => {
      shellProc = null
      if (!options.watch && code !== null && code !== 0) {
        process.exitCode = code
      }
    })
  }

  if (shellPath) {
    console.log(`正在启动 BAA-Shell: ${shellPath} --project-dir=${outDir}`)
    launchShell()
  } else {
    console.log(
      [
        '未指定 BAA-Shell 路径。可通过 --shell <可执行文件路径> 或环境变量 BAA_SHELL_PATH 自动启动。',
        '预编译通用桌面壳可从 https://github.com/BrowserAutoAssistant/BrowserAutoAssistant/releases 下载。'
      ].join('\n')
    )
  }

  if (!options.watch) {
    return
  }

  const watchTargets = ['src', 'tasks', 'interface.json']
    .map((rel) => join(projectDir, rel))
    .filter((p) => existsSync(p))

  console.log(`监听文件变动中（${watchTargets.join(', ')}）... 按 Ctrl+C 退出`)

  let timer: ReturnType<typeof setTimeout> | null = null
  let building = false
  let pending = false

  const rebuild = async (): Promise<void> => {
    if (building) {
      pending = true
      return
    }
    building = true
    try {
      const result = await buildPlugin({ projectDir, outDir, validate: true })
      console.log(`[watch] 重建并校验通过: ${result.outDir}`)
    } catch (error) {
      console.error(`[watch] 构建失败: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      building = false
      if (pending) {
        pending = false
        void rebuild()
      }
    }
  }

  const watchers: FSWatcher[] = watchTargets.map((target) =>
    watch(target, { recursive: true }, () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        void rebuild()
      }, 250)
    })
  )

  await new Promise<void>((resolvePromise) => {
    const cleanup = (): void => {
      if (timer) clearTimeout(timer)
      for (const watcher of watchers) watcher.close()
      if (shellProc) shellProc.kill()
      resolvePromise()
    }
    process.once('SIGINT', cleanup)
    process.once('SIGTERM', cleanup)
  })
}
