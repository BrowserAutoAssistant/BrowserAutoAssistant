import type {
  OptionDefinition,
  OptionType,
  OptionValue,
  OptionValueMap,
  PresetDefinition,
  ResolvedProjectInterface,
  SavedTask,
  TaskDefinition,
  UserWorkflowConfig
} from '@shared/interface'

let fallbackSeq = 0

export function generateTaskId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  fallbackSeq += 1
  return `task-${Date.now()}-${fallbackSeq}`
}

function getDefaultOptionValue(def: OptionDefinition): OptionValue {
  const type = def.type ?? 'select'
  if (type === 'file') return def.default ?? ''
  if (type === 'input') {
    const out: Record<string, string> = {}
    for (const field of def.inputs ?? []) {
      out[field.name] = field.default ?? ''
    }
    return out
  }
  if (type === 'checkbox') {
    return Array.isArray(def.default_case) ? [...def.default_case] : []
  }
  if (typeof def.default_case === 'string') {
    return def.default_case
  }
  return def.cases?.[0]?.name ?? ''
}

export function initializeOptionValues(
  optionKeys: string[] | undefined,
  definitions: Record<string, OptionDefinition>,
  visited: Set<string> = new Set()
): OptionValueMap {
  const values: OptionValueMap = {}
  if (!optionKeys || optionKeys.length === 0) return values

  for (const key of optionKeys) {
    if (visited.has(key)) continue
    const def = definitions[key]
    if (!def) continue
    visited.add(key)

    values[key] = getDefaultOptionValue(def)

    for (const item of def.cases ?? []) {
      if (item.option && item.option.length > 0) {
        const nested = initializeOptionValues(item.option, definitions, visited)
        for (const [nestedKey, nestedVal] of Object.entries(nested)) {
          if (values[nestedKey] === undefined) {
            values[nestedKey] = nestedVal
          }
        }
      }
    }
  }
  return values
}

export function sanitizeOptionValues(
  optionKeys: string[] | undefined,
  definitions: Record<string, OptionDefinition>,
  rawValues: OptionValueMap | undefined
): OptionValueMap {
  const defaults = initializeOptionValues(optionKeys, definitions)
  if (!rawValues || typeof rawValues !== 'object') {
    return defaults
  }

  const normalized: OptionValueMap = { ...defaults }
  const allowedKeys = new Set(Object.keys(defaults))
  for (const [key, rawVal] of Object.entries(rawValues)) {
    if (!allowedKeys.has(key)) continue
    const def = definitions[key]
    if (!def) continue
    const type = def.type ?? 'select'

    if (type === 'file') {
      normalized[key] = typeof rawVal === 'string' ? rawVal : (def.default ?? '')
    } else if (type === 'input') {
      const defaultRecord =
        defaults[key] && typeof defaults[key] === 'object' && !Array.isArray(defaults[key])
          ? defaults[key]
          : {}
      const incomingRecord =
        rawVal && typeof rawVal === 'object' && !Array.isArray(rawVal) ? rawVal : {}
      const sanitizedRecord: Record<string, string> = {}
      for (const field of def.inputs ?? []) {
        const incoming = incomingRecord[field.name]
        sanitizedRecord[field.name] =
          typeof incoming === 'string' ? incoming : (defaultRecord[field.name] ?? '')
      }
      normalized[key] = sanitizedRecord
    } else if (type === 'checkbox') {
      const validCases = new Set((def.cases ?? []).map((c) => c.name))
      normalized[key] = Array.isArray(rawVal)
        ? rawVal.filter((name) => typeof name === 'string' && validCases.has(name))
        : []
    } else if (type === 'switch') {
      const cases = def.cases ?? []
      if (typeof rawVal === 'string') {
        const lowered = rawVal.toLowerCase()
        const matched =
          cases.find((c) => c.name === rawVal) ??
          (lowered === 'yes' || lowered === 'y'
            ? cases.find((c) => ['yes', 'y'].includes(c.name.toLowerCase()))
            : lowered === 'no' || lowered === 'n'
              ? cases.find((c) => ['no', 'n'].includes(c.name.toLowerCase()))
              : undefined)
        if (matched) {
          normalized[key] = matched.name
        }
      }
    } else {
      const cases = def.cases ?? []
      if (typeof rawVal === 'string' && cases.some((c) => c.name === rawVal)) {
        normalized[key] = rawVal
      }
    }
  }

  return normalized
}

export function createSavedTask(
  taskDef: TaskDefinition,
  definitions: Record<string, OptionDefinition>,
  overrides?: {
    enabled?: boolean
    expanded?: boolean
    customName?: string
    options?: OptionValueMap
  }
): SavedTask {
  return {
    id: generateTaskId(),
    taskName: taskDef.name,
    customName: overrides?.customName,
    enabled: overrides?.enabled ?? true,
    expanded: overrides?.expanded ?? false,
    options: sanitizeOptionValues(taskDef.option, definitions, overrides?.options)
  }
}

export function createSavedTasksFromPreset(
  iface: ResolvedProjectInterface,
  preset: PresetDefinition
): SavedTask[] {
  const taskMap = new Map(iface.task.map((t) => [t.name, t]))
  const tasks: SavedTask[] = []
  for (const item of preset.task) {
    const def = taskMap.get(item.name)
    if (!def) continue
    tasks.push(
      createSavedTask(def, iface.option, {
        enabled: item.enabled !== false,
        expanded: false,
        options: item.option
      })
    )
  }
  return tasks
}

export function migrateConfigToSavedTasks(
  iface: ResolvedProjectInterface,
  savedConfig: UserWorkflowConfig | null
): SavedTask[] {
  const taskMap = new Map(iface.task.map((t) => [t.name, t]))

  if (savedConfig?.selectedTasks && Array.isArray(savedConfig.selectedTasks)) {
    const valid: SavedTask[] = []
    for (const item of savedConfig.selectedTasks) {
      if (!item || typeof item.taskName !== 'string') continue
      const def = taskMap.get(item.taskName)
      if (!def) continue
      valid.push({
        id: typeof item.id === 'string' && item.id ? item.id : generateTaskId(),
        taskName: item.taskName,
        customName:
          typeof item.customName === 'string' && item.customName ? item.customName : undefined,
        enabled: item.enabled !== false,
        expanded: Boolean(item.expanded),
        options: sanitizeOptionValues(def.option, iface.option, item.options)
      })
    }
    return valid
  }

  // 自动迁移旧版 taskOrder / enabledTasks / taskOptions
  if (savedConfig && (savedConfig.taskOrder?.length || savedConfig.enabledTasks?.length)) {
    const enabledSet = new Set(savedConfig.enabledTasks ?? [])
    const order = savedConfig.taskOrder ?? []
    const migrated: SavedTask[] = []
    const seen = new Set<string>()
    for (const name of order) {
      const def = taskMap.get(name)
      if (!def || seen.has(name)) continue
      seen.add(name)
      if (!enabledSet.has(name)) continue
      migrated.push(
        createSavedTask(def, iface.option, {
          enabled: true,
          expanded: false,
          options: savedConfig.taskOptions?.[name]
        })
      )
    }
    for (const name of enabledSet) {
      const def = taskMap.get(name)
      if (!def || seen.has(name)) continue
      seen.add(name)
      migrated.push(
        createSavedTask(def, iface.option, {
          enabled: true,
          expanded: false,
          options: savedConfig.taskOptions?.[name]
        })
      )
    }
    return migrated
  }

  // 首次启动：默认添加所有任务（显式声明 default_check: false 的任务保持未勾选）
  return iface.task.map((t) =>
    createSavedTask(t, iface.option, { enabled: t.default_check !== false, expanded: false })
  )
}

export interface OptionPreviewItem {
  key: string
  label: string
  value: string
  type: OptionType
}

function isSwitchYes(name: string): boolean {
  const lowered = name.toLowerCase()
  return lowered === 'yes' || lowered === 'y'
}

export function buildOptionPreviews(
  taskDef: TaskDefinition,
  definitions: Record<string, OptionDefinition>,
  values: OptionValueMap,
  maxPreviews = 3
): OptionPreviewItem[] {
  const keys = taskDef.option ?? []
  if (keys.length === 0) return []

  const previews: OptionPreviewItem[] = []
  for (const key of keys) {
    if (previews.length >= maxPreviews) break
    const def = definitions[key]
    if (!def) continue
    const label = def.label ?? key
    const type = def.type ?? 'select'
    const rawValue = values[key] !== undefined ? values[key] : getDefaultOptionValue(def)

    if (type === 'switch') {
      const cases = def.cases ?? []
      const yesCase = cases.find((c) => isSwitchYes(c.name)) ?? cases[0]
      const currentName = typeof rawValue === 'string' ? rawValue : (yesCase?.name ?? '')
      const isOn =
        Boolean(yesCase) &&
        (currentName === yesCase.name || (isSwitchYes(currentName) && isSwitchYes(yesCase.name)))
      previews.push({
        key,
        label,
        value: isOn ? 'ON' : 'OFF',
        type: 'switch'
      })
    } else if (type === 'file') {
      if (typeof rawValue === 'string' && rawValue) {
        previews.push({ key, label, value: rawValue, type })
      }
    } else if (type === 'input') {
      const firstInput = def.inputs?.[0]
      if (!firstInput) continue
      const record =
        rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue) ? rawValue : {}
      const val = record[firstInput.name] ?? firstInput.default ?? ''
      if (val) {
        previews.push({
          key,
          label,
          value: firstInput.password ? '••••' : val,
          type: 'input'
        })
      }
    } else if (type === 'checkbox') {
      const selected = Array.isArray(rawValue) ? rawValue : []
      const total = def.cases?.length ?? 0
      previews.push({
        key,
        label,
        value: `${selected.length}/${total}`,
        type: 'checkbox'
      })
    } else {
      const selectedName = typeof rawValue === 'string' ? rawValue : (def.cases?.[0]?.name ?? '')
      const matched = def.cases?.find((c) => c.name === selectedName) ?? def.cases?.[0]
      previews.push({
        key,
        label,
        value: matched ? (matched.label ?? matched.name) : selectedName,
        type: 'select'
      })
    }
  }

  return previews
}
