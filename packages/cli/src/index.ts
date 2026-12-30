import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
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
  BUNDLED_PLUGIN_DIR_NAME,
  BUNDLED_POLICY_FILENAME,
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
export const CORE_PACKAGE_NAME = '@browser-auto-assistant/core'
export const DESKTOP_PACKAGE_NAME = '@browser-auto-assistant/desktop'

interface PackageJsonShape {
  name?: string
  version?: string
  description?: string
  author?: string | { name?: string; email?: string; url?: string }
  license?: string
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
  /** 可选：指定外部预编译 BAA-Shell 可执行文件路径；省略时自动使用本地安装的 electron + @browser-auto-assistant/desktop */
  shellPath?: string
  /** 是否监听源码与配置变更自动重建 */
  watch?: boolean
}

export interface PackageAppOptions {
  /** 业务插件项目根目录，默认为当前工作目录 */
  projectDir?: string
  /** 是否允许打包后的独立应用在运行期通过 --project-dir / BAA_PROJECT_DIR 覆盖外部插件（默认 false） */
  allowExternalProject?: boolean
  /** 透传给 electron-builder 的参数（例如 ['--dir']、['--win']、['--mac']、['--linux']） */
  builderArgs?: readonly string[]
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

/**
 * 向上查找本地 node_modules/.bin 中的可执行文件。
 */
export function findLocalBin(fromDir: string, binName: string): string | null {
  const executableName = process.platform === 'win32' ? `${binName}.cmd` : binName
  let current = resolve(fromDir)
  while (true) {
    const candidate = join(current, 'node_modules', '.bin', executableName)
    if (existsSync(candidate)) {
      return candidate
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
 * 递归将指定项目的第三方生产依赖离线复制到目标 node_modules 目录，
 * 解引用所有 pnpm 软链并正确处理传递依赖与版本冲突。
 */
function copyRuntimeDependencies(
  sourceDir: string,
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
    const realPkgDir = findDependencyPackageDir(sourceDir, depName)
    if (!realPkgDir) {
      throw new Error(`无法解析生产依赖 "${depName}"（来源: ${sourceDir}），请先执行依赖安装`)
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

function resolvePrebuiltDesktopDir(projectDir: string): string {
  const explicitDir = process.env.BAA_DESKTOP_PACKAGE_DIR?.trim()
  const cliDir = dirname(fileURLToPath(import.meta.url))
  const desktopDir =
    (explicitDir ? resolve(explicitDir) : null) ??
    findDependencyPackageDir(projectDir, DESKTOP_PACKAGE_NAME) ??
    findDependencyPackageDir(cliDir, DESKTOP_PACKAGE_NAME)

  if (!desktopDir) {
    throw new Error(
      `未找到 ${DESKTOP_PACKAGE_NAME}，请先安装：\n  pnpm add -D ${DESKTOP_PACKAGE_NAME} electron`
    )
  }

  const mainEntry = join(desktopDir, 'out/main/index.js')
  if (!existsSync(mainEntry)) {
    throw new Error(
      `${DESKTOP_PACKAGE_NAME} 缺少预构建桌面壳产物 (${mainEntry})，请先构建或升级该包`
    )
  }

  return desktopDir
}

function prepareEffectiveBuilderConfig(sourceConfigPath: string, stageDir: string): string {
  const raw = readFileSync(sourceConfigPath, 'utf-8')
  if (raw.includes(BUNDLED_PLUGIN_DIR_NAME)) {
    return sourceConfigPath
  }

  const snippet = `  - from: ${BUNDLED_PLUGIN_DIR_NAME}\n    to: ${BUNDLED_PLUGIN_DIR_NAME}\n`
  const next = /^extraResources:\s*$/m.test(raw)
    ? raw.replace(/^extraResources:\s*$/m, `extraResources:\n${snippet.trimEnd()}`)
    : `${raw.trimEnd()}\n\nextraResources:\n${snippet}`

  const effectivePath = join(stageDir, 'electron-builder.effective.yml')
  writeFileSync(effectivePath, next, 'utf-8')
  return effectivePath
}

function createElectronEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const isCi = env.CI === 'true' || env.CI === '1'
  if (!isCi) {
    env.ELECTRON_MIRROR = env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/'
    env.ELECTRON_BUILDER_BINARIES_MIRROR =
      env.ELECTRON_BUILDER_BINARIES_MIRROR ||
      'https://npmmirror.com/mirrors/electron-builder-binaries/'
  }
  return env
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
  const explicitShellPath = options.shellPath?.trim() || process.env.BAA_SHELL_PATH?.trim() || ''

  const initial = await buildPlugin({ projectDir, outDir, validate: true })
  console.log(`插件构建并校验通过: ${initial.outDir}`)

  const env = createElectronEnv()
  let shellProc: ChildProcess | null = null

  if (explicitShellPath) {
    if (!existsSync(explicitShellPath)) {
      throw new Error(`指定的桌面壳可执行文件不存在: ${explicitShellPath}`)
    }
    console.log(`正在启动桌面壳: ${explicitShellPath} --project-dir=${outDir}`)
    shellProc = spawn(explicitShellPath, [`--project-dir=${outDir}`], {
      stdio: 'inherit',
      env
    })
  } else {
    const desktopDir = resolvePrebuiltDesktopDir(projectDir)
    const electronBin =
      findLocalBin(projectDir, 'electron') ??
      findLocalBin(dirname(fileURLToPath(import.meta.url)), 'electron')
    if (!electronBin) {
      throw new Error('未找到本地 electron 可执行文件，请先安装：\n  pnpm add -D electron')
    }
    console.log(`正在启动本地 Electron 桌面壳（加载插件: ${outDir}）`)
    const command = process.platform === 'win32' ? `"${electronBin}"` : electronBin
    shellProc = spawn(command, [desktopDir, `--project-dir=${outDir}`], {
      stdio: 'inherit',
      env,
      shell: process.platform === 'win32'
    })
  }

  const exitPromise = new Promise<void>((resolveExit) => {
    if (!shellProc) {
      resolveExit()
      return
    }
    shellProc.on('exit', (code) => {
      shellProc = null
      if (!options.watch && code !== null && code !== 0) {
        process.exitCode = code
      }
      resolveExit()
    })
  })

  if (!options.watch) {
    await exitPromise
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
      console.log(`[watch] 重建并校验通过: ${result.outDir}（重启窗口即可生效）`)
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

export async function packageStandaloneApp(options: PackageAppOptions = {}): Promise<string> {
  const projectDir = resolve(options.projectDir ?? process.cwd())
  const pkgPath = join(projectDir, 'package.json')
  if (!existsSync(pkgPath)) {
    throw new Error(`未找到项目 package.json: ${pkgPath}`)
  }

  const builderConfigPath = join(projectDir, 'electron-builder.yml')
  if (!existsSync(builderConfigPath)) {
    throw new Error(`未找到打包配置: ${builderConfigPath}`)
  }

  const desktopDir = resolvePrebuiltDesktopDir(projectDir)
  const cliDir = dirname(fileURLToPath(import.meta.url))
  const electronBuilderBin =
    findLocalBin(projectDir, 'electron-builder') ?? findLocalBin(cliDir, 'electron-builder')
  if (!electronBuilderBin) {
    throw new Error('未找到本地 electron-builder，请先安装：\n  pnpm add -D electron-builder')
  }

  const projectPkg = readJson<PackageJsonShape>(pkgPath)
  const desktopPkg = readJson<PackageJsonShape>(join(desktopDir, 'package.json'))

  const stageDir = join(projectDir, 'dist-stage')
  rmSync(stageDir, { recursive: true, force: true })
  mkdirSync(stageDir, { recursive: true })

  // 1. 复制预构建的通用桌面壳产物
  cpSync(join(desktopDir, 'out'), join(stageDir, 'out'), { recursive: true })

  // 2. 编译并校验业务插件至 stageDir/bundled-plugin（将作为 extraResources 打包进应用）
  const bundledPluginOutDir = join(stageDir, BUNDLED_PLUGIN_DIR_NAME)
  await buildPlugin({ projectDir, outDir: bundledPluginOutDir, validate: true })

  const envAllowExternal = process.env.BAA_ALLOW_EXTERNAL_PROJECT?.trim().toLowerCase()
  const allowExternal =
    options.allowExternalProject ?? (envAllowExternal === '1' || envAllowExternal === 'true')
  if (allowExternal) {
    writeFileSync(
      join(bundledPluginOutDir, BUNDLED_POLICY_FILENAME),
      `${JSON.stringify({ allowExternalProject: true }, null, 2)}\n`,
      'utf-8'
    )
  }

  const iconSrc = join(projectDir, 'assets/icon.png')
  if (existsSync(iconSrc)) {
    mkdirSync(join(stageDir, 'resources'), { recursive: true })
    cpSync(iconSrc, join(stageDir, 'resources/icon.png'))
  }

  // 3. 收集并离线复制桌面壳所需的非内联生产依赖（@electron-toolkit/utils、playwright-core 等）
  const internalWorkspacePackages = new Set([SDK_PACKAGE_NAME, CORE_PACKAGE_NAME])
  const desktopRuntimeDeps = Object.entries(desktopPkg.dependencies ?? {})
    .filter(([name]) => !internalWorkspacePackages.has(name))
    .map(([name]) => name)

  const stageDeps: Record<string, string> = {}
  for (const depName of desktopRuntimeDeps) {
    stageDeps[depName] = desktopPkg.dependencies?.[depName] ?? '*'
  }

  const stagePkg = {
    name: projectPkg.name?.replace(/^@[^/]+\//, '') || 'baa-app',
    version: projectPkg.version ?? '1.0.0',
    description: projectPkg.description ?? '',
    author: projectPkg.author ?? '',
    license: projectPkg.license ?? 'MIT',
    main: './out/main/index.js',
    packageManager: 'npm@10.0.0',
    dependencies: stageDeps
  }
  writeFileSync(join(stageDir, 'package.json'), `${JSON.stringify(stagePkg, null, 2)}\n`, 'utf-8')

  if (desktopRuntimeDeps.length > 0) {
    copyRuntimeDependencies(desktopDir, desktopRuntimeDeps, join(stageDir, 'node_modules'))
  }

  // 4. 准备最终 electron-builder 配置并执行打包
  const effectiveConfig = prepareEffectiveBuilderConfig(builderConfigPath, stageDir)
  const outputDir = join(projectDir, 'dist')
  const buildResourcesDir = join(projectDir, 'build')
  const builderArgs = [...(options.builderArgs ?? [])]

  const electronPkgDir =
    findDependencyPackageDir(projectDir, 'electron') ?? findDependencyPackageDir(cliDir, 'electron')
  const electronVersion = electronPkgDir
    ? (readJson<PackageJsonShape>(join(electronPkgDir, 'package.json')).version ?? null)
    : null
  const electronDistDir = electronPkgDir ? join(electronPkgDir, 'dist') : null
  const hasExplicitPlatformTarget = builderArgs.some((arg) =>
    /^--(win|windows|mac|macos|linux|ia32|arm64|armv7l|universal)(=|$)/.test(arg)
  )
  const useLocalElectronDist =
    !hasExplicitPlatformTarget && Boolean(electronDistDir && existsSync(electronDistDir))

  const command = process.platform === 'win32' ? `"${electronBuilderBin}"` : electronBuilderBin
  const result = spawnSync(
    command,
    [
      '--config',
      effectiveConfig,
      `-c.directories.output=${outputDir}`,
      ...(existsSync(buildResourcesDir)
        ? [`-c.directories.buildResources=${buildResourcesDir}`]
        : []),
      ...(electronVersion ? [`-c.electronVersion=${electronVersion}`] : []),
      ...(useLocalElectronDist && electronDistDir ? [`-c.electronDist=${electronDistDir}`] : []),
      ...builderArgs
    ],
    {
      cwd: stageDir,
      env: createElectronEnv(),
      stdio: 'inherit',
      shell: process.platform === 'win32'
    }
  )

  if (result.error) {
    throw result.error
  }
  if (result.signal) {
    process.kill(process.pid, result.signal)
  }
  if ((result.status ?? 1) !== 0) {
    throw new Error(`electron-builder 退出码异常: ${result.status ?? 1}`)
  }

  return outputDir
}
