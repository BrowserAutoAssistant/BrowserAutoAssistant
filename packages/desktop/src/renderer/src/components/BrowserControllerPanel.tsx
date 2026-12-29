import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import AlertCircle from 'lucide-react/icons/alert-circle'
import ChevronDown from 'lucide-react/icons/chevron-down'
import ChevronRight from 'lucide-react/icons/chevron-right'
import FolderOpen from 'lucide-react/icons/folder-open'
import Power from 'lucide-react/icons/power'
import RefreshCw from 'lucide-react/icons/refresh-cw'
import Unplug from 'lucide-react/icons/unplug'
import X from 'lucide-react/icons/x'
import type {
  BrowserCandidate,
  BrowserConnectionMode,
  BrowserStatus,
  BrowserViewport
} from '@shared/ipc'
import { formatFrontendError, frontendLogger } from '@renderer/utils/logger'

interface BrowserControllerPanelProps {
  browserStatus: BrowserStatus
  onBrowserStatusChange: (status: BrowserStatus) => void
}

const STATUS_LABEL: Record<BrowserStatus['state'], string> = {
  disconnected: '未连接',
  connecting: '正在连接',
  connected: '已连接',
  error: '连接异常'
}

const CONN_STRIP_STYLE: Record<BrowserStatus['state'], { box: string; dot: string }> = {
  disconnected: { box: 'bg-subtle border-line text-ink-secondary', dot: 'bg-ink-muted' },
  connecting: { box: 'bg-run-bg border-run-line text-run', dot: 'bg-run' },
  connected: { box: 'bg-ok-bg border-ok-line text-ok', dot: 'bg-ok' },
  error: { box: 'bg-err-bg border-err-line text-err', dot: 'bg-err' }
}

function parseCdpPortInput(portText: string): { port?: number; error?: string } {
  const trimmed = portText.trim()
  if (!trimmed) {
    return {}
  }
  const port = Number(trimmed)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { error: 'CDP 调试端口必须是 1 到 65535 之间的整数' }
  }
  return { port }
}

function parseViewportInput(
  widthText: string,
  heightText: string
): { viewport?: BrowserViewport; error?: string } {
  const wStr = widthText.trim()
  const hStr = heightText.trim()
  if (!wStr && !hStr) {
    return {}
  }
  if (!wStr || !hStr) {
    return { error: '请同时填写可见区域的宽和高，或同时留空以随窗口自由变化' }
  }
  const width = Number(wStr)
  const height = Number(hStr)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { error: '可见区域宽和高必须是大于 0 的数字' }
  }
  return {
    viewport: {
      width: Math.round(width),
      height: Math.round(height)
    }
  }
}

export const BrowserControllerPanel = memo(function BrowserControllerPanel({
  browserStatus,
  onBrowserStatusChange
}: BrowserControllerPanelProps): React.JSX.Element {
  const [candidates, setCandidates] = useState<BrowserCandidate[]>([])
  const [selectedBrowserId, setSelectedBrowserId] = useState<string>('')
  const [mode, setMode] = useState<BrowserConnectionMode>('launch')
  const [cdpPort, setCdpPort] = useState<string>('9222')
  const [cdpEndpoint, setCdpEndpoint] = useState<string>('http://127.0.0.1:9222')
  const [initialUrl, setInitialUrl] = useState<string>('https://example.com')
  const [viewportWidth, setViewportWidth] = useState<string>('1280')
  const [viewportHeight, setViewportHeight] = useState<string>('720')
  const [navUrl, setNavUrl] = useState<string>('https://example.com')
  const [browserBusy, setBrowserBusy] = useState(false)
  const [browserError, setBrowserError] = useState<string | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    void window.api.browser
      .discover()
      .then((discovered) => {
        if (cancelled) return
        setCandidates(discovered)
        if (discovered.length > 0) {
          setSelectedBrowserId((prev) => prev || discovered[0].id)
        }
        frontendLogger.debug('browser', `初始化扫描到 ${discovered.length} 个本机浏览器候选`)
      })
      .catch((error) => {
        if (cancelled) return
        const msg = formatFrontendError(error)
        setBrowserError(`扫描浏览器失败: ${msg}`)
        frontendLogger.error('browser', `初始化扫描浏览器失败: ${msg}`, { ui: true })
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (browserStatus.state === 'connected' || browserStatus.error) {
      setBrowserError(null)
    }
  }, [browserStatus.state, browserStatus.error])

  const selectedBrowser = useMemo(
    () => candidates.find((item) => item.id === selectedBrowserId) ?? null,
    [candidates, selectedBrowserId]
  )

  const handleRefreshBrowsers = useCallback(async () => {
    setBrowserError(null)
    frontendLogger.debug('browser', '手动重新扫描本机浏览器')
    try {
      const list = await window.api.browser.discover()
      let nextMerged: BrowserCandidate[] = list
      setCandidates((prev) => {
        const customItems = prev.filter((item) => item.id.startsWith('custom:'))
        const merged = [...list]
        for (const custom of customItems) {
          if (!merged.some((item) => item.executablePath === custom.executablePath)) {
            merged.push(custom)
          }
        }
        nextMerged = merged
        return merged
      })
      setSelectedBrowserId((prev) =>
        prev && nextMerged.some((item) => item.id === prev) ? prev : (nextMerged[0]?.id ?? '')
      )
      frontendLogger.info('browser', `扫描浏览器完成，检测到 ${list.length} 个本机浏览器`, {
        ui: true
      })
    } catch (error) {
      const msg = formatFrontendError(error)
      setBrowserError(`扫描浏览器失败: ${msg}`)
      frontendLogger.error('browser', `扫描浏览器失败: ${msg}`, { ui: true })
    }
  }, [])

  const handlePickExecutable = useCallback(async () => {
    setBrowserError(null)
    try {
      const picked = await window.api.browser.pickExecutable()
      if (!picked) {
        frontendLogger.debug('browser', '取消选择自定义浏览器可执行文件')
        return
      }
      frontendLogger.info('browser', `已选定自定义浏览器: ${picked.executablePath}`)
      let matchedId = picked.id
      setCandidates((prev) => {
        const existing = prev.find((item) => item.executablePath === picked.executablePath)
        if (existing) {
          matchedId = existing.id
          return prev
        }
        return [picked, ...prev]
      })
      setSelectedBrowserId(matchedId)
    } catch (error) {
      const msg = formatFrontendError(error)
      setBrowserError(`选择浏览器失败: ${msg}`)
      frontendLogger.error('browser', `选择浏览器可执行文件失败: ${msg}`, { ui: true })
    }
  }, [])

  const handleLaunch = useCallback(async () => {
    if (!selectedBrowser) {
      const msg = '请先选择或指定一个浏览器可执行文件'
      setBrowserError(msg)
      frontendLogger.warn('browser', `启动浏览器参数校验失败: ${msg}`, { ui: true })
      return
    }
    const parsedPort = parseCdpPortInput(cdpPort)
    if (parsedPort.error) {
      setBrowserError(parsedPort.error)
      frontendLogger.warn('browser', `启动浏览器端口校验失败: ${parsedPort.error}`, { ui: true })
      return
    }
    const parsedViewport = parseViewportInput(viewportWidth, viewportHeight)
    if (parsedViewport.error) {
      setBrowserError(parsedViewport.error)
      frontendLogger.warn('browser', `启动浏览器视口校验失败: ${parsedViewport.error}`, {
        ui: true
      })
      return
    }
    setBrowserBusy(true)
    setBrowserError(null)
    frontendLogger.debug(
      'browser',
      `发起启动浏览器请求: ${selectedBrowser.name} (${selectedBrowser.executablePath}), port=${parsedPort.port ?? 9222}`
    )
    try {
      const status = await window.api.browser.launch({
        executablePath: selectedBrowser.executablePath,
        browserName: selectedBrowser.name,
        cdpPort: parsedPort.port,
        initialUrl,
        viewport: parsedViewport.viewport
      })
      onBrowserStatusChange(status)
    } catch (error) {
      const msg = formatFrontendError(error)
      setBrowserError(msg)
      frontendLogger.error('browser', `启动浏览器调用失败: ${msg}`, { ui: false })
    } finally {
      setBrowserBusy(false)
    }
  }, [selectedBrowser, cdpPort, viewportWidth, viewportHeight, initialUrl, onBrowserStatusChange])

  const handleAttach = useCallback(async () => {
    const parsedViewport = parseViewportInput(viewportWidth, viewportHeight)
    if (parsedViewport.error) {
      setBrowserError(parsedViewport.error)
      frontendLogger.warn('browser', `接入 CDP 视口校验失败: ${parsedViewport.error}`, { ui: true })
      return
    }
    setBrowserBusy(true)
    setBrowserError(null)
    frontendLogger.debug('browser', `发起接入 CDP 请求: ${cdpEndpoint}`)
    try {
      const status = await window.api.browser.attach({
        cdpEndpoint,
        viewport: parsedViewport.viewport
      })
      onBrowserStatusChange(status)
    } catch (error) {
      const msg = formatFrontendError(error)
      setBrowserError(msg)
      frontendLogger.error('browser', `接入 CDP 调用失败: ${msg}`, { ui: false })
    } finally {
      setBrowserBusy(false)
    }
  }, [cdpEndpoint, viewportWidth, viewportHeight, onBrowserStatusChange])

  const handleDisconnect = useCallback(async () => {
    setBrowserBusy(true)
    setBrowserError(null)
    frontendLogger.debug('browser', '发起断开浏览器连接请求')
    try {
      const status = await window.api.browser.disconnect()
      onBrowserStatusChange(status)
    } catch (error) {
      const msg = formatFrontendError(error)
      setBrowserError(msg)
      frontendLogger.error('browser', `断开浏览器连接失败: ${msg}`, { ui: false })
    } finally {
      setBrowserBusy(false)
    }
  }, [onBrowserStatusChange])

  const handleCloseBrowser = useCallback(async () => {
    setBrowserBusy(true)
    setBrowserError(null)
    frontendLogger.debug('browser', '发起关闭驻场浏览器请求')
    try {
      const status = await window.api.browser.close()
      onBrowserStatusChange(status)
    } catch (error) {
      const msg = formatFrontendError(error)
      setBrowserError(msg)
      frontendLogger.error('browser', `关闭驻场浏览器失败: ${msg}`, { ui: false })
    } finally {
      setBrowserBusy(false)
    }
  }, [onBrowserStatusChange])

  const handleNavigate = useCallback(async () => {
    if (!navUrl.trim()) return
    const target = navUrl.trim()
    setBrowserError(null)
    frontendLogger.debug('browser', `发起页面导航请求: ${target}`)
    try {
      const status = await window.api.browser.navigate(target)
      onBrowserStatusChange(status)
    } catch (error) {
      const msg = formatFrontendError(error)
      setBrowserError(msg)
      frontendLogger.error('browser', `页面导航失败 (${target}): ${msg}`, { ui: false })
    }
  }, [navUrl, onBrowserStatusChange])

  const handleFocusPage = useCallback(
    async (index: number) => {
      setBrowserError(null)
      frontendLogger.debug('browser', `发起切换标签页请求: #${index + 1}`)
      try {
        const status = await window.api.browser.focusPage(index)
        onBrowserStatusChange(status)
      } catch (error) {
        const msg = formatFrontendError(error)
        setBrowserError(msg)
        frontendLogger.error('browser', `切换标签页 #${index + 1} 失败: ${msg}`, { ui: false })
      }
    },
    [onBrowserStatusChange]
  )

  const isConnected = browserStatus.state === 'connected'
  const configLocked = browserBusy || isConnected
  const canCloseBrowser = browserStatus.mode === 'launch'
  const hasViewport = viewportWidth.trim() !== '' || viewportHeight.trim() !== ''
  const viewportSummary =
    viewportWidth.trim() && viewportHeight.trim()
      ? `${viewportWidth.trim()}×${viewportHeight.trim()}`
      : '自适应'
  const portSummary = cdpPort.trim() || '9222'
  const advancedSummary =
    mode === 'launch' ? `:${portSummary} · ${viewportSummary}` : viewportSummary
  const activeError = browserError ?? browserStatus.error
  const connStrip = CONN_STRIP_STYLE[browserStatus.state]

  return (
    <aside
      className="bg-sidebar-chassis flex min-h-0 flex-col overflow-y-auto border-r border-line-strong"
      aria-label="浏览器连接与标签页"
    >
      {/* 区块一：浏览器连接配置 */}
      <section className="flex flex-col gap-3 px-4 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[12.5px] font-semibold tracking-[0.02em] text-gunmetal">浏览器</h2>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void handleRefreshBrowsers()}
            disabled={configLocked}
            title="重新扫描本机浏览器"
          >
            <RefreshCw size={12} />
            扫描
          </button>
        </div>

        {/* 模式切换 */}
        <div
          className="shadow-recess grid grid-cols-2 rounded-md border border-line bg-[#dce2eb] p-0.5"
          role="tablist"
          aria-label="连接模式"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'launch'}
            disabled={configLocked}
            className={`h-[26px] cursor-pointer rounded-sm text-xs transition-[background-color,color,box-shadow] duration-120 ease-in-out disabled:cursor-not-allowed disabled:opacity-60 ${
              mode === 'launch'
                ? 'bg-metal-silver shadow-keycap-bevel bg-surface font-semibold text-ink'
                : 'font-medium text-ink-secondary hover:text-ink'
            }`}
            onClick={() => setMode('launch')}
          >
            启动浏览器
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'attach'}
            disabled={configLocked}
            className={`h-[26px] cursor-pointer rounded-sm text-xs transition-[background-color,color,box-shadow] duration-120 ease-in-out disabled:cursor-not-allowed disabled:opacity-60 ${
              mode === 'attach'
                ? 'bg-metal-silver shadow-keycap-bevel bg-surface font-semibold text-ink'
                : 'font-medium text-ink-secondary hover:text-ink'
            }`}
            onClick={() => setMode('attach')}
          >
            接入 CDP
          </button>
        </div>

        {/* 连接表单（扁平无嵌套框） */}
        <div className="flex flex-col gap-2.5">
          {mode === 'launch' ? (
            <label className="flex min-w-0 flex-col gap-[5px]">
              <span className="text-[11.5px] font-semibold text-ink-secondary">可执行程序</span>
              <div className="flex min-w-0 items-center gap-1.5">
                <select
                  className="min-w-0 flex-1"
                  value={selectedBrowserId}
                  onChange={(e) => setSelectedBrowserId(e.target.value)}
                  disabled={configLocked}
                >
                  {candidates.length === 0 && <option value="">未检测到浏览器，请手动选择</option>}
                  {candidates.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void handlePickExecutable()}
                  disabled={configLocked}
                  title="选择浏览器可执行文件"
                >
                  <FolderOpen size={13} />
                  浏览
                </button>
              </div>
              {selectedBrowser && (
                <span
                  className="truncate font-mono text-[11px] text-ink-muted"
                  title={selectedBrowser.executablePath}
                >
                  {selectedBrowser.executablePath}
                </span>
              )}
            </label>
          ) : (
            <label className="flex min-w-0 flex-col gap-[5px]">
              <span className="text-[11.5px] font-semibold text-ink-secondary">调试地址</span>
              <input
                type="text"
                value={cdpEndpoint}
                onChange={(e) => setCdpEndpoint(e.target.value)}
                placeholder="http://127.0.0.1:9222"
                disabled={configLocked}
              />
              <span className="text-[11.5px] leading-[1.4] text-ink-muted">
                需使用{' '}
                <code className="rounded-[3px] border border-line bg-subtle px-1 font-mono text-[11px] text-ink-secondary">
                  --remote-debugging-port
                </code>{' '}
                启动目标浏览器
              </span>
            </label>
          )}

          {/* 高级选项（轻量无框折叠） */}
          <div className="flex flex-col gap-2">
            <button
              type="button"
              className="flex w-full cursor-pointer items-center justify-between gap-2 py-1 text-xs font-medium text-ink-secondary hover:text-ink"
              aria-expanded={advancedOpen}
              onClick={() => setAdvancedOpen((prev) => !prev)}
            >
              <span className="inline-flex items-center gap-1">
                {advancedOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                <span>高级设置</span>
              </span>
              <span className="truncate font-mono text-[11px] text-ink-muted tabular-nums">
                {advancedSummary}
              </span>
            </button>

            {advancedOpen && (
              <div className="ml-[5px] flex flex-col gap-2.5 border-l border-line-strong pl-[11px]">
                {mode === 'launch' && (
                  <div className="grid grid-cols-[78px_minmax(0,1fr)] gap-2">
                    <label className="flex min-w-0 flex-col gap-[5px]">
                      <span className="text-[11.5px] font-semibold text-ink-secondary">端口</span>
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        className="tabular-nums"
                        value={cdpPort}
                        placeholder="9222"
                        onChange={(e) => setCdpPort(e.target.value)}
                        disabled={configLocked}
                      />
                    </label>
                    <label className="flex min-w-0 flex-col gap-[5px]">
                      <span className="text-[11.5px] font-semibold text-ink-secondary">
                        初始网址
                      </span>
                      <input
                        type="text"
                        value={initialUrl}
                        onChange={(e) => setInitialUrl(e.target.value)}
                        placeholder="https://example.com"
                        disabled={configLocked}
                      />
                    </label>
                  </div>
                )}

                <div className="flex min-w-0 flex-col gap-[5px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-semibold text-ink-secondary">固定视口</span>
                    {hasViewport && (
                      <button
                        type="button"
                        className="inline-flex cursor-pointer items-center gap-0.5 rounded-[3px] px-[3px] py-px text-[11.5px] text-ink-muted hover:not-disabled:bg-err-bg hover:not-disabled:text-err disabled:cursor-not-allowed disabled:opacity-40"
                        onClick={() => {
                          setViewportWidth('')
                          setViewportHeight('')
                        }}
                        disabled={configLocked}
                      >
                        <X size={11} />
                        清空
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5">
                    <div className="relative flex items-center">
                      <input
                        type="number"
                        min={1}
                        className="w-full pr-6 tabular-nums"
                        value={viewportWidth}
                        onChange={(e) => setViewportWidth(e.target.value)}
                        placeholder="宽"
                        aria-label="内容可见宽度 (px)"
                        disabled={configLocked}
                      />
                      <span className="pointer-events-none absolute right-2 text-[11px] text-ink-muted">
                        px
                      </span>
                    </div>
                    <span className="text-xs text-ink-muted">×</span>
                    <div className="relative flex items-center">
                      <input
                        type="number"
                        min={1}
                        className="w-full pr-6 tabular-nums"
                        value={viewportHeight}
                        onChange={(e) => setViewportHeight(e.target.value)}
                        placeholder="高"
                        aria-label="内容可见高度 (px)"
                        disabled={configLocked}
                      />
                      <span className="pointer-events-none absolute right-2 text-[11px] text-ink-muted">
                        px
                      </span>
                    </div>
                  </div>
                  <span className="text-[11.5px] leading-[1.4] text-ink-muted">
                    留空则随浏览器窗口自由缩放
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 连接详情单行提示（仅在非未连接态展示） */}
        {browserStatus.state !== 'disconnected' && (
          <div
            className={`flex min-w-0 items-center gap-1.5 rounded-md border px-[9px] py-1.5 text-[11.5px] ${connStrip.box}`}
          >
            <span className={`size-1.5 flex-none rounded-full ${connStrip.dot}`} />
            <span className="flex-none font-semibold">{STATUS_LABEL[browserStatus.state]}</span>
            {isConnected && browserStatus.cdpEndpoint && (
              <span
                className="min-w-0 truncate font-mono text-[11px] opacity-90 tabular-nums"
                title={browserStatus.cdpEndpoint}
              >
                {browserStatus.cdpEndpoint}
              </span>
            )}
          </div>
        )}

        {/* 主操作栏（单一操作入口，无重复按钮） */}
        <div className="flex items-center gap-1.5">
          {!isConnected ? (
            mode === 'launch' ? (
              <button
                type="button"
                className="btn btn-primary flex-1"
                onClick={() => void handleLaunch()}
                disabled={browserBusy || !selectedBrowser}
              >
                {browserBusy ? '启动中...' : '启动并连接'}
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary flex-1"
                onClick={() => void handleAttach()}
                disabled={browserBusy || !cdpEndpoint.trim()}
              >
                {browserBusy ? '接入中...' : '接入 CDP'}
              </button>
            )
          ) : (
            <>
              <button
                type="button"
                className="btn btn-secondary flex-1"
                onClick={() => void handleDisconnect()}
                disabled={browserBusy}
                title="断开调试连接，保留浏览器窗口"
              >
                <Unplug size={13} />
                断开连接
              </button>
              {canCloseBrowser && (
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => void handleCloseBrowser()}
                  disabled={browserBusy}
                  title="退出当前浏览器实例"
                >
                  <Power size={13} />
                  关闭
                </button>
              )}
            </>
          )}
        </div>

        {activeError && (
          <div
            className="flex items-start gap-[7px] rounded-md border border-err-line bg-err-bg px-2.5 py-2 text-xs leading-[1.4] text-err select-text"
            role="alert"
          >
            <AlertCircle size={14} className="mt-0.5 flex-none" />
            <span>{activeError}</span>
          </div>
        )}
      </section>

      {/* 区块二：活动标签页 */}
      <section className="flex min-h-[180px] flex-1 flex-col gap-3 border-t border-line px-4 py-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.55)]">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[12.5px] font-semibold tracking-[0.02em] text-gunmetal">标签页</h2>
          <span className="text-[11.5px] font-semibold text-ink-muted tabular-nums">
            {browserStatus.pages.length}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            type="text"
            className="min-w-0 flex-1"
            value={navUrl}
            onChange={(e) => setNavUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && isConnected && navUrl.trim()) {
                void handleNavigate()
              }
            }}
            placeholder="输入网址后回车跳转"
            disabled={!isConnected}
          />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void handleNavigate()}
            disabled={!isConnected || !navUrl.trim()}
          >
            跳转
          </button>
        </div>

        <div className="flex flex-col gap-[3px]">
          {browserStatus.pages.length === 0 ? (
            <div className="px-1 py-4 text-center text-xs text-ink-muted">
              {isConnected ? '当前没有打开的标签页' : '连接浏览器后在此切换标签页'}
            </div>
          ) : (
            browserStatus.pages.map((page) => (
              <button
                key={page.index}
                type="button"
                className={`relative flex w-full cursor-pointer items-start gap-2 rounded-md px-[9px] py-[7px] text-left transition-[background-color,box-shadow] duration-120 ease-in-out ${
                  page.isActive
                    ? "bg-metal-silver bg-surface shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_0_0_1px_var(--color-line-strong),0_1px_3px_rgba(24,38,62,0.08)] before:absolute before:top-[7px] before:bottom-[7px] before:left-0 before:w-[2.5px] before:rounded-r-[2px] before:bg-cobalt before:content-['']"
                    : 'hover:bg-white/[0.58]'
                }`}
                onClick={() => void handleFocusPage(page.index)}
                title={page.url}
              >
                <span
                  className={`flex-none font-mono text-[11px] leading-[1.5] tabular-nums ${
                    page.isActive ? 'font-semibold text-cobalt' : 'text-ink-muted'
                  }`}
                >
                  {String(page.index + 1).padStart(2, '0')}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-px">
                  <span
                    className={`truncate text-xs text-ink ${
                      page.isActive ? 'font-semibold' : 'font-medium'
                    }`}
                  >
                    {page.title || '(无标题)'}
                  </span>
                  <span className="truncate font-mono text-[11px] text-ink-muted">{page.url}</span>
                </span>
              </button>
            ))
          )}
        </div>
      </section>
    </aside>
  )
})
