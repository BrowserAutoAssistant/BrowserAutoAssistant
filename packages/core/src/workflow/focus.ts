import type {
  FocusConfig,
  FocusHookMap,
  FocusMessage,
  LogLevel,
  RecognitionResult,
  WorkflowDataStore
} from '@browser-auto-assistant/sdk'

export type FocusHookName = keyof FocusHookMap

export interface ResolvedFocusEntry {
  message: string
  level: Extract<LogLevel, 'info' | 'warn' | 'error'>
}

export interface FocusTemplateVars {
  name: string
  nodeId: string
  taskName: string
  state: WorkflowDataStore
  params: Record<string, unknown>
  match?: RecognitionResult
  error?: string
}

function defaultLevelForHook(hook: FocusHookName): Extract<LogLevel, 'info' | 'warn' | 'error'> {
  if (hook === 'onActionFailed') return 'error'
  if (hook === 'onTimeout') return 'warn'
  return 'info'
}

function normalizeFocusMessage(
  raw: FocusMessage | undefined,
  hook: FocusHookName
): ResolvedFocusEntry | null {
  if (!raw) return null
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    return trimmed ? { message: trimmed, level: defaultLevelForHook(hook) } : null
  }
  const trimmed = raw.message.trim()
  if (!trimmed) return null
  return {
    message: trimmed,
    level: raw.level ?? defaultLevelForHook(hook)
  }
}

/**
 * 解析节点在指定生命周期钩子下是否应输出 focus 消息：
 * - 字符串简写：有 action 时在 onActionSucceeded 触发；无 action 时在 onRecognized 触发
 * - 对象配置：按对应钩子名匹配
 */
export function resolveFocusEntry(
  focus: FocusConfig | undefined,
  hook: FocusHookName,
  hasAction: boolean
): ResolvedFocusEntry | null {
  if (!focus) return null
  if (typeof focus === 'string') {
    const targetHook: FocusHookName = hasAction ? 'onActionSucceeded' : 'onRecognized'
    if (hook !== targetHook) return null
    return normalizeFocusMessage(focus, hook)
  }
  return normalizeFocusMessage(focus[hook], hook)
}

function stringifyTemplateValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function lookupPath(root: Record<string, unknown>, path: string): unknown {
  const parts = path.split('.')
  let current: unknown = root
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined
    }
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

/**
 * 渲染 focus 模板字符串，支持：
 * {name} / {nodeId} / {taskName} / {data} / {reason} / {error} / {state.xxx} / {params.xxx}
 */
export function formatFocusMessage(template: string, vars: FocusTemplateVars): string {
  return template.replace(/\{([a-zA-Z0-9_.]+)\}/g, (full, key: string) => {
    switch (key) {
      case 'name':
        return vars.name
      case 'nodeId':
        return vars.nodeId
      case 'taskName':
        return vars.taskName
      case 'data':
        return stringifyTemplateValue(vars.match?.data)
      case 'reason':
        return vars.match?.reason ?? ''
      case 'error':
        return vars.error ?? ''
      default:
        break
    }
    if (key.startsWith('state.')) {
      const val = lookupPath(vars.state, key.slice('state.'.length))
      return stringifyTemplateValue(val)
    }
    if (key.startsWith('params.')) {
      const val = lookupPath(vars.params, key.slice('params.'.length))
      return stringifyTemplateValue(val)
    }
    return full
  })
}
