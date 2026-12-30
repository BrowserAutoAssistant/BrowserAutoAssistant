import { resolve } from 'path'
import { defineConfig } from 'vitest/config'
import { createPackageExportAliases } from './scripts/workspace-aliases.mjs'

export default defineConfig({
  resolve: {
    alias: [
      ...createPackageExportAliases([
        resolve('packages/sdk'),
        resolve('packages/core'),
        resolve('packages/cli')
      ]),
      { find: '@main', replacement: resolve('packages/desktop/src/main') },
      { find: '@shared', replacement: resolve('packages/desktop/src/shared') },
      { find: '@renderer', replacement: resolve('packages/desktop/src/renderer/src') }
    ]
  },
  test: {
    environment: 'node',
    include: ['packages/*/tests/**/*.test.ts', 'projects/*/tests/**/*.test.ts']
  }
})
