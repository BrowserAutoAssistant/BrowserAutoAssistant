import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build as viteBuild } from 'vite'

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const nodeBuiltins = new Set([...builtinModules, ...builtinModules.map((mod) => `node:${mod}`)])

/**
 * 可发布 npm 包的构建清单（按拓扑依赖顺序排列）。
 */
const PACKAGE_CONFIGS = {
  sdk: {
    dir: join(repoRoot, 'packages/sdk'),
    entries: {
      index: 'src/index.ts',
      interface: 'src/types/interface.ts',
      'file-options': 'src/utils/file-options.ts'
    },
    externals: ['playwright-core']
  },
  core: {
    dir: join(repoRoot, 'packages/core'),
    entries: {
      index: 'src/index.ts',
      interface: 'src/workflow/interface-loader.ts',
      testing: 'src/testing.ts',
      'project-loader': 'src/project-loader.ts'
    },
    externals: ['@browser-auto-assistant/sdk', 'playwright-core']
  },
  cli: {
    dir: join(repoRoot, 'packages/cli'),
    entries: {
      index: 'src/index.ts',
      bin: 'src/bin.ts'
    },
    externals: ['@browser-auto-assistant/sdk', '@browser-auto-assistant/core', 'vite'],
    executableEntry: 'bin.js'
  }
}

function resolveBin(name) {
  const executableName = process.platform === 'win32' ? `${name}.cmd` : name
  const localBin = join(repoRoot, 'node_modules', '.bin', executableName)
  if (existsSync(localBin)) {
    return process.platform === 'win32' ? `"${localBin}"` : localBin
  }
  return name
}

function runTsc(tsconfigPath) {
  const result = spawnSync(resolveBin('tsc'), ['-p', tsconfigPath], {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  })
  if (result.error) {
    throw result.error
  }
  if ((result.status ?? 1) !== 0) {
    process.exit(result.status ?? 1)
  }
}

async function buildDesktopShell() {
  const desktopDir = join(repoRoot, 'packages/desktop')
  const outDir = join(desktopDir, 'out')
  rmSync(outDir, { recursive: true, force: true })

  const env = { ...process.env }
  delete env.BAA_BUNDLED_PROJECT_DIR
  delete env.BAA_PROJECT
  env.BAA_OUT_DIR = outDir

  const result = spawnSync(resolveBin('electron-vite'), ['build'], {
    cwd: desktopDir,
    env,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  })
  if (result.error) {
    throw result.error
  }
  if ((result.status ?? 1) !== 0) {
    process.exit(result.status ?? 1)
  }
  console.log(`Built package "desktop" -> ${outDir}`)
}

async function buildOne(key) {
  if (key === 'desktop') {
    await buildDesktopShell()
    return
  }

  const config = PACKAGE_CONFIGS[key]
  if (!config) {
    throw new Error(
      `未知的包名 "${key}"，可选值: ${[...Object.keys(PACKAGE_CONFIGS), 'desktop'].join(', ')}`
    )
  }

  const outDir = join(config.dir, 'dist')
  rmSync(outDir, { recursive: true, force: true })

  const entryMap = Object.fromEntries(
    Object.entries(config.entries).map(([name, rel]) => [name, join(config.dir, rel)])
  )

  await viteBuild({
    configFile: false,
    root: config.dir,
    logLevel: 'warn',
    build: {
      outDir,
      emptyOutDir: false,
      minify: false,
      target: 'node22',
      lib: {
        entry: entryMap,
        formats: ['es'],
        fileName: (_format, entryName) => `${entryName}.js`
      },
      rolldownOptions: {
        external: (id) => {
          if (nodeBuiltins.has(id)) return true
          return config.externals.some((dep) => id === dep || id.startsWith(`${dep}/`))
        }
      }
    }
  })

  runTsc(join(config.dir, 'tsconfig.build.json'))

  if (config.executableEntry) {
    const binPath = join(outDir, config.executableEntry)
    const content = readFileSync(binPath, 'utf-8')
    if (!content.startsWith('#!')) {
      writeFileSync(binPath, `#!/usr/bin/env node\n${content}`, 'utf-8')
    }
    chmodSync(binPath, 0o755)
  }

  console.log(`Built package "${key}" -> ${outDir}`)
}

const requested = process.argv.slice(2)
const targets = requested.length > 0 ? requested : ['sdk', 'core', 'cli', 'desktop']

for (const target of targets) {
  await buildOne(target)
}
