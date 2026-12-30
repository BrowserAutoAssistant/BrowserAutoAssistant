import { existsSync, readFileSync } from 'fs'
import { join, resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import type { Plugin } from 'vite'
import { createPackageExportAliases } from '../../scripts/workspace-aliases.mjs'

const VIRTUAL_PROJECT_ID = 'virtual:baa-bundled-project'
const RESOLVED_VIRTUAL_PROJECT_ID = `\0${VIRTUAL_PROJECT_ID}`

const workspaceRoot = resolve(__dirname, '../..')

function readPackageJson(dir: string): {
  name?: string
  dependencies?: Record<string, string>
} | null {
  const pkgPath = join(dir, 'package.json')
  if (!existsSync(pkgPath)) return null
  try {
    return JSON.parse(readFileSync(pkgPath, 'utf-8')) as {
      name?: string
      dependencies?: Record<string, string>
    }
  } catch {
    return null
  }
}

function resolveBundledProjectDir(): string | null {
  const explicitDir = process.env.BAA_BUNDLED_PROJECT_DIR?.trim()
  if (explicitDir) {
    return resolve(workspaceRoot, explicitDir)
  }
  const projectName = process.env.BAA_PROJECT?.trim()
  if (projectName) {
    return resolve(workspaceRoot, 'projects', projectName)
  }
  return null
}

function collectRuntimeDeps(projectDir: string | null): {
  workspaceExcludes: string[]
  externalIncludes: string[]
} {
  const workspaceExcludes = new Set<string>([
    '@browser-auto-assistant/sdk',
    '@browser-auto-assistant/core'
  ])
  const externalIncludes = new Set<string>()

  const dirs = [
    resolve(workspaceRoot, 'packages/core'),
    __dirname,
    ...(projectDir ? [projectDir] : [])
  ]

  for (const dir of dirs) {
    const pkg = readPackageJson(dir)
    if (!pkg) continue
    if (pkg.name && dir === projectDir) {
      workspaceExcludes.add(pkg.name)
    }
    for (const [depName, depSpec] of Object.entries(pkg.dependencies ?? {})) {
      if (depSpec.startsWith('workspace:')) {
        workspaceExcludes.add(depName)
      } else {
        externalIncludes.add(depName)
      }
    }
  }

  return {
    workspaceExcludes: [...workspaceExcludes],
    externalIncludes: [...externalIncludes]
  }
}

function resolveAllowExternalProject(projectDir: string | null): boolean {
  // 纯通用壳构建默认允许加载外置项目；单业务内嵌构建默认禁用，需在构建期显式开启
  if (!projectDir) return true
  const raw = process.env.BAA_ALLOW_EXTERNAL_PROJECT?.trim().toLowerCase()
  return raw === '1' || raw === 'true'
}

function createBundledProjectPlugin(projectDir: string | null): Plugin {
  // 仅开发服务器（serve）注入源码项目目录；生产构建不写入构建机绝对路径，
  // 运行期统一从 resources 目录解析 interface.json 与图标。
  let injectProjectDir = false
  const allowExternal = resolveAllowExternalProject(projectDir)
  return {
    name: 'baa-bundled-project',
    config(_, env) {
      injectProjectDir = env.command === 'serve'
    },
    resolveId(id) {
      if (id === VIRTUAL_PROJECT_ID) {
        return RESOLVED_VIRTUAL_PROJECT_ID
      }
      return null
    },
    load(id) {
      if (id !== RESOLVED_VIRTUAL_PROJECT_ID) {
        return null
      }
      if (!projectDir) {
        return [
          'export const projectPlugin = null',
          'export const bundledProjectDir = null',
          'export const allowExternalProject = true'
        ].join('\n')
      }

      const entryPath = join(projectDir, 'src/index.ts')
      if (!existsSync(entryPath)) {
        throw new Error(`未找到业务项目插件入口: ${entryPath}`)
      }

      return [
        `export { projectPlugin } from ${JSON.stringify(entryPath)}`,
        `export const bundledProjectDir = ${injectProjectDir ? JSON.stringify(projectDir) : 'null'}`,
        `export const allowExternalProject = ${JSON.stringify(allowExternal)}`
      ].join('\n')
    }
  }
}

const bundledProjectDir = resolveBundledProjectDir()
const outRoot = process.env.BAA_OUT_DIR?.trim()
  ? resolve(workspaceRoot, process.env.BAA_OUT_DIR.trim())
  : resolve(__dirname, 'out')

const { workspaceExcludes, externalIncludes } = collectRuntimeDeps(bundledProjectDir)

const workspaceAliases = createPackageExportAliases([
  resolve(workspaceRoot, 'packages/sdk'),
  resolve(workspaceRoot, 'packages/core')
])

const mainAlias = [
  ...workspaceAliases,
  { find: '@main', replacement: resolve(__dirname, 'src/main') },
  { find: '@shared', replacement: resolve(__dirname, 'src/shared') }
]

const preloadAlias = [
  ...workspaceAliases,
  { find: '@shared', replacement: resolve(__dirname, 'src/shared') }
]

const rendererAlias = [
  ...workspaceAliases,
  { find: '@renderer', replacement: resolve(__dirname, 'src/renderer/src') },
  { find: '@shared', replacement: resolve(__dirname, 'src/shared') }
]

export default defineConfig({
  main: {
    build: {
      minify: true,
      outDir: join(outRoot, 'main'),
      emptyOutDir: true,
      externalizeDeps: {
        exclude: workspaceExcludes,
        include: externalIncludes
      }
    },
    resolve: {
      alias: mainAlias
    },
    plugins: [createBundledProjectPlugin(bundledProjectDir)]
  },
  preload: {
    build: {
      minify: true,
      outDir: join(outRoot, 'preload'),
      emptyOutDir: true,
      externalizeDeps: {
        exclude: ['@browser-auto-assistant/sdk', '@browser-auto-assistant/core']
      }
    },
    resolve: {
      alias: preloadAlias
    }
  },
  renderer: {
    build: {
      minify: true,
      outDir: join(outRoot, 'renderer'),
      emptyOutDir: true
    },
    resolve: {
      alias: rendererAlias
    },
    plugins: [react(), tailwindcss()]
  }
})
