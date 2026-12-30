/**
 * 控制流信号使用全局注册的 Symbol 打品牌标记，而非依赖类身份。
 * 外置插件会把 @browser-auto-assistant/sdk 打包进 plugin.mjs，宿主与插件各持一份类定义，
 * 品牌标记保证跨副本的 instanceof / 类型守卫判断仍然成立。
 */
const ABORTED_BRAND = Symbol.for('baa.sdk.WorkflowAbortedError')
const TERMINATE_BRAND = Symbol.for('baa.sdk.WorkflowTaskTerminateSignal')

function hasBrand(value: unknown, brand: symbol): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<symbol, unknown>)[brand] === true
  )
}

export class WorkflowAbortedError extends Error {
  static [Symbol.hasInstance](value: unknown): boolean {
    if (this !== WorkflowAbortedError) {
      return Function.prototype[Symbol.hasInstance].call(this, value)
    }
    return hasBrand(value, ABORTED_BRAND)
  }

  constructor(message = '任务流已取消') {
    super(message)
    this.name = 'WorkflowAbortedError'
    Object.defineProperty(this, ABORTED_BRAND, { value: true })
  }
}

export type TaskTerminateStatus = 'completed' | 'failed'

export class WorkflowTaskTerminateSignal extends Error {
  static [Symbol.hasInstance](value: unknown): boolean {
    if (this !== WorkflowTaskTerminateSignal) {
      return Function.prototype[Symbol.hasInstance].call(this, value)
    }
    return hasBrand(value, TERMINATE_BRAND)
  }

  readonly status: TaskTerminateStatus
  readonly reason?: string

  constructor(status: TaskTerminateStatus, reason?: string) {
    super(reason ?? (status === 'failed' ? '任务失败' : '任务已提前结束'))
    this.name = 'WorkflowTaskTerminateSignal'
    this.status = status
    this.reason = reason
    Object.defineProperty(this, TERMINATE_BRAND, { value: true })
  }
}

export function isWorkflowAbortedError(value: unknown): value is WorkflowAbortedError {
  return hasBrand(value, ABORTED_BRAND)
}

export function isWorkflowTaskTerminateSignal(
  value: unknown
): value is WorkflowTaskTerminateSignal {
  return hasBrand(value, TERMINATE_BRAND)
}

export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new WorkflowAbortedError()
  }
}

export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) {
    throwIfAborted(signal)
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new WorkflowAbortedError())
      return
    }

    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)

    const onAbort = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      reject(new WorkflowAbortedError())
    }

    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export class PauseGate {
  private paused = false
  private waiters: Array<() => void> = []

  isPaused(): boolean {
    return this.paused
  }

  pause(): void {
    this.paused = true
  }

  resume(): void {
    if (!this.paused) return
    this.paused = false
    const pending = this.waiters.splice(0, this.waiters.length)
    for (const wake of pending) {
      wake()
    }
  }

  reset(): void {
    this.resume()
  }

  async waitIfPaused(signal: AbortSignal): Promise<void> {
    throwIfAborted(signal)
    if (!this.paused) return

    await new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(new WorkflowAbortedError())
        return
      }

      const onResume = (): void => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      }

      const onAbort = (): void => {
        const idx = this.waiters.indexOf(onResume)
        if (idx >= 0) this.waiters.splice(idx, 1)
        reject(new WorkflowAbortedError())
      }

      this.waiters.push(onResume)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }
}
