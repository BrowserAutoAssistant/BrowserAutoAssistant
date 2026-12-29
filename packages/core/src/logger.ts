import { randomUUID } from 'crypto'
import type { LogEntry, LogLevel } from './types'

const MAX_BACKEND_LOGS = 2000

export type LogListener = (entry: LogEntry) => void

export function formatLogLine(entry: LogEntry): string {
  const task = entry.taskName ? ` [${entry.taskName}]` : ''
  const node = entry.nodeId ? ` (${entry.nodeId})` : ''
  return `[${entry.timestamp}] [${entry.level.toUpperCase()}] [${entry.source}]${task}${node} ${entry.message}`
}

export function formatLogLines(entries: readonly LogEntry[]): string {
  return entries.map(formatLogLine).join('\n')
}

export function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  return String(error)
}

function mirrorToConsole(entry: LogEntry): void {
  if (process.env.VITEST) return
  const line = formatLogLine(entry)
  switch (entry.level) {
    case 'error':
      console.error(line)
      break
    case 'warn':
      console.warn(line)
      break
    case 'debug':
      console.debug(line)
      break
    default:
      console.info(line)
      break
  }
}

export class BackendLogger {
  private readonly entries: LogEntry[] = []
  private readonly listeners = new Set<LogListener>()

  record(entry: LogEntry): void {
    this.entries.push(entry)
    if (this.entries.length > MAX_BACKEND_LOGS) {
      this.entries.splice(0, this.entries.length - MAX_BACKEND_LOGS)
    }
    mirrorToConsole(entry)
    for (const listener of this.listeners) {
      try {
        listener(entry)
      } catch {
        // Ignore subscriber errors to avoid cascading failures
      }
    }
  }

  log(
    source: LogEntry['source'],
    level: LogLevel,
    message: string,
    meta?: { taskName?: string; nodeId?: string }
  ): LogEntry {
    const entry: LogEntry = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      level,
      source,
      ...(meta?.taskName ? { taskName: meta.taskName } : {}),
      ...(meta?.nodeId ? { nodeId: meta.nodeId } : {}),
      message
    }
    this.record(entry)
    return entry
  }

  debug(
    source: LogEntry['source'],
    message: string,
    meta?: { taskName?: string; nodeId?: string }
  ): LogEntry {
    return this.log(source, 'debug', message, meta)
  }

  info(
    source: LogEntry['source'],
    message: string,
    meta?: { taskName?: string; nodeId?: string }
  ): LogEntry {
    return this.log(source, 'info', message, meta)
  }

  warn(
    source: LogEntry['source'],
    message: string,
    meta?: { taskName?: string; nodeId?: string }
  ): LogEntry {
    return this.log(source, 'warn', message, meta)
  }

  error(
    source: LogEntry['source'],
    message: string,
    meta?: { taskName?: string; nodeId?: string }
  ): LogEntry {
    return this.log(source, 'error', message, meta)
  }

  getLogs(): LogEntry[] {
    return [...this.entries]
  }

  getUiLogs(): LogEntry[] {
    return this.entries.filter((entry) => entry.level !== 'debug')
  }

  subscribe(listener: LogListener): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  clear(): void {
    this.entries.length = 0
  }
}

export const backendLogger = new BackendLogger()
