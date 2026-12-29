import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import ArrowDown from 'lucide-react/icons/arrow-down'
import ArrowUp from 'lucide-react/icons/arrow-up'
import Check from 'lucide-react/icons/check'
import ChevronRight from 'lucide-react/icons/chevron-right'
import Copy from 'lucide-react/icons/copy'
import GripVertical from 'lucide-react/icons/grip-vertical'
import Pencil from 'lucide-react/icons/pencil'
import X from 'lucide-react/icons/x'
import type {
  OptionDefinition,
  OptionValue,
  QueueItemRunState,
  SavedTask,
  TaskDefinition
} from '@shared/interface'
import { buildOptionPreviews, type OptionPreviewItem } from '@renderer/utils/taskQueueHelpers'
import { OptionForm } from './OptionForm'

interface TaskCardProps {
  task: SavedTask
  taskDef: TaskDefinition
  optionDefinitions: Record<string, OptionDefinition>
  index: number
  total: number
  status?: QueueItemRunState
  error?: string
  busy: boolean
  isDragging: boolean
  isDropTarget: boolean
  onDragStart: (index: number) => void
  onDragOver: (e: React.DragEvent<HTMLDivElement>, index: number) => void
  onDrop: (e: React.DragEvent<HTMLDivElement>, index: number) => void
  onDragEnd: () => void
  onToggleEnabled: (taskId: string) => void
  onToggleExpanded: (taskId: string) => void
  onRename: (taskId: string, customName: string) => void
  onDuplicate: (taskId: string) => void
  onMoveTask: (taskId: string, direction: 'up' | 'down') => void
  onRemove: (taskId: string) => void
  onChangeOption: (taskId: string, optionKey: string, value: OptionValue) => void
}

const STATUS_LABEL: Record<QueueItemRunState, string> = {
  pending: '待执行',
  running: '执行中',
  completed: '已完成',
  failed: '失败',
  skipped: '已跳过',
  stopped: '已停止'
}

const STRIP_STYLE: Record<QueueItemRunState, string> = {
  pending: 'bg-ink-muted',
  running: 'bg-run',
  completed: 'bg-ok',
  failed: 'bg-err',
  skipped: 'bg-warn',
  stopped: 'bg-ink-muted'
}

const STATUS_BADGE_STYLE: Record<QueueItemRunState, string> = {
  pending: 'bg-subtle border-line text-ink-secondary',
  running: 'bg-run-bg border-run-line text-run',
  completed: 'bg-ok-bg border-ok-line text-ok',
  failed: 'bg-err-bg border-err-line text-err',
  skipped: 'bg-warn-bg border-warn-line text-warn',
  stopped: 'bg-warn-bg border-warn-line text-warn'
}

function truncateText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function OptionPreviewTag({ item }: { item: OptionPreviewItem }): React.JSX.Element {
  return (
    <span
      className="inline-flex max-w-[130px] items-center gap-[3px] overflow-hidden rounded-sm border border-line bg-inset px-1.5 py-px text-[11px] text-ellipsis whitespace-nowrap text-ink-secondary"
      title={`${item.label}: ${item.value}`}
    >
      {item.type === 'switch' ? (
        <>
          <span className="text-ink-muted">{truncateText(item.label, 8)}</span>
          <span
            className={`size-[5px] flex-none rounded-full ${item.value === 'ON' ? 'bg-ok' : 'bg-ink-muted'}`}
          />
        </>
      ) : (
        <>
          <span className="text-ink-muted">{truncateText(item.label, 6)}:</span>
          <span className="truncate text-ink-secondary">{truncateText(item.value, 10)}</span>
        </>
      )}
    </span>
  )
}

export const TaskCard = memo(function TaskCard({
  task,
  taskDef,
  optionDefinitions,
  index,
  total,
  status,
  error,
  busy,
  isDragging,
  isDropTarget,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  onToggleEnabled,
  onToggleExpanded,
  onRename,
  onDuplicate,
  onMoveTask,
  onRemove,
  onChangeOption
}: TaskCardProps): React.JSX.Element {
  const [isEditing, setIsEditing] = useState(false)
  const [editValue, setEditValue] = useState('')
  const [dragArmed, setDragArmed] = useState(false)
  const [prevExpanded, setPrevExpanded] = useState(task.expanded)
  const [keepBodyMounted, setKeepBodyMounted] = useState(task.expanded)

  if (task.expanded !== prevExpanded) {
    setPrevExpanded(task.expanded)
    if (task.expanded) {
      setKeepBodyMounted(true)
    }
  }

  useEffect(() => {
    if (!dragArmed) return
    const disarm = (): void => setDragArmed(false)
    window.addEventListener('mouseup', disarm)
    return () => {
      window.removeEventListener('mouseup', disarm)
    }
  }, [dragArmed])

  useEffect(() => {
    if (task.expanded || !keepBodyMounted) return
    const timer = window.setTimeout(() => {
      setKeepBodyMounted(false)
    }, 160)
    return () => {
      window.clearTimeout(timer)
    }
  }, [task.expanded, keepBodyMounted])

  const handleChangeOption = useCallback(
    (optionKey: string, value: OptionValue) => {
      onChangeOption(task.id, optionKey, value)
    },
    [onChangeOption, task.id]
  )

  const originalLabel = taskDef.label ?? taskDef.name
  const displayName = task.customName || originalLabel
  const hasOptions = Boolean(taskDef.option && taskDef.option.length > 0)
  const hasDescription = Boolean(taskDef.description)
  const canExpand = hasOptions || hasDescription
  const isCompact = busy && !task.enabled && !status
  const canEditOptions = !busy

  const previews = useMemo(
    () => buildOptionPreviews(taskDef, optionDefinitions, task.options, 3),
    [taskDef, optionDefinitions, task.options]
  )

  const beginEdit = (e: React.MouseEvent): void => {
    e.stopPropagation()
    setEditValue(task.customName ?? '')
    setIsEditing(true)
  }

  const commitEdit = (): void => {
    onRename(task.id, editValue.trim())
    setIsEditing(false)
  }

  const cancelEdit = (): void => {
    setIsEditing(false)
    setEditValue('')
  }

  if (isCompact) {
    return (
      <div className="relative border-b border-line bg-surface opacity-50 transition-colors duration-120 ease-in-out hover:bg-[#f5f7fa]">
        <div className="flex min-h-[32px] items-center gap-2 py-1 pr-3.5 pl-2.5">
          <input
            type="checkbox"
            checked={false}
            disabled
            className="size-3.5 flex-none cursor-not-allowed accent-cobalt"
          />
          <span className="truncate text-[13px] font-medium text-ink-muted">{displayName}</span>
        </div>
      </div>
    )
  }

  const isExpanded = task.expanded && canExpand

  return (
    <div
      className={[
        'group relative border-b border-line bg-surface transition-colors duration-120 ease-in-out',
        !isExpanded ? 'hover:bg-[#f5f7fa]' : '',
        isDragging ? 'opacity-40' : '',
        isDropTarget ? 'shadow-[inset_0_2px_0_0_var(--color-cobalt)]' : ''
      ]
        .filter(Boolean)
        .join(' ')}
      draggable={!busy && !isEditing && dragArmed}
      onDragStart={() => onDragStart(index)}
      onDragOver={(e) => onDragOver(e, index)}
      onDrop={(e) => onDrop(e, index)}
      onDragEnd={() => {
        setDragArmed(false)
        onDragEnd()
      }}
    >
      {status && (
        <div
          className={`absolute top-0 bottom-0 left-0 z-[2] w-[2.5px] ${STRIP_STYLE[status]}`}
          title={STATUS_LABEL[status]}
          aria-label={STATUS_LABEL[status]}
        />
      )}

      <div
        className={isExpanded ? 'sticky top-0 z-[1] border-b border-line bg-surface' : undefined}
      >
        <div className="flex min-h-[38px] items-center gap-2 py-[5px] pr-3.5 pl-2.5">
          <span
            className={`inline-flex h-[22px] w-[18px] flex-none items-center justify-center rounded-[3px] text-ink-muted transition-opacity duration-120 ease-in-out ${
              busy
                ? 'cursor-not-allowed opacity-25'
                : 'cursor-grab opacity-50 group-hover:opacity-100 active:cursor-grabbing'
            }`}
            title={busy ? '运行中不可排序' : '拖拽调整顺序'}
            onMouseDown={() => {
              if (!busy && !isEditing) setDragArmed(true)
            }}
            onMouseUp={() => setDragArmed(false)}
          >
            <GripVertical size={13} />
          </span>

          <input
            type="checkbox"
            className="size-3.5 flex-none cursor-pointer accent-cobalt disabled:cursor-not-allowed"
            checked={task.enabled}
            disabled={busy}
            title={task.enabled ? '取消启用' : '启用任务'}
            onChange={() => onToggleEnabled(task.id)}
          />

          {isEditing ? (
            <div
              className="flex min-w-0 flex-1 items-center gap-1"
              onClick={(e) => e.stopPropagation()}
            >
              <input
                type="text"
                className="h-[26px] flex-1 px-[7px] text-[12.5px]"
                value={editValue}
                placeholder={originalLabel}
                autoFocus
                onChange={(e) => setEditValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitEdit()
                  else if (e.key === 'Escape') cancelEdit()
                }}
                onBlur={commitEdit}
              />
              <button
                type="button"
                className="icon-btn"
                title="保存"
                onMouseDown={(e) => {
                  e.preventDefault()
                  commitEdit()
                }}
              >
                <Check size={13} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="取消"
                onMouseDown={(e) => {
                  e.preventDefault()
                  cancelEdit()
                }}
              >
                <X size={13} />
              </button>
            </div>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <button
                type="button"
                className="inline-flex max-w-[55%] min-w-0 cursor-pointer items-baseline gap-[5px] text-left disabled:cursor-not-allowed"
                disabled={busy}
                title="单击切换启用状态"
                onClick={() => onToggleEnabled(task.id)}
              >
                <span
                  className={`truncate text-[13px] font-medium ${
                    task.enabled ? 'text-ink' : 'text-ink-muted'
                  }`}
                >
                  {displayName}
                </span>
                {task.customName && (
                  <span className="truncate text-[11.5px] text-ink-muted">({originalLabel})</span>
                )}
              </button>

              {status && (
                <span
                  className={`flex-none rounded-sm border px-1.5 py-px text-[11px] font-semibold ${STATUS_BADGE_STYLE[status]}`}
                  title={error || STATUS_LABEL[status]}
                >
                  {STATUS_LABEL[status]}
                </span>
              )}

              {canExpand ? (
                <button
                  type="button"
                  className="flex min-w-6 flex-1 cursor-pointer items-center justify-end gap-1.5 py-0.5"
                  onClick={() => onToggleExpanded(task.id)}
                  title={task.expanded ? '折叠选项' : '展开选项'}
                  aria-expanded={task.expanded}
                >
                  {!task.expanded && previews.length > 0 && (
                    <span className="flex min-w-0 flex-1 items-center justify-end gap-1 overflow-hidden">
                      {previews.map((item) => (
                        <OptionPreviewTag key={item.key} item={item} />
                      ))}
                    </span>
                  )}
                  <ChevronRight
                    size={14}
                    className={`flex-none transition-transform duration-140 ease-in-out ${
                      task.expanded ? 'rotate-90 text-cobalt' : 'text-ink-muted'
                    }`}
                  />
                </button>
              ) : (
                <span className="flex-1" />
              )}
            </div>
          )}

          {!isEditing && !busy && (
            <div className="pointer-events-none flex flex-none items-center gap-0.5 opacity-0 transition-opacity duration-100 ease-in-out group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
              <button
                type="button"
                className="icon-btn"
                title="上移"
                disabled={index <= 0}
                onClick={() => onMoveTask(task.id, 'up')}
              >
                <ArrowUp size={12} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="下移"
                disabled={index >= total - 1}
                onClick={() => onMoveTask(task.id, 'down')}
              >
                <ArrowDown size={12} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="复制任务"
                onClick={() => onDuplicate(task.id)}
              >
                <Copy size={12} />
              </button>
              <button type="button" className="icon-btn" title="重命名" onClick={beginEdit}>
                <Pencil size={12} />
              </button>
              <button
                type="button"
                className="icon-btn icon-btn-danger"
                title="移出队列"
                onClick={() => onRemove(task.id)}
              >
                <X size={13} />
              </button>
            </div>
          )}
        </div>
        {status === 'failed' && error && (
          <div
            className="truncate border-t border-err-line/50 bg-err-bg/60 px-3.5 py-1 pl-11 text-[11.5px] text-err select-text"
            title={error}
          >
            {error}
          </div>
        )}
      </div>

      {canExpand && (task.expanded || keepBodyMounted) && (
        <div
          className={`grid transition-[grid-template-rows] duration-150 ease-out ${
            task.expanded ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
          }`}
        >
          <div className="min-h-0 overflow-hidden">
            <div className="flex flex-col gap-2.5 bg-inset pt-3 pr-4 pb-3.5 pl-11 shadow-[inset_0_1px_2px_rgba(20,30,46,0.04)]">
              {taskDef.description && (
                <p className="text-xs leading-[1.45] text-ink-secondary">{taskDef.description}</p>
              )}
              {hasOptions && (
                <OptionForm
                  optionKeys={taskDef.option ?? []}
                  definitions={optionDefinitions}
                  values={task.options}
                  disabled={!canEditOptions}
                  onChange={handleChangeOption}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
})
