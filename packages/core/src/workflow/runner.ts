import { EventEmitter } from 'events'
import { randomUUID } from 'crypto'
import {
  Actions,
  PauseGate,
  WorkflowAbortedError,
  WorkflowTaskTerminateSignal,
  abortableSleep,
  throwIfAborted,
  type BrowserSession,
  type LogLevel,
  type OptionValueMap,
  type Pipeline,
  type PipelineNode,
  type QueueTaskStatus,
  type RecognitionResult,
  type ResolvedProjectInterface,
  type StartQueueRequest,
  type TaskContext,
  type TaskDefinition,
  type WaitFreezesConfig,
  type WaitFreezesOptions,
  type WorkflowBrowserPort,
  type WorkflowDataStore
} from '@browser-auto-assistant/sdk'
import type { LogEntry, PipelineSummary, WorkflowEvent, WorkflowSnapshot } from '../types'
import { formatFocusMessage, resolveFocusEntry, type FocusHookName } from './focus'
import {
  applyPipelineOverrides,
  findUnknownOverrideNodes,
  maskSensitiveOptions,
  resolveTaskOverrides
} from './option-resolver'

const DEFAULT_TIMEOUT_MS = 10000
const DEFAULT_RATE_LIMIT_MS = 300
const DEFAULT_MAX_VISITS = 50
const DEFAULT_PRE_DELAY_MS = 200
const DEFAULT_POST_DELAY_MS = 200

interface TransitionTarget<TState extends WorkflowDataStore> {
  nodeId: string
  node: PipelineNode<TState>
  match: RecognitionResult
}

interface PreparedQueueTask {
  id?: string
  taskDef: TaskDefinition
  pipeline: Pipeline
  entry: string
  options: OptionValueMap
}

export class WorkflowManager extends EventEmitter {
  private readonly pipeline: Pipeline = {}
  private projectInterface: ResolvedProjectInterface | null = null
  private readonly pauseGate = new PauseGate()
  private abortController: AbortController | null = null
  private runSeq = 0
  private activeRunToken: number | null = null
  private activeRunPromise: Promise<void> | null = null
  private sessionState: WorkflowDataStore = {}

  private snapshot: WorkflowSnapshot = {
    runState: 'idle',
    stopping: false,
    pipelineId: null,
    pipelineName: null,
    currentNodeId: null,
    currentTaskIndex: -1,
    currentTaskName: null,
    lastFocusMessage: null,
    queue: [],
    stepCount: 0,
    startedAt: null,
    finishedAt: null,
    error: null
  }

  private readonly browserSession: BrowserSession

  constructor(private readonly browser: WorkflowBrowserPort) {
    super()
    this.browserSession = {
      getActivePage: () => this.browser.getActivePage(),
      requireActivePage: () => this.browser.requireActivePage(),
      ...(typeof this.browser.getCookies === 'function'
        ? { getCookies: (urls?: string | string[]) => this.browser.getCookies!(urls) }
        : {})
    }
    if (typeof this.browser.on === 'function') {
      this.browser.on('status', (status: { state?: string }) => {
        if (
          (status?.state === 'disconnected' || status?.state === 'error') &&
          Object.keys(this.sessionState).length > 0
        ) {
          this.clearSession()
          this.emitLog(
            'info',
            status.state === 'error'
              ? '浏览器连接异常中断，已清空任务会话状态'
              : '浏览器连接已断开，已清空任务会话状态'
          )
        }
      })
    }
  }

  getSession(): Readonly<WorkflowDataStore> {
    return { ...this.sessionState }
  }

  clearSession(): void {
    this.sessionState = {}
  }

  register<TState extends WorkflowDataStore>(pipeline: Pipeline<TState>): void {
    for (const [nodeId, node] of Object.entries(pipeline)) {
      if (this.pipeline[nodeId]) {
        throw new Error(`Pipeline 节点 "${nodeId}" 已存在，不允许重复注册`)
      }
      this.pipeline[nodeId] = node as PipelineNode
    }
  }

  setProjectInterface(iface: ResolvedProjectInterface): void {
    this.projectInterface = iface
  }

  getProjectInterface(): ResolvedProjectInterface | null {
    return this.projectInterface
  }

  listPipelines(): PipelineSummary[] {
    const totalNodes = Object.keys(this.pipeline).length
    const referencedTargets = new Set<string>()
    for (const node of Object.values(this.pipeline)) {
      for (const target of node.next ?? []) {
        referencedTargets.add(target)
      }
      for (const target of node.onError ?? []) {
        referencedTargets.add(target)
      }
    }

    return Object.entries(this.pipeline)
      .filter(([nodeId, node]) => node.recognize === undefined && !referencedTargets.has(nodeId))
      .map(([nodeId, node]) => ({
        id: nodeId,
        name: node.name ?? nodeId,
        description: `入口节点: ${nodeId}`,
        entry: nodeId,
        nodeCount: totalNodes
      }))
  }

  getState(): WorkflowSnapshot {
    return {
      ...this.snapshot,
      queue: this.snapshot.queue.map((item) => ({ ...item }))
    }
  }

  async start(entry: string): Promise<WorkflowSnapshot> {
    this.assertCanStart()

    const entryNode = this.pipeline[entry]
    const taskName = entryNode?.name ?? entry
    this.validateEntryNode(this.pipeline, entry, `任务 "${taskName}"`, taskName)

    const runToken = ++this.runSeq
    this.activeRunToken = runToken
    this.pauseGate.reset()
    this.abortController = new AbortController()
    const signal = this.abortController.signal

    this.snapshot = {
      runState: 'running',
      stopping: false,
      pipelineId: entry,
      pipelineName: taskName,
      currentNodeId: entry,
      currentTaskIndex: 0,
      currentTaskName: taskName,
      lastFocusMessage: null,
      queue: [{ taskName: entry, label: taskName, status: 'running' }],
      stepCount: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null
    }
    this.emitSnapshot()

    this.activeRunPromise = this.runSingleTaskWrapped(
      this.pipeline,
      entry,
      taskName,
      signal,
      runToken
    )
    return this.getState()
  }

  async startQueue(request: StartQueueRequest): Promise<WorkflowSnapshot> {
    this.assertCanStart()

    if (!this.projectInterface) {
      throw new Error('尚未加载 ProjectInterface 配置，无法启动任务队列')
    }

    if (request.tasks.length === 0) {
      throw new Error('请至少勾选一个任务后再启动')
    }

    // 启动前一次性预校验所有任务、选项与 pipeline_override，防止执行到一半才报错
    const taskMap = new Map(this.projectInterface.task.map((t) => [t.name, t]))
    const prepared: PreparedQueueTask[] = []

    for (const item of request.tasks) {
      const taskDef = taskMap.get(item.taskName)
      if (!taskDef) {
        throw new Error(`未找到任务定义: ${item.taskName}`)
      }

      const { overrides, options } = resolveTaskOverrides(
        this.projectInterface,
        taskDef,
        request.globalOptions,
        item.options
      )
      const unknownNodes = findUnknownOverrideNodes(this.pipeline, overrides)
      if (unknownNodes.length > 0) {
        this.emitLog(
          'warn',
          `任务 "${taskDef.name}" 的 pipeline_override 引用了未注册的节点: ${unknownNodes.join(', ')}`,
          undefined,
          taskDef.name
        )
      }
      const runtimePipeline = applyPipelineOverrides(this.pipeline, overrides)
      this.validateEntryNode(runtimePipeline, taskDef.entry, `任务 "${taskDef.name}"`, taskDef.name)

      prepared.push({
        id: item.id,
        taskDef,
        pipeline: runtimePipeline,
        entry: taskDef.entry,
        options
      })

      const maskedOptions = maskSensitiveOptions(this.projectInterface, options)
      this.emitLog(
        'debug',
        `预检通过: ${taskDef.name} (entry=${taskDef.entry}, options=${JSON.stringify(maskedOptions)})`,
        taskDef.entry,
        taskDef.name
      )
    }

    const runToken = ++this.runSeq
    this.activeRunToken = runToken
    this.pauseGate.reset()
    this.abortController = new AbortController()
    const signal = this.abortController.signal

    const initialQueue: QueueTaskStatus[] = prepared.map(({ id, taskDef }) => ({
      id,
      taskName: taskDef.name,
      label: taskDef.label ?? taskDef.name,
      status: 'pending'
    }))

    this.snapshot = {
      runState: 'running',
      stopping: false,
      pipelineId: prepared[0].entry,
      pipelineName: prepared[0].taskDef.label ?? prepared[0].taskDef.name,
      currentNodeId: null,
      currentTaskIndex: 0,
      currentTaskName: prepared[0].taskDef.name,
      lastFocusMessage: null,
      queue: initialQueue,
      stepCount: 0,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null
    }
    this.emitSnapshot()

    this.activeRunPromise = this.runQueue(prepared, signal, runToken)
    return this.getState()
  }

  pause(): WorkflowSnapshot {
    if (this.snapshot.runState !== 'running') {
      return this.getState()
    }
    this.pauseGate.pause()
    this.snapshot.runState = 'paused'
    this.emitSnapshot()
    this.emitEvent({
      type: 'flow:paused',
      pipelineId: this.snapshot.pipelineId ?? '',
      taskName: this.snapshot.currentTaskName ?? undefined,
      nodeId: this.snapshot.currentNodeId ?? undefined,
      message: '任务流已暂停，等待人工确认或恢复'
    })
    this.emitLog(
      'warn',
      '任务流已暂停',
      this.snapshot.currentNodeId ?? undefined,
      this.snapshot.currentTaskName ?? undefined
    )
    return this.getState()
  }

  resume(): WorkflowSnapshot {
    if (this.snapshot.runState !== 'paused') {
      return this.getState()
    }
    this.pauseGate.resume()
    this.snapshot.runState = 'running'
    this.emitSnapshot()
    this.emitEvent({
      type: 'flow:resumed',
      pipelineId: this.snapshot.pipelineId ?? '',
      taskName: this.snapshot.currentTaskName ?? undefined,
      nodeId: this.snapshot.currentNodeId ?? undefined,
      message: '任务流已恢复执行'
    })
    this.emitLog(
      'info',
      '任务流已恢复执行',
      this.snapshot.currentNodeId ?? undefined,
      this.snapshot.currentTaskName ?? undefined
    )
    return this.getState()
  }

  stop(): WorkflowSnapshot {
    if (this.abortController && !this.abortController.signal.aborted) {
      this.abortController.abort()
    }
    this.pauseGate.reset()
    if (this.snapshot.runState === 'running' || this.snapshot.runState === 'paused') {
      this.snapshot.runState = 'stopped'
      this.snapshot.stopping = this.activeRunPromise !== null
      this.snapshot.finishedAt = new Date().toISOString()
      for (const item of this.snapshot.queue) {
        if (item.status === 'running' || item.status === 'pending') {
          item.status = 'stopped'
        }
      }
      this.emitSnapshot()
      this.emitLog(
        'warn',
        '已发送停止信号',
        this.snapshot.currentNodeId ?? undefined,
        this.snapshot.currentTaskName ?? undefined
      )
    }
    return this.getState()
  }

  private assertCanStart(): void {
    if (this.snapshot.runState === 'running' || this.snapshot.runState === 'paused') {
      throw new Error('当前已有任务流正在运行，请先停止后再启动')
    }
    if (this.activeRunPromise !== null) {
      throw new Error('上一任务流正在停止清理中，请等待当前操作结束后再启动')
    }
  }

  private finishRun(runToken: number): void {
    if (this.activeRunToken !== runToken) return
    this.activeRunToken = null
    this.activeRunPromise = null
    this.abortController = null
    this.snapshot.stopping = false
    this.pauseGate.reset()
  }

  private async runSingleTaskWrapped(
    pipeline: Pipeline,
    entry: string,
    taskName: string,
    signal: AbortSignal,
    runToken: number
  ): Promise<void> {
    const queueState: WorkflowDataStore = {}
    try {
      await this.runTaskInstance(pipeline, entry, taskName, {}, queueState, signal)
      throwIfAborted(signal)
      if (this.activeRunToken !== runToken) return
      this.snapshot.queue[0].status = 'completed'
      this.snapshot.runState = 'completed'
      this.snapshot.currentNodeId = null
      this.snapshot.finishedAt = new Date().toISOString()
      this.finishRun(runToken)
      this.emitSnapshot()
      this.emitEvent({
        type: 'flow:done',
        pipelineId: entry,
        taskName,
        message: `任务 "${taskName}" 执行完成`
      })
      this.emitLog('info', `任务 "${taskName}" 执行完成`, undefined, taskName)
    } catch (error) {
      if (this.activeRunToken !== runToken) return
      if (error instanceof WorkflowAbortedError || signal.aborted) {
        this.snapshot.queue[0].status = 'stopped'
        this.snapshot.runState = 'stopped'
        this.snapshot.finishedAt = new Date().toISOString()
        this.finishRun(runToken)
        this.emitSnapshot()
        this.emitEvent({
          type: 'flow:done',
          pipelineId: entry,
          taskName,
          message: '任务流已停止'
        })
        this.emitLog('warn', '任务流已停止', undefined, taskName)
      } else {
        const errMsg = error instanceof Error ? error.message : String(error)
        const isBusinessFail = error instanceof WorkflowTaskTerminateSignal
        this.snapshot.queue[0].status = 'failed'
        this.snapshot.queue[0].error = errMsg
        this.snapshot.runState = 'error'
        this.snapshot.error = errMsg
        this.snapshot.finishedAt = new Date().toISOString()
        this.finishRun(runToken)
        this.emitSnapshot()
        this.emitEvent({
          type: 'flow:done',
          pipelineId: entry,
          taskName,
          nodeId: this.snapshot.currentNodeId ?? undefined,
          message: isBusinessFail ? `任务流失败: ${errMsg}` : `任务流异常终止: ${errMsg}`
        })
        this.emitLog(
          'error',
          isBusinessFail ? `任务流失败: ${errMsg}` : `任务流异常终止: ${errMsg}`,
          this.snapshot.currentNodeId ?? undefined,
          taskName
        )
      }
    } finally {
      this.finishRun(runToken)
    }
  }

  private async runQueue(
    prepared: PreparedQueueTask[],
    signal: AbortSignal,
    runToken: number
  ): Promise<void> {
    this.emitEvent({
      type: 'queue:start',
      pipelineId: prepared[0].entry,
      message: `开始执行任务队列（共 ${prepared.length} 项）`
    })
    this.emitLog('info', `开始执行任务队列（共 ${prepared.length} 项）`)

    const queueState: WorkflowDataStore = {}

    try {
      for (let i = 0; i < prepared.length; i += 1) {
        await this.pauseGate.waitIfPaused(signal)
        throwIfAborted(signal)

        const { taskDef, pipeline, entry, options } = prepared[i]
        const label = taskDef.label ?? taskDef.name

        this.snapshot.currentTaskIndex = i
        this.snapshot.currentTaskName = taskDef.name
        this.snapshot.pipelineId = entry
        this.snapshot.pipelineName = label
        this.snapshot.currentNodeId = entry
        this.snapshot.queue[i].status = 'running'
        this.emitSnapshot()

        this.emitEvent({
          type: 'task:start',
          pipelineId: entry,
          taskName: taskDef.name,
          nodeId: entry,
          message: `[${i + 1}/${prepared.length}] 开始任务: ${label}`
        })
        this.emitLog(
          'info',
          `[${i + 1}/${prepared.length}] 开始任务: ${label}`,
          entry,
          taskDef.name
        )

        await this.runTaskInstance(pipeline, entry, taskDef.name, options, queueState, signal)
        throwIfAborted(signal)
        this.snapshot.queue[i].status = 'completed'
        this.emitSnapshot()
        this.emitEvent({
          type: 'task:done',
          pipelineId: entry,
          taskName: taskDef.name,
          message: `任务完成: ${label}`
        })
        this.emitLog('info', `任务完成: ${label}`, undefined, taskDef.name)
      }

      if (this.activeRunToken !== runToken) return
      this.snapshot.currentNodeId = null
      this.snapshot.currentTaskName = null
      this.snapshot.currentTaskIndex = -1
      this.snapshot.finishedAt = new Date().toISOString()
      this.snapshot.runState = 'completed'
      this.finishRun(runToken)
      this.emitSnapshot()
      this.emitEvent({
        type: 'queue:done',
        pipelineId: prepared[0].entry,
        message: `任务队列全部完成（共 ${prepared.length} 项）`
      })
      this.emitLog('info', `任务队列全部完成（共 ${prepared.length} 项）`)
    } catch (error) {
      if (this.activeRunToken !== runToken) return
      if (error instanceof WorkflowAbortedError || signal.aborted) {
        for (const item of this.snapshot.queue) {
          if (item.status === 'pending' || item.status === 'running') {
            item.status = 'stopped'
          }
        }
        this.snapshot.runState = 'stopped'
        this.snapshot.finishedAt = new Date().toISOString()
        this.finishRun(runToken)
        this.emitSnapshot()
        this.emitEvent({
          type: 'queue:done',
          pipelineId: prepared[0].entry,
          message: '任务队列已停止'
        })
        this.emitLog('warn', '任务队列已停止')
      } else {
        const errMsg = error instanceof Error ? error.message : String(error)
        const isBusinessFail = error instanceof WorkflowTaskTerminateSignal
        const { queue, currentTaskIndex, currentNodeId } = this.snapshot
        const task = queue[currentTaskIndex]
        task.status = 'failed'
        task.error = errMsg
        for (let i = currentTaskIndex + 1; i < queue.length; i += 1) {
          queue[i].status = 'skipped'
        }
        this.snapshot.runState = 'error'
        this.snapshot.error = errMsg
        this.snapshot.finishedAt = new Date().toISOString()
        this.finishRun(runToken)
        this.emitSnapshot()

        const taskMessage = `任务失败: ${task.label} (${errMsg})`
        this.emitEvent({
          type: 'task:error',
          pipelineId: prepared[currentTaskIndex].entry,
          taskName: task.taskName,
          nodeId: currentNodeId ?? undefined,
          message: taskMessage
        })
        this.emitLog('error', taskMessage, currentNodeId ?? undefined, task.taskName)

        const queueMessage = isBusinessFail ? '队列因任务失败中止' : `任务队列异常终止: ${errMsg}`
        this.emitEvent({
          type: 'queue:done',
          pipelineId: prepared[0].entry,
          message: queueMessage
        })
        this.emitLog(isBusinessFail ? 'warn' : 'error', queueMessage)
      }
    } finally {
      this.finishRun(runToken)
    }
  }

  private validateEntryNode(
    pipeline: Pipeline,
    entry: string,
    ownerLabel: string,
    taskName: string
  ): void {
    const entryNode = pipeline[entry]
    if (!entryNode) {
      const msg = `${ownerLabel} 的入口节点 "${entry}" 不存在`
      this.emitLog('error', msg, entry, taskName)
      throw new Error(msg)
    }
    if (entryNode.recognize !== undefined) {
      const msg = `${ownerLabel} 的入口节点 "${entry}" 不允许配置 recognize`
      this.emitLog('error', msg, entry, taskName)
      throw new Error(msg)
    }
  }

  private async runTaskInstance(
    pipeline: Pipeline,
    entry: string,
    taskName: string,
    options: OptionValueMap,
    queueState: WorkflowDataStore,
    signal: AbortSignal
  ): Promise<void> {
    this.validateEntryNode(pipeline, entry, `任务 "${taskName}"`, taskName)

    const state: WorkflowDataStore = {}
    const nodeStates = new Map<string, WorkflowDataStore>()
    const visitCounts = new Map<string, number>()

    const getNodeState = (id: string): WorkflowDataStore => {
      let store = nodeStates.get(id)
      if (!store) {
        store = {}
        nodeStates.set(id, store)
      }
      return store
    }

    this.emitEvent({
      type: 'flow:start',
      pipelineId: entry,
      taskName,
      nodeId: entry,
      message: `开始执行任务: ${taskName}`
    })
    this.emitLog('info', `开始执行任务: ${taskName}`, entry, taskName)

    let currentNodeId: string | null = entry
    let currentMatch: RecognitionResult = { matched: true, reason: 'entry' }

    try {
      while (currentNodeId !== null) {
        await this.pauseGate.waitIfPaused(signal)
        throwIfAborted(signal)

        const node: PipelineNode | undefined = pipeline[currentNodeId]
        if (!node) {
          throw new Error(`节点 "${currentNodeId}" 未在 Pipeline 中定义`)
        }

        const visits = (visitCounts.get(currentNodeId) ?? 0) + 1
        const maxVisits = node.maxVisits ?? DEFAULT_MAX_VISITS
        if (visits > maxVisits) {
          throw new Error(`节点 "${currentNodeId}" 访问次数超过上限 (${maxVisits})，疑似死循环`)
        }
        visitCounts.set(currentNodeId, visits)

        this.snapshot.currentNodeId = currentNodeId
        this.snapshot.stepCount += 1
        this.emitSnapshot()

        const displayName = node.name ? `${node.name} (${currentNodeId})` : currentNodeId
        const visitSuffix = visits > 1 ? ` (第 ${visits} 次)` : ''
        this.emitEvent({
          type: 'node:enter',
          pipelineId: entry,
          taskName,
          nodeId: currentNodeId,
          message: `进入节点 ${displayName}${visitSuffix}`
        })
        this.emitLog('info', `进入节点 ${displayName}${visitSuffix}`, currentNodeId, taskName)

        const ctx = this.createContext(
          entry,
          taskName,
          currentNodeId,
          node.params ?? {},
          options,
          queueState,
          state,
          getNodeState(currentNodeId),
          signal
        )

        this.emitFocus(node, 'onRecognized', ctx, currentMatch)

        let nodeActionError: unknown = null
        try {
          const preDelayMs = node.preDelayMs ?? DEFAULT_PRE_DELAY_MS
          if (preDelayMs > 0) {
            await abortableSleep(preDelayMs, signal)
          }

          await this.runWaitFreezes(node.preWaitFreezes, 'pre', ctx, currentMatch)

          if (node.action) {
            this.emitFocus(node, 'onActionStart', ctx, currentMatch)
            const repeat = Math.max(1, node.repeat ?? 1)
            for (let attempt = 0; attempt < repeat; attempt += 1) {
              await this.pauseGate.waitIfPaused(signal)
              throwIfAborted(signal)
              if (repeat > 1) {
                this.emitLog(
                  'debug',
                  `执行节点动作 (${attempt + 1}/${repeat})`,
                  currentNodeId,
                  taskName
                )
              }
              this.emitEvent({
                type: 'node:action',
                pipelineId: entry,
                taskName,
                nodeId: currentNodeId,
                message: repeat > 1 ? `执行节点动作 (${attempt + 1}/${repeat})` : `执行节点动作`
              })
              await node.action(ctx, currentMatch)
              throwIfAborted(signal)
            }
            this.emitFocus(node, 'onActionSucceeded', ctx, currentMatch)
          }

          const postDelayMs = node.postDelayMs ?? DEFAULT_POST_DELAY_MS
          if (postDelayMs > 0) {
            await abortableSleep(postDelayMs, signal)
          }

          await this.runWaitFreezes(node.postWaitFreezes, 'post', ctx, currentMatch)
          throwIfAborted(signal)
        } catch (error) {
          if (error instanceof WorkflowAbortedError || signal.aborted) {
            throw error
          }
          if (error instanceof WorkflowTaskTerminateSignal) {
            throw error
          }
          nodeActionError = error
        }

        if (nodeActionError) {
          const errMsg =
            nodeActionError instanceof Error ? nodeActionError.message : String(nodeActionError)
          this.emitFocus(node, 'onActionFailed', ctx, currentMatch, errMsg)
          this.emitEvent({
            type: 'node:error',
            pipelineId: entry,
            taskName,
            nodeId: currentNodeId,
            message: `节点动作执行失败: ${errMsg}`
          })
          this.emitLog('error', `节点动作失败: ${errMsg}`, currentNodeId, taskName)

          const { target: fallback } = await this.resolveCandidate(
            pipeline,
            entry,
            taskName,
            node.onError ?? [],
            options,
            queueState,
            state,
            getNodeState,
            signal,
            0,
            DEFAULT_RATE_LIMIT_MS
          )
          if (!fallback) {
            if ((node.onError ?? []).length > 0) {
              this.emitLog(
                'warn',
                `节点 ${displayName} 的异常兜底候选 [${(node.onError ?? []).join(', ')}] 均未命中，终止任务`,
                currentNodeId,
                taskName
              )
            }
            throw nodeActionError
          }
          this.emitTransition(entry, taskName, currentNodeId, fallback.nodeId, '异常兜底跳转')
          currentNodeId = fallback.nodeId
          currentMatch = fallback.match
          continue
        }

        const nextIds = node.next ?? []
        if (nextIds.length === 0) {
          throwIfAborted(signal)
          this.emitLog(
            'info',
            `节点 ${displayName} 无后继节点，流程正常结束`,
            currentNodeId,
            taskName
          )
          break
        }

        const timeoutMs = node.timeoutMs ?? DEFAULT_TIMEOUT_MS
        const rateLimitMs = node.rateLimitMs ?? DEFAULT_RATE_LIMIT_MS

        const { target: nextTarget, lastReasons } = await this.resolveCandidate(
          pipeline,
          entry,
          taskName,
          nextIds,
          options,
          queueState,
          state,
          getNodeState,
          signal,
          timeoutMs,
          rateLimitMs
        )

        if (nextTarget) {
          this.emitTransition(
            entry,
            taskName,
            currentNodeId,
            nextTarget.nodeId,
            nextTarget.match.reason ?? '条件命中'
          )
          currentNodeId = nextTarget.nodeId
          currentMatch = nextTarget.match
          continue
        }

        // next 识别超时，尝试 onError
        const detail = lastReasons.length > 0 ? `（最近识别结果: ${lastReasons.join('; ')}）` : ''
        const timeoutMsg = `等待后继节点 [${nextIds.join(', ')}] 超时 (${timeoutMs}ms)${detail}`
        this.emitFocus(node, 'onTimeout', ctx, currentMatch, timeoutMsg)
        this.emitEvent({
          type: 'node:error',
          pipelineId: entry,
          taskName,
          nodeId: currentNodeId,
          message: timeoutMsg
        })
        this.emitLog('warn', timeoutMsg, currentNodeId, taskName)

        const { target: fallback } = await this.resolveCandidate(
          pipeline,
          entry,
          taskName,
          node.onError ?? [],
          options,
          queueState,
          state,
          getNodeState,
          signal,
          0,
          rateLimitMs
        )
        if (!fallback) {
          if ((node.onError ?? []).length > 0) {
            this.emitLog(
              'warn',
              `节点 ${displayName} 的超时兜底候选 [${(node.onError ?? []).join(', ')}] 均未命中，终止任务`,
              currentNodeId,
              taskName
            )
          }
          throw new Error(timeoutMsg)
        }
        this.emitTransition(entry, taskName, currentNodeId, fallback.nodeId, '超时兜底跳转')
        currentNodeId = fallback.nodeId
        currentMatch = fallback.match
      }
    } catch (error) {
      if (error instanceof WorkflowTaskTerminateSignal && error.status === 'completed') {
        const nodeId = this.snapshot.currentNodeId ?? currentNodeId ?? entry
        const nodeName = pipeline[nodeId]?.name
        const displayName = nodeName ? `${nodeName} (${nodeId})` : nodeId
        const msg = error.reason
          ? `节点 ${displayName} 主动结束任务: ${error.reason}`
          : `节点 ${displayName} 主动结束任务`
        this.emitLog('info', msg, nodeId, taskName)
        return
      }
      throw error
    }
  }

  private async resolveCandidate(
    pipeline: Pipeline,
    entry: string,
    taskName: string,
    candidateIds: string[],
    options: OptionValueMap,
    queueState: WorkflowDataStore,
    state: WorkflowDataStore,
    getNodeState: (nodeId: string) => WorkflowDataStore,
    signal: AbortSignal,
    timeoutMs: number,
    rateLimitMs: number
  ): Promise<{
    target: TransitionTarget<WorkflowDataStore> | null
    lastReasons: string[]
  }> {
    if (candidateIds.length === 0) return { target: null, lastReasons: [] }

    let deadline = Date.now() + Math.max(0, timeoutMs)
    const reasonMap = new Map<string, string>()

    while (true) {
      if (this.pauseGate.isPaused()) {
        const pausedAt = Date.now()
        await this.pauseGate.waitIfPaused(signal)
        const pausedMs = Date.now() - pausedAt
        deadline += pausedMs
        this.emitLog(
          'debug',
          `识别轮询因暂停顺延超时窗口 (+${pausedMs}ms)`,
          this.snapshot.currentNodeId ?? undefined,
          taskName
        )
      }
      throwIfAborted(signal)

      for (const candidateId of candidateIds) {
        const candidateNode = pipeline[candidateId]
        if (!candidateNode) {
          throw new Error(`候选节点 "${candidateId}" 未定义`)
        }

        const ctx = this.createContext(
          entry,
          taskName,
          candidateId,
          candidateNode.params ?? {},
          options,
          queueState,
          state,
          getNodeState(candidateId),
          signal
        )
        let match: RecognitionResult
        if (candidateNode.recognize) {
          try {
            match = await candidateNode.recognize(ctx)
          } catch (error) {
            if (
              error instanceof WorkflowAbortedError ||
              error instanceof WorkflowTaskTerminateSignal ||
              signal.aborted
            ) {
              throw error
            }
            const errMsg = error instanceof Error ? error.message : String(error)
            this.emitLog(
              'warn',
              `候选节点 "${candidateId}" 识别异常，将在本轮视为未命中: ${errMsg}`,
              candidateId,
              taskName
            )
            match = { matched: false, reason: `识别异常: ${errMsg}` }
          }
        } else {
          match = { matched: true, reason: '无前置识别条件，直接命中' }
        }

        if (match.matched) {
          this.emitEvent({
            type: 'node:recognize',
            pipelineId: entry,
            taskName,
            nodeId: candidateId,
            message: `识别命中 ${candidateId}${match.reason ? `: ${match.reason}` : ''}`
          })
          return {
            target: { nodeId: candidateId, node: candidateNode, match },
            lastReasons: []
          }
        }
        if (match.reason) {
          reasonMap.set(candidateId, `${candidateId}: ${match.reason}`)
        }
      }

      const remainingMs = deadline - Date.now()
      if (remainingMs <= 0) {
        return { target: null, lastReasons: Array.from(reasonMap.values()) }
      }

      await abortableSleep(Math.min(rateLimitMs, remainingMs), signal)
    }
  }

  private createContext(
    pipelineId: string,
    taskName: string,
    nodeId: string,
    params: Record<string, unknown>,
    options: OptionValueMap,
    queueState: WorkflowDataStore,
    state: Record<string, unknown>,
    nodeState: WorkflowDataStore,
    signal: AbortSignal
  ): TaskContext<Record<string, unknown>> {
    return {
      pipelineId,
      taskName,
      nodeId,
      session: this.sessionState,
      queue: queueState,
      state,
      nodeState,
      params,
      options,
      browser: this.browserSession,
      signal,
      log: (level, message) => this.emitLog(level, message, nodeId, taskName),
      pauseForManual: async (reason: string) => {
        throwIfAborted(signal)
        this.pauseGate.pause()
        this.snapshot.runState = 'paused'
        this.emitSnapshot()
        this.emitEvent({
          type: 'flow:paused',
          pipelineId,
          taskName,
          nodeId,
          message: reason
        })
        this.emitLog('warn', `等待人工介入: ${reason}`, nodeId, taskName)
        await this.pauseGate.waitIfPaused(signal)
      },
      stopTask: (reason?: string): never => {
        throw new WorkflowTaskTerminateSignal('completed', reason)
      },
      failTask: (reason: string): never => {
        throw new WorkflowTaskTerminateSignal('failed', reason)
      },
      requirePage: () => this.browser.requireActivePage()
    }
  }

  private async runWaitFreezes(
    config: WaitFreezesConfig | undefined,
    phase: 'pre' | 'post',
    ctx: TaskContext,
    match: RecognitionResult
  ): Promise<void> {
    if (config === undefined || config === false) {
      return
    }
    let options: WaitFreezesOptions
    if (config === true) {
      options = {}
    } else if (typeof config === 'number') {
      if (config <= 0) {
        return
      }
      options = { quietMs: config }
    } else {
      options = config
    }

    await this.pauseGate.waitIfPaused(ctx.signal)
    throwIfAborted(ctx.signal)

    const label = phase === 'pre' ? '执行动作前' : '执行动作后'
    ctx.log('info', `${label}等待 DOM 稳定...`)
    await Actions.waitForDomStable({ ...options, pauseGate: this.pauseGate })(ctx, match)
    ctx.log('info', `${label} DOM 已稳定`)
  }

  private emitFocus(
    node: PipelineNode,
    hook: FocusHookName,
    ctx: TaskContext<WorkflowDataStore>,
    match: RecognitionResult,
    error?: string
  ): void {
    const entry = resolveFocusEntry(node.focus, hook, Boolean(node.action))
    if (!entry) return
    const rendered = formatFocusMessage(entry.message, {
      name: node.name ?? ctx.nodeId,
      nodeId: ctx.nodeId,
      taskName: ctx.taskName,
      state: ctx.state,
      params: ctx.params,
      match,
      error
    })
    this.snapshot.lastFocusMessage = rendered
    this.emitSnapshot()
    this.emitEvent({
      type: 'node:focus',
      pipelineId: ctx.pipelineId,
      taskName: ctx.taskName,
      nodeId: ctx.nodeId,
      message: rendered
    })
    this.emitLog(entry.level, rendered, ctx.nodeId, ctx.taskName)
  }

  private emitTransition(
    pipelineId: string,
    taskName: string,
    fromNodeId: string,
    toNodeId: string,
    reason: string
  ): void {
    this.emitEvent({
      type: 'node:transition',
      pipelineId,
      taskName,
      nodeId: fromNodeId,
      targetNodeId: toNodeId,
      message: `${fromNodeId} -> ${toNodeId} (${reason})`
    })
    this.emitLog('info', `节点流转: ${fromNodeId} -> ${toNodeId} (${reason})`, fromNodeId, taskName)
  }

  private emitSnapshot(): void {
    this.emit('state', this.getState())
  }

  private emitEvent(event: Omit<WorkflowEvent, 'timestamp'>): void {
    this.emit('event', {
      ...event,
      timestamp: new Date().toISOString()
    } satisfies WorkflowEvent)
  }

  private emitLog(level: LogLevel, message: string, nodeId?: string, taskName?: string): void {
    this.emit('log', {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      level,
      source: 'workflow',
      taskName,
      nodeId,
      message
    } satisfies LogEntry)
  }
}
