import { abortableSleep, throwIfAborted, WorkflowAbortedError } from './pause-gate'
import type {
  Action,
  PipelineNode,
  RecognitionResult,
  Recognizer,
  TaskContext,
  WorkflowDataStore
} from '../types/workflow'

export interface WaitPauseGate {
  isPaused: () => boolean
  waitIfPaused: (signal: AbortSignal) => Promise<void>
}

export interface WaitStableOptions {
  /** 连续无变化的判定时长（毫秒），默认 200 */
  quietMs?: number
  /** 超时时长（毫秒），默认 10000 */
  timeoutMs?: number
  /** 采样间隔（毫秒），默认 50（截图默认 100） */
  intervalMs?: number
  /** 可选暂停门控：暂停期间不计入超时窗口 */
  pauseGate?: WaitPauseGate
}

export interface WaitTargetStableOptions extends WaitStableOptions {
  /** 目标元素选择器；DOM 稳定默认 'body'，截图稳定不传则截取整个视口 */
  selector?: string
}

export interface WaitHiddenOptions {
  /** 超时时长（毫秒），默认 10000 */
  timeoutMs?: number
  /** 轮询间隔（毫秒），默认 100 */
  intervalMs?: number
  /** 可选暂停门控：暂停期间不计入超时窗口 */
  pauseGate?: WaitPauseGate
}

async function waitWhilePaused(
  pauseGate: WaitPauseGate | undefined,
  signal: AbortSignal
): Promise<number> {
  if (!pauseGate?.isPaused()) {
    return 0
  }
  const pausedAt = Date.now()
  await pauseGate.waitIfPaused(signal)
  return Date.now() - pausedAt
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  throwIfAborted(signal)
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new WorkflowAbortedError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

async function waitForStableSnapshot<T>(params: {
  signal: AbortSignal
  quietMs: number
  timeoutMs: number
  intervalMs: number
  timeoutMessage: string
  pauseGate?: WaitPauseGate
  takeSnapshot: (remainingMs: number) => Promise<T | null>
  isEqual: (a: T, b: T) => boolean
}): Promise<void> {
  const {
    signal,
    quietMs,
    timeoutMs,
    intervalMs,
    timeoutMessage,
    pauseGate,
    takeSnapshot,
    isEqual
  } = params
  let deadline = Date.now() + timeoutMs
  let lastSnapshot: T | null = null
  let stableSince = Date.now()

  while (true) {
    const pausedMs = await waitWhilePaused(pauseGate, signal)
    if (pausedMs > 0) {
      deadline += pausedMs
      stableSince += pausedMs
    }
    throwIfAborted(signal)
    const remainingMs = Math.max(1, deadline - Date.now())
    const current = await raceWithAbort(takeSnapshot(remainingMs), signal)
    throwIfAborted(signal)
    const now = Date.now()

    if (current !== null && lastSnapshot !== null && isEqual(lastSnapshot, current)) {
      if (now - stableSince >= quietMs) {
        return
      }
    } else {
      lastSnapshot = current
      stableSince = now
    }

    if (now >= deadline) {
      throw new Error(timeoutMessage)
    }

    const waitMs = Math.min(intervalMs, Math.max(1, deadline - now))
    await abortableSleep(waitMs, signal)
  }
}

type DomObserveSliceResult =
  { status: 'stable' } | { status: 'pending'; quietElapsedMs: number } | { status: 'unsupported' }

interface DomObserveArg {
  quietMs: number
  initialQuietMs: number
  maxWaitMs: number
}

function observeElementDomQuiet(
  element: Element,
  arg: DomObserveArg
): Promise<DomObserveSliceResult> {
  if (typeof MutationObserver !== 'function') {
    return Promise.resolve({ status: 'unsupported' })
  }

  return new Promise<DomObserveSliceResult>((resolve) => {
    let settled = false
    let quietTimer: ReturnType<typeof setTimeout> | null = null
    let deadlineTimer: ReturnType<typeof setTimeout> | null = null
    let lastMutationAt = Date.now() - Math.max(0, arg.quietMs - arg.initialQuietMs)

    const cleanup = (): void => {
      if (quietTimer !== null) {
        clearTimeout(quietTimer)
        quietTimer = null
      }
      if (deadlineTimer !== null) {
        clearTimeout(deadlineTimer)
        deadlineTimer = null
      }
      observer.disconnect()
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('pagehide', onPageHide)
      }
    }

    const finish = (result: DomObserveSliceResult): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }

    const scheduleQuiet = (delayMs: number): void => {
      if (quietTimer !== null) {
        clearTimeout(quietTimer)
      }
      quietTimer = setTimeout(
        () => {
          finish({ status: 'stable' })
        },
        Math.max(0, delayMs)
      )
    }

    const onPageHide = (): void => {
      finish({ status: 'pending', quietElapsedMs: 0 })
    }

    const observer = new MutationObserver(() => {
      lastMutationAt = Date.now()
      scheduleQuiet(arg.quietMs)
    })

    observer.observe(element, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true
    })

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', onPageHide, { once: true })
    }

    scheduleQuiet(arg.initialQuietMs)
    deadlineTimer = setTimeout(
      () => {
        finish({
          status: 'pending',
          quietElapsedMs: Math.max(0, Date.now() - lastMutationAt)
        })
      },
      Math.max(1, arg.maxWaitMs)
    )
  })
}

export const Recognizers = {
  always<TState extends Record<string, unknown>>(): Recognizer<TState> {
    return () => ({ matched: true, reason: 'always' })
  },

  urlIncludes<TState extends Record<string, unknown>>(fragment: string): Recognizer<TState> {
    return async (ctx) => {
      const page = ctx.browser.getActivePage()
      if (!page) {
        return { matched: false, reason: '无活动标签页' }
      }
      const url = page.url()
      const matched = url.includes(fragment)
      return {
        matched,
        reason: matched ? `URL 包含 "${fragment}"` : `当前 URL (${url}) 不包含 "${fragment}"`,
        data: url
      }
    }
  },

  selectorVisible<TState extends Record<string, unknown>>(selector: string): Recognizer<TState> {
    return async (ctx) => {
      const page = ctx.browser.getActivePage()
      if (!page) {
        return { matched: false, reason: '无活动标签页' }
      }
      const locator = page.locator(selector).first()
      const visible = await locator.isVisible().catch(() => false)
      return {
        matched: visible,
        reason: visible ? `元素可见: ${selector}` : `元素不可见: ${selector}`,
        locator: visible ? locator : undefined,
        data: selector
      }
    }
  },

  selectorHidden<TState extends Record<string, unknown>>(selector: string): Recognizer<TState> {
    return async (ctx) => {
      const page = ctx.browser.getActivePage()
      if (!page) {
        return { matched: false, reason: '无活动标签页' }
      }
      const locators = await page
        .locator(selector)
        .all()
        .catch(() => [])
      for (const loc of locators) {
        const visible = await loc.isVisible().catch(() => false)
        if (visible) {
          return { matched: false, reason: `元素仍可见: ${selector}`, data: selector }
        }
      }
      return { matched: true, reason: `元素已消失或隐藏: ${selector}`, data: selector }
    }
  },

  textVisible<TState extends Record<string, unknown>>(text: string): Recognizer<TState> {
    return async (ctx) => {
      const page = ctx.browser.getActivePage()
      if (!page) {
        return { matched: false, reason: '无活动标签页' }
      }
      const locator = page.getByText(text).first()
      const visible = await locator.isVisible().catch(() => false)
      return {
        matched: visible,
        reason: visible ? `文本可见: ${text}` : `文本不可见: ${text}`,
        locator: visible ? locator : undefined,
        data: text
      }
    }
  },

  all<TState extends Record<string, unknown>>(
    ...recognizers: Recognizer<TState>[]
  ): Recognizer<TState> {
    return async (ctx) => {
      const results: RecognitionResult[] = []
      let locator: RecognitionResult['locator']
      for (const rec of recognizers) {
        const res = await rec(ctx)
        if (!res.matched) {
          return res
        }
        if (res.locator) {
          locator = res.locator
        }
        results.push(res)
      }
      return { matched: true, locator, data: results }
    }
  },

  any<TState extends Record<string, unknown>>(
    ...recognizers: Recognizer<TState>[]
  ): Recognizer<TState> {
    return async (ctx) => {
      for (const rec of recognizers) {
        const res = await rec(ctx)
        if (res.matched) {
          return res
        }
      }
      return { matched: false, reason: '所有候选条件均未命中' }
    }
  }
}

export const Actions = {
  navigate<TState extends Record<string, unknown>>(url: string): Action<TState> {
    return async (ctx) => {
      const page = await ctx.requirePage()
      await page.goto(url, { waitUntil: 'domcontentloaded' })
    }
  },

  click<TState extends Record<string, unknown>>(selector: string): Action<TState> {
    return async (ctx) => {
      const page = await ctx.requirePage()
      await page.locator(selector).first().click()
    }
  },

  fill<TState extends Record<string, unknown>>(
    selector: string,
    value: string | ((state: TState) => string)
  ): Action<TState> {
    return async (ctx) => {
      const page = await ctx.requirePage()
      const text = typeof value === 'function' ? value(ctx.state) : value
      await page.locator(selector).first().fill(text)
    }
  },

  waitForManual<TState extends Record<string, unknown>>(reason: string): Action<TState> {
    return async (ctx) => {
      await ctx.pauseForManual(reason)
    }
  },

  /** 主动提前正常结束当前任务（对应 MaaFramework StopTask，状态为 completed） */
  stopTask<TState extends Record<string, unknown>>(
    reason?: string | ((ctx: TaskContext<TState>, match: RecognitionResult) => string)
  ): Action<TState> {
    return (ctx, match) => {
      const text = typeof reason === 'function' ? reason(ctx, match) : reason
      ctx.stopTask(text)
    }
  },

  /** 主动以业务失败结束当前任务（标记 failed，不触发 onError，不打印节点崩溃日志） */
  failTask<TState extends Record<string, unknown>>(
    reason: string | ((ctx: TaskContext<TState>, match: RecognitionResult) => string)
  ): Action<TState> {
    return (ctx, match) => {
      const text = typeof reason === 'function' ? reason(ctx, match) : reason
      ctx.failTask(text)
    }
  },

  waitForDomStable<TState extends Record<string, unknown>>(
    options: WaitTargetStableOptions = {}
  ): Action<TState> {
    const {
      selector = 'body',
      quietMs = 200,
      timeoutMs = 10000,
      intervalMs = 50,
      pauseGate
    } = options
    return async (ctx) => {
      const page = await ctx.requirePage()
      const timeoutMessage = `等待 DOM 稳定超时 (${timeoutMs}ms): ${selector}`
      const target = page.locator(selector).first()

      if (typeof target.evaluate !== 'function') {
        await waitForStableSnapshot({
          signal: ctx.signal,
          quietMs,
          timeoutMs,
          intervalMs,
          pauseGate,
          timeoutMessage,
          takeSnapshot: (remainingMs) =>
            page
              .locator(selector)
              .first()
              .innerHTML({ timeout: Math.max(1, remainingMs) })
              .catch(() => null),
          isEqual: (a, b) => a === b
        })
        return
      }

      let deadline = Date.now() + timeoutMs
      let carryQuietElapsedMs = 0

      while (true) {
        const pausedMs = await waitWhilePaused(pauseGate, ctx.signal)
        if (pausedMs > 0) {
          deadline += pausedMs
        }
        throwIfAborted(ctx.signal)

        const remainingMs = deadline - Date.now()
        if (remainingMs <= 0) {
          throw new Error(timeoutMessage)
        }

        const maxWaitMs = pauseGate
          ? Math.min(remainingMs, Math.max(quietMs + 200, 500))
          : remainingMs
        const initialQuietMs = Math.max(0, quietMs - carryQuietElapsedMs)

        let result: DomObserveSliceResult | null = null
        try {
          result = await raceWithAbort(
            page
              .locator(selector)
              .first()
              .evaluate(
                observeElementDomQuiet,
                { quietMs, initialQuietMs, maxWaitMs },
                { timeout: Math.max(1, remainingMs) }
              ),
            ctx.signal
          )
        } catch (error) {
          if (error instanceof WorkflowAbortedError || ctx.signal.aborted) {
            throw error
          }
          carryQuietElapsedMs = 0
        }

        throwIfAborted(ctx.signal)

        if (result?.status === 'stable') {
          return
        }

        if (result?.status === 'unsupported') {
          const fallbackRemainingMs = Math.max(1, deadline - Date.now())
          await waitForStableSnapshot({
            signal: ctx.signal,
            quietMs,
            timeoutMs: fallbackRemainingMs,
            intervalMs,
            pauseGate,
            timeoutMessage,
            takeSnapshot: (leftMs) =>
              page
                .locator(selector)
                .first()
                .innerHTML({ timeout: Math.max(1, leftMs) })
                .catch(() => null),
            isEqual: (a, b) => a === b
          })
          return
        }

        if (result?.status === 'pending') {
          carryQuietElapsedMs = result.quietElapsedMs
          if (Date.now() >= deadline && !pauseGate?.isPaused()) {
            throw new Error(timeoutMessage)
          }
          continue
        }

        const now = Date.now()
        if (now >= deadline && !pauseGate?.isPaused()) {
          throw new Error(timeoutMessage)
        }
        const waitMs = Math.min(intervalMs, Math.max(1, deadline - now))
        await abortableSleep(waitMs, ctx.signal)
      }
    }
  },

  waitForNetworkQuiet<TState extends Record<string, unknown>>(
    options: WaitStableOptions = {}
  ): Action<TState> {
    const { quietMs = 200, timeoutMs = 10000, intervalMs = 50, pauseGate } = options
    return async (ctx) => {
      const page = await ctx.requirePage()
      const inFlight = new Set<unknown>()
      let lastActivityAt = Date.now()

      const onRequest = (req: unknown): void => {
        inFlight.add(req)
        lastActivityAt = Date.now()
      }
      const onRequestDone = (req: unknown): void => {
        inFlight.delete(req)
        lastActivityAt = Date.now()
      }

      page.on('request', onRequest)
      page.on('requestfinished', onRequestDone)
      page.on('requestfailed', onRequestDone)

      try {
        let deadline = Date.now() + timeoutMs
        while (true) {
          const pausedMs = await waitWhilePaused(pauseGate, ctx.signal)
          if (pausedMs > 0) {
            deadline += pausedMs
            lastActivityAt += pausedMs
          }
          throwIfAborted(ctx.signal)
          const now = Date.now()
          if (inFlight.size === 0 && now - lastActivityAt >= quietMs) {
            return
          }
          if (now >= deadline) {
            throw new Error(`等待网络静默超时 (${timeoutMs}ms)，仍有 ${inFlight.size} 个未完成请求`)
          }
          const waitMs = Math.min(intervalMs, Math.max(1, deadline - now))
          await abortableSleep(waitMs, ctx.signal)
        }
      } finally {
        page.off('request', onRequest)
        page.off('requestfinished', onRequestDone)
        page.off('requestfailed', onRequestDone)
      }
    }
  },

  waitForScreenshotStable<TState extends Record<string, unknown>>(
    options: WaitTargetStableOptions = {}
  ): Action<TState> {
    const { selector, quietMs = 200, timeoutMs = 10000, intervalMs = 100, pauseGate } = options
    return async (ctx) => {
      const page = await ctx.requirePage()
      await waitForStableSnapshot({
        signal: ctx.signal,
        quietMs,
        timeoutMs,
        intervalMs,
        pauseGate,
        timeoutMessage: `等待截图稳定超时 (${timeoutMs}ms)${selector ? `: ${selector}` : ''}`,
        takeSnapshot: (remainingMs) => {
          const snapTimeout = Math.max(1, remainingMs)
          return selector
            ? page
                .locator(selector)
                .first()
                .screenshot({ animations: 'allow', timeout: snapTimeout })
                .catch(() => null)
            : page.screenshot({ animations: 'allow', timeout: snapTimeout }).catch(() => null)
        },
        isEqual: (a, b) => Buffer.compare(a, b) === 0
      })
    }
  },

  waitForLoadingGone<TState extends Record<string, unknown>>(
    selector: string,
    options: WaitHiddenOptions = {}
  ): Action<TState> {
    const { timeoutMs = 10000, intervalMs = 100, pauseGate } = options
    return async (ctx) => {
      const page = await ctx.requirePage()
      let deadline = Date.now() + timeoutMs

      while (true) {
        const pausedMs = await waitWhilePaused(pauseGate, ctx.signal)
        if (pausedMs > 0) {
          deadline += pausedMs
        }
        throwIfAborted(ctx.signal)
        const locators = await page
          .locator(selector)
          .all()
          .catch(() => [])
        let anyVisible = false
        for (const loc of locators) {
          if (await loc.isVisible().catch(() => false)) {
            anyVisible = true
            break
          }
        }
        if (!anyVisible) {
          return
        }

        const now = Date.now()
        if (now >= deadline) {
          throw new Error(`等待 loading 消失超时 (${timeoutMs}ms): ${selector}`)
        }
        const waitMs = Math.min(intervalMs, Math.max(1, deadline - now))
        await abortableSleep(waitMs, ctx.signal)
      }
    }
  },

  sequence<TState extends Record<string, unknown>>(...actions: Action<TState>[]): Action<TState> {
    return async (ctx, match) => {
      for (const act of actions) {
        await act(ctx, match)
      }
    }
  }
}

/**
 * 声明强类型 Pipeline：
 * - 为节点字段提供补全与未知字段校验
 * - 自动约束并补全 next / onError 中引用的节点 ID（支持通过第二泛型参数引入跨文件节点 ID）
 * - 运行时零开销，原样返回节点映射对象
 */
export function definePipeline<
  TState extends WorkflowDataStore = WorkflowDataStore,
  TExternalNodeId extends string = never
>(): <K extends string>(
  nodes: Record<K, PipelineNode<TState, NoInfer<K> | TExternalNodeId>>
) => Record<K, PipelineNode<TState, K | TExternalNodeId>>
export function definePipeline<K extends string>(
  nodes: Record<K, PipelineNode<WorkflowDataStore, NoInfer<K>>>
): Record<K, PipelineNode<WorkflowDataStore, K>>
export function definePipeline<
  TState extends WorkflowDataStore = WorkflowDataStore,
  TExternalNodeId extends string = never
>(
  nodes?: Record<string, PipelineNode<TState, string>>
):
  | Record<string, PipelineNode<TState, string>>
  | (<K extends string>(
      input: Record<K, PipelineNode<TState, NoInfer<K> | TExternalNodeId>>
    ) => Record<K, PipelineNode<TState, K | TExternalNodeId>>) {
  if (nodes !== undefined) {
    return nodes
  }
  return (input) => input
}
