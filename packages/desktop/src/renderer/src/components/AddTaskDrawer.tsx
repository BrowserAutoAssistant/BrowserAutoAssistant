import { useMemo, useState } from 'react'
import ChevronDown from 'lucide-react/icons/chevron-down'
import ChevronRight from 'lucide-react/icons/chevron-right'
import Plus from 'lucide-react/icons/plus'
import Search from 'lucide-react/icons/search'
import X from 'lucide-react/icons/x'
import type { GroupDefinition, ResolvedProjectInterface, TaskDefinition } from '@shared/interface'

interface AddTaskDrawerProps {
  projectInterface: ResolvedProjectInterface
  taskCounts: Record<string, number>
  disabled?: boolean
  onAddTask: (taskName: string) => void
  onClose: () => void
}

export function AddTaskDrawer({
  projectInterface,
  taskCounts,
  disabled = false,
  onAddTask,
  onClose
}: AddTaskDrawerProps): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {}
    for (const g of projectInterface.group) {
      initial[g.name] = g.default_expand !== false
    }
    initial.__ungrouped__ = true
    return initial
  })

  const groupLabelMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const g of projectInterface.group) {
      map.set(g.name, g.label ?? g.name)
    }
    return map
  }, [projectInterface.group])

  const filteredTasks = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return projectInterface.task
    return projectInterface.task.filter((task) => {
      const label = (task.label ?? '').toLowerCase()
      const name = task.name.toLowerCase()
      const desc = (task.description ?? '').toLowerCase()
      const groupMatch = (task.group ?? []).some((gName) => {
        const gLabel = (groupLabelMap.get(gName) ?? gName).toLowerCase()
        return gLabel.includes(q)
      })
      return label.includes(q) || name.includes(q) || desc.includes(q) || groupMatch
    })
  }, [projectInterface.task, query, groupLabelMap])

  const sections = useMemo(() => {
    const result: Array<{ group: GroupDefinition; tasks: TaskDefinition[] }> = []
    if (projectInterface.group.length === 0) {
      if (filteredTasks.length > 0) {
        result.push({
          group: { name: '__all__', label: '全部任务', default_expand: true },
          tasks: filteredTasks
        })
      }
      return result
    }

    const knownGroups = new Set(projectInterface.group.map((g) => g.name))
    for (const g of projectInterface.group) {
      const tasks = filteredTasks.filter((t) => t.group?.includes(g.name))
      if (tasks.length > 0) {
        result.push({ group: g, tasks })
      }
    }
    const ungrouped = filteredTasks.filter(
      (t) => !t.group || t.group.length === 0 || !t.group.some((gn) => knownGroups.has(gn))
    )
    if (ungrouped.length > 0) {
      result.push({
        group: { name: '__ungrouped__', label: '未分组', default_expand: true },
        tasks: ungrouped
      })
    }
    return result
  }, [projectInterface.group, filteredTasks])

  const toggleGroup = (name: string): void => {
    setExpandedGroups((prev) => ({ ...prev, [name]: prev[name] === false }))
  }

  return (
    <div className="flex flex-none flex-col border-t border-line-strong bg-app">
      <div className="flex items-center gap-1.5 border-b border-line px-3 py-2">
        <div className="relative flex-1">
          <Search
            size={13}
            className="pointer-events-none absolute top-1/2 left-[9px] -translate-y-1/2 text-ink-muted"
          />
          <input
            type="text"
            className="h-7 w-full pl-7 text-xs"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索任务名称、描述或分组..."
            autoFocus
          />
        </div>
        <button type="button" className="icon-btn" title="关闭" onClick={onClose}>
          <X size={14} />
        </button>
      </div>

      <div className="flex max-h-[200px] flex-col gap-2.5 overflow-y-auto px-3 py-2.5">
        {sections.length === 0 ? (
          <div className="py-3.5 text-center text-xs text-ink-muted">未找到匹配的任务</div>
        ) : (
          sections.map(({ group, tasks }) => {
            const isOpen = query.trim() ? true : expandedGroups[group.name] !== false
            return (
              <div key={group.name} className="flex flex-col gap-1.5">
                <button
                  type="button"
                  className="inline-flex cursor-pointer items-center gap-1 self-start py-px text-[11.5px] font-semibold text-ink-secondary hover:text-ink"
                  onClick={() => toggleGroup(group.name)}
                >
                  {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <span>{group.label ?? group.name}</span>
                  <span className="text-[11px] font-normal text-ink-muted tabular-nums">
                    {tasks.length}
                  </span>
                </button>
                {isOpen && (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(168px,1fr))] gap-1.5">
                    {tasks.map((task) => {
                      const count = taskCounts[task.name] ?? 0
                      return (
                        <button
                          key={task.name}
                          type="button"
                          className="add-task-btn"
                          disabled={disabled}
                          title={task.description ?? task.label ?? task.name}
                          onClick={() => onAddTask(task.name)}
                        >
                          <Plus size={13} className="flex-none text-cobalt" />
                          <span className="min-w-0 flex-1 truncate">{task.label ?? task.name}</span>
                          {count > 0 && (
                            <span className="flex-none text-[11px] font-semibold text-cobalt tabular-nums">
                              {count}
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}
