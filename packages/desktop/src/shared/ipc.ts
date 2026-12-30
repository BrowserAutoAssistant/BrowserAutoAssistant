import type {
  PickPathMode,
  ResolvedProjectInterface,
  StartQueueRequest,
  UserWorkflowConfig
} from '@browser-auto-assistant/sdk/interface'
import type {
  AttachBrowserOptions,
  BrowserCandidate,
  BrowserConnectionMode,
  BrowserConnectionState,
  BrowserKind,
  BrowserPageInfo,
  BrowserStatus,
  BrowserViewport,
  LaunchBrowserOptions,
  LogEntry,
  LogLevel,
  PipelineSummary,
  WorkflowEvent,
  WorkflowEventType,
  WorkflowRunState,
  WorkflowSnapshot
} from '@browser-auto-assistant/core'

export type {
  AttachBrowserOptions,
  BrowserCandidate,
  BrowserConnectionMode,
  BrowserConnectionState,
  BrowserKind,
  BrowserPageInfo,
  BrowserStatus,
  BrowserViewport,
  LaunchBrowserOptions,
  LogEntry,
  LogLevel,
  PipelineSummary,
  WorkflowEvent,
  WorkflowEventType,
  WorkflowRunState,
  WorkflowSnapshot
}

export const IPC_CHANNELS = {
  PING: 'app:ping',
  APP_GET_META: 'app:get-meta',
  BROWSER_DISCOVER: 'browser:discover',
  BROWSER_PICK_EXECUTABLE: 'browser:pick-executable',
  BROWSER_GET_STATUS: 'browser:get-status',
  BROWSER_LAUNCH: 'browser:launch',
  BROWSER_ATTACH: 'browser:attach',
  BROWSER_DISCONNECT: 'browser:disconnect',
  BROWSER_CLOSE: 'browser:close',
  BROWSER_LIST_PAGES: 'browser:list-pages',
  BROWSER_FOCUS_PAGE: 'browser:focus-page',
  BROWSER_NAVIGATE: 'browser:navigate',
  BROWSER_STATUS_CHANGED: 'browser:status-changed',
  WORKFLOW_LIST_PIPELINES: 'workflow:list-pipelines',
  WORKFLOW_GET_INTERFACE: 'workflow:get-interface',
  WORKFLOW_GET_STATE: 'workflow:get-state',
  WORKFLOW_START: 'workflow:start',
  WORKFLOW_START_QUEUE: 'workflow:start-queue',
  WORKFLOW_PAUSE: 'workflow:pause',
  WORKFLOW_RESUME: 'workflow:resume',
  WORKFLOW_STOP: 'workflow:stop',
  WORKFLOW_STATE_CHANGED: 'workflow:state-changed',
  WORKFLOW_GET_CONFIG: 'workflow:get-config',
  WORKFLOW_SAVE_CONFIG: 'workflow:save-config',
  DIALOG_PICK_PATH: 'dialog:pick-path',
  APP_LOG: 'app:log',
  APP_GET_LOGS: 'app:get-logs',
  APP_EXPORT_LOGS: 'app:export-logs'
} as const

export interface ExportLogsRequest {
  frontendLogs: LogEntry[]
  workflowEvents?: WorkflowEvent[]
}

export interface ExportLogsResult {
  canceled: boolean
  filePath?: string
}

export interface PingResult {
  status: 'ok'
  timestamp: string
}

export interface AppMeta {
  id: string
  name: string
  version: string
}

export interface AppApi {
  ping: () => Promise<PingResult>
  getAppMeta: () => Promise<AppMeta>
  browser: {
    discover: () => Promise<BrowserCandidate[]>
    pickExecutable: () => Promise<BrowserCandidate | null>
    getStatus: () => Promise<BrowserStatus>
    launch: (options: LaunchBrowserOptions) => Promise<BrowserStatus>
    attach: (options: AttachBrowserOptions) => Promise<BrowserStatus>
    disconnect: () => Promise<BrowserStatus>
    close: () => Promise<BrowserStatus>
    listPages: () => Promise<BrowserPageInfo[]>
    focusPage: (index: number) => Promise<BrowserStatus>
    navigate: (url: string) => Promise<BrowserStatus>
    onStatusChanged: (listener: (status: BrowserStatus) => void) => () => void
  }
  workflow: {
    listPipelines: () => Promise<PipelineSummary[]>
    getInterface: () => Promise<ResolvedProjectInterface | null>
    getState: () => Promise<WorkflowSnapshot>
    start: (pipelineId: string) => Promise<WorkflowSnapshot>
    startQueue: (request: StartQueueRequest) => Promise<WorkflowSnapshot>
    pause: () => Promise<WorkflowSnapshot>
    resume: () => Promise<WorkflowSnapshot>
    stop: () => Promise<WorkflowSnapshot>
    getConfig: () => Promise<UserWorkflowConfig | null>
    saveConfig: (config: UserWorkflowConfig) => Promise<void>
    onStateChanged: (listener: (snapshot: WorkflowSnapshot) => void) => () => void
  }
  fs: {
    select: (mode: PickPathMode, extensions?: string[]) => Promise<string | null>
  }
  onLog: (listener: (entry: LogEntry) => void) => () => void
  getLogs: () => Promise<LogEntry[]>
  exportLogs: (request: ExportLogsRequest) => Promise<ExportLogsResult>
}
