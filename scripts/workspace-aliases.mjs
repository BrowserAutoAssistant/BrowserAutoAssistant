import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/**
 * 从各 workspace 包的 package.json#exports 自动派生 Vite / Vitest resolve.alias，
 * 避免在 vitest.config.ts 与构建脚本中重复维护子路径映射。
 *
 * @param {readonly string[]} packageDirs
 * @returns {Array<{ find: string, replacement: string }>}
 */
export function createPackageExportAliases(packageDirs) {
  /** @type {Array<{ find: string, replacement: string }>} */
  const aliases = []

  for (const dir of packageDirs) {
    const absDir = resolve(dir)
    const pkg = JSON.parse(readFileSync(join(absDir, 'package.json'), 'utf-8'))
    const pkgName = pkg.name
    const exportsField = pkg.exports
    if (typeof pkgName !== 'string' || !exportsField || typeof exportsField !== 'object') {
      continue
    }

    for (const [subpath, target] of Object.entries(exportsField)) {
      const relTarget =
        typeof target === 'string'
          ? target
          : target && typeof target === 'object'
            ? (target.development ?? target.import ?? target.default)
            : null
      if (typeof relTarget !== 'string') continue

      const find = subpath === '.' ? pkgName : `${pkgName}/${subpath.replace(/^\.\//, '')}`
      aliases.push({
        find,
        replacement: resolve(absDir, relTarget)
      })
    }
  }

  // 更具体的子路径排在前面，避免前缀（如 @browser-auto-assistant/sdk）先于子路径（如 @browser-auto-assistant/sdk/interface）命中
  aliases.sort((a, b) => b.find.length - a.find.length || a.find.localeCompare(b.find))
  return aliases
}
