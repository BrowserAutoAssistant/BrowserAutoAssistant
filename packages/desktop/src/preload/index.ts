import { contextBridge, ipcRenderer } from 'electron'
import type { PickPathMode, StartQueueRequest, UserWorkflowConfig } from '@shared/interface'
import {
  IPC_CHANNELS,
  type AppApi,
  type AttachBrowserOptions,
  type BrowserStatus,
  type ExportLogsRequest,
  type LaunchBrowserOptions,
  type LogEntry,
  type WorkflowSnapshot
} from '@shared/ipc'

function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T): void => {
    listener(payload)
  }
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

const api: AppApi = {
  ping: () => ipcRenderer.invoke(IPC_CHANNELS.PING),
  getAppMeta: () => ipcRenderer.invoke(IPC_CHANNELS.APP_GET_META),
  browser: {
    discover: () => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_DISCOVER),
    pickExecutable: () => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_PICK_EXECUTABLE),
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_GET_STATUS),
    launch: (options: LaunchBrowserOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.BROWSER_LAUNCH, options),
    attach: (options: AttachBrowserOptions) =>
      ipcRenderer.invoke(IPC_CHANNELS.BROWSER_ATTACH, options),
    disconnect: () => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_DISCONNECT),
    close: () => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_CLOSE),
    listPages: () => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_LIST_PAGES),
    focusPage: (index: number) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_FOCUS_PAGE, index),
    navigate: (url: string) => ipcRenderer.invoke(IPC_CHANNELS.BROWSER_NAVIGATE, url),
    onStatusChanged: (listener: (status: BrowserStatus) => void) =>
      subscribe(IPC_CHANNELS.BROWSER_STATUS_CHANGED, listener)
  },
  workflow: {
    listPipelines: () => ipcRenderer.invoke(IPC_CHANNELS.WORKFLOW_LIST_PIPELINES),
    getInterface: () => ipcRenderer.invoke(IPC_CHANNELS.WORKFLOW_GET_INTERFACE),
    getState: () => ipcRenderer.invoke(IPC_CHANNELS.WORKFLOW_GET_STATE),
    start: (pipelineId: string) => ipcRenderer.invoke(IPC_CHANNELS.WORKFLOW_START, pipelineId),
    startQueue: (request: StartQueueRequest) =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKFLOW_START_QUEUE, request),
    pause: () => ipcRenderer.invoke(IPC_CHANNELS.WORKFLOW_PAUSE),
    resume: () => ipcRenderer.invoke(IPC_CHANNELS.WORKFLOW_RESUME),
    stop: () => ipcRenderer.invoke(IPC_CHANNELS.WORKFLOW_STOP),
    getConfig: () => ipcRenderer.invoke(IPC_CHANNELS.WORKFLOW_GET_CONFIG),
    saveConfig: (config: UserWorkflowConfig) =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKFLOW_SAVE_CONFIG, config),
    onStateChanged: (listener: (snapshot: WorkflowSnapshot) => void) =>
      subscribe(IPC_CHANNELS.WORKFLOW_STATE_CHANGED, listener)
  },
  fs: {
    select: (mode: PickPathMode, extensions?: string[]) =>
      ipcRenderer.invoke(IPC_CHANNELS.DIALOG_PICK_PATH, mode, extensions)
  },
  onLog: (listener: (entry: LogEntry) => void) => subscribe(IPC_CHANNELS.APP_LOG, listener),
  getLogs: () => ipcRenderer.invoke(IPC_CHANNELS.APP_GET_LOGS),
  exportLogs: (request: ExportLogsRequest) =>
    ipcRenderer.invoke(IPC_CHANNELS.APP_EXPORT_LOGS, request)
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.api = api
}
