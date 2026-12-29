import type { LogEntry, LogLevel } from '@shared/ipc'

const MAX_FRONTEND_LOGS = 2000

export interface FrontendLogOptions {
  taskName?: string
  nodeId?: string
  /** 是否同步显示在界面底部日志面板；默认 warn/error 为 true，info/debug 为 false */
  ui?: boolean
}

export type UiLogListener = (entry: LogEntry) => void

let fallbackSeq = 0
function createLogId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  fallbackSeq += 1
  return `fe-${Date.now()}-${fallbackSeq}`
}

export function formatFrontendError(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  return String(error)
}

function mirrorToConsole(entry: LogEntry, appName: string): void {
  const prefix = `[${appName}][${entry.source}]${entry.taskName ? `[${entry.taskName}]` : ''}`
  const text = `${prefix} ${entry.message}`
  switch (entry.level) {
    case 'error':
      console.error(text)
      break
    case 'warn':
      console.warn(text)
      break
    case 'debug':
      console.debug(text)
      break
    default:
      console.info(text)
      break
  }
}

export class FrontendLogger {
  private readonly entries: LogEntry[] = []
  private readonly uiListeners = new Set<UiLogListener>()
  private appName = 'App'

  setAppName(name: string): void {
    const trimmed = name.trim()
    if (trimmed) {
      this.appName = trimmed
    }
  }

  getAppName(): string {
    return this.appName
  }

  log(
    source: LogEntry['source'],
    level: LogLevel,
    message: string,
    options?: FrontendLogOptions
  ): LogEntry {
    const entry: LogEntry = {
      id: createLogId(),
      timestamp: new Date().toISOString(),
      level,
      source,
      ...(options?.taskName ? { taskName: options.taskName } : {}),
      ...(options?.nodeId ? { nodeId: options.nodeId } : {}),
      message
    }

    this.entries.push(entry)
    if (this.entries.length > MAX_FRONTEND_LOGS) {
      this.entries.splice(0, this.entries.length - MAX_FRONTEND_LOGS)
    }

    mirrorToConsole(entry, this.appName)

    const shouldShowInUi = options?.ui ?? (level === 'warn' || level === 'error')
    if (shouldShowInUi) {
      for (const listener of this.uiListeners) {
        try {
          listener(entry)
        } catch {
          // Ignore UI listener errors
        }
      }
    }

    return entry
  }

  debug(source: LogEntry['source'], message: string, options?: FrontendLogOptions): LogEntry {
    return this.log(source, 'debug', message, options)
  }

  info(source: LogEntry['source'], message: string, options?: FrontendLogOptions): LogEntry {
    return this.log(source, 'info', message, options)
  }

  warn(source: LogEntry['source'], message: string, options?: FrontendLogOptions): LogEntry {
    return this.log(source, 'warn', message, options)
  }

  error(source: LogEntry['source'], message: string, options?: FrontendLogOptions): LogEntry {
    return this.log(source, 'error', message, options)
  }

  getLogs(): LogEntry[] {
    return [...this.entries]
  }

  subscribeUi(listener: UiLogListener): () => void {
    this.uiListeners.add(listener)
    return () => {
      this.uiListeners.delete(listener)
    }
  }

  clear(): void {
    this.entries.length = 0
  }
}

export const frontendLogger = new FrontendLogger()

let globalHandlersInstalled = false

export function installGlobalErrorHandlers(): void {
  if (globalHandlersInstalled || typeof window === 'undefined') return
  globalHandlersInstalled = true

  window.addEventListener('error', (event) => {
    const location = event.filename ? ` (${event.filename}:${event.lineno}:${event.colno})` : ''
    const detail =
      event.error instanceof Error
        ? event.error.stack || event.error.message
        : event.message || '未知渲染错误'
    frontendLogger.error('system', `前端未捕获异常${location}: ${detail}`, { ui: true })
  })

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason
    const detail = reason instanceof Error ? reason.stack || reason.message : String(reason)
    frontendLogger.error('system', `前端未处理的 Promise 拒绝: ${detail}`, { ui: true })
  })
}
