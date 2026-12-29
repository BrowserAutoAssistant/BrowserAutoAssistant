import { memo, useCallback, useMemo, useRef, useState } from 'react'
import CheckSquare from 'lucide-react/icons/check-square'
import ChevronsDownUp from 'lucide-react/icons/chevrons-down-up'
import ChevronsUpDown from 'lucide-react/icons/chevrons-up-down'
import ListTodo from 'lucide-react/icons/list-todo'
import Pause from 'lucide-react/icons/pause'
import Play from 'lucide-react/icons/play'
import Plus from 'lucide-react/icons/plus'
import Square from 'lucide-react/icons/square'
import Trash2 from 'lucide-react/icons/trash-2'
import type {
  OptionValue,
  PresetDefinition,
  QueueTaskStatus,
  ResolvedProjectInterface,
  SavedTask,
  TaskDefinition
} from '@shared/interface'
import { AddTaskDrawer } from './AddTaskDrawer'
import { TaskCard } from './TaskCard'

interface TaskQueuePanelProps {
  projectInterface: ResolvedProjectInterface
  selectedTasks: SavedTask[]
  queueStatuses: Map<string, QueueTaskStatus>
  isRunning: boolean
  isPaused: boolean
  isStopping?: boolean
  onApplyPreset: (preset: PresetDefinition) => void
  onAddTask: (taskName: string) => void
  onDuplicateTask: (taskId: string) => void
  onToggleTaskEnabled: (taskId: string) => void
  onToggleTaskExpanded: (taskId: string) => void
  onRenameTask: (taskId: string, customName: string) => void
  onMoveTask: (taskId: string, direction: 'up' | 'down') => void
  onReorderTask: (fromIndex: number, toIndex: number) => void
  onRemoveTask: (taskId: string) => void
  onSelectAll: (enabled: boolean) => void
  onCollapseAll: (expanded: boolean) => void
  onClearQueue: () => void
  onChangeTaskOption: (taskId: string, optionKey: string, value: OptionValue) => void
  onStart: () => void
  onPause: () => void
  onResume: () => void
  onStop: () => void
}

export const TaskQueuePanel = memo(function TaskQueuePanel({
  projectInterface,
  selectedTasks,
  queueStatuses,
  isRunning,
  isPaused,
  isStopping = false,
  onApplyPreset,
  onAddTask,
  onDuplicateTask,
  onToggleTaskEnabled,
  onToggleTaskExpanded,
  onRenameTask,
  onMoveTask,
  onReorderTask,
  onRemoveTask,
  onSelectAll,
  onCollapseAll,
  onClearQueue,
  onChangeTaskOption,
  onStart,
  onPause,
  onResume,
  onStop
}: TaskQueuePanelProps): React.JSX.Element {
  const [showAddDrawer, setShowAddDrawer] = useState(false)
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const [dropIndex, setDropIndex] = useState<number | null>(null)
  const listScrollRef = useRef<HTMLDivElement | null>(null)

  const busy = isRunning || isPaused || isStopping
  const canStop = isRunning || isPaused

  const taskMap = useMemo(
    () => new Map<string, TaskDefinition>(projectInterface.task.map((t) => [t.name, t])),
    [projectInterface.task]
  )

  const taskCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const item of selectedTasks) {
      counts[item.taskName] = (counts[item.taskName] ?? 0) + 1
    }
    return counts
  }, [selectedTasks])

  const enabledCount = useMemo(
    () => selectedTasks.filter((item) => item.enabled).length,
    [selectedTasks]
  )
  const allEnabled = selectedTasks.length > 0 && enabledCount === selectedTasks.length
  const anyExpanded = selectedTasks.some((item) => item.expanded)

  const handleAddTaskClick = useCallback(
    (taskName: string): void => {
      onAddTask(taskName)
      setShowAddDrawer(false)
      requestAnimationFrame(() => {
        listScrollRef.current?.scrollTo({
          top: listScrollRef.current.scrollHeight,
          behavior: 'smooth'
        })
      })
    },
    [onAddTask]
  )

  const handleDragStart = useCallback(
    (index: number): void => {
      if (busy) return
      setDragIndex(index)
    },
    [busy]
  )

  const handleDragOver = useCallback(
    (e: React.DragEvent<HTMLDivElement>, index: number): void => {
      if (busy || dragIndex === null) return
      e.preventDefault()
      setDropIndex((prev) => (prev === index ? prev : index))
    },
    [busy, dragIndex]
  )

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>, index: number): void => {
      e.preventDefault()
      if (busy || dragIndex === null || dragIndex === index) {
        setDragIndex(null)
        setDropIndex(null)
        return
      }
      onReorderTask(dragIndex, index)
      setDragIndex(null)
      setDropIndex(null)
    },
    [busy, dragIndex, onReorderTask]
  )

  const handleDragEnd = useCallback((): void => {
    setDragIndex(null)
    setDropIndex(null)
  }, [])

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* 顶部标题与工具栏 */}
      <div className="bg-queue-header flex h-11 flex-none items-center justify-between gap-3 border-b border-line px-4">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 className="text-[13px] font-semibold text-gunmetal">任务队列</h2>
          {selectedTasks.length > 0 && (
            <span className="text-xs text-ink-muted tabular-nums">
              {enabledCount}/{selectedTasks.length} 已启用
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {selectedTasks.length > 0 && (
            <>
              <button
                type="button"
                className="icon-btn"
                title={allEnabled ? '全部取消启用' : '全部启用'}
                disabled={busy}
                onClick={() => onSelectAll(!allEnabled)}
              >
                {allEnabled ? <Square size={13} /> : <CheckSquare size={13} />}
              </button>
              <button
                type="button"
                className="icon-btn"
                title={anyExpanded ? '全部折叠' : '全部展开'}
                onClick={() => onCollapseAll(!anyExpanded)}
              >
                {anyExpanded ? <ChevronsDownUp size={13} /> : <ChevronsUpDown size={13} />}
              </button>
              <button
                type="button"
                className="icon-btn icon-btn-danger"
                title="清空队列"
                disabled={busy}
                onClick={onClearQueue}
              >
                <Trash2 size={13} />
              </button>
              <span className="mx-1 h-3.5 w-px bg-line-strong" aria-hidden="true" />
            </>
          )}
          <button
            type="button"
            className={`btn btn-sm ${showAddDrawer ? 'btn-primary' : 'btn-secondary'}`}
            disabled={busy}
            onClick={() => setShowAddDrawer((prev) => !prev)}
          >
            <Plus size={13} />
            添加任务
          </button>
        </div>
      </div>

      {/* 扁平执行队列列表 / 空态预设引导 */}
      <div
        ref={listScrollRef}
        className="queue-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto bg-surface"
      >
        {selectedTasks.length === 0 ? (
          <div className="flex min-h-full items-center justify-center bg-canvas px-5 py-7">
            {projectInterface.preset.length > 0 ? (
              <div className="flex w-full max-w-[440px] flex-col items-start gap-3">
                <div className="flex flex-col gap-0.5">
                  <p className="text-[13px] font-semibold text-ink">选择预设加载队列</p>
                  <p className="text-[11.5px] leading-[1.4] text-ink-muted">
                    也可以手动添加单个任务
                  </p>
                </div>
                <div className="shadow-keycap flex w-full flex-col divide-y divide-line overflow-hidden rounded-md border border-line-strong">
                  {projectInterface.preset.map((preset) => {
                    const presetEnabled = preset.task.filter((t) => t.enabled !== false).length
                    return (
                      <button
                        key={preset.name}
                        type="button"
                        className="flex w-full cursor-pointer flex-col gap-[3px] bg-surface px-3 py-2.5 text-left transition-colors duration-120 ease-in-out hover:bg-cobalt-soft"
                        onClick={() => onApplyPreset(preset)}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-semibold text-ink">
                            {preset.label ?? preset.name}
                          </span>
                          <span className="text-[11.5px] font-medium text-cobalt tabular-nums">
                            {presetEnabled}/{preset.task.length} 项
                          </span>
                        </div>
                        {preset.description && (
                          <p className="text-[11.5px] leading-[1.4] text-ink-secondary">
                            {preset.description}
                          </p>
                        )}
                      </button>
                    )
                  })}
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setShowAddDrawer(true)}
                >
                  <Plus size={13} />
                  手动添加任务
                </button>
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2.5 text-[12.5px] text-ink-secondary">
                <ListTodo size={20} className="text-ink-muted" />
                <p>队列为空</p>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busy}
                  onClick={() => setShowAddDrawer(true)}
                >
                  <Plus size={13} />
                  添加任务
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="flex flex-col">
            {selectedTasks.map((task, idx) => {
              const taskDef = taskMap.get(task.taskName)
              if (!taskDef) return null
              const queueItem = queueStatuses.get(task.id)
              return (
                <TaskCard
                  key={task.id}
                  task={task}
                  taskDef={taskDef}
                  optionDefinitions={projectInterface.option}
                  index={idx}
                  total={selectedTasks.length}
                  status={queueItem?.status}
                  error={queueItem?.error}
                  busy={busy}
                  isDragging={dragIndex === idx}
                  isDropTarget={dropIndex === idx && dragIndex !== idx}
                  onDragStart={handleDragStart}
                  onDragOver={handleDragOver}
                  onDrop={handleDrop}
                  onDragEnd={handleDragEnd}
                  onToggleEnabled={onToggleTaskEnabled}
                  onToggleExpanded={onToggleTaskExpanded}
                  onRename={onRenameTask}
                  onDuplicate={onDuplicateTask}
                  onMoveTask={onMoveTask}
                  onRemove={onRemoveTask}
                  onChangeOption={onChangeTaskOption}
                />
              )
            })}
          </div>
        )}
      </div>

      {/* 可折叠的分组添加任务面板 */}
      {showAddDrawer && !busy && (
        <AddTaskDrawer
          projectInterface={projectInterface}
          taskCounts={taskCounts}
          disabled={busy}
          onAddTask={handleAddTaskClick}
          onClose={() => setShowAddDrawer(false)}
        />
      )}

      {/* 底部运行操作条 */}
      <div className="bg-chrome shadow-bevel-light flex h-[46px] flex-none items-center justify-end gap-2 border-t border-line px-4">
        <button type="button" className="btn btn-danger" onClick={onStop} disabled={!canStop}>
          <Square size={13} />
          {isStopping ? '停止中...' : '停止'}
        </button>
        {isPaused ? (
          <button type="button" className="btn btn-secondary" onClick={onResume}>
            <Play size={13} />
            继续
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onPause}
            disabled={!isRunning}
          >
            <Pause size={13} />
            暂停
          </button>
        )}
        <button
          type="button"
          className="btn btn-primary"
          onClick={onStart}
          disabled={enabledCount === 0 || busy}
        >
          <Play size={13} />
          <span className="tabular-nums">运行队列 ({enabledCount})</span>
        </button>
      </div>
    </div>
  )
})
