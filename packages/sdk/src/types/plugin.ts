import type { Pipeline } from './workflow'

/** 宿主与外置插件之间的契约主版本号，破坏性变更时递增 */
export const PLUGIN_API_VERSION = 1

export interface ProjectPluginMeta {
  /** 插件契约版本号（由 defineProjectPlugin 自动填充为 PLUGIN_API_VERSION） */
  apiVersion?: number
  /** 项目唯一标识（也用于默认 AppUserModelId / 日志文件前缀 / 外置配置目录推导） */
  id?: string
  /** 应用显示名称（用于窗口标题、左上角徽标、前端日志前缀） */
  name?: string
  /** Windows AppUserModelId */
  appUserModelId?: string
  /** 导出日志压缩包文件名前缀 */
  logFilePrefix?: string
}

export interface ProjectPlugin extends ProjectPluginMeta {
  /** 显式传入的 Pipeline 列表 */
  pipelines?: readonly Pipeline[]
  /** 延迟加载的 Pipeline 工厂（例如按需组合或兼容 import.meta.glob） */
  loadPipeline?: () => Pipeline
}

/** 外置项目目录清单文件（project.json 或 package.json#baa） */
export interface ExternalProjectManifest {
  /** 插件契约版本号，宿主加载外置目录前会校验兼容性 */
  apiVersion?: number
  /** 编译该外置插件时所使用的 @browser-auto-assistant/sdk 版本（用于诊断提示） */
  sdkVersion?: string
  /** 相对项目根目录的预编译插件入口路径（默认按 plugin.mjs / plugin.cjs / index.mjs / index.cjs 查找） */
  entry?: string
  /** 相对项目根目录的 interface.json 路径（覆盖默认的项目根目录 'interface.json'） */
  interfaceRelativePath?: string
  /** 相对项目根目录的窗口图标路径（默认查找 icon.png / assets/icon.png） */
  icon?: string
}

export function defineProjectPlugin(plugin: ProjectPlugin): ProjectPlugin {
  return {
    apiVersion: PLUGIN_API_VERSION,
    ...plugin
  }
}
