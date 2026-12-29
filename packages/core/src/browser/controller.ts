import { spawn, type ChildProcess } from 'child_process'
import { randomUUID } from 'crypto'
import { EventEmitter } from 'events'
import { mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import type { Browser, BrowserContext, Cookie, Page } from 'playwright-core'
import type {
  AttachBrowserOptions,
  BrowserConnectionMode,
  BrowserPageInfo,
  BrowserStatus,
  BrowserViewport,
  LaunchBrowserOptions,
  LogEntry,
  LogLevel
} from '../types'

const DEFAULT_CDP_PORT = 9222
const CDP_READY_TIMEOUT_MS = 15000
const STATUS_EMIT_THROTTLE_MS = 60

let playwrightPromise: Promise<typeof import('playwright-core')> | null = null

function loadPlaywright(): Promise<typeof import('playwright-core')> {
  if (!playwrightPromise) {
    playwrightPromise = import('playwright-core').catch((error) => {
      playwrightPromise = null
      throw error
    })
  }
  return playwrightPromise
}

export function normalizeViewport(viewport?: BrowserViewport | null): BrowserViewport | null {
  if (!viewport) return null
  const width = Number(viewport.width)
  const height = Number(viewport.height)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('可见区域尺寸无效，宽和高必须为大于 0 的数字')
  }
  return {
    width: Math.round(width),
    height: Math.round(height)
  }
}

export function normalizeCdpPort(port?: number): number {
  if (port === undefined) return DEFAULT_CDP_PORT
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('CDP 调试端口无效，必须为 1 到 65535 之间的整数')
  }
  return port
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function waitForCdpEndpoint(
  endpoint: string,
  timeoutMs: number,
  options?: { signal?: AbortSignal; getEarlyError?: () => Error | null }
): Promise<void> {
  const versionUrl = `${endpoint.replace(/\/+$/, '')}/json/version`
  const deadline = Date.now() + timeoutMs
  let lastError: unknown = null

  while (Date.now() < deadline) {
    const earlyError = options?.getEarlyError?.()
    if (earlyError) {
      throw earlyError
    }
    if (options?.signal?.aborted) {
      throw new Error('浏览器启动已中止')
    }
    const reqTimeoutMs = Math.max(1, Math.min(2000, deadline - Date.now()))
    const reqController = new AbortController()
    const onParentAbort = (): void => reqController.abort()
    options?.signal?.addEventListener('abort', onParentAbort, { once: true })
    const reqTimer = setTimeout(() => reqController.abort(), reqTimeoutMs)
    try {
      const response = await fetch(versionUrl, { signal: reqController.signal })
      if (response.ok) {
        return
      }
      lastError = new Error(`HTTP ${response.status}`)
    } catch (error) {
      lastError = error
    } finally {
      clearTimeout(reqTimer)
      options?.signal?.removeEventListener('abort', onParentAbort)
    }
    const earlyErrorAfterFetch = options?.getEarlyError?.()
    if (earlyErrorAfterFetch) {
      throw earlyErrorAfterFetch
    }
    if (options?.signal?.aborted) {
      throw new Error('浏览器启动已中止')
    }
    await sleep(250, options?.signal)
  }

  const finalEarlyError = options?.getEarlyError?.()
  if (finalEarlyError) {
    throw finalEarlyError
  }

  throw new Error(
    `等待浏览器 CDP 端口就绪超时 (${versionUrl}): ${lastError instanceof Error ? lastError.message : String(lastError)}`
  )
}

export interface BrowserControllerOptions {
  /** 未显式指定 options.userDataDir 时的默认配置目录或惰性提供函数 */
  defaultUserDataDir?: string | (() => string)
}

export class BrowserController extends EventEmitter {
  private readonly defaultUserDataDir?: string | (() => string)
  private browser: Browser | null = null
  private context: BrowserContext | null = null
  private childProcess: ChildProcess | null = null
  private pages: Page[] = []
  private activePage: Page | null = null
  private activePageIndex = 0
  private lockedViewport: BrowserViewport | null = null
  private listenerCleanups: Array<() => void> = []
  private statusEmitSeq = 0
  private statusEmitTimer: ReturnType<typeof setTimeout> | null = null
  private pendingStatusEmit = false
  private opSeq = 0
  private pendingStartupAbort: AbortController | null = null

  private state: BrowserStatus['state'] = 'disconnected'
  private mode: BrowserConnectionMode | null = null
  private browserName: string | null = null
  private executablePath: string | null = null
  private cdpEndpoint: string | null = null
  private lastError: string | null = null

  constructor(options: BrowserControllerOptions = {}) {
    super()
    this.defaultUserDataDir = options.defaultUserDataDir
  }

  private resolveDefaultUserDataDir(): string {
    if (typeof this.defaultUserDataDir === 'function') {
      return this.defaultUserDataDir()
    }
    return this.defaultUserDataDir?.trim() || join(tmpdir(), 'baa-browser-profile')
  }

  getStatus(): BrowserStatus {
    return {
      state: this.state,
      mode: this.mode,
      browserName: this.browserName,
      executablePath: this.executablePath,
      cdpEndpoint: this.cdpEndpoint,
      pages: this.pages.map((page, index) => ({
        index,
        title: page.isClosed() ? '(已关闭)' : '',
        url: page.isClosed() ? '' : page.url(),
        isActive: index === this.activePageIndex
      })),
      activePageIndex: this.activePageIndex,
      error: this.lastError
    }
  }

  async getDetailedStatus(): Promise<BrowserStatus> {
    const browserBefore = this.browser
    const pages = await this.listPages()
    const effectivePages = this.browser === browserBefore ? pages : []
    return {
      state: this.state,
      mode: this.mode,
      browserName: this.browserName,
      executablePath: this.executablePath,
      cdpEndpoint: this.cdpEndpoint,
      pages: effectivePages,
      activePageIndex: this.activePageIndex,
      error: this.lastError
    }
  }

  async launch(options: LaunchBrowserOptions): Promise<BrowserStatus> {
    const viewport = normalizeViewport(options.viewport)
    const port = normalizeCdpPort(options.cdpPort)
    const opSeq = ++this.opSeq
    this.abortPendingStartup()
    await this.cleanupConnection(false)
    if (opSeq !== this.opSeq) {
      throw new Error('浏览器启动操作已被取消')
    }
    this.lockedViewport = viewport

    const endpoint = `http://127.0.0.1:${port}`
    const userDataDir = options.userDataDir?.trim() || this.resolveDefaultUserDataDir()
    mkdirSync(userDataDir, { recursive: true })

    this.state = 'connecting'
    this.mode = 'launch'
    this.browserName = options.browserName ?? '外部浏览器'
    this.executablePath = options.executablePath
    this.cdpEndpoint = endpoint
    this.lastError = null
    await this.emitStatus()
    if (opSeq !== this.opSeq) {
      throw new Error('浏览器启动操作已被取消')
    }

    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check'
    ]
    if (options.headless) {
      args.push('--headless=new')
    }
    if (options.initialUrl?.trim()) {
      args.push(options.initialUrl.trim())
    }

    const startupAbort = new AbortController()
    this.pendingStartupAbort = startupAbort
    let startupFailure: Error | null = null
    let cleanExitTimer: ReturnType<typeof setTimeout> | null = null
    let spawnedChild: ChildProcess | null = null
    const startedAt = Date.now()

    this.emitLog(
      'debug',
      `准备启动浏览器进程: path=${options.executablePath}, port=${port}, profile=${userDataDir}, headless=${Boolean(options.headless)}`
    )

    try {
      const child = spawn(options.executablePath, args, {
        detached: false,
        stdio: 'ignore'
      })
      spawnedChild = child
      this.childProcess = child
      this.emitLog(
        'debug',
        `浏览器进程已拉起 (pid=${child.pid ?? 'unknown'})，等待 CDP 就绪: ${endpoint}`
      )

      child.once('error', (err) => {
        const message = `启动浏览器进程失败: ${err.message}`
        startupFailure = new Error(message)
        startupAbort.abort()
        this.emitLog('error', message)
        if (this.childProcess === child) {
          this.childProcess = null
          this.lastError = message
          this.state = 'error'
          void this.emitStatus()
        }
      })

      child.once('exit', (code, exitSignal) => {
        const failed = code !== 0 || exitSignal !== null
        const exitDetail =
          exitSignal !== null ? `signal=${exitSignal}` : `code=${code ?? 'unknown'}`

        if (this.state === 'connecting' && !startupFailure && opSeq === this.opSeq) {
          if (failed) {
            startupFailure = new Error(`浏览器进程在就绪前已退出 (${exitDetail})`)
            startupAbort.abort()
            this.emitLog('error', startupFailure.message)
          } else {
            this.emitLog(
              'debug',
              `浏览器启动进程以 ${exitDetail} 退出，可能正在复用已有实例，等待 CDP 端口响应...`
            )
            // Chromium 复用已有 userDataDir 实例时会把请求转交后以 code=0 退出，
            // 此时给予短暂宽限期等待已有实例的 CDP 端口响应，而非立即误判失败。
            cleanExitTimer = setTimeout(() => {
              if (this.state === 'connecting' && !startupFailure && opSeq === this.opSeq) {
                startupFailure = new Error(`浏览器进程在就绪前已退出 (${exitDetail})`)
                startupAbort.abort()
                this.emitLog('error', startupFailure.message)
              }
            }, 1500)
          }
        }

        if (this.childProcess === child) {
          this.childProcess = null
          if (failed && (this.state === 'connected' || this.state === 'disconnected')) {
            this.lastError = `浏览器进程已异常退出 (${exitDetail})`
            this.state = 'error'
            this.emitLog('error', this.lastError)
            void this.cleanupConnection(false, true).then(() => this.emitStatus())
          } else if (!failed && this.state === 'connected') {
            this.emitLog('debug', `驻场浏览器主进程已正常退出 (${exitDetail})`)
          }
        }
      })

      await waitForCdpEndpoint(endpoint, CDP_READY_TIMEOUT_MS, {
        signal: startupAbort.signal,
        getEarlyError: () => startupFailure
      })
      if (cleanExitTimer) {
        clearTimeout(cleanExitTimer)
        cleanExitTimer = null
      }
      if (opSeq !== this.opSeq) {
        throw new Error('浏览器启动操作已被取消')
      }
      this.emitLog('debug', `浏览器 CDP 端口已就绪 (${endpoint}, 耗时 ${Date.now() - startedAt}ms)`)
      return await this.connectCdp(endpoint, opSeq)
    } catch (error) {
      if (cleanExitTimer) {
        clearTimeout(cleanExitTimer)
      }
      if (opSeq !== this.opSeq) {
        if (spawnedChild && this.childProcess !== spawnedChild) {
          try {
            spawnedChild.kill()
          } catch {
            // Ignore cleanup kill errors for superseded launch
          }
        }
        throw error
      }
      this.lastError = error instanceof Error ? error.message : String(error)
      this.state = 'error'
      await this.cleanupConnection(true, true)
      await this.emitStatus()
      throw error
    } finally {
      if (this.pendingStartupAbort === startupAbort) {
        this.pendingStartupAbort = null
      }
    }
  }

  async attach(options: AttachBrowserOptions): Promise<BrowserStatus> {
    const viewport = normalizeViewport(options.viewport)
    const opSeq = ++this.opSeq
    this.abortPendingStartup()
    await this.cleanupConnection(false)
    if (opSeq !== this.opSeq) {
      throw new Error('浏览器接入操作已被取消')
    }
    this.lockedViewport = viewport

    const endpoint = options.cdpEndpoint.trim()
    this.state = 'connecting'
    this.mode = 'attach'
    this.browserName = 'CDP 外部浏览器'
    this.executablePath = null
    this.cdpEndpoint = endpoint
    this.lastError = null
    await this.emitStatus()
    if (opSeq !== this.opSeq) {
      throw new Error('浏览器接入操作已被取消')
    }

    const startupAbort = new AbortController()
    this.pendingStartupAbort = startupAbort
    const startedAt = Date.now()
    this.emitLog('debug', `准备检测外部 CDP 端点: ${endpoint}`)

    try {
      await waitForCdpEndpoint(endpoint, 5000, { signal: startupAbort.signal })
      if (opSeq !== this.opSeq) {
        throw new Error('浏览器接入操作已被取消')
      }
      this.emitLog('debug', `外部 CDP 端点可达 (${endpoint}, 耗时 ${Date.now() - startedAt}ms)`)
      return await this.connectCdp(endpoint, opSeq)
    } catch (error) {
      if (opSeq !== this.opSeq) {
        throw error
      }
      this.lastError = error instanceof Error ? error.message : String(error)
      this.state = 'error'
      await this.emitStatus()
      throw error
    } finally {
      if (this.pendingStartupAbort === startupAbort) {
        this.pendingStartupAbort = null
      }
    }
  }

  async disconnect(): Promise<BrowserStatus> {
    this.opSeq += 1
    this.abortPendingStartup()
    this.lastError = null
    await this.cleanupConnection(false)
    return await this.emitStatus()
  }

  async closeBrowser(): Promise<BrowserStatus> {
    this.opSeq += 1
    this.abortPendingStartup()
    this.lastError = null
    await this.cleanupConnection(true)
    return await this.emitStatus()
  }

  async listPages(): Promise<BrowserPageInfo[]> {
    this.syncPagesFromContext()
    const snapshot = this.pages.map((page, index) => ({
      page,
      index,
      isActive: index === this.activePageIndex
    }))
    const resolved = await Promise.all(
      snapshot.map(async ({ page, index, isActive }): Promise<BrowserPageInfo | null> => {
        if (page.isClosed()) return null
        let title: string
        try {
          title = await page.title()
        } catch {
          title = '(加载中)'
        }
        return {
          index,
          title: title || '(无标题)',
          url: page.url(),
          isActive
        }
      })
    )
    return resolved.filter((item): item is BrowserPageInfo => item !== null)
  }

  async focusPage(index: number): Promise<BrowserStatus> {
    this.syncPagesFromContext()
    const target = this.pages[index]
    if (!target || target.isClosed()) {
      throw new Error(`标签页 #${index} 不存在或已关闭`)
    }
    this.activePage = target
    this.activePageIndex = index
    await target.bringToFront()
    const url = target.url()
    this.emitLog('info', `已切换至标签页 #${index + 1}: ${url || '(空白页)'}`)
    return await this.emitStatus()
  }

  async navigate(url: string): Promise<BrowserStatus> {
    const page = await this.requireActivePage()
    const normalized = /^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(url) ? url : `https://${url}`
    await page.goto(normalized, { waitUntil: 'domcontentloaded' })
    this.emitLog('debug', `页面导航完成: ${page.url()}`)
    return await this.emitStatus()
  }

  getActivePage(): Page | null {
    this.syncPagesFromContext()
    if (this.pages.length === 0) return null
    const clampedIndex = Math.min(Math.max(this.activePageIndex, 0), this.pages.length - 1)
    this.activePageIndex = clampedIndex
    const page = this.pages[clampedIndex]
    return page && !page.isClosed() ? page : null
  }

  async requireActivePage(): Promise<Page> {
    const page = this.getActivePage()
    if (!page) {
      throw new Error('当前没有可用的驻场浏览器标签页，请先启动或连接浏览器')
    }
    return page
  }

  async getCookies(urls?: string | string[]): Promise<Cookie[]> {
    if (!this.context) {
      throw new Error('浏览器未连接，无法读取 Cookie')
    }
    return await this.context.cookies(urls)
  }

  private abortPendingStartup(): void {
    if (this.pendingStartupAbort && !this.pendingStartupAbort.signal.aborted) {
      this.pendingStartupAbort.abort()
    }
    this.pendingStartupAbort = null
  }

  private async connectCdp(endpoint: string, opSeq: number): Promise<BrowserStatus> {
    const { chromium } = await loadPlaywright()
    if (opSeq !== this.opSeq) {
      throw new Error('浏览器连接操作已被取消')
    }
    const browser = await chromium.connectOverCDP(endpoint)
    if (opSeq !== this.opSeq) {
      await browser.close().catch(() => {})
      throw new Error('浏览器连接操作已被取消')
    }
    this.browser = browser

    const contexts = browser.contexts()
    const context = contexts[0] ?? (await browser.newContext({ viewport: this.lockedViewport }))
    if (opSeq !== this.opSeq) {
      await browser.close().catch(() => {})
      throw new Error('浏览器连接操作已被取消')
    }
    this.context = context

    this.syncPagesFromContext()
    if (this.pages.length === 0) {
      const page = await context.newPage()
      this.attachPageListeners(browser, page)
      await this.applyViewport(page)
      this.pages = [page]
      this.activePage = page
      this.activePageIndex = 0
      this.emitLog(
        'debug',
        `CDP 连接成功（上下文 ${contexts.length} 个），未发现已有标签页，已自动新建空白页`
      )
    } else {
      for (const page of this.pages) {
        this.attachPageListeners(browser, page)
        await this.applyViewport(page)
      }
      this.activePage = this.pages[0] ?? null
      this.activePageIndex = 0
      this.emitLog(
        'debug',
        `CDP 连接成功（上下文 ${contexts.length} 个，已有 ${this.pages.length} 个标签页）`
      )
    }

    const onContextPage = (page: Page): void => {
      if (this.browser !== browser || this.context !== context) return
      this.attachPageListeners(browser, page)
      void this.applyViewport(page)
      this.activePage = page
      this.syncPagesFromContext()
      this.emitLog(
        'info',
        `检测到新标签页打开 (#${this.activePageIndex + 1}, 共 ${this.pages.length} 个): ${page.url() || 'about:blank'}`
      )
      void this.emitStatus()
    }
    context.on('page', onContextPage)
    this.registerCleanup(() => {
      if (typeof (context as unknown as { off?: unknown }).off === 'function') {
        context.off('page', onContextPage)
      }
    })

    const onBrowserDisconnected = (): void => {
      if (this.browser === browser) {
        this.clearListeners()
        this.browser = null
        this.context = null
        this.pages = []
        this.activePage = null
        this.activePageIndex = 0
        this.lockedViewport = null
        this.state = 'disconnected'
        this.emitLog('warn', `浏览器 CDP 连接已断开 (${endpoint})`)
        void this.emitStatus()
      }
    }
    browser.on('disconnected', onBrowserDisconnected)
    this.registerCleanup(() => {
      if (typeof (browser as unknown as { off?: unknown }).off === 'function') {
        browser.off('disconnected', onBrowserDisconnected)
      }
    })

    this.state = 'connected'
    return await this.emitStatus()
  }

  private attachPageListeners(browser: Browser, page: Page): void {
    const onFrameNavigated = (frame: unknown): void => {
      if (this.browser !== browser) return
      if (frame === page.mainFrame()) {
        this.scheduleStatusEmit()
      }
    }
    const onLoad = (): void => {
      if (this.browser !== browser) return
      this.scheduleStatusEmit()
    }
    const onClose = (): void => {
      if (this.browser !== browser) return
      this.syncPagesFromContext()
      this.emitLog('info', `标签页已关闭（剩余 ${this.pages.length} 个标签页）`)
      void this.emitStatus()
    }

    page.on('framenavigated', onFrameNavigated)
    page.on('load', onLoad)
    page.on('close', onClose)

    this.registerCleanup(() => {
      if (typeof (page as unknown as { off?: unknown }).off === 'function') {
        page.off('framenavigated', onFrameNavigated)
        page.off('load', onLoad)
        page.off('close', onClose)
      }
    })
  }

  private registerCleanup(fn: () => void): void {
    this.listenerCleanups.push(fn)
  }

  private clearListeners(): void {
    this.cancelScheduledStatusEmit()
    const cleanups = this.listenerCleanups.splice(0, this.listenerCleanups.length)
    for (const fn of cleanups) {
      try {
        fn()
      } catch {
        // Ignore listener removal errors
      }
    }
  }

  private syncPagesFromContext(): void {
    if (!this.context) {
      this.pages = []
      this.activePage = null
      this.activePageIndex = 0
      return
    }
    this.pages = this.context.pages().filter((page) => !page.isClosed())
    if (this.pages.length === 0) {
      this.activePage = null
      this.activePageIndex = 0
      return
    }
    if (this.activePage && !this.activePage.isClosed()) {
      const trackedIndex = this.pages.indexOf(this.activePage)
      if (trackedIndex >= 0) {
        this.activePageIndex = trackedIndex
        return
      }
    }
    this.activePageIndex = Math.min(Math.max(this.activePageIndex, 0), this.pages.length - 1)
    this.activePage = this.pages[this.activePageIndex] ?? null
  }

  private async applyViewport(page: Page): Promise<void> {
    if (!this.lockedViewport || page.isClosed()) return
    try {
      await page.setViewportSize(this.lockedViewport)
      this.emitLog(
        'debug',
        `已应用固定视口 ${this.lockedViewport.width}x${this.lockedViewport.height}`
      )
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.emitLog('debug', `应用固定视口失败（页面可能正在关闭或跳转）: ${msg}`)
    }
  }

  private async cleanupConnection(
    killChildProcess: boolean,
    preserveErrorState = false
  ): Promise<void> {
    this.clearListeners()
    const browser = this.browser
    const child = this.childProcess
    this.browser = null
    this.context = null
    this.childProcess = null
    this.pages = []
    this.activePage = null
    this.activePageIndex = 0
    this.lockedViewport = null

    let closedViaCdp = false
    if (killChildProcess && browser) {
      const newCdpSession = (
        browser as unknown as {
          newBrowserCDPSession?: () => Promise<{ send: (method: string) => Promise<unknown> }>
        }
      ).newBrowserCDPSession
      if (typeof newCdpSession === 'function') {
        try {
          const cdpSession = await newCdpSession.call(browser)
          await cdpSession.send('Browser.close')
          closedViaCdp = true
          this.emitLog('debug', '已通过 CDP 发送 Browser.close 关闭驻场浏览器')
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error)
          this.emitLog('debug', `通过 CDP 关闭浏览器失败，将回退到进程信号终止: ${msg}`)
        }
      }
    }

    if (browser) {
      try {
        // For connectOverCDP(), browser.close() disconnects the Playwright CDP client
        // without terminating the external browser process.
        await browser.close()
        this.emitLog('debug', '已释放 Playwright CDP 客户端连接')
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        this.emitLog('warn', `释放 CDP 客户端连接时出现异常: ${msg}`)
      }
    }

    if (killChildProcess && !closedViaCdp && child) {
      try {
        child.kill()
        this.emitLog('debug', `已向浏览器子进程发送终止信号 (pid=${child.pid ?? 'unknown'})`)
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        this.emitLog('warn', `终止浏览器子进程失败: ${msg}`)
      }
    }

    if (!preserveErrorState) {
      this.state = 'disconnected'
    }
    if (!killChildProcess && this.mode === 'attach') {
      this.executablePath = null
    }
  }

  private emitLog(level: LogLevel, message: string): void {
    this.emit('log', {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      level,
      source: 'browser',
      message
    } satisfies LogEntry)
  }

  private cancelScheduledStatusEmit(): void {
    if (this.statusEmitTimer !== null) {
      clearTimeout(this.statusEmitTimer)
      this.statusEmitTimer = null
    }
    this.pendingStatusEmit = false
  }

  private scheduleStatusEmit(): void {
    if (this.statusEmitTimer !== null) {
      this.pendingStatusEmit = true
      return
    }
    void this.emitStatus()
    this.statusEmitTimer = setTimeout(() => {
      this.statusEmitTimer = null
      if (this.pendingStatusEmit) {
        this.pendingStatusEmit = false
        this.scheduleStatusEmit()
      }
    }, STATUS_EMIT_THROTTLE_MS)
  }

  private async emitStatus(): Promise<BrowserStatus> {
    this.cancelScheduledStatusEmit()
    const seq = ++this.statusEmitSeq
    const status = await this.getDetailedStatus()
    if (seq === this.statusEmitSeq) {
      this.emit('status', status)
    }
    return status
  }
}
