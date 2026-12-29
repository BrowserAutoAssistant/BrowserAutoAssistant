import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPackageExportAliases } from './workspace-aliases.mjs'

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const desktopDir = join(repoRoot, 'packages/desktop')
const coreDir = join(repoRoot, 'packages/core')
const sdkDir = join(repoRoot, 'packages/sdk')

function readSdkPluginApiVersion() {
  const pluginTypesPath = join(sdkDir, 'src/types/plugin.ts')
  const source = readFileSync(pluginTypesPath, 'utf-8')
  const match = source.match(/export\s+const\s+PLUGIN_API_VERSION\s*=\s*(\d+)/)
  if (!match) {
    throw new Error(`无法从 ${pluginTypesPath} 读取 PLUGIN_API_VERSION`)
  }
  return Number.parseInt(match[1], 10)
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf-8'))
}

function resolveBin(name) {
  const executableName = process.platform === 'win32' ? `${name}.cmd` : name
  const localBin = join(repoRoot, 'node_modules', '.bin', executableName)
  if (existsSync(localBin)) {
    return process.platform === 'win32' ? `"${localBin}"` : localBin
  }
  return name
}

function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    ...options
  })
  if (result.error) {
    console.error(result.error.message)
    process.exit(1)
  }
  if (result.signal) {
    process.kill(process.pid, result.signal)
  }
  if ((result.status ?? 1) !== 0) {
    process.exit(result.status ?? 1)
  }
}

function parseProjectAndRest(rawArgs) {
  let shellMode = false
  let projectName = null
  const rest = []

  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i]
    if (arg === '--shell') {
      shellMode = true
      continue
    }
    if (arg === '--project') {
      projectName = rawArgs[i + 1] ?? null
      i += 1
      continue
    }
    if (arg.startsWith('--project=')) {
      projectName = arg.slice('--project='.length)
      continue
    }
    if (!projectName && !shellMode && !arg.startsWith('-') && rest.length === 0) {
      projectName = arg
      continue
    }
    rest.push(arg)
  }

  if (!shellMode && !projectName) {
    projectName = resolveDefaultProjectName()
  }

  return { shellMode, projectName, rest }
}

/**
 * 扫描 projects/* 下所有包含 package.json 的业务项目目录名。
 */
function listProjects() {
  const projectsRoot = join(repoRoot, 'projects')
  if (!existsSync(projectsRoot)) return []
  return readdirSync(projectsRoot, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(join(projectsRoot, entry.name, 'package.json'))
    )
    .map((entry) => entry.name)
    .sort()
}

/**
 * 未显式指定项目时的默认项目：BAA_PROJECT 环境变量 > 唯一业务项目；存在多个项目时要求显式指定。
 */
function resolveDefaultProjectName() {
  const fromEnv = process.env.BAA_PROJECT?.trim()
  if (fromEnv) return fromEnv

  const projects = listProjects()
  if (projects.length === 1) return projects[0]

  console.error(
    projects.length === 0
      ? '未在 projects/ 下找到任何业务项目'
      : `存在多个业务项目（${projects.join(', ')}），请通过参数或 BAA_PROJECT 环境变量指定`
  )
  process.exit(1)
}

function getProjectDir(projectName) {
  const dir = resolve(repoRoot, 'projects', projectName)
  if (!existsSync(join(dir, 'package.json'))) {
    console.error(`未找到业务项目 "${projectName}"（期望存在 ${join(dir, 'package.json')}）`)
    process.exit(1)
  }
  return dir
}

/**
 * 复制项目根目录约定位置的 interface.json 与 tasks/ 分片（与运行期 DEFAULT_INTERFACE_RELATIVE_PATH 保持一致）。
 */
function copyProjectInterface(projectDir, outputDir) {
  if (!existsSync(join(projectDir, 'interface.json'))) {
    return
  }
  cpSync(join(projectDir, 'interface.json'), join(outputDir, 'interface.json'))
  if (existsSync(join(projectDir, 'tasks'))) {
    cpSync(join(projectDir, 'tasks'), join(outputDir, 'tasks'), { recursive: true })
  }
}

/**
 * 在 pnpm/npm node_modules 目录链中解析指定依赖的真实物理路径（绕过 exports 限制）。
 */
function findDependencyPackageDir(fromDir, depName) {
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
 * 递归将指定 workspace 包的非 workspace 生产依赖离线复制到目标 node_modules 目录，
 * 解引用所有 pnpm 软链并正确处理传递依赖与版本冲突。
 */
function copyRuntimeDependencies(sourcePackageDirs, targetNodeModulesDir) {
  mkdirSync(targetNodeModulesDir, { recursive: true })
  const topLevelMap = new Map()

  function copyPackageTree(realPkgDir, depName, destNodeModulesDir, ancestry) {
    if (ancestry.has(realPkgDir)) {
      return
    }

    let finalDestDir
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
          rel.startsWith(`node_modules/`) ||
          rel.startsWith('node_modules\\')
        ) {
          return false
        }
        return true
      }
    })

    const pkg = readJson(join(realPkgDir, 'package.json'))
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

  for (const sourceDir of sourcePackageDirs) {
    const pkg = readJson(join(sourceDir, 'package.json'))
    for (const [depName, depSpec] of Object.entries(pkg.dependencies ?? {})) {
      if (typeof depSpec === 'string' && depSpec.startsWith('workspace:')) {
        continue
      }
      const realPkgDir = findDependencyPackageDir(sourceDir, depName)
      if (!realPkgDir) {
        throw new Error(
          `无法解析生产依赖 "${depName}"（来源: ${sourceDir}），请先执行 pnpm install`
        )
      }
      copyPackageTree(realPkgDir, depName, targetNodeModulesDir, new Set())
    }
  }
}

async function validatePlugin(directory) {
  const { build } = await import('vite')
  const result = await build({
    configFile: false,
    root: repoRoot,
    logLevel: 'warn',
    build: {
      write: false,
      target: 'node22',
      lib: {
        entry: join(desktopDir, 'src/main/project-loader.ts'),
        formats: ['es'],
        fileName: () => 'project-loader.mjs'
      },
      rolldownOptions: {
        external: (id) => id.startsWith('node:') || builtinModules.includes(id)
      }
    }
  })
  const [bundle] = Array.isArray(result) ? result : [result]
  const entry = bundle.output.find((chunk) => chunk.type === 'chunk' && chunk.isEntry)
  if (!entry) throw new Error('无法生成插件校验入口')
  const validator = await import(
    `data:text/javascript;base64,${Buffer.from(entry.code).toString('base64')}`
  )
  const project = await validator.loadExternalProject(directory, { release: true })
  validator.resolveProjectDefinition(project)
}

async function buildPlugin(projectDir, outDir) {
  const projectPkg = readJson(join(projectDir, 'package.json'))
  const entryPath = join(projectDir, 'src/index.ts')
  if (!existsSync(entryPath)) {
    throw new Error(`未找到业务插件入口: ${entryPath}`)
  }

  const runtimeDeps = Object.entries(projectPkg.dependencies ?? {})
    .filter(([, spec]) => typeof spec === 'string' && !spec.startsWith('workspace:'))
    .map(([name]) => name)
  const peerDeps = Object.keys(projectPkg.peerDependencies ?? {})
  const externalDeps = [...new Set([...runtimeDeps, ...peerDeps])]

  const nodeBuiltins = new Set([...builtinModules, ...builtinModules.map((mod) => `node:${mod}`)])

  const { build } = await import('vite')
  await build({
    configFile: false,
    root: projectDir,
    resolve: {
      alias: createPackageExportAliases([sdkDir])
    },
    build: {
      outDir,
      emptyOutDir: false,
      minify: true,
      target: 'node22',
      lib: {
        entry: entryPath,
        formats: ['es'],
        fileName: () => 'plugin.mjs'
      },
      rollupOptions: {
        external: (id) => {
          if (nodeBuiltins.has(id)) return true
          return externalDeps.some((dep) => id === dep || id.startsWith(`${dep}/`))
        }
      }
    }
  })

  copyProjectInterface(projectDir, outDir)

  const iconSrc = join(projectDir, 'assets/icon.png')
  const hasIcon = existsSync(iconSrc)
  if (hasIcon) {
    cpSync(iconSrc, join(outDir, 'icon.png'))
  }

  if (runtimeDeps.length > 0) {
    copyRuntimeDependencies([projectDir], join(outDir, 'node_modules'))
  }

  const sdkPkg = readJson(join(sdkDir, 'package.json'))
  const apiVersion = readSdkPluginApiVersion()
  const manifest = {
    apiVersion,
    sdkVersion: sdkPkg.version,
    entry: 'plugin.mjs',
    ...(hasIcon ? { icon: 'icon.png' } : {})
  }
  writeFileSync(join(outDir, 'project.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8')
}

async function runBuildPlugin(projectName) {
  const projectDir = getProjectDir(projectName)
  const outDir = join(projectDir, 'dist-plugin')
  const stagingDir = mkdtempSync(join(projectDir, '.dist-plugin-'))
  try {
    await buildPlugin(projectDir, stagingDir)
    await validatePlugin(stagingDir)
    rmSync(outDir, { recursive: true, force: true })
    renameSync(stagingDir, outDir)
    console.log(`\n已生成并校验外置业务插件包: ${outDir}`)
  } finally {
    rmSync(stagingDir, { recursive: true, force: true })
  }
}

function runDev(args) {
  const { shellMode, projectName, rest } = parseProjectAndRest(args)
  const env = { ...process.env }
  if (shellMode) {
    delete env.BAA_BUNDLED_PROJECT_DIR
    delete env.BAA_PROJECT
  } else {
    env.BAA_BUNDLED_PROJECT_DIR = getProjectDir(projectName)
  }

  runCommand(resolveBin('electron-vite'), ['dev', ...rest], {
    cwd: desktopDir,
    env
  })
}

function runBuild(args) {
  const { shellMode, projectName, rest } = parseProjectAndRest(args)
  const env = { ...process.env }

  if (shellMode) {
    delete env.BAA_BUNDLED_PROJECT_DIR
    delete env.BAA_PROJECT
    env.BAA_OUT_DIR = join(desktopDir, 'out')
  } else {
    const projectDir = getProjectDir(projectName)
    env.BAA_BUNDLED_PROJECT_DIR = projectDir
    env.BAA_OUT_DIR = join(projectDir, 'out')
  }

  runCommand(resolveBin('electron-vite'), ['build', ...rest], {
    cwd: desktopDir,
    env
  })
}

function runTypecheck(args) {
  // 未指定项目时检查全部业务项目
  const explicit = args.find((arg) => !arg.startsWith('-'))
  const targets = explicit ? [explicit] : listProjects()
  if (targets.length === 0) {
    console.log('未找到业务项目，跳过业务类型检查')
    return
  }
  for (const name of targets) {
    const tsconfigPath = join(getProjectDir(name), 'tsconfig.json')
    console.log(`$ tsc --noEmit -p ${tsconfigPath}`)
    runCommand(resolveBin('tsc'), ['--noEmit', '-p', tsconfigPath], { cwd: repoRoot })
  }
}

function runPackage(args) {
  const { shellMode, projectName, rest } = parseProjectAndRest(args)
  if (shellMode) {
    console.error('package 命令需要指定业务项目名称（例如: package <project> --dir）')
    process.exit(1)
  }

  const projectDir = getProjectDir(projectName)
  const projectPkg = readJson(join(projectDir, 'package.json'))
  const builderConfig = join(projectDir, 'electron-builder.yml')
  if (!existsSync(builderConfig)) {
    console.error(`未找到业务项目打包配置: ${builderConfig}`)
    process.exit(1)
  }

  runBuild([projectName])

  const stageDir = join(projectDir, 'dist-stage')
  rmSync(stageDir, { recursive: true, force: true })
  mkdirSync(stageDir, { recursive: true })

  cpSync(join(projectDir, 'out'), join(stageDir, 'out'), { recursive: true })

  const iconSrc = join(projectDir, 'assets/icon.png')
  if (existsSync(iconSrc)) {
    mkdirSync(join(stageDir, 'resources'), { recursive: true })
    cpSync(iconSrc, join(stageDir, 'resources/icon.png'))
  }

  copyProjectInterface(projectDir, stageDir)

  const mergedProductionDeps = {}
  for (const dir of [desktopDir, coreDir, projectDir]) {
    const pkg = readJson(join(dir, 'package.json'))
    for (const [depName, depSpec] of Object.entries(pkg.dependencies ?? {})) {
      if (typeof depSpec === 'string' && !depSpec.startsWith('workspace:')) {
        mergedProductionDeps[depName] = depSpec
      }
    }
  }

  const stagePkg = {
    name: projectName,
    version: projectPkg.version ?? '1.0.0',
    description: projectPkg.description ?? '',
    author: projectPkg.author ?? '',
    license: projectPkg.license ?? 'MIT',
    main: './out/main/index.js',
    packageManager: 'npm@10.0.0',
    dependencies: mergedProductionDeps
  }
  writeFileSync(join(stageDir, 'package.json'), `${JSON.stringify(stagePkg, null, 2)}\n`, 'utf-8')

  copyRuntimeDependencies([desktopDir, coreDir, projectDir], join(stageDir, 'node_modules'))

  const electronPkgPath = join(repoRoot, 'node_modules/electron/package.json')
  const electronVersion = existsSync(electronPkgPath) ? readJson(electronPkgPath).version : null
  const electronDistDir = join(repoRoot, 'node_modules/electron/dist')
  const hasExplicitPlatformTarget = rest.some((arg) =>
    /^--(win|windows|mac|macos|linux|ia32|arm64|armv7l|universal)(=|$)/.test(arg)
  )
  const useLocalElectronDist = !hasExplicitPlatformTarget && existsSync(electronDistDir)

  const mirrorRunner = join(repoRoot, 'scripts/run-with-electron-mirror.mjs')
  runCommand(
    process.execPath,
    [
      mirrorRunner,
      'electron-builder',
      '--config',
      builderConfig,
      `-c.directories.output=${join(projectDir, 'dist')}`,
      `-c.directories.buildResources=${join(projectDir, 'build')}`,
      ...(electronVersion ? [`-c.electronVersion=${electronVersion}`] : []),
      ...(useLocalElectronDist ? [`-c.electronDist=${electronDistDir}`] : []),
      ...rest
    ],
    {
      cwd: stageDir,
      env: process.env
    }
  )
}

const [command, ...args] = process.argv.slice(2)

switch (command) {
  case 'dev':
    runDev(args)
    break
  case 'build':
    runBuild(args)
    break
  case 'build-plugin': {
    const { projectName } = parseProjectAndRest(args)
    try {
      await runBuildPlugin(projectName)
    } catch (error) {
      console.error(`插件构建失败: ${error.message}`)
      process.exitCode = 1
    }
    break
  }
  case 'validate': {
    if (args.length !== 1) {
      console.error('用法: pnpm validate:plugin <插件产物目录>')
      process.exitCode = 1
      break
    }
    try {
      await validatePlugin(resolve(args[0]))
      console.log(`插件校验通过: ${resolve(args[0])}`)
    } catch (error) {
      console.error(`插件校验失败: ${error.message}`)
      process.exitCode = 1
    }
    break
  }
  case 'package':
    runPackage(args)
    break
  case 'typecheck':
    runTypecheck(args)
    break
  case 'list':
    console.log(listProjects().join('\n'))
    break
  default:
    console.error(
      'Usage: node scripts/project-cli.mjs <dev|build|build-plugin|validate|package|typecheck|list> [project|--shell] [...args]'
    )
    process.exit(1)
}
