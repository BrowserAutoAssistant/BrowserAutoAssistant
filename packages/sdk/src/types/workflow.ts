import type { Cookie, Locator, Page } from 'playwright-core'
import type {
  FocusConfig,
  FocusHookMap,
  FocusMessage,
  OptionValueMap,
  WaitFreezesConfig,
  WaitFreezesOptions
} from './interface'

export type { FocusConfig, FocusHookMap, FocusMessage, WaitFreezesConfig, WaitFreezesOptions }

export type LogLevel = 'info' | 'warn' | 'error' | 'debug'

/** 暴露给业务 TaskContext 的窄浏览器会话接口（不含 Electron / 进程生命周期控制） */
export interface BrowserSession {
  getActivePage(): Page | null
  requireActivePage(): Promise<Page>
  getCookies?(urls?: string | string[]): Promise<Cookie[]>
}

/** WorkflowManager 依赖的浏览器端口（含连接状态监听） */
export interface WorkflowBrowserPort extends BrowserSession {
  on?(event: 'status', listener: (status: { state?: string }) => void): unknown
}

export type WorkflowDataStore = Record<string, unknown>

export interface RecognitionResult<TData = unknown> {
  matched: boolean
  reason?: string
  /** 识别命中的页面元素定位器（类似 MaaFramework 的 reco_result），供 action 直接使用 */
  locator?: Locator
  data?: TData
}

export interface TaskContext<TState extends WorkflowDataStore = WorkflowDataStore> {
  pipelineId: string
  taskName: string
  nodeId: string
  /** 控制器/浏览器会话级存储（跨任务、跨运行共享，浏览器断开连接时自动重置） */
  session: WorkflowDataStore
  /** 队列/本次运行级存储（同一次启动内跨任务共享，下次启动自动重置） */
  queue: WorkflowDataStore
  /** 任务级存储（当前任务内各节点共享，任务结束销毁） */
  state: TState
  /** 节点级私有存储（当前任务内按 nodeId 隔离，recognize 与 action 及同节点重入共享） */
  nodeState: WorkflowDataStore
  /** 当前节点经 pipeline_override 合并后的参数 */
  params: Record<string, unknown>
  /** 当前任务激活的选项取值映射（含全局选项与级联子选项） */
  options: OptionValueMap
  browser: BrowserSession
  signal: AbortSignal
  log: (level: LogLevel, message: string) => void
  pauseForManual: (reason: string) => Promise<void>
  /** 主动提前正常结束当前任务（对应 MaaFramework StopTask，不触发 onError） */
  stopTask: (reason?: string) => never
  /** 主动以业务失败结束当前任务（标记 failed，不触发 onError，不打印节点崩溃日志） */
  failTask: (reason: string) => never
  requirePage: () => Promise<Page>
}

export type Recognizer<TState extends Record<string, unknown> = Record<string, unknown>> = (
  ctx: TaskContext<TState>
) => Promise<RecognitionResult> | RecognitionResult

export type Action<TState extends Record<string, unknown> = Record<string, unknown>> = (
  ctx: TaskContext<TState>,
  match: RecognitionResult
) => Promise<void> | void

export interface PipelineNode<
  TState extends WorkflowDataStore = WorkflowDataStore,
  TNodeId extends string = string
> {
  /** 节点显示名称（可选，默认使用节点 ID） */
  name?: string
  /** 识别条件：当节点作为候选 next / onError 时，用于判断是否命中 */
  recognize?: Recognizer<TState>
  /** 进入节点后执行的动作 */
  action?: Action<TState>
  /** 后继候选节点 ID 列表（按顺序轮询识别，首个命中者胜出） */
  next?: TNodeId[]
  /** 异常或 next 超时后的兜底候选节点 ID 列表 */
  onError?: TNodeId[]
  /** 执行 action 前等待毫秒数（默认 200） */
  preDelayMs?: number
  /** 执行 action 后等待毫秒数（默认 200） */
  postDelayMs?: number
  /** 执行 action 前等待 DOM 稳定（对应 MaaFramework pre_wait_freezes） */
  preWaitFreezes?: WaitFreezesConfig
  /** 执行 action 后等待 DOM 稳定（对应 MaaFramework post_wait_freezes） */
  postWaitFreezes?: WaitFreezesConfig
  /** 节点声明式状态消息（对应 MaaFramework focus），由引擎在生命周期节点自动输出 */
  focus?: FocusConfig
  /** 轮询 next 候选节点的超时毫秒数（默认 10 * 1000） */
  timeoutMs?: number
  /** 轮询 next 的间隔毫秒数（默认 300） */
  rateLimitMs?: number
  /** 动作重复次数（默认 1） */
  repeat?: number
  /** 最大访问次数保护，防止死循环（默认 50） */
  maxVisits?: number
  /** 自定义节点参数，可被 pipeline_override 覆写并通过 ctx.params 读取 */
  params?: Record<string, unknown>
}

/** 节点映射表（对应 MaaFramework Pipeline，所有文件最终合并为同一张节点图） */
export type Pipeline<
  TState extends WorkflowDataStore = WorkflowDataStore,
  TNodeId extends string = string
> = Record<TNodeId, PipelineNode<TState, TNodeId>>

/** 从 definePipeline 定义的结果中提取节点 ID 联合类型，便于跨文件引用节点 */
export type PipelineNodeId<TPipeline extends Record<string, unknown>> = Extract<
  keyof TPipeline,
  string
>
