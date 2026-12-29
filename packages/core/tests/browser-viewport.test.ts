import { EventEmitter } from 'events'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mockConnectOverCDP = vi.fn()
const mockSpawn = vi.fn()

vi.mock('child_process', () => ({
  spawn: (...args: unknown[]) => mockSpawn(...args)
}))

vi.mock('playwright-core', () => ({
  chromium: {
    connectOverCDP: (...args: unknown[]) => mockConnectOverCDP(...args)
  }
}))

import { BrowserController, normalizeCdpPort, normalizeViewport } from '../src/browser/controller'

interface FakePage {
  isClosed: () => boolean
  closePage: () => void
  url: () => string
  title: () => Promise<string>
  goto: ReturnType<typeof vi.fn>
  bringToFront: ReturnType<typeof vi.fn>
  mainFrame: () => object
  setViewportSize: ReturnType<typeof vi.fn>
  on: (event: string, listener: (...args: unknown[]) => void) => EventEmitter
  emit: (event: string, ...args: unknown[]) => boolean
}

interface FakeContext {
  pages: () => FakePage[]
  newPage: ReturnType<typeof vi.fn>
  on: (event: string, listener: (...args: unknown[]) => void) => EventEmitter
  emitNewPage: (page: FakePage) => void
}

interface FakeBrowser {
  contexts: () => FakeContext[]
  newContext: ReturnType<typeof vi.fn>
  newBrowserCDPSession?: ReturnType<typeof vi.fn>
  on: (event: string, listener: (...args: unknown[]) => void) => EventEmitter
  emit: (event: string, ...args: unknown[]) => boolean
  disconnect: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
}

function createFakePage(url = 'https://example.com'): FakePage {
  const emitter = new EventEmitter()
  const mainFrame = {}
  let closed = false
  return {
    isClosed: () => closed,
    closePage: () => {
      closed = true
      emitter.emit('close')
    },
    url: () => url,
    title: async () => 'Test',
    goto: vi.fn(async () => {}),
    bringToFront: vi.fn(async () => {}),
    mainFrame: () => mainFrame,
    setViewportSize: vi.fn(async () => {}),
    on: (event: string, listener: (...args: unknown[]) => void) => emitter.on(event, listener),
    emit: (event: string, ...args: unknown[]) => emitter.emit(event, ...args)
  }
}

function createFakeBrowser(
  initialPages: FakePage[],
  hasContext = true
): { fakeBrowser: FakeBrowser; fakeContext: FakeContext } {
  const contextEmitter = new EventEmitter()
  const browserEmitter = new EventEmitter()
  const pages = [...initialPages]
  const fakeContext: FakeContext = {
    pages: () => pages,
    newPage: vi.fn(async () => {
      const page = createFakePage()
      pages.push(page)
      return page
    }),
    on: (event: string, listener: (...args: unknown[]) => void) =>
      contextEmitter.on(event, listener),
    emitNewPage: (page: FakePage) => {
      pages.push(page)
      contextEmitter.emit('page', page)
    }
  }
  const fakeBrowser: FakeBrowser = {
    contexts: () => (hasContext ? [fakeContext] : []),
    newContext: vi.fn(async () => fakeContext),
    on: (event: string, listener: (...args: unknown[]) => void) =>
      browserEmitter.on(event, listener),
    emit: (event: string, ...args: unknown[]) => browserEmitter.emit(event, ...args),
    disconnect: vi.fn(async () => {}),
    close: vi.fn(async () => {})
  }
  return { fakeBrowser, fakeContext }
}

describe('normalizeViewport', () => {
  it('returns null when viewport is not provided', () => {
    expect(normalizeViewport(undefined)).toBeNull()
    expect(normalizeViewport(null)).toBeNull()
  })

  it('rounds positive finite dimensions', () => {
    expect(normalizeViewport({ width: 1280.4, height: 720.6 })).toEqual({
      width: 1280,
      height: 721
    })
  })

  it('throws on invalid dimensions', () => {
    expect(() => normalizeViewport({ width: 0, height: 720 })).toThrow()
    expect(() => normalizeViewport({ width: 1280, height: -10 })).toThrow()
    expect(() => normalizeViewport({ width: Number.NaN, height: 720 })).toThrow()
  })
})

describe('BrowserController viewport locking', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    mockConnectOverCDP.mockReset()
    mockSpawn.mockReset()
  })

  it('locks viewport on existing and newly opened pages when viewport is set', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true }))
    )
    const existingPage = createFakePage()
    const newPage = createFakePage('https://example.org')
    const { fakeBrowser, fakeContext } = createFakeBrowser([existingPage], true)
    mockConnectOverCDP.mockResolvedValue(fakeBrowser)

    const controller = new BrowserController()
    await controller.attach({
      cdpEndpoint: 'http://127.0.0.1:9222',
      viewport: { width: 1440, height: 900 }
    })

    expect(existingPage.setViewportSize).toHaveBeenCalledWith({ width: 1440, height: 900 })

    fakeContext.emitNewPage(newPage)
    await Promise.resolve()
    expect(newPage.setViewportSize).toHaveBeenCalledWith({ width: 1440, height: 900 })
  })

  it('does not lock viewport and passes viewport: null to newContext when omitted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true }))
    )
    const existingPage = createFakePage()
    const { fakeBrowser } = createFakeBrowser([existingPage], false)
    mockConnectOverCDP.mockResolvedValue(fakeBrowser)

    const controller = new BrowserController()
    await controller.attach({
      cdpEndpoint: 'http://127.0.0.1:9222'
    })

    expect(fakeBrowser.newContext).toHaveBeenCalledWith({ viewport: null })
    expect(existingPage.setViewportSize).not.toHaveBeenCalled()
  })

  it('closes Playwright CDP client on disconnect and clears error state', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true }))
    )
    const existingPage = createFakePage()
    const { fakeBrowser } = createFakeBrowser([existingPage], true)
    mockConnectOverCDP.mockResolvedValue(fakeBrowser)

    const controller = new BrowserController()
    await controller.attach({ cdpEndpoint: 'http://127.0.0.1:9222' })
    const disconnected = await controller.disconnect()

    expect(fakeBrowser.close).toHaveBeenCalledTimes(1)
    expect(disconnected.state).toBe('disconnected')

    // 进入 error 状态后，再次 disconnect 应恢复为 disconnected
    mockConnectOverCDP.mockRejectedValueOnce(new Error('cdp failed'))
    await expect(controller.attach({ cdpEndpoint: 'http://127.0.0.1:9222' })).rejects.toThrow(
      'cdp failed'
    )
    expect(controller.getStatus().state).toBe('error')

    const recovered = await controller.disconnect()
    expect(recovered.state).toBe('disconnected')
    expect(recovered.error).toBeNull()
  })

  it('validates CDP port numbers', () => {
    expect(normalizeCdpPort(undefined)).toBe(9222)
    expect(normalizeCdpPort(9333)).toBe(9333)
    expect(() => normalizeCdpPort(0)).toThrow()
    expect(() => normalizeCdpPort(70000)).toThrow()
    expect(() => normalizeCdpPort(9222.5)).toThrow()
  })

  it('stays connected when launched child hands off to existing browser and exits with code 0', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true }))
    )
    const fakeChild = Object.assign(new EventEmitter(), { kill: vi.fn() })
    mockSpawn.mockReturnValue(fakeChild)

    const existingPage = createFakePage()
    const { fakeBrowser } = createFakeBrowser([existingPage], true)
    mockConnectOverCDP.mockResolvedValue(fakeBrowser)

    const controller = new BrowserController()
    const status = await controller.launch({ executablePath: '/usr/bin/chrome', cdpPort: 9222 })
    expect(status.state).toBe('connected')

    fakeChild.emit('exit', 0, null)
    await Promise.resolve()
    expect(controller.getStatus().state).toBe('connected')
    expect(fakeBrowser.close).not.toHaveBeenCalled()
  })

  it('reports error state when launched browser crashes even if CDP disconnects first', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true }))
    )
    const fakeChild = Object.assign(new EventEmitter(), { kill: vi.fn() })
    mockSpawn.mockReturnValue(fakeChild)

    const existingPage = createFakePage()
    const { fakeBrowser } = createFakeBrowser([existingPage], true)
    mockConnectOverCDP.mockResolvedValue(fakeBrowser)

    const controller = new BrowserController()
    await controller.launch({ executablePath: '/usr/bin/chrome', cdpPort: 9222 })

    // CDP disconnects first, then child exits with non-zero code
    fakeBrowser.emit('disconnected')
    await Promise.resolve()
    fakeChild.emit('exit', 139, null)
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(controller.getStatus().state).toBe('error')
    expect(controller.getStatus().error).toContain('code=139')
  })

  it('drops stale async status emissions after disconnect and preserves URL schemes in navigate', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true }))
    )
    let resolveSlowTitle!: (value: string) => void
    let useSlowTitle = false
    const existingPage = createFakePage('https://example.com')
    existingPage.title = () =>
      useSlowTitle
        ? new Promise<string>((resolve) => {
            resolveSlowTitle = resolve
          })
        : Promise.resolve('Fast Title')

    const { fakeBrowser } = createFakeBrowser([existingPage], true)
    mockConnectOverCDP.mockResolvedValue(fakeBrowser)

    const controller = new BrowserController()
    await controller.attach({ cdpEndpoint: 'http://127.0.0.1:9222' })

    await controller.navigate('about:blank')
    expect(existingPage.goto).toHaveBeenLastCalledWith('about:blank', {
      waitUntil: 'domcontentloaded'
    })
    await controller.navigate('example.org')
    expect(existingPage.goto).toHaveBeenLastCalledWith('https://example.org', {
      waitUntil: 'domcontentloaded'
    })

    const emitted: Array<{ state: string; pagesLen: number }> = []
    controller.on('status', (s: { state: string; pages: unknown[] }) => {
      emitted.push({ state: s.state, pagesLen: s.pages.length })
    })

    useSlowTitle = true
    existingPage.emit('load')
    await Promise.resolve()

    await controller.disconnect()
    resolveSlowTitle('Slow Title')
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(emitted).toEqual([{ state: 'disconnected', pagesLen: 0 }])
  })

  it('keeps tracking the active page reference when an earlier tab is closed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true }))
    )
    const p0 = createFakePage('https://tab0.example')
    const p1 = createFakePage('https://tab1.example')
    const p2 = createFakePage('https://tab2.example')
    const { fakeBrowser } = createFakeBrowser([p0, p1, p2], true)
    mockConnectOverCDP.mockResolvedValue(fakeBrowser)

    const controller = new BrowserController()
    await controller.attach({ cdpEndpoint: 'http://127.0.0.1:9222' })
    await controller.focusPage(1)
    expect(controller.getActivePage()?.url()).toBe('https://tab1.example')

    p0.closePage()
    await Promise.resolve()

    expect(controller.getActivePage()?.url()).toBe('https://tab1.example')
    expect(controller.getStatus().activePageIndex).toBe(0)
  })

  it('closes reused browser instances via CDP Browser.close even after child exits with code 0', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true }))
    )
    const fakeChild = Object.assign(new EventEmitter(), { kill: vi.fn() })
    mockSpawn.mockReturnValue(fakeChild)

    const cdpSend = vi.fn(async () => {})
    const existingPage = createFakePage()
    const { fakeBrowser } = createFakeBrowser([existingPage], true)
    fakeBrowser.newBrowserCDPSession = vi.fn(async () => ({ send: cdpSend }))
    mockConnectOverCDP.mockResolvedValue(fakeBrowser)

    const controller = new BrowserController()
    await controller.launch({ executablePath: '/usr/bin/chrome', cdpPort: 9222 })
    fakeChild.emit('exit', 0, null)
    await Promise.resolve()

    const closed = await controller.closeBrowser()
    expect(closed.state).toBe('disconnected')
    expect(cdpSend).toHaveBeenCalledWith('Browser.close')
    expect(fakeChild.kill).not.toHaveBeenCalled()
  })

  it('passes AbortSignal to CDP probe fetch and aborts promptly when disconnect interrupts attach', async () => {
    let capturedSignal: AbortSignal | undefined
    let resolveFetchStarted!: () => void
    const fetchStarted = new Promise<void>((resolve) => {
      resolveFetchStarted = resolve
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init?: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            capturedSignal = init?.signal
            resolveFetchStarted()
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('aborted'))
            })
          })
      )
    )

    const controller = new BrowserController()
    const attachPromise = controller.attach({ cdpEndpoint: 'http://127.0.0.1:9222' })
    await fetchStarted

    const disconnected = await controller.disconnect()
    expect(disconnected.state).toBe('disconnected')
    expect(capturedSignal?.aborted).toBe(true)
    await expect(attachPromise).rejects.toThrow()
    expect(controller.getStatus().state).toBe('disconnected')
  })

  it('queries page titles in parallel and avoids duplicate status fetches per operation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true }))
    )

    let activeTitles = 0
    let maxConcurrentTitles = 0
    let titleCalls = 0
    const makeTrackedPage = (url: string, label: string): FakePage => {
      const page = createFakePage(url)
      page.title = async () => {
        titleCalls += 1
        activeTitles += 1
        maxConcurrentTitles = Math.max(maxConcurrentTitles, activeTitles)
        await new Promise((resolve) => setTimeout(resolve, 15))
        activeTitles -= 1
        return label
      }
      return page
    }

    const p0 = makeTrackedPage('https://a.example', 'Tab A')
    const p1 = makeTrackedPage('https://b.example', 'Tab B')
    const p2 = makeTrackedPage('https://c.example', 'Tab C')
    const { fakeBrowser } = createFakeBrowser([p0, p1, p2], true)
    mockConnectOverCDP.mockResolvedValue(fakeBrowser)

    const controller = new BrowserController()
    const attached = await controller.attach({ cdpEndpoint: 'http://127.0.0.1:9222' })
    expect(attached.pages.map((p) => p.title)).toEqual(['Tab A', 'Tab B', 'Tab C'])
    expect(maxConcurrentTitles).toBe(3)
    expect(titleCalls).toBe(3)

    titleCalls = 0
    await controller.focusPage(1)
    expect(titleCalls).toBe(3)

    // 突发 framenavigated + load 应合并节流，而不是每次都重复全量查 title
    titleCalls = 0
    p1.emit('framenavigated', p1.mainFrame())
    p1.emit('framenavigated', p1.mainFrame())
    p1.emit('load')
    p1.emit('load')
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(titleCalls).toBeLessThanOrEqual(6)
  })
})
