export function normalizeFileExtensions(extensions: readonly string[] = []): string[] {
  return extensions.map((extension) => extension.trim().replace(/^\./, '')).filter(Boolean)
}

export function getFileExtensionError(path: string, extensions?: readonly string[]): string | null {
  const allowed = normalizeFileExtensions(extensions)
  if (!path || !allowed.length) return null

  const filename = path.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  if (allowed.some((extension) => filename.endsWith(`.${extension.toLowerCase()}`))) return null

  return `请选择以下后缀的文件：${allowed.map((extension) => `.${extension}`).join('、')}`
}
