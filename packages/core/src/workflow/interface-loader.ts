import { readFileSync } from 'fs'
import { dirname, resolve } from 'path'
import type {
  GroupDefinition,
  OptionDefinition,
  Pipeline,
  PresetDefinition,
  ProjectInterfaceFile,
  ResolvedProjectInterface,
  TaskDefinition
} from '@browser-auto-assistant/sdk'

function readJsonFile(filePath: string): ProjectInterfaceFile {
  const raw = readFileSync(filePath, 'utf-8')
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`配置文件必须是 JSON 对象: ${filePath}`)
  }
  return parsed as ProjectInterfaceFile
}

function appendUniqueByName<T extends { name: string }>(
  target: T[],
  source: T[] | undefined
): void {
  if (!source) return
  const seen = new Set(target.map((item) => item.name))
  for (const item of source) {
    if (!seen.has(item.name)) {
      target.push(item)
      seen.add(item.name)
    }
  }
}

function appendUniqueStrings(target: string[], source: string[] | undefined): void {
  if (!source) return
  const seen = new Set(target)
  for (const item of source) {
    if (!seen.has(item)) {
      target.push(item)
      seen.add(item)
    }
  }
}

const VALID_OPTION_TYPES = new Set(['select', 'checkbox', 'switch', 'input', 'file'])

function detectOptionCycles(iface: ResolvedProjectInterface, sourcePath: string): void {
  const state = new Map<string, 'visiting' | 'visited'>()

  const visit = (key: string, stack: string[]): void => {
    const current = state.get(key)
    if (current === 'visited') return
    if (current === 'visiting') {
      const cycleStart = stack.indexOf(key)
      const cyclePath = [...stack.slice(cycleStart), key].join(' -> ')
      throw new Error(`检测到选项循环引用: ${cyclePath} (${sourcePath})`)
    }

    state.set(key, 'visiting')
    const def = iface.option[key]
    for (const c of def?.cases ?? []) {
      for (const childKey of c.option ?? []) {
        if (iface.option[childKey]) {
          visit(childKey, [...stack, key])
        }
      }
    }
    state.set(key, 'visited')
  }

  for (const key of Object.keys(iface.option)) {
    visit(key, [])
  }
}

function validateProjectInterface(iface: ResolvedProjectInterface, sourcePath: string): void {
  const groupNames = new Set(iface.group.map((g) => g.name))
  const optionKeys = new Set(Object.keys(iface.option))

  // 校验 option 定义本身
  for (const [key, opt] of Object.entries(iface.option)) {
    const type = opt.type ?? 'select'
    if (!VALID_OPTION_TYPES.has(type)) {
      throw new Error(`选项 "${key}" 包含不支持的 type "${String(opt.type)}" (${sourcePath})`)
    }

    if (type === 'input') {
      for (const field of opt.inputs ?? []) {
        if (field.password && field.default !== undefined) {
          throw new Error(
            `选项 "${key}" 的输入字段 "${field.name}" 同时设置了 password=true 与 default (${sourcePath})`
          )
        }
        if (field.verify !== undefined) {
          try {
            new RegExp(field.verify)
          } catch {
            throw new Error(
              `选项 "${key}" 的输入字段 "${field.name}" 包含无效的 verify 正则 "${field.verify}" (${sourcePath})`
            )
          }
        }
      }
    }

    if (type === 'checkbox') {
      const len = opt.cases?.length ?? 0
      const min = opt.min_count ?? 0
      if (min < 0 || !Number.isInteger(min)) {
        throw new Error(`选项 "${key}" 的 min_count 必须为非负整数`)
      }
      if (min > len) {
        throw new Error(`选项 "${key}" 的 min_count (${min}) 大于 cases 数量 (${len})`)
      }
      if (opt.max_count !== undefined) {
        if (opt.max_count < 0 || !Number.isInteger(opt.max_count)) {
          throw new Error(`选项 "${key}" 的 max_count 必须为非负整数`)
        }
        if (opt.max_count > len) {
          throw new Error(`选项 "${key}" 的 max_count (${opt.max_count}) 大于 cases 数量 (${len})`)
        }
        if (min > opt.max_count) {
          throw new Error(`选项 "${key}" 的 min_count (${min}) 大于 max_count (${opt.max_count})`)
        }
      }
    }

    if (type === 'switch' && (opt.cases?.length ?? 0) !== 2) {
      throw new Error(`switch 类型选项 "${key}" 必须恰好包含 2 个 cases`)
    }

    if (type === 'select' && (opt.cases?.length ?? 0) === 0) {
      throw new Error(`select 类型选项 "${key}" 至少需要包含 1 个 case`)
    }

    const caseNames = new Set<string>()
    for (const c of opt.cases ?? []) {
      if (caseNames.has(c.name)) {
        throw new Error(`选项 "${key}" 存在重复的分支名 "${c.name}"`)
      }
      caseNames.add(c.name)
    }
    if (type === 'checkbox' && Array.isArray(opt.default_case)) {
      for (const name of opt.default_case) {
        if (!caseNames.has(name)) {
          throw new Error(`选项 "${key}" 的 default_case 引用了不存在的分支 "${name}"`)
        }
      }
    } else if (
      (type === 'select' || type === 'switch') &&
      typeof opt.default_case === 'string' &&
      !caseNames.has(opt.default_case)
    ) {
      throw new Error(`选项 "${key}" 的 default_case 引用了不存在的分支 "${opt.default_case}"`)
    }

    for (const c of opt.cases ?? []) {
      for (const childKey of c.option ?? []) {
        if (!optionKeys.has(childKey)) {
          throw new Error(`选项 "${key}" 的分支 "${c.name}" 引用了未定义的子选项 "${childKey}"`)
        }
      }
    }
  }

  // 校验 global_option
  for (const key of iface.global_option) {
    if (!optionKeys.has(key)) {
      throw new Error(`global_option 引用了未定义的选项 "${key}"`)
    }
  }

  // 校验 task 引用
  const taskNames = new Set<string>()
  for (const task of iface.task) {
    if (!task.name) {
      throw new Error(`存在缺少 name 的任务定义 (${sourcePath})`)
    }
    if (!task.entry || !task.entry.trim()) {
      throw new Error(`任务 "${task.name}" 缺少有效的 entry 入口节点 (${sourcePath})`)
    }
    if (taskNames.has(task.name)) {
      throw new Error(`存在重复的任务名 "${task.name}"`)
    }
    taskNames.add(task.name)

    for (const g of task.group ?? []) {
      if (!groupNames.has(g)) {
        throw new Error(`任务 "${task.name}" 引用了未定义的分组 "${g}"`)
      }
    }
    for (const key of task.option ?? []) {
      if (!optionKeys.has(key)) {
        throw new Error(`任务 "${task.name}" 引用了未定义的选项 "${key}"`)
      }
    }
  }

  // 校验 preset 引用
  const presetNames = new Set<string>()
  for (const preset of iface.preset) {
    if (!preset.name) {
      throw new Error(`存在缺少 name 的预设定义 (${sourcePath})`)
    }
    if (presetNames.has(preset.name)) {
      throw new Error(`存在重复的预设名 "${preset.name}"`)
    }
    presetNames.add(preset.name)
    if (!Array.isArray(preset.task)) {
      throw new Error(`预设 "${preset.name}" 的 task 字段必须是数组 (${sourcePath})`)
    }
    for (const item of preset.task) {
      if (!taskNames.has(item.name)) {
        throw new Error(`预设 "${preset.name}" 引用了未定义的任务 "${item.name}"`)
      }
    }
  }

  detectOptionCycles(iface, sourcePath)
}

/**
 * 加载主 interface.json 并按 PI V2 规则合并所有 import 分片文件：
 * - task / preset: 追加到主数组末尾
 * - option: 对象浅合并，后导入的同名键覆盖前者
 * - global_option: 追加并按 option 键名去重，保留先出现项
 * - group: 追加并按 name 去重，保留先出现项
 */
export function loadProjectInterface(
  interfacePath: string,
  pipeline?: Pipeline
): ResolvedProjectInterface {
  const main = readJsonFile(interfacePath)
  if (main.interface_version !== 2) {
    throw new Error(
      `不支持的 interface_version: ${String(main.interface_version)}（仅支持 2）: ${interfacePath}`
    )
  }

  const baseDir = dirname(interfacePath)
  const group: GroupDefinition[] = []
  const task: TaskDefinition[] = []
  const option: Record<string, OptionDefinition> = {}
  const globalOption: string[] = []
  const preset: PresetDefinition[] = []
  const taskSources = new Map<TaskDefinition, string>()

  function appendTasks(tasks: TaskDefinition[] | undefined, source: string): void {
    for (const definition of tasks ?? []) {
      task.push(definition)
      taskSources.set(definition, source)
    }
  }

  // 先写入主文件内容
  appendUniqueByName(group, main.group)
  appendTasks(main.task, interfacePath)
  if (main.option) Object.assign(option, main.option)
  appendUniqueStrings(globalOption, main.global_option)
  if (main.preset) preset.push(...main.preset)

  // 再按 import 顺序合并分片
  for (const relPath of main.import ?? []) {
    const fragmentPath = resolve(baseDir, relPath)
    const fragment = readJsonFile(fragmentPath)
    appendUniqueByName(group, fragment.group)
    appendTasks(fragment.task, fragmentPath)
    if (fragment.option) Object.assign(option, fragment.option)
    appendUniqueStrings(globalOption, fragment.global_option)
    if (fragment.preset) preset.push(...fragment.preset)
  }

  const resolved: ResolvedProjectInterface = {
    interface_version: 2,
    name: main.name ?? 'automation-project',
    label: main.label,
    version: main.version,
    description: main.description,
    group,
    task,
    option,
    global_option: globalOption,
    preset
  }

  validateProjectInterface(resolved, interfacePath)
  if (pipeline) {
    for (const definition of task) {
      if (!Object.hasOwn(pipeline, definition.entry)) {
        throw new Error(
          `任务 "${definition.name}" 引用了不存在的入口节点 "${definition.entry}" (${taskSources.get(definition)})`
        )
      }
    }
  }
  return resolved
}
