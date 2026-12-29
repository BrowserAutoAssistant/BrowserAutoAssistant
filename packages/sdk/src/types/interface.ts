export interface GroupDefinition {
  name: string
  label?: string
  description?: string
  icon?: string
  default_expand?: boolean
}

export interface WaitFreezesOptions {
  /** 连续无变化的判定时长（毫秒），默认 200 */
  quietMs?: number
  /** 超时时长（毫秒），默认 10000 */
  timeoutMs?: number
  /** 采样间隔（毫秒），默认 50 */
  intervalMs?: number
  /** 目标元素选择器，默认 'body' */
  selector?: string
}

/**
 * 节点级等待 DOM 稳定配置（对应 MaaFramework pre_wait_freezes / post_wait_freezes）：
 * - true：使用默认参数等待 DOM 稳定
 * - false / 0：禁用
 * - 正数：简写为 quietMs（连续无变化毫秒数）
 * - 对象：自定义 quietMs / timeoutMs / intervalMs / selector
 */
export type WaitFreezesConfig = boolean | number | WaitFreezesOptions

export type FocusMessage =
  | string
  | {
      message: string
      level?: 'info' | 'warn' | 'error'
    }

export interface FocusHookMap {
  /** 识别命中进入节点时输出（对应 MaaFramework Node.Recognition.Succeeded） */
  onRecognized?: FocusMessage
  /** 动作开始前输出（对应 MaaFramework Node.Action.Starting） */
  onActionStart?: FocusMessage
  /** 动作执行成功后输出（对应 MaaFramework Node.Action.Succeeded） */
  onActionSucceeded?: FocusMessage
  /** 动作执行失败时输出（对应 MaaFramework Node.Action.Failed） */
  onActionFailed?: FocusMessage
  /** 等待 next 超时时输出 */
  onTimeout?: FocusMessage
}

/**
 * 节点声明式消息配置（对应 MaaFramework focus）：
 * - string：简写；有 action 时在动作成功后输出，无 action 时在识别命中进入节点时输出
 * - FocusHookMap：按节点生命周期阶段分别声明消息与日志级别
 */
export type FocusConfig = string | FocusHookMap

export interface PipelineNodeOverride {
  name?: string
  next?: string | string[]
  onError?: string[]
  preDelayMs?: number
  postDelayMs?: number
  preWaitFreezes?: WaitFreezesConfig
  postWaitFreezes?: WaitFreezesConfig
  focus?: FocusConfig
  timeoutMs?: number
  rateLimitMs?: number
  repeat?: number
  maxVisits?: number
  params?: Record<string, unknown>
}

export type PipelineOverrideMap = Record<string, PipelineNodeOverride>

export type OptionType = 'select' | 'checkbox' | 'switch' | 'input' | 'file'

export interface OptionCase {
  name: string
  label?: string
  description?: string
  icon?: string
  option?: string[]
  pipeline_override?: PipelineOverrideMap
}

export type InputWidgetType = 'text' | 'file' | 'directory'
export type InputPipelineType = 'string' | 'int' | 'bool'

export interface InputFieldDefinition {
  name: string
  label?: string
  description?: string
  default?: string
  input_type?: InputWidgetType
  extensions?: string[]
  pipeline_type?: InputPipelineType
  verify?: string
  pattern_msg?: string
  password?: boolean
}

export interface OptionDefinition {
  type?: OptionType
  label?: string
  description?: string
  icon?: string
  cases?: OptionCase[]
  inputs?: InputFieldDefinition[]
  default?: string
  extensions?: string[]
  default_case?: string | string[]
  min_count?: number
  max_count?: number
  pipeline_override?: PipelineOverrideMap
}

export type OptionValue = string | string[] | Record<string, string>
export type OptionValueMap = Record<string, OptionValue>

export interface TaskDefinition {
  name: string
  label?: string
  /** 入口节点名（对应全局 Pipeline 中的节点 ID） */
  entry: string
  default_check?: boolean
  description?: string
  icon?: string
  group?: string[]
  option?: string[]
  pipeline_override?: PipelineOverrideMap
}

export interface PresetTaskItem {
  name: string
  enabled?: boolean
  option?: OptionValueMap
}

export interface PresetDefinition {
  name: string
  label?: string
  description?: string
  icon?: string
  task: PresetTaskItem[]
}

export interface ProjectInterfaceFile {
  interface_version?: number
  name?: string
  label?: string
  version?: string
  description?: string
  import?: string[]
  group?: GroupDefinition[]
  task?: TaskDefinition[]
  option?: Record<string, OptionDefinition>
  global_option?: string[]
  preset?: PresetDefinition[]
}

export interface ResolvedProjectInterface {
  interface_version: number
  name: string
  label?: string
  version?: string
  description?: string
  group: GroupDefinition[]
  task: TaskDefinition[]
  option: Record<string, OptionDefinition>
  global_option: string[]
  preset: PresetDefinition[]
}

export interface SavedTask {
  id: string
  taskName: string
  customName?: string
  enabled: boolean
  expanded: boolean
  options: OptionValueMap
}

export interface QueueTaskItem {
  id?: string
  taskName: string
  options: OptionValueMap
}

export type QueueItemRunState =
  'pending' | 'running' | 'completed' | 'failed' | 'skipped' | 'stopped'

export interface QueueTaskStatus {
  id?: string
  taskName: string
  label: string
  status: QueueItemRunState
  error?: string
}

export interface StartQueueRequest {
  tasks: QueueTaskItem[]
  globalOptions: OptionValueMap
}

export interface UserWorkflowConfig {
  activePreset?: string
  selectedTasks?: SavedTask[]
  /** Legacy fields kept optional for automatic migration */
  taskOrder?: string[]
  enabledTasks?: string[]
  taskOptions?: Record<string, OptionValueMap>
  globalOptions: OptionValueMap
}

export type PickPathMode = 'file' | 'directory'
