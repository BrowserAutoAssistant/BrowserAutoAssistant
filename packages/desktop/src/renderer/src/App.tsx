import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import AlertCircle from 'lucide-react/icons/alert-circle'
import Pause from 'lucide-react/icons/pause'
import Play from 'lucide-react/icons/play'
import Square from 'lucide-react/icons/square'
import X from 'lucide-react/icons/x'
import type {
  OptionValue,
  OptionValueMap,
  PresetDefinition,
  QueueTaskStatus,
  ResolvedProjectInterface,
  SavedTask,
  UserWorkflowConfig
} from '@shared/interface'
import type {
  AppMeta,
  BrowserStatus,
  PipelineSummary,
  WorkflowRunState,
  WorkflowSnapshot
} from '@shared/ipc'
import { BrowserControllerPanel } from './components/BrowserControllerPanel'
import { GlobalOptionsSection } from './components/GlobalOptionsSection'
import { LogConsolePanel } from './components/LogConsolePanel'
import { TaskQueuePanel } from './components/TaskQueuePanel'
import {
  createSavedTask,
  createSavedTasksFromPreset,
  generateTaskId,
  migrateConfigToSavedTasks,
  sanitizeOptionValues
} from './utils/taskQueueHelpers'
import { formatFrontendError, frontendLogger } from './utils/logger'

const INITIAL_BROWSER_STATUS: BrowserStatus = {
  state: 'disconnected',
  mode: null,
  browserName: null,
  executablePath: null,
  cdpEndpoint: null,
  pages: [],
  activePageIndex: 0,
  error: null
}

const INITIAL_WORKFLOW_SNAPSHOT: WorkflowSnapshot = {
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

const WORKFLOW_STATE_LABEL: Record<WorkflowRunState, string> = {
  idle: '空闲',
  running: '执行中',
  paused: '已暂停',
  completed: '已完成',
  stopped: '已停止',
  error: '异常'
}

const BROWSER_INDICATOR_STYLE: Record<BrowserStatus['state'], { text: string; dot: string }> = {
  disconnected: { text: 'text-ink-secondary', dot: 'bg-ink-muted' },
  connecting: { text: 'text-ink-secondary', dot: 'bg-run' },
  connected: { text: 'text-ok', dot: 'bg-ok' },
  error: { text: 'text-err', dot: 'bg-err' }
}

const WORKFLOW_INDICATOR_STYLE: Record<WorkflowRunState, { text: string; dot: string }> = {
  idle: { text: 'text-ink-secondary', dot: 'bg-ink-muted' },
  running: { text: 'text-run', dot: 'bg-run' },
  paused: { text: 'text-warn', dot: 'bg-warn' },
  completed: { text: 'text-ok', dot: 'bg-ok' },
  stopped: { text: 'text-ink-secondary', dot: 'bg-ink-muted' },
  error: { text: 'text-err', dot: 'bg-err' }
}

function App(): React.JSX.Element {
  const [appMeta, setAppMeta] = useState<AppMeta | null>(null)
  const [browserStatus, setBrowserStatus] = useState<BrowserStatus>(INITIAL_BROWSER_STATUS)

  const [pipelines, setPipelines] = useState<PipelineSummary[]>([])
  const [selectedPipelineId, setSelectedPipelineId] = useState<string>('')

  const [projectInterface, setProjectInterface] = useState<ResolvedProjectInterface | null>(null)
  const [selectedTasks, setSelectedTasks] = useState<SavedTask[]>([])
  const [activePreset, setActivePreset] = useState<string>('')
  const [globalOptions, setGlobalOptions] = useState<OptionValueMap>({})
  const [configLoaded, setConfigLoaded] = useState<boolean>(false)

  const [workflowState, setWorkflowState] = useState<WorkflowSnapshot>(INITIAL_WORKFLOW_SNAPSHOT)
  const [workflowError, setWorkflowError] = useState<string | null>(null)

  const saveTimerRef = useRef<number | null>(null)
  const skipInitialSaveRef = useRef(true)

  const selectedPipeline = useMemo(
    () => pipelines.find((item) => item.id === selectedPipelineId) ?? null,
    [pipelines, selectedPipelineId]
  )

  const queueStatuses = useMemo(() => {
    const map = new Map<string, QueueTaskStatus>()
    for (const item of workflowState.queue) {
      if (item.id) {
        map.set(item.id, item)
      }
    }
    return map
  }, [workflowState.queue])

  useEffect(() => {
    let cancelled = false

    void (async () => {
      frontendLogger.debug('system', '开始初始化加载应用状态')
      try {
        const [meta, status, pipelineList, iface, savedConfig, wfState] = await Promise.all([
          window.api.getAppMeta(),
          window.api.browser.getStatus(),
          window.api.workflow.listPipelines(),
          window.api.workflow.getInterface(),
          window.api.workflow.getConfig(),
          window.api.workflow.getState()
        ])
        if (cancelled) return

        setAppMeta(meta)
        frontendLogger.setAppName(meta.name)
        document.title = meta.name

        setBrowserStatus(status)
        setPipelines(pipelineList)
        if (pipelineList.length > 0) {
          setSelectedPipelineId(pipelineList[0].id)
        }

        let restoredTaskCount = 0
        if (iface) {
          setProjectInterface(iface)
          const restored = migrateConfigToSavedTasks(iface, savedConfig)
          restoredTaskCount = restored.length
          setSelectedTasks(restored)
          setGlobalOptions(
            sanitizeOptionValues(iface.global_option, iface.option, savedConfig?.globalOptions)
          )
          if (savedConfig) {
            setActivePreset(savedConfig.activePreset ?? '')
          }
        }
        setConfigLoaded(true)
        setWorkflowState(wfState)

        frontendLogger.info(
          'system',
          `初始化完成: 浏览器状态=${status.state}，流水线 ${pipelineList.length} 条，队列任务 ${restoredTaskCount} 项`
        )
      } catch (error) {
        if (cancelled) return
        const msg = formatFrontendError(error)
        setWorkflowError(`初始化加载失败: ${msg}`)
        frontendLogger.error('system', `初始化加载失败: ${msg}`, { ui: true })
      }
    })()

    const unsubBrowser = window.api.browser.onStatusChanged((status) => {
      setBrowserStatus(status)
    })

    const unsubWorkflowState = window.api.workflow.onStateChanged((snapshot) => {
      setWorkflowState(snapshot)
      if (snapshot.runState === 'running' || snapshot.error) {
        setWorkflowError(null)
      }
    })

    return () => {
      cancelled = true
      unsubBrowser()
      unsubWorkflowState()
    }
  }, [])

  // 防抖持久化任务配置
  useEffect(() => {
    if (!configLoaded || !projectInterface) return
    if (skipInitialSaveRef.current) {
      skipInitialSaveRef.current = false
      return
    }
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current)
    }
    saveTimerRef.current = window.setTimeout(() => {
      const payload: UserWorkflowConfig = {
        activePreset: activePreset || undefined,
        selectedTasks,
        globalOptions
      }
      void window.api.workflow
        .saveConfig(payload)
        .then(() => {
          frontendLogger.debug('system', `已自动保存任务配置（${selectedTasks.length} 项任务）`)
        })
        .catch((error) => {
          const msg = formatFrontendError(error)
          setWorkflowError(`保存配置失败: ${msg}`)
          frontendLogger.error('system', `保存配置失败: ${msg}`, { ui: false })
        })
    }, 250)
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current)
      }
    }
  }, [configLoaded, projectInterface, activePreset, selectedTasks, globalOptions])

  const handleApplyPreset = useCallback(
    (preset: PresetDefinition): void => {
      if (!projectInterface) return
      const tasks = createSavedTasksFromPreset(projectInterface, preset)
      setActivePreset(preset.name)
      setSelectedTasks(tasks)
      frontendLogger.info(
        'workflow',
        `已应用预设「${preset.label ?? preset.name}」（共 ${tasks.length} 项任务）`,
        { ui: true }
      )
    },
    [projectInterface]
  )

  const handleAddTask = useCallback(
    (taskName: string): void => {
      if (!projectInterface) return
      const taskDef = projectInterface.task.find((t) => t.name === taskName)
      if (!taskDef) return
      setActivePreset('')
      setSelectedTasks((prev) => [...prev, createSavedTask(taskDef, projectInterface.option)])
      frontendLogger.debug('workflow', `添加任务到队列: ${taskDef.label ?? taskDef.name}`, {
        taskName: taskDef.name
      })
    },
    [projectInterface]
  )

  const handleDuplicateTask = useCallback((taskId: string): void => {
    setActivePreset('')
    setSelectedTasks((prev) => {
      const idx = prev.findIndex((item) => item.id === taskId)
      if (idx === -1) return prev
      const source = prev[idx]
      const copy: SavedTask = {
        ...source,
        id: generateTaskId(),
        options: structuredClone(source.options)
      }
      frontendLogger.debug('workflow', `复制队列任务: ${source.customName ?? source.taskName}`, {
        taskName: source.taskName
      })
      const next = [...prev]
      next.splice(idx + 1, 0, copy)
      return next
    })
  }, [])

  const handleToggleTaskEnabled = useCallback((taskId: string): void => {
    setActivePreset('')
    setSelectedTasks((prev) =>
      prev.map((item) => (item.id === taskId ? { ...item, enabled: !item.enabled } : item))
    )
  }, [])

  const handleToggleTaskExpanded = useCallback((taskId: string): void => {
    setSelectedTasks((prev) =>
      prev.map((item) => (item.id === taskId ? { ...item, expanded: !item.expanded } : item))
    )
  }, [])

  const handleRenameTask = useCallback((taskId: string, customName: string): void => {
    setSelectedTasks((prev) =>
      prev.map((item) =>
        item.id === taskId ? { ...item, customName: customName || undefined } : item
      )
    )
  }, [])

  const handleMoveTask = useCallback((taskId: string, direction: 'up' | 'down'): void => {
    setActivePreset('')
    setSelectedTasks((prev) => {
      const idx = prev.findIndex((item) => item.id === taskId)
      if (idx === -1) return prev
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1
      if (targetIdx < 0 || targetIdx >= prev.length) return prev
      const next = [...prev]
      const [moved] = next.splice(idx, 1)
      next.splice(targetIdx, 0, moved)
      return next
    })
  }, [])

  const handleReorderTask = useCallback((fromIndex: number, toIndex: number): void => {
    setActivePreset('')
    setSelectedTasks((prev) => {
      if (
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= prev.length ||
        toIndex >= prev.length ||
        fromIndex === toIndex
      ) {
        return prev
      }
      const next = [...prev]
      const [moved] = next.splice(fromIndex, 1)
      next.splice(toIndex, 0, moved)
      frontendLogger.debug('workflow', `拖拽重排任务顺序: #${fromIndex + 1} -> #${toIndex + 1}`)
      return next
    })
  }, [])

  const handleRemoveTask = useCallback((taskId: string): void => {
    setActivePreset('')
    setSelectedTasks((prev) => {
      const target = prev.find((item) => item.id === taskId)
      if (target) {
        frontendLogger.debug('workflow', `移出队列任务: ${target.customName ?? target.taskName}`, {
          taskName: target.taskName
        })
      }
      return prev.filter((item) => item.id !== taskId)
    })
  }, [])

  const handleSelectAll = useCallback((enabled: boolean): void => {
    setActivePreset('')
    setSelectedTasks((prev) => prev.map((item) => ({ ...item, enabled })))
    frontendLogger.debug('workflow', enabled ? '已全选启用队列任务' : '已取消启用全部队列任务')
  }, [])

  const handleCollapseAll = useCallback((expanded: boolean): void => {
    setSelectedTasks((prev) => prev.map((item) => ({ ...item, expanded })))
  }, [])

  const handleClearQueue = useCallback((): void => {
    setActivePreset('')
    setSelectedTasks([])
    frontendLogger.info('workflow', '已清空任务队列')
  }, [])

  const handleChangeTaskOption = useCallback(
    (taskId: string, optionKey: string, value: OptionValue): void => {
      setActivePreset('')
      setSelectedTasks((prev) =>
        prev.map((item) =>
          item.id === taskId
            ? {
                ...item,
                options: {
                  ...item.options,
                  [optionKey]: value
                }
              }
            : item
        )
      )
    },
    []
  )

  const handleChangeGlobalOption = useCallback((optionKey: string, value: OptionValue): void => {
    setGlobalOptions((prev) => ({
      ...prev,
      [optionKey]: value
    }))
  }, [])

  const handleStartQueue = useCallback(async (): Promise<void> => {
    if (!projectInterface) return
    setWorkflowError(null)
    const orderedQueue = selectedTasks
      .filter((item) => item.enabled)
      .map((item) => ({
        id: item.id,
        taskName: item.taskName,
        options: item.options
      }))
    frontendLogger.debug(
      'workflow',
      `发起运行任务队列（${orderedQueue.length} 项: ${orderedQueue.map((t) => t.taskName).join(', ')}）`
    )
    try {
      const snapshot = await window.api.workflow.startQueue({
        tasks: orderedQueue,
        globalOptions
      })
      setWorkflowState(snapshot)
    } catch (error) {
      const msg = formatFrontendError(error)
      setWorkflowError(msg)
      frontendLogger.error('workflow', `启动任务队列失败: ${msg}`, { ui: false })
    }
  }, [projectInterface, selectedTasks, globalOptions])

  const handleStartWorkflow = useCallback(async (): Promise<void> => {
    if (!selectedPipelineId) return
    setWorkflowError(null)
    frontendLogger.debug('workflow', `发起运行任务流: ${selectedPipelineId}`, {
      taskName: selectedPipelineId
    })
    try {
      const snapshot = await window.api.workflow.start(selectedPipelineId)
      setWorkflowState(snapshot)
    } catch (error) {
      const msg = formatFrontendError(error)
      setWorkflowError(msg)
      frontendLogger.error('workflow', `启动任务流失败 (${selectedPipelineId}): ${msg}`, {
        taskName: selectedPipelineId,
        ui: false
      })
    }
  }, [selectedPipelineId])

  const handlePauseWorkflow = useCallback(async (): Promise<void> => {
    frontendLogger.debug('workflow', '用户点击暂停任务流')
    try {
      const snapshot = await window.api.workflow.pause()
      setWorkflowState(snapshot)
    } catch (error) {
      const msg = formatFrontendError(error)
      setWorkflowError(msg)
      frontendLogger.error('workflow', `暂停任务流失败: ${msg}`, { ui: true })
    }
  }, [])

  const handleResumeWorkflow = useCallback(async (): Promise<void> => {
    frontendLogger.debug('workflow', '用户点击继续任务流')
    try {
      const snapshot = await window.api.workflow.resume()
      setWorkflowState(snapshot)
    } catch (error) {
      const msg = formatFrontendError(error)
      setWorkflowError(msg)
      frontendLogger.error('workflow', `恢复任务流失败: ${msg}`, { ui: true })
    }
  }, [])

  const handleStopWorkflow = useCallback(async (): Promise<void> => {
    frontendLogger.debug('workflow', '用户点击停止任务流')
    try {
      const snapshot = await window.api.workflow.stop()
      setWorkflowState(snapshot)
    } catch (error) {
      const msg = formatFrontendError(error)
      setWorkflowError(msg)
      frontendLogger.error('workflow', `停止任务流失败: ${msg}`, { ui: true })
    }
  }, [])

  const triggerStartQueue = useCallback(() => {
    void handleStartQueue()
  }, [handleStartQueue])

  const triggerPauseWorkflow = useCallback(() => {
    void handlePauseWorkflow()
  }, [handlePauseWorkflow])

  const triggerResumeWorkflow = useCallback(() => {
    void handleResumeWorkflow()
  }, [handleResumeWorkflow])

  const triggerStopWorkflow = useCallback(() => {
    void handleStopWorkflow()
  }, [handleStopWorkflow])

  const isWorkflowRunning = workflowState.runState === 'running'
  const isWorkflowPaused = workflowState.runState === 'paused'
  const isWorkflowStopping = Boolean(workflowState.stopping)
  const isWorkflowBusy = isWorkflowRunning || isWorkflowPaused || isWorkflowStopping
  const activeWorkflowError = workflowError ?? workflowState.error

  const browserIndicator = BROWSER_INDICATOR_STYLE[browserStatus.state]
  const workflowIndicator = WORKFLOW_INDICATOR_STYLE[workflowState.runState]

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-app">
      <header className="bg-chrome shadow-bevel-light flex h-11 flex-none items-center justify-between gap-4 border-b border-line-strong px-4">
        <div className="flex min-w-0 items-center gap-2">
          <span className="bg-metal-silver flex-none rounded-sm border border-line-strong px-[7px] py-[2px] text-[13px] font-bold tracking-[0.04em] text-gunmetal shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_1px_1px_rgba(18,28,44,0.05)]">
            {appMeta?.name ?? projectInterface?.name ?? 'Automation'}
          </span>
          {projectInterface?.label && (
            <>
              <span className="flex-none text-xs text-line-strong" aria-hidden="true">
                /
              </span>
              <span className="truncate text-[12.5px] font-medium text-ink-secondary">
                {projectInterface.label}
              </span>
            </>
          )}
        </div>

        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={`inline-flex flex-none items-center gap-1.5 text-xs font-medium whitespace-nowrap ${browserIndicator.text}`}
          >
            <span className={`size-1.5 flex-none rounded-full ${browserIndicator.dot}`} />
            <span>
              {browserStatus.state === 'connected'
                ? browserStatus.browserName
                  ? `已连接 · ${browserStatus.browserName}`
                  : '已连接浏览器'
                : browserStatus.state === 'connecting'
                  ? '正在连接'
                  : browserStatus.state === 'error'
                    ? '连接异常'
                    : '未连接浏览器'}
            </span>
          </span>
          <span className="h-[13px] w-px flex-none bg-line-strong" aria-hidden="true" />
          <span
            className={`inline-flex min-w-0 max-w-[360px] items-center gap-1.5 text-xs font-medium whitespace-nowrap ${workflowIndicator.text}`}
            title={workflowState.lastFocusMessage ?? undefined}
          >
            <span className={`size-1.5 flex-none rounded-full ${workflowIndicator.dot}`} />
            <span className="min-w-0 truncate">
              {isWorkflowStopping ? '停止中' : WORKFLOW_STATE_LABEL[workflowState.runState]}
              {workflowState.currentTaskName ? ` · ${workflowState.currentTaskName}` : ''}
              {workflowState.lastFocusMessage ? ` · ${workflowState.lastFocusMessage}` : ''}
            </span>
          </span>
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-[316px_minmax(0,1fr)] max-[860px]:grid-cols-[260px_minmax(0,1fr)]">
        {/* 左侧：浏览器连接与标签页侧栏 */}
        <BrowserControllerPanel
          browserStatus={browserStatus}
          onBrowserStatusChange={setBrowserStatus}
        />

        {/* 右侧：主工作区（任务队列 + 底部日志控制台） */}
        <main className="flex min-h-0 min-w-0 flex-col overflow-hidden bg-canvas">
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {projectInterface ? (
              <>
                <GlobalOptionsSection
                  projectInterface={projectInterface}
                  values={globalOptions}
                  disabled={isWorkflowBusy}
                  onChange={handleChangeGlobalOption}
                />
                <TaskQueuePanel
                  projectInterface={projectInterface}
                  selectedTasks={selectedTasks}
                  queueStatuses={queueStatuses}
                  isRunning={isWorkflowRunning}
                  isPaused={isWorkflowPaused}
                  isStopping={isWorkflowStopping}
                  onApplyPreset={handleApplyPreset}
                  onAddTask={handleAddTask}
                  onDuplicateTask={handleDuplicateTask}
                  onToggleTaskEnabled={handleToggleTaskEnabled}
                  onToggleTaskExpanded={handleToggleTaskExpanded}
                  onRenameTask={handleRenameTask}
                  onMoveTask={handleMoveTask}
                  onReorderTask={handleReorderTask}
                  onRemoveTask={handleRemoveTask}
                  onSelectAll={handleSelectAll}
                  onCollapseAll={handleCollapseAll}
                  onClearQueue={handleClearQueue}
                  onChangeTaskOption={handleChangeTaskOption}
                  onStart={triggerStartQueue}
                  onPause={triggerPauseWorkflow}
                  onResume={triggerResumeWorkflow}
                  onStop={triggerStopWorkflow}
                />
              </>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="max-w-[480px] flex-1 p-4">
                  <label className="flex min-w-0 flex-col gap-[5px]">
                    <span className="text-[11.5px] font-semibold text-ink-secondary">
                      任务流水线
                    </span>
                    <select
                      value={selectedPipelineId}
                      onChange={(e) => setSelectedPipelineId(e.target.value)}
                      disabled={isWorkflowBusy}
                    >
                      {pipelines.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                    {selectedPipeline && (
                      <small className="text-[11.5px] leading-[1.4] text-ink-muted">
                        {selectedPipeline.description}
                      </small>
                    )}
                  </label>
                </div>

                <div className="bg-chrome shadow-bevel-light flex h-[46px] flex-none items-center justify-end gap-2 border-t border-line px-4">
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={triggerStopWorkflow}
                    disabled={!isWorkflowRunning && !isWorkflowPaused}
                  >
                    <Square size={13} />
                    停止
                  </button>
                  {isWorkflowPaused ? (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={triggerResumeWorkflow}
                    >
                      <Play size={13} />
                      继续
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={triggerPauseWorkflow}
                      disabled={!isWorkflowRunning}
                    >
                      <Pause size={13} />
                      暂停
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void handleStartWorkflow()}
                    disabled={!selectedPipelineId || isWorkflowBusy}
                  >
                    <Play size={13} />
                    {isWorkflowStopping ? '停止中...' : '启动任务流'}
                  </button>
                </div>
              </div>
            )}

            {activeWorkflowError && (
              <div
                className="mx-4 mb-2.5 flex items-start gap-[7px] rounded-md border border-err-line bg-err-bg px-2.5 py-2 text-xs leading-[1.4] text-err select-text"
                role="alert"
              >
                <AlertCircle size={14} className="mt-0.5 flex-none" />
                <span className="min-w-0 flex-1">{activeWorkflowError}</span>
                {workflowError && (
                  <button
                    type="button"
                    className="inline-flex size-4 flex-none cursor-pointer items-center justify-center rounded-sm text-err/75 hover:bg-err/10 hover:text-err"
                    title="关闭提示"
                    aria-label="关闭提示"
                    onClick={() => setWorkflowError(null)}
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            )}
          </div>

          <LogConsolePanel onExportError={setWorkflowError} />
        </main>
      </div>
    </div>
  )
}

export default App
