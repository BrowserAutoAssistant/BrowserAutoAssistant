import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ChevronDown from 'lucide-react/icons/chevron-down'
import ChevronRight from 'lucide-react/icons/chevron-right'
import ChevronUp from 'lucide-react/icons/chevron-up'
import Download from 'lucide-react/icons/download'
import Trash2 from 'lucide-react/icons/trash-2'
import type { LogEntry } from '@shared/ipc'
import { formatFrontendError, frontendLogger } from '@renderer/utils/logger'

const MAX_UI_LOGS = 250

type LogPanelMode = 'normal' | 'expanded' | 'collapsed'

interface RenderedLogEntry extends LogEntry {
  formattedTime: string
}

const LOG_SOURCE_LABEL: Record<LogEntry['source'], string> = {
  workflow: '任务',
  browser: '浏览器',
  system: '系统'
}

const LOG_PANE_HEIGHT: Record<LogPanelMode, string> = {
  normal: 'h-[210px]',
  expanded: 'h-[360px]',
  collapsed: 'h-[34px]'
}

const LOG_LINE_STYLE: Record<LogEntry['level'], string> = {
  info: 'text-ink',
  warn: 'bg-warn-bg text-warn',
  error: 'bg-err-bg text-err',
  debug: 'text-ink-muted'
}

const LOG_SOURCE_BADGE_STYLE: Record<LogEntry['source'], string> = {
  workflow: 'bg-run-bg border-run-line text-run',
  browser: 'bg-ok-bg border-ok-line text-ok',
  system: 'bg-warn-bg border-warn-line text-warn'
}

const LOG_FILTER_OPTIONS = [
  ['all', '全部'],
  ['workflow', '任务'],
  ['browser', '浏览器'],
  ['system', '系统']
] as const

const TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  hour12: false,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit'
})

function toRenderedLog(entry: LogEntry): RenderedLogEntry {
  const date = new Date(entry.timestamp)
  const formattedTime = Number.isNaN(date.getTime()) ? entry.timestamp : TIME_FORMATTER.format(date)
  return {
    ...entry,
    formattedTime
  }
}

interface LogConsolePanelProps {
  onExportError: (message: string | null) => void
}

export const LogConsolePanel = memo(function LogConsolePanel({
  onExportError
}: LogConsolePanelProps): React.JSX.Element {
  const [logs, setLogs] = useState<RenderedLogEntry[]>([])
  const [logFilter, setLogFilter] = useState<'all' | LogEntry['source']>('all')
  const [logPanelMode, setLogPanelMode] = useState<LogPanelMode>('normal')
  const [exportingLogs, setExportingLogs] = useState(false)

  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const shouldAutoScrollRef = useRef(true)
  const knownIdsRef = useRef<Set<string>>(new Set())
  const pendingQueueRef = useRef<RenderedLogEntry[]>([])
  const flushRafRef = useRef<number | null>(null)

  const flushPendingLogs = useCallback(() => {
    flushRafRef.current = null
    const batch = pendingQueueRef.current
    if (batch.length === 0) return
    pendingQueueRef.current = []

    setLogs((prev) => {
      const next =
        prev.length + batch.length > MAX_UI_LOGS
          ? [...prev, ...batch].slice(-MAX_UI_LOGS)
          : [...prev, ...batch]

      if (prev.length + batch.length > MAX_UI_LOGS) {
        const nextIds = new Set<string>()
        for (const item of next) {
          nextIds.add(item.id)
        }
        knownIdsRef.current = nextIds
      }
      return next
    })
  }, [])

  const enqueueLog = useCallback(
    (entry: LogEntry) => {
      if (knownIdsRef.current.has(entry.id)) {
        return
      }
      knownIdsRef.current.add(entry.id)
      pendingQueueRef.current.push(toRenderedLog(entry))
      if (flushRafRef.current === null) {
        flushRafRef.current = window.requestAnimationFrame(flushPendingLogs)
      }
    },
    [flushPendingLogs]
  )

  useEffect(() => {
    let cancelled = false

    void window.api
      .getLogs()
      .then((initialBackendLogs) => {
        if (cancelled || initialBackendLogs.length === 0) return
        setLogs((prev) => {
          const seen = new Set<string>()
          const merged: RenderedLogEntry[] = []
          for (const entry of initialBackendLogs) {
            if (!seen.has(entry.id)) {
              seen.add(entry.id)
              merged.push(toRenderedLog(entry))
            }
          }
          for (const entry of prev) {
            if (!seen.has(entry.id)) {
              seen.add(entry.id)
              merged.push(entry)
            }
          }
          const trimmed = merged.slice(-MAX_UI_LOGS)
          knownIdsRef.current = new Set(trimmed.map((item) => item.id))
          for (const pending of pendingQueueRef.current) {
            knownIdsRef.current.add(pending.id)
          }
          return trimmed
        })
      })
      .catch((error) => {
        if (cancelled) return
        const msg = formatFrontendError(error)
        frontendLogger.error('system', `加载历史日志失败: ${msg}`, { ui: true })
      })

    const unsubLog = window.api.onLog(enqueueLog)
    const unsubFrontendLog = frontendLogger.subscribeUi(enqueueLog)

    return () => {
      cancelled = true
      unsubLog()
      unsubFrontendLog()
      if (flushRafRef.current !== null) {
        window.cancelAnimationFrame(flushRafRef.current)
        flushRafRef.current = null
      }
    }
  }, [enqueueLog])

  const filteredLogs = useMemo(() => {
    if (logFilter === 'all') return logs
    return logs.filter((entry) => entry.source === logFilter)
  }, [logs, logFilter])

  useEffect(() => {
    if (logPanelMode === 'collapsed' || !shouldAutoScrollRef.current) {
      return
    }
    const container = scrollContainerRef.current
    if (!container) return
    container.scrollTop = container.scrollHeight
  }, [filteredLogs, logPanelMode])

  const handleScroll = useCallback(() => {
    const container = scrollContainerRef.current
    if (!container) return
    const distanceToBottom = container.scrollHeight - container.scrollTop - container.clientHeight
    shouldAutoScrollRef.current = distanceToBottom <= 24
  }, [])

  const handleExportLogs = useCallback(async () => {
    setExportingLogs(true)
    onExportError(null)
    const frontendLogsSnapshot = frontendLogger.getLogs()
    frontendLogger.debug('system', `发起日志导出（前端 ${frontendLogsSnapshot.length} 条）`)
    try {
      const result = await window.api.exportLogs({
        frontendLogs: frontendLogsSnapshot
      })
      if (result.canceled) {
        frontendLogger.debug('system', '用户取消了日志导出')
      } else {
        frontendLogger.info('system', `前端日志导出完成: ${result.filePath ?? ''}`)
      }
    } catch (error) {
      const msg = formatFrontendError(error)
      onExportError(`导出日志失败: ${msg}`)
      frontendLogger.error('system', `导出日志失败: ${msg}`, { ui: false })
    } finally {
      setExportingLogs(false)
    }
  }, [onExportError])

  const handleClearLogs = useCallback(() => {
    pendingQueueRef.current = []
    knownIdsRef.current.clear()
    shouldAutoScrollRef.current = true
    setLogs([])
  }, [])

  const toggleLogCollapsed = useCallback(() => {
    setLogPanelMode((prev) => {
      const next = prev === 'collapsed' ? 'normal' : 'collapsed'
      if (next !== 'collapsed') {
        shouldAutoScrollRef.current = true
      }
      return next
    })
  }, [])

  const toggleLogExpanded = useCallback(() => {
    setLogPanelMode((prev) => (prev === 'expanded' ? 'normal' : 'expanded'))
  }, [])

  return (
    <section
      className={`flex flex-none flex-col border-t border-line-strong bg-app ${LOG_PANE_HEIGHT[logPanelMode]}`}
      aria-label="运行日志"
    >
      <div
        className={`bg-chrome shadow-bevel-light flex h-[34px] flex-none items-center justify-between gap-2.5 pr-3 pl-2.5 ${
          logPanelMode === 'collapsed' ? '' : 'border-b border-line'
        }`}
      >
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            className="inline-flex cursor-pointer items-center gap-[5px] rounded-sm px-1.5 py-[3px] text-xs font-semibold text-gunmetal hover:bg-hover"
            onClick={toggleLogCollapsed}
            aria-expanded={logPanelMode !== 'collapsed'}
            title={logPanelMode === 'collapsed' ? '展开日志面板' : '折叠日志面板'}
          >
            {logPanelMode === 'collapsed' ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
            <span>运行日志</span>
            <span className="text-[11px] font-semibold text-ink-muted tabular-nums">
              {filteredLogs.length}
            </span>
          </button>

          <div className="inline-flex items-center gap-0.5" role="group" aria-label="日志来源筛选">
            {LOG_FILTER_OPTIONS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`h-[22px] cursor-pointer rounded-sm px-[7px] text-[11.5px] transition-[background-color,color,box-shadow] duration-120 ease-in-out ${
                  logFilter === key
                    ? 'bg-metal-silver bg-surface font-semibold text-cobalt shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_0_0_1px_var(--color-line-strong)]'
                    : 'text-ink-secondary hover:bg-hover hover:text-ink'
                }`}
                onClick={() => {
                  shouldAutoScrollRef.current = true
                  setLogFilter(key)
                  if (logPanelMode === 'collapsed') {
                    setLogPanelMode('normal')
                  }
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-none items-center gap-1">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void handleExportLogs()}
            disabled={exportingLogs}
          >
            <Download size={13} />
            {exportingLogs ? '导出中' : '导出'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={handleClearLogs}
            disabled={logs.length === 0}
          >
            <Trash2 size={13} />
            清空
          </button>
          {logPanelMode !== 'collapsed' && (
            <button
              type="button"
              className="icon-btn"
              onClick={toggleLogExpanded}
              title={logPanelMode === 'expanded' ? '恢复默认高度' : '放大日志区'}
            >
              {logPanelMode === 'expanded' ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
            </button>
          )}
        </div>
      </div>

      {logPanelMode !== 'collapsed' && (
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          className="min-h-0 flex-1 overflow-y-auto bg-inset py-1.5 font-mono text-[11.5px] leading-[1.55] select-text"
        >
          {filteredLogs.length === 0 ? (
            <div className="flex h-full items-center justify-center font-sans text-xs text-ink-muted">
              {logs.length === 0 ? '暂无日志输出' : '当前筛选下暂无日志'}
            </div>
          ) : (
            filteredLogs.map((entry) => (
              <div
                key={entry.id}
                className={`flex items-baseline gap-2 px-3.5 py-0.5 break-words hover:bg-cobalt/5 ${LOG_LINE_STYLE[entry.level]}`}
              >
                <span className="flex-none text-ink-muted tabular-nums">{entry.formattedTime}</span>
                <span
                  className={`flex-none rounded-[3px] border px-[5px] font-sans text-[10.5px] font-semibold ${LOG_SOURCE_BADGE_STYLE[entry.source]}`}
                >
                  {LOG_SOURCE_LABEL[entry.source]}
                </span>
                {entry.taskName && (
                  <span className="flex-none font-semibold text-gunmetal">{entry.taskName}</span>
                )}
                <span className="min-w-0 flex-1">{entry.message}</span>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  )
})
