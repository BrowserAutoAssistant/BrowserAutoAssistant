/**
 * 面向业务项目单测与集成测试的受控测试入口（@browser-auto-assistant/core/testing）。
 * 仅暴露工作流运行器、PI V2 加载/覆写解析与脱敏工具，隐藏浏览器进程控制与宿主基础设施细节。
 */
export {
  WorkflowManager,
  applyPipelineOverrides,
  findUnknownOverrideNodes,
  getDefaultOptionValue,
  loadProjectInterface,
  maskSensitiveOptions,
  resolveTaskOverrides,
  stripSensitiveOptions,
  type ResolvedTaskConfig
} from './workflow'
export type {
  PipelineSummary,
  WorkflowEvent,
  WorkflowEventType,
  WorkflowRunState,
  WorkflowSnapshot
} from './types'
