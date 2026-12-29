import type { Pipeline, PipelineNode } from '../types/workflow'

const VALID_NODE_KEYS = new Set<string>([
  'name',
  'recognize',
  'action',
  'next',
  'onError',
  'preDelayMs',
  'postDelayMs',
  'preWaitFreezes',
  'postWaitFreezes',
  'focus',
  'timeoutMs',
  'rateLimitMs',
  'repeat',
  'maxVisits',
  'params'
])

const VALID_FOCUS_HOOK_KEYS = new Set<string>([
  'onRecognized',
  'onActionStart',
  'onActionSucceeded',
  'onActionFailed',
  'onTimeout'
])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isValidFocusMessage(value: unknown): boolean {
  if (typeof value === 'string') return true
  if (!isPlainObject(value)) return false
  if (typeof value.message !== 'string') return false
  if (
    value.level !== undefined &&
    value.level !== 'info' &&
    value.level !== 'warn' &&
    value.level !== 'error'
  ) {
    return false
  }
  return true
}

function isValidFocusConfig(value: unknown): boolean {
  if (typeof value === 'string') return true
  if (!isPlainObject(value)) return false
  for (const [key, entry] of Object.entries(value)) {
    if (!VALID_FOCUS_HOOK_KEYS.has(key)) return false
    if (entry !== undefined && !isValidFocusMessage(entry)) return false
  }
  return true
}

function getNodeValidationError(value: unknown): string | null {
  if (!isPlainObject(value)) return '节点定义必须是对象'
  const keys = Object.keys(value)
  if (keys.length === 0) return '节点定义不能为空对象'
  for (const key of keys) {
    if (!VALID_NODE_KEYS.has(key)) {
      return `包含不支持的字段 "${key}"`
    }
  }
  if (value.name !== undefined && typeof value.name !== 'string') {
    return '字段 "name" 必须是字符串'
  }
  if (value.recognize !== undefined && typeof value.recognize !== 'function') {
    return '字段 "recognize" 必须是函数'
  }
  if (value.action !== undefined && typeof value.action !== 'function') {
    return '字段 "action" 必须是函数'
  }
  if (
    value.next !== undefined &&
    (!Array.isArray(value.next) || value.next.some((item) => typeof item !== 'string'))
  ) {
    return '字段 "next" 必须是字符串数组'
  }
  if (
    value.onError !== undefined &&
    (!Array.isArray(value.onError) || value.onError.some((item) => typeof item !== 'string'))
  ) {
    return '字段 "onError" 必须是字符串数组'
  }
  if (value.focus !== undefined && !isValidFocusConfig(value.focus)) {
    return '字段 "focus" 格式无效'
  }
  return null
}

function looksLikePipeline(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false
  const entries = Object.entries(value)
  if (entries.length === 0) return false
  return entries.some(
    ([, node]) => isPlainObject(node) && Object.keys(node).some((k) => VALID_NODE_KEYS.has(k))
  )
}

function mergeNamedPipelineEntries(
  entries: ReadonlyArray<{ source: string; pipeline: Record<string, unknown> }>
): Pipeline {
  const merged: Pipeline = {}
  const seenNodes = new Map<string, string>()

  for (const { source, pipeline } of entries) {
    for (const [nodeId, node] of Object.entries(pipeline)) {
      const validationError = getNodeValidationError(node)
      if (validationError) {
        throw new Error(`Pipeline 校验失败 (${source}.${nodeId}): ${validationError}`)
      }
      const existingSource = seenNodes.get(nodeId)
      if (existingSource) {
        throw new Error(
          `检测到重复的 Pipeline 节点 "${nodeId}"：同时出现在 ${existingSource} 和 ${source}`
        )
      }
      seenNodes.set(nodeId, source)
      merged[nodeId] = node as PipelineNode
    }
  }

  return merged
}

export function mergePipelineModules(modules: Record<string, Record<string, unknown>>): Pipeline {
  const entries: Array<{ source: string; pipeline: Record<string, unknown> }> = []

  const files = Object.entries(modules).sort(([a], [b]) => a.localeCompare(b))
  for (const [filePath, mod] of files) {
    const seenExports = new Set<unknown>()
    for (const [exportName, exported] of Object.entries(mod)) {
      if (seenExports.has(exported) || !looksLikePipeline(exported)) {
        continue
      }
      seenExports.add(exported)
      entries.push({
        source: `${filePath} -> ${exportName}`,
        pipeline: exported
      })
    }
  }

  return mergeNamedPipelineEntries(entries)
}

/**
 * 校验并合并多个显式传入的 Pipeline 片段，确保所有节点字段合法且无重名冲突。
 */
export function mergePipelines(pipelines: readonly Pipeline[], sourceLabel = 'plugin'): Pipeline {
  const entries = pipelines.map((pipeline, index) => ({
    source: `${sourceLabel}[${index}]`,
    pipeline: pipeline as Record<string, unknown>
  }))
  return mergeNamedPipelineEntries(entries)
}

export interface PipelineProvider {
  pipelines?: readonly Pipeline[]
  loadPipeline?: () => Pipeline
}

/**
 * 从项目插件解析最终合并后的全局 Pipeline 节点图。
 */
export function resolvePluginPipeline(plugin: PipelineProvider): Pipeline {
  const entries: Array<{ source: string; pipeline: Record<string, unknown> }> = []
  if (plugin.pipelines) {
    plugin.pipelines.forEach((pipeline, index) => {
      entries.push({
        source: `plugin.pipelines[${index}]`,
        pipeline: pipeline as Record<string, unknown>
      })
    })
  }
  if (plugin.loadPipeline) {
    const loaded = plugin.loadPipeline()
    if (!isPlainObject(loaded)) {
      throw new Error('插件 loadPipeline() 必须返回 Pipeline 节点映射对象')
    }
    entries.push({
      source: 'plugin.loadPipeline()',
      pipeline: loaded as Record<string, unknown>
    })
  }
  return mergeNamedPipelineEntries(entries)
}
