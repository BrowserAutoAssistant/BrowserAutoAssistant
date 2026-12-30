import type { LogLevel, QueueTaskStatus } from '@browser-auto-assistant/sdk'

export type { LogLevel }

export type BrowserKind = 'chrome' | 'edge' | 'chromium' | 'brave' | 'custom'

export interface BrowserCandidate {
  id: string
  name: string
  kind: BrowserKind
  executablePath: string
}

export type BrowserConnectionState = 'disconnected' | 'connecting' | 'connected' | 'error'

export type BrowserConnectionMode = 'launch' | 'attach'

export interface BrowserPageInfo {
  index: number
  title: string
  url: string
  isActive: boolean
}

export interface BrowserStatus {
  state: BrowserConnectionState
  mode: BrowserConnectionMode | null
  browserName: string | null
  executablePath: string | null
  cdpEndpoint: string | null
  pages: BrowserPageInfo[]
  activePageIndex: number
  error: string | null
}

export interface BrowserViewport {
  width: number
  height: number
}

export interface LaunchBrowserOptions {
  executablePath: string
  browserName?: string
  cdpPort?: number
  userDataDir?: string
  initialUrl?: string
  headless?: boolean
  viewport?: BrowserViewport | null
}

export interface AttachBrowserOptions {
  cdpEndpoint: string
  viewport?: BrowserViewport | null
}

export type WorkflowRunState = 'idle' | 'running' | 'paused' | 'completed' | 'stopped' | 'error'

export interface PipelineSummary {
  id: string
  name: string
  description: string
  entry: string
  nodeCount: number
}

export interface WorkflowSnapshot {
  runState: WorkflowRunState
  stopping?: boolean
  pipelineId: string | null
  pipelineName: string | null
  currentNodeId: string | null
  currentTaskIndex: number
  currentTaskName: string | null
  lastFocusMessage?: string | null
  queue: QueueTaskStatus[]
  stepCount: number
  startedAt: string | null
  finishedAt: string | null
  error: string | null
}

export type WorkflowEventType =
  | 'queue:start'
  | 'task:start'
  | 'task:done'
  | 'task:error'
  | 'queue:done'
  | 'flow:start'
  | 'node:enter'
  | 'node:recognize'
  | 'node:action'
  | 'node:focus'
  | 'node:transition'
  | 'node:error'
  | 'flow:paused'
  | 'flow:resumed'
  | 'flow:done'

export interface WorkflowEvent {
  type: WorkflowEventType
  timestamp: string
  pipelineId: string
  taskName?: string
  nodeId?: string
  targetNodeId?: string
  message: string
}

export interface LogEntry {
  id: string
  timestamp: string
  level: LogLevel
  source: 'browser' | 'workflow' | 'system'
  taskName?: string
  nodeId?: string
  message: string
}
