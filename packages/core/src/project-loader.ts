import { existsSync, readFileSync, statSync } from 'fs'
import { createRequire } from 'module'
import { extname, join, resolve } from 'path'
import { pathToFileURL } from 'url'
import {
  PLUGIN_API_VERSION,
  resolvePluginPipeline,
  type ExternalProjectManifest,
  type ProjectPlugin,
  type ResolvedProjectInterface
} from '@browser-auto-assistant/sdk'
import { loadProjectInterface } from './workflow/interface-loader'

export interface ResolvedAppIdentity {
  id: string
  name: string
  version: string
  appUserModelId: string
  logFilePrefix: string
}

function sanitizeSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function resolveAppIdentity(
  plugin: ProjectPlugin | null,
  projectInterface: ResolvedProjectInterface | null,
  appVersion: string
): ResolvedAppIdentity {
  const id = plugin?.id?.trim() || projectInterface?.name?.trim() || 'app'
  const slug = sanitizeSlug(id) || 'app'
  const name =
    plugin?.name?.trim() ||
    projectInterface?.label?.trim() ||
    projectInterface?.name?.trim() ||
    'Automation'
  const appUserModelId = plugin?.appUserModelId?.trim() || `com.automation.${slug}`
  const logFilePrefix = sanitizeSlug(plugin?.logFilePrefix?.trim() || id) || 'app'

  return {
    id,
    name,
    version: appVersion,
    appUserModelId,
    logFilePrefix
  }
}

export function resolveUserConfigPath(
  userDataDir: string,
  projectId: string,
  isolateUserConfig: boolean
): string {
  if (isolateUserConfig) {
    const slug = sanitizeSlug(projectId) || 'external'
    return join(userDataDir, 'projects', slug, 'workflow-config.json')
  }
  return join(userDataDir, 'workflow-config.json')
}

/** 约定：interface.json 位于项目根目录（打包后位于 resources 根目录） */
export const DEFAULT_INTERFACE_RELATIVE_PATH = 'interface.json'

/** 约定：预构建桌面壳打包单业务独立应用时的内置插件目录名 */
export const BUNDLED_PLUGIN_DIR_NAME = 'bundled-plugin'

/** 可选的打包运行时策略清单文件名（位于 bundled-plugin 目录内） */
export const BUNDLED_POLICY_FILENAME = 'baa-bundle.json'

export interface BundledProjectSource {
  plugin: ProjectPlugin
  icon?: string
  projectDir?: string | null
}

export interface LoadedProjectRuntime {
  source: 'external' | 'bundled' | 'shell'
  plugin: ProjectPlugin | null
  icon?: string
  interfacePath: string | null
  /** 外置项目默认按项目 ID 隔离 userData 配置文件，避免污染默认应用配置 */
  isolateUserConfig: boolean
  projectDir?: string
  legacyPluginVersion?: boolean
  /** 检测到外部项目路径但因策略禁用而被忽略时记录该路径，供启动日志提示 */
  ignoredExternalProjectDir?: string
}

export interface ResolveBundledPathsContext {
  resourcesPath?: string
  appPath?: string
  mainDir?: string
  resolveInterfacePath?: (relativePath: string) => string | null
}

const DEFAULT_EXTERNAL_PLUGIN_ENTRIES = [
  'dist-plugin/plugin.mjs',
  'plugin.mjs',
  'plugin.cjs',
  'index.mjs',
  'index.cjs'
] as const

const DEFAULT_ICON_CANDIDATES = ['icon.png', 'assets/icon.png'] as const

async function importExternalModule(entryPath: string): Promise<Record<string, unknown>> {
  const ext = extname(entryPath).toLowerCase()
  if (ext === '.cjs') {
    const req = createRequire(entryPath)
    const loaded: unknown = req(entryPath)
    if (isPlainObject(loaded)) {
      return loaded
    }
    return { default: loaded }
  }
  const mod: unknown = await import(/* @vite-ignore */ pathToFileURL(entryPath).href)
  if (isPlainObject(mod) || (mod !== null && typeof mod === 'object')) {
    return mod as Record<string, unknown>
  }
  return { default: mod }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readExternalManifest(
  projectDir: string,
  requireReleaseManifest: boolean
): ExternalProjectManifest | null {
  const manifestPath = join(projectDir, 'project.json')
  if (existsSync(manifestPath)) {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf-8'))
    if (!isPlainObject(parsed)) {
      throw new Error(`外部项目清单 project.json 必须是 JSON 对象: ${manifestPath}`)
    }
    return parsed as ExternalProjectManifest
  }
  if (requireReleaseManifest) {
    throw new Error(`发布插件缺少清单: ${manifestPath}`)
  }

  const pkgPath = join(projectDir, 'package.json')
  if (existsSync(pkgPath)) {
    const parsed: unknown = JSON.parse(readFileSync(pkgPath, 'utf-8'))
    if (isPlainObject(parsed) && isPlainObject(parsed.baa)) {
      return parsed.baa as ExternalProjectManifest
    }
  }

  return null
}

function validatePluginApiVersion(
  apiVersion: unknown,
  sourceLabel: string,
  sdkVersion?: string
): void {
  if (apiVersion === undefined) return
  if (typeof apiVersion !== 'number' || !Number.isInteger(apiVersion) || apiVersion <= 0) {
    throw new Error(
      `外部项目 ${sourceLabel} 的 apiVersion 必须是正整数（收到: ${String(apiVersion)}）`
    )
  }
  if (apiVersion !== PLUGIN_API_VERSION) {
    const sdkHint = sdkVersion ? `，插件 SDK 版本: ${sdkVersion}` : ''
    throw new Error(
      `外部项目 ${sourceLabel} 的 apiVersion (${apiVersion}) 与当前宿主支持的版本 (${PLUGIN_API_VERSION}) 不兼容${sdkHint}`
    )
  }
}

function validateExternalManifest(manifest: ExternalProjectManifest, projectDir: string): void {
  for (const field of ['entry', 'interfaceRelativePath', 'icon'] as const) {
    const value = manifest[field]
    if (value !== undefined && (typeof value !== 'string' || !value.trim())) {
      throw new Error(`外部项目清单 ${field} 必须是非空字符串: ${projectDir}`)
    }
  }
  if (
    manifest.sdkVersion !== undefined &&
    (typeof manifest.sdkVersion !== 'string' || !manifest.sdkVersion.trim())
  ) {
    throw new Error(`外部项目清单 sdkVersion 必须是非空字符串: ${projectDir}`)
  }
  validatePluginApiVersion(manifest.apiVersion, `清单 (${projectDir})`, manifest.sdkVersion)
}

function validateLoadedPlugin(
  candidate: unknown,
  entryPath: string,
  sdkVersion?: string
): ProjectPlugin {
  if (!isPlainObject(candidate)) {
    throw new Error(`外部项目插件模块必须导出 projectPlugin 对象或默认导出对象: ${entryPath}`)
  }
  validatePluginApiVersion(candidate.apiVersion, `插件模块 (${entryPath})`, sdkVersion)
  const hasPipelines = candidate.pipelines !== undefined
  const hasLoader = candidate.loadPipeline !== undefined
  if (!hasPipelines && !hasLoader) {
    throw new Error(`外部项目插件缺少 pipelines 或 loadPipeline 定义: ${entryPath}`)
  }
  if (hasPipelines && !Array.isArray(candidate.pipelines)) {
    throw new Error(`外部项目插件 pipelines 必须是数组: ${entryPath}`)
  }
  if (hasLoader && typeof candidate.loadPipeline !== 'function') {
    throw new Error(`外部项目插件 loadPipeline 必须是函数: ${entryPath}`)
  }
  return candidate as ProjectPlugin
}

function findFirstExisting(paths: readonly (string | null | undefined)[]): string | null {
  for (const p of paths) {
    if (p && existsSync(p)) {
      return p
    }
  }
  return null
}

/**
 * 解析命令行参数或环境变量指定的外部项目目录。
 * 优先级：CLI `--project-dir` > 环境变量 `BAA_PROJECT_DIR`。
 */
export function resolveExternalProjectDir(
  argv: readonly string[] = process.argv.slice(1),
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd()
): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--project-dir') {
      const next = argv[i + 1]?.trim()
      if (next && !next.startsWith('--')) {
        return resolve(cwd, next)
      }
    } else if (arg.startsWith('--project-dir=')) {
      const value = arg.slice('--project-dir='.length).trim()
      if (value) {
        return resolve(cwd, value)
      }
    }
  }

  const fromEnv = env.BAA_PROJECT_DIR?.trim()
  if (fromEnv) {
    return resolve(cwd, fromEnv)
  }

  return null
}

/**
 * 从外部项目目录动态加载插件模块、interface.json 与图标路径。
 */
export async function loadExternalProject(
  projectDir: string,
  { release = false } = {}
): Promise<LoadedProjectRuntime> {
  const absDir = resolve(projectDir)
  if (!existsSync(absDir) || !statSync(absDir).isDirectory()) {
    throw new Error(`外部项目目录不存在或不是目录: ${absDir}`)
  }

  const manifest = readExternalManifest(absDir, release)
  if (manifest) {
    validateExternalManifest(manifest, absDir)
  }
  if (release && (!manifest?.apiVersion || !manifest.sdkVersion || !manifest.entry)) {
    throw new Error(`发布插件清单必须声明 apiVersion、sdkVersion 和 entry: ${absDir}`)
  }
  const entryCandidates = [
    ...(manifest?.entry ? [manifest.entry] : []),
    ...(release ? [] : DEFAULT_EXTERNAL_PLUGIN_ENTRIES)
  ].map((rel) => resolve(absDir, rel))

  const entryPath = findFirstExisting(entryCandidates)
  if (!entryPath) {
    throw new Error(
      `未在外部项目目录 ${absDir} 中找到插件入口文件（已查找: ${entryCandidates.join(', ')}）`
    )
  }

  const loadedModule = await importExternalModule(entryPath)
  const rawDefault = isPlainObject(loadedModule.default) ? loadedModule.default : undefined
  const candidate =
    loadedModule.projectPlugin ??
    (rawDefault && 'projectPlugin' in rawDefault ? rawDefault.projectPlugin : rawDefault) ??
    ('pipelines' in loadedModule || 'loadPipeline' in loadedModule ? loadedModule : undefined)

  const plugin = validateLoadedPlugin(candidate, entryPath, manifest?.sdkVersion)
  if (
    release &&
    (plugin.apiVersion === undefined || typeof plugin.id !== 'string' || !sanitizeSlug(plugin.id))
  ) {
    throw new Error(`发布插件必须声明 apiVersion 和可用于配置目录的项目 id: ${entryPath}`)
  }

  const interfaceRelPath =
    manifest?.interfaceRelativePath?.trim() || DEFAULT_INTERFACE_RELATIVE_PATH
  const interfaceCandidate = resolve(absDir, interfaceRelPath)
  const interfacePath = existsSync(interfaceCandidate) ? interfaceCandidate : null
  if (manifest?.interfaceRelativePath && !interfacePath) {
    throw new Error(`外部项目清单指定的界面配置不存在: ${interfaceCandidate}`)
  }

  const iconCandidates = [
    ...(manifest?.icon ? [manifest.icon] : []),
    ...DEFAULT_ICON_CANDIDATES
  ].map((rel) => resolve(absDir, rel))
  const icon = findFirstExisting(iconCandidates) ?? undefined

  return {
    source: 'external',
    plugin,
    icon,
    interfacePath,
    isolateUserConfig: true,
    projectDir: absDir,
    legacyPluginVersion: manifest?.apiVersion === undefined || plugin.apiVersion === undefined
  }
}

export function resolveProjectDefinition(project: LoadedProjectRuntime): {
  pipeline: ReturnType<typeof resolvePluginPipeline> | null
  projectInterface: ResolvedProjectInterface | null
} {
  const pipeline = project.plugin ? resolvePluginPipeline(project.plugin) : null
  const projectInterface = project.interfacePath
    ? loadProjectInterface(project.interfacePath, pipeline ?? undefined)
    : null
  return { pipeline, projectInterface }
}

/**
 * 解析构建期注入的默认内嵌业务项目（若未注入则回退为纯壳模式）。
 */
export function resolveBundledProject(
  bundled: BundledProjectSource | null | undefined,
  context: ResolveBundledPathsContext = {}
): LoadedProjectRuntime {
  if (!bundled) {
    return {
      source: 'shell',
      plugin: null,
      interfacePath: null,
      isolateUserConfig: false
    }
  }

  const relativeInterfacePath = DEFAULT_INTERFACE_RELATIVE_PATH

  const interfacePath = context.resolveInterfacePath
    ? context.resolveInterfacePath(relativeInterfacePath)
    : findFirstExisting([
        context.resourcesPath ? join(context.resourcesPath, relativeInterfacePath) : null,
        bundled.projectDir ? join(bundled.projectDir, relativeInterfacePath) : null,
        context.appPath ? join(context.appPath, 'resources', relativeInterfacePath) : null,
        context.mainDir ? join(context.mainDir, '../../resources', relativeInterfacePath) : null,
        // 未打包的构建产物（projects/<name>/out/main）回溯到项目根目录
        context.mainDir ? join(context.mainDir, '../..', relativeInterfacePath) : null
      ])

  const icon =
    findFirstExisting([
      bundled.icon,
      bundled.projectDir ? join(bundled.projectDir, 'assets/icon.png') : null,
      context.resourcesPath
        ? join(context.resourcesPath, 'app.asar.unpacked/resources/icon.png')
        : null,
      context.appPath ? join(context.appPath, 'resources/icon.png') : null,
      context.mainDir ? join(context.mainDir, '../../resources/icon.png') : null,
      context.mainDir ? join(context.mainDir, '../../assets/icon.png') : null
    ]) ?? undefined

  return {
    source: 'bundled',
    plugin: bundled.plugin,
    icon,
    interfacePath,
    isolateUserConfig: false,
    projectDir: bundled.projectDir ?? undefined
  }
}

function findBundledPluginDir(context: ResolveBundledPathsContext = {}): string | null {
  const candidates = [
    context.resourcesPath ? join(context.resourcesPath, BUNDLED_PLUGIN_DIR_NAME) : null,
    context.appPath ? join(context.appPath, BUNDLED_PLUGIN_DIR_NAME) : null,
    context.mainDir ? join(context.mainDir, '../..', BUNDLED_PLUGIN_DIR_NAME) : null
  ]
  for (const dir of candidates) {
    if (dir && existsSync(join(dir, 'project.json'))) {
      return dir
    }
  }
  return null
}

function readBundledAllowExternalPolicy(bundledPluginDir: string): boolean {
  const policyPath = join(bundledPluginDir, BUNDLED_POLICY_FILENAME)
  if (!existsSync(policyPath)) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(policyPath, 'utf-8'))
    return isPlainObject(parsed) && parsed.allowExternalProject === true
  } catch {
    return false
  }
}

/**
 * 按优先级解析运行时项目：外部项目目录 (--project-dir / BAA_PROJECT_DIR) > 内嵌项目（构建期注入或 resources/bundled-plugin）> 纯壳模式。
 * 安全边界：内嵌单业务应用默认禁用外部项目覆盖（allowExternalProject 默认仅纯壳模式为 true），
 * 防止独立打包产物被环境变量或命令行参数注入任意外部代码。
 */
export async function resolveRuntimeProject(options: {
  bundledProject?: BundledProjectSource | null
  /** 是否允许通过 --project-dir / BAA_PROJECT_DIR 加载外部项目；未指定时仅纯壳模式允许 */
  allowExternalProject?: boolean
  argv?: readonly string[]
  env?: NodeJS.ProcessEnv
  cwd?: string
  bundledContext?: ResolveBundledPathsContext
}): Promise<LoadedProjectRuntime> {
  const bundledPluginDir = !options.bundledProject
    ? findBundledPluginDir(options.bundledContext)
    : null

  const hasBundled = Boolean(options.bundledProject || bundledPluginDir)
  const allowExternal =
    options.allowExternalProject !== undefined
      ? bundledPluginDir
        ? readBundledAllowExternalPolicy(bundledPluginDir)
        : options.allowExternalProject
      : bundledPluginDir
        ? readBundledAllowExternalPolicy(bundledPluginDir)
        : !hasBundled

  const externalDir = resolveExternalProjectDir(options.argv, options.env, options.cwd)
  if (externalDir && allowExternal) {
    return await loadExternalProject(externalDir)
  }

  if (bundledPluginDir) {
    const loaded = await loadExternalProject(bundledPluginDir)
    return {
      ...loaded,
      source: 'bundled',
      isolateUserConfig: false,
      ...(externalDir ? { ignoredExternalProjectDir: externalDir } : {})
    }
  }

  const bundled = resolveBundledProject(options.bundledProject, options.bundledContext)
  if (externalDir) {
    return {
      ...bundled,
      ignoredExternalProjectDir: externalDir
    }
  }
  return bundled
}
