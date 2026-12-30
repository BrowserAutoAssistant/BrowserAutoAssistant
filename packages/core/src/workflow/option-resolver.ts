import {
  getFileExtensionError,
  type FocusConfig,
  type InputFieldDefinition,
  type OptionCase,
  type OptionDefinition,
  type OptionValue,
  type OptionValueMap,
  type Pipeline,
  type PipelineNode,
  type PipelineNodeOverride,
  type PipelineOverrideMap,
  type ResolvedProjectInterface,
  type TaskDefinition,
  type WorkflowDataStore
} from '@browser-auto-assistant/sdk'

export interface ResolvedTaskConfig {
  overrides: PipelineOverrideMap
  options: OptionValueMap
}

export function getDefaultOptionValue(def: OptionDefinition): OptionValue {
  const type = def.type ?? 'select'
  if (type === 'file') return def.default ?? ''
  if (type === 'input') {
    const record: Record<string, string> = {}
    for (const field of def.inputs ?? []) {
      record[field.name] = field.default ?? ''
    }
    return record
  }
  if (type === 'checkbox') {
    if (Array.isArray(def.default_case)) {
      return [...def.default_case]
    }
    return []
  }
  if (typeof def.default_case === 'string') {
    return def.default_case
  }
  return def.cases?.[0]?.name ?? ''
}

function mergeFocusConfig(
  base: FocusConfig | undefined,
  incoming: FocusConfig | undefined
): FocusConfig | undefined {
  if (incoming === undefined) return base
  if (typeof incoming === 'string') return incoming
  if (base && typeof base === 'object') {
    return { ...base, ...incoming }
  }
  return { ...incoming }
}

function mergeNodeOverride(
  target: PipelineOverrideMap,
  nodeId: string,
  incoming: PipelineNodeOverride
): void {
  const existing = target[nodeId]
  if (!existing) {
    target[nodeId] = {
      ...incoming,
      ...(incoming.focus !== undefined
        ? { focus: mergeFocusConfig(undefined, incoming.focus) }
        : {}),
      ...(incoming.params ? { params: { ...incoming.params } } : {})
    }
    return
  }
  target[nodeId] = {
    ...existing,
    ...incoming,
    ...(existing.focus !== undefined || incoming.focus !== undefined
      ? { focus: mergeFocusConfig(existing.focus, incoming.focus) }
      : {}),
    ...(existing.params || incoming.params
      ? { params: { ...(existing.params ?? {}), ...(incoming.params ?? {}) } }
      : {})
  }
}

function mergeOverrideMap(
  target: PipelineOverrideMap,
  source: PipelineOverrideMap | undefined
): void {
  if (!source) return
  for (const [nodeId, nodeOverride] of Object.entries(source)) {
    mergeNodeOverride(target, nodeId, nodeOverride)
  }
}

function castInputValue(field: InputFieldDefinition, raw: string): string | number | boolean {
  const pipelineType = field.pipeline_type ?? 'string'
  if (pipelineType === 'int') {
    const trimmed = raw.trim()
    if (!/^[+-]?\d+$/.test(trimmed)) {
      throw new Error(`输入字段 "${field.label ?? field.name}" 需要整数值，当前为 "${raw}"`)
    }
    const parsed = Number.parseInt(trimmed, 10)
    if (!Number.isSafeInteger(parsed)) {
      throw new Error(`输入字段 "${field.label ?? field.name}" 整数超出安全范围，当前为 "${raw}"`)
    }
    return parsed
  }
  if (pipelineType === 'bool') {
    const lowered = raw.trim().toLowerCase()
    if (lowered === 'true' || lowered === '1' || lowered === 'yes') return true
    if (lowered === 'false' || lowered === '0' || lowered === 'no' || lowered === '') return false
    throw new Error(`输入字段 "${field.label ?? field.name}" 需要布尔值，当前为 "${raw}"`)
  }
  return raw
}

function substituteTemplate(
  value: unknown,
  fields: Map<string, InputFieldDefinition>,
  rawValues: Record<string, string>
): unknown {
  if (typeof value === 'string') {
    const exactMatch = /^\{([^}]+)\}$/.exec(value)
    if (exactMatch) {
      const fieldName = exactMatch[1]
      const field = fields.get(fieldName)
      if (field) {
        return castInputValue(field, rawValues[fieldName] ?? field.default ?? '')
      }
    }
    return value.replace(/\{([^}]+)\}/g, (full, fieldName: string) => {
      const field = fields.get(fieldName)
      if (!field) return full
      return String(rawValues[fieldName] ?? field.default ?? '')
    })
  }
  if (Array.isArray(value)) {
    return value.map((item) => substituteTemplate(item, fields, rawValues))
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      out[k] = substituteTemplate(v, fields, rawValues)
    }
    return out
  }
  return value
}

function findSwitchCase(cases: OptionCase[], value: string): OptionCase | undefined {
  const exact = cases.find((c) => c.name === value)
  if (exact) return exact
  const lowered = value.toLowerCase()
  const isYes = lowered === 'yes' || lowered === 'y'
  const isNo = lowered === 'no' || lowered === 'n'
  if (isYes) {
    return cases.find((c) => ['yes', 'y'].includes(c.name.toLowerCase()))
  }
  if (isNo) {
    return cases.find((c) => ['no', 'n'].includes(c.name.toLowerCase()))
  }
  return undefined
}

function collectOptionKeys(
  iface: ResolvedProjectInterface,
  keys: string[] | undefined,
  values: OptionValueMap,
  targetOverrides: PipelineOverrideMap,
  targetOptions: OptionValueMap,
  visited: Set<string>,
  contextLabel: string
): void {
  if (!keys) return

  for (const key of keys) {
    if (visited.has(key)) {
      throw new Error(`检测到循环引用的选项 "${key}" (${contextLabel})`)
    }
    const def = iface.option[key]
    if (!def) {
      throw new Error(`引用了未定义的选项 "${key}" (${contextLabel})`)
    }

    visited.add(key)
    try {
      const type = def.type ?? 'select'
      const rawValue = values[key] !== undefined ? values[key] : getDefaultOptionValue(def)

      if (type === 'file') {
        const path = typeof rawValue === 'string' ? rawValue : (def.default ?? '')
        const extensionError = getFileExtensionError(path, def.extensions)
        if (extensionError) {
          throw new Error(`选项 "${def.label ?? key}"：${extensionError}`)
        }
        targetOptions[key] = path
        if (def.pipeline_override) {
          const fieldMap = new Map<string, InputFieldDefinition>([[key, { name: key }]])
          const substituted = substituteTemplate(def.pipeline_override, fieldMap, {
            [key]: path
          }) as PipelineOverrideMap
          mergeOverrideMap(targetOverrides, substituted)
        }
        continue
      }

      if (type === 'input') {
        const record: Record<string, string> =
          rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)
            ? { ...rawValue }
            : {}
        const fieldMap = new Map<string, InputFieldDefinition>()
        for (const field of def.inputs ?? []) {
          const fieldVal = record[field.name] ?? field.default ?? ''
          record[field.name] = fieldVal
          if (field.input_type === 'file') {
            const extensionError = getFileExtensionError(fieldVal, field.extensions)
            if (extensionError) {
              throw new Error(
                `选项 "${def.label ?? key}" 的字段 "${field.label ?? field.name}"：${extensionError}`
              )
            }
          }
          if (field.verify) {
            let regex: RegExp
            try {
              regex = new RegExp(field.verify)
            } catch {
              throw new Error(
                `选项 "${def.label ?? key}" 的字段 "${field.label ?? field.name}" 校验正则无效: ${field.verify}`
              )
            }
            if (!regex.test(fieldVal)) {
              throw new Error(
                field.pattern_msg ??
                  `选项 "${def.label ?? key}" 的字段 "${field.label ?? field.name}" 格式不符合要求`
              )
            }
          }
          fieldMap.set(field.name, field)
        }
        targetOptions[key] = record
        if (def.pipeline_override) {
          const substituted = substituteTemplate(
            def.pipeline_override,
            fieldMap,
            record
          ) as PipelineOverrideMap
          mergeOverrideMap(targetOverrides, substituted)
        }
        continue
      }

      if (type === 'checkbox') {
        const selectedSet = new Set(Array.isArray(rawValue) ? rawValue : [])
        const cases = def.cases ?? []
        const orderedSelected = cases.filter((c) => selectedSet.has(c.name))

        const minCount = def.min_count ?? 0
        if (orderedSelected.length < minCount) {
          throw new Error(
            `选项 "${def.label ?? key}" 至少需要选择 ${minCount} 项，当前仅选了 ${orderedSelected.length} 项`
          )
        }
        if (def.max_count !== undefined && orderedSelected.length > def.max_count) {
          throw new Error(
            `选项 "${def.label ?? key}" 最多只能选择 ${def.max_count} 项，当前选了 ${orderedSelected.length} 项`
          )
        }

        targetOptions[key] = orderedSelected.map((c) => c.name)
        // 严格按照 cases 定义顺序合并，与勾选先后无关
        for (const c of orderedSelected) {
          mergeOverrideMap(targetOverrides, c.pipeline_override)
          collectOptionKeys(
            iface,
            c.option,
            values,
            targetOverrides,
            targetOptions,
            visited,
            contextLabel
          )
        }
        continue
      }

      // select / switch
      const cases = def.cases ?? []
      const selectedName = typeof rawValue === 'string' ? rawValue : (cases[0]?.name ?? '')
      const matchedCase =
        type === 'switch'
          ? findSwitchCase(cases, selectedName)
          : cases.find((c) => c.name === selectedName)

      if (!matchedCase) {
        throw new Error(
          `选项 "${def.label ?? key}" 的取值 "${selectedName}" 不在可选范围内 (${contextLabel})`
        )
      }

      targetOptions[key] = matchedCase.name
      mergeOverrideMap(targetOverrides, matchedCase.pipeline_override)
      collectOptionKeys(
        iface,
        matchedCase.option,
        values,
        targetOverrides,
        targetOptions,
        visited,
        contextLabel
      )
    } finally {
      visited.delete(key)
    }
  }
}

/**
 * 解析并校验某个任务的最终选项与 pipeline_override。
 * 合并优先级（后者覆盖前者）：
 *   1. global_option（含激活子选项）
 *   2. task.pipeline_override
 *   3. task.option（含激活子选项）
 */
export function resolveTaskOverrides(
  iface: ResolvedProjectInterface,
  task: TaskDefinition,
  globalValues: OptionValueMap,
  taskValues: OptionValueMap
): ResolvedTaskConfig {
  const overrides: PipelineOverrideMap = {}
  const options: OptionValueMap = {}

  collectOptionKeys(
    iface,
    iface.global_option,
    globalValues,
    overrides,
    options,
    new Set(),
    `global_option -> ${task.name}`
  )

  mergeOverrideMap(overrides, task.pipeline_override)

  collectOptionKeys(iface, task.option, taskValues, overrides, options, new Set(), task.name)

  return { overrides, options }
}

/**
 * 返回 overrides 中在目标 Pipeline 里不存在的节点 ID 列表，便于尽早暴露失效配置或拼写错误。
 */
export function findUnknownOverrideNodes<TState extends WorkflowDataStore>(
  pipeline: Pipeline<TState>,
  overrides: PipelineOverrideMap
): string[] {
  return Object.keys(overrides).filter((nodeId) => !(nodeId in pipeline))
}

/**
 * 克隆 Pipeline 并应用覆写，绝不修改已注册的原始节点表。
 */
export function applyPipelineOverrides<TState extends WorkflowDataStore>(
  pipeline: Pipeline<TState>,
  overrides: PipelineOverrideMap
): Pipeline<TState> {
  const cloned: Pipeline<TState> = {}
  for (const [nodeId, node] of Object.entries(pipeline)) {
    const patch = overrides[nodeId]
    const nextRaw = patch?.next
    const normalizedNext =
      nextRaw === undefined ? node.next : Array.isArray(nextRaw) ? [...nextRaw] : [nextRaw]
    const onErrorRaw = patch?.onError as string | string[] | undefined
    const normalizedOnError =
      onErrorRaw === undefined
        ? undefined
        : Array.isArray(onErrorRaw)
          ? [...onErrorRaw]
          : [onErrorRaw]
    const nextNode: PipelineNode<TState> = {
      ...node,
      ...(patch?.name !== undefined ? { name: patch.name } : {}),
      ...(normalizedNext !== undefined ? { next: normalizedNext } : {}),
      ...(normalizedOnError !== undefined ? { onError: normalizedOnError } : {}),
      ...(patch?.preDelayMs !== undefined ? { preDelayMs: patch.preDelayMs } : {}),
      ...(patch?.postDelayMs !== undefined ? { postDelayMs: patch.postDelayMs } : {}),
      ...(patch?.preWaitFreezes !== undefined
        ? {
            preWaitFreezes:
              typeof patch.preWaitFreezes === 'object'
                ? { ...patch.preWaitFreezes }
                : patch.preWaitFreezes
          }
        : {}),
      ...(patch?.postWaitFreezes !== undefined
        ? {
            postWaitFreezes:
              typeof patch.postWaitFreezes === 'object'
                ? { ...patch.postWaitFreezes }
                : patch.postWaitFreezes
          }
        : {}),
      ...(patch?.focus !== undefined ? { focus: mergeFocusConfig(node.focus, patch.focus) } : {}),
      ...(patch?.timeoutMs !== undefined ? { timeoutMs: patch.timeoutMs } : {}),
      ...(patch?.rateLimitMs !== undefined ? { rateLimitMs: patch.rateLimitMs } : {}),
      ...(patch?.repeat !== undefined ? { repeat: patch.repeat } : {}),
      ...(patch?.maxVisits !== undefined ? { maxVisits: patch.maxVisits } : {}),
      params: {
        ...(node.params ?? {}),
        ...(patch?.params ?? {})
      }
    }
    cloned[nodeId] = nextNode
  }

  return cloned
}

/**
 * 日志脱敏：将 password=true 的输入字段替换为掩码。
 */
export function maskSensitiveOptions(
  iface: ResolvedProjectInterface,
  values: OptionValueMap
): OptionValueMap {
  const masked: OptionValueMap = {}
  for (const [key, val] of Object.entries(values)) {
    const def = iface.option[key]
    if (def?.type === 'input' && val && typeof val === 'object' && !Array.isArray(val)) {
      const secretFields = new Set((def.inputs ?? []).filter((f) => f.password).map((f) => f.name))
      const nextRecord: Record<string, string> = {}
      for (const [fk, fv] of Object.entries(val)) {
        nextRecord[fk] = secretFields.has(fk) && fv ? '******' : fv
      }
      masked[key] = nextRecord
    } else {
      masked[key] = val
    }
  }
  return masked
}

/**
 * 配置落盘脱敏：移除所有 password=true 的输入字段值，避免明文写入本地磁盘。
 */
export function stripSensitiveOptions(
  iface: ResolvedProjectInterface,
  values: OptionValueMap
): OptionValueMap {
  const sanitized: OptionValueMap = {}
  for (const [key, val] of Object.entries(values)) {
    const def = iface.option[key]
    if (def?.type === 'input' && val && typeof val === 'object' && !Array.isArray(val)) {
      const secretFields = new Set((def.inputs ?? []).filter((f) => f.password).map((f) => f.name))
      const nextRecord: Record<string, string> = {}
      for (const [fk, fv] of Object.entries(val)) {
        if (!secretFields.has(fk)) {
          nextRecord[fk] = fv
        }
      }
      sanitized[key] = nextRecord
    } else {
      sanitized[key] = val
    }
  }
  return sanitized
}
