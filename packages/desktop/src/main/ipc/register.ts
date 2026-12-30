import { writeFile } from 'fs/promises'
import { join } from 'path'
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import type { PickPathMode, StartQueueRequest, UserWorkflowConfig } from '@shared/interface'
import { normalizeFileExtensions } from '@shared/file-options'
import {
  IPC_CHANNELS,
  type AppMeta,
  type AttachBrowserOptions,
  type BrowserStatus,
  type ExportLogsRequest,
  type ExportLogsResult,
  type LaunchBrowserOptions,
  type LogEntry,
  type PingResult,
  type WorkflowEvent,
  type WorkflowSnapshot
} from '@shared/ipc'
import {
  BrowserController,
  backendLogger,
  createZipBufferAsync,
  discoverBrowsers,
  formatErrorMessage,
  formatLogLines,
  loadUserWorkflowConfigAsync,
  saveUserWorkflowConfigAsync,
  type WorkflowManager
} from '@browser-auto-assistant/core'
import { pickBrowserExecutable } from '@main/browser-dialog'

const MAX_BACKEND_EVENTS = 1000
const backendEvents: WorkflowEvent[] = []

function pushBackendEvent(event: WorkflowEvent): void {
  backendEvents.push(event)
  if (backendEvents.length > MAX_BACKEND_EVENTS) {
    backendEvents.splice(0, backendEvents.length - MAX_BACKEND_EVENTS)
  }
}

function buildExportFilename(prefix: string): string {
  const now = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${prefix}-logs-${stamp}.zip`
}

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload)
    }
  }
}

function getConfigPath(): string {
  return join(app.getPath('userData'), 'workflow-config.json')
}

export interface RegisterIpcMeta extends AppMeta {
  logFilePrefix: string
  configPath?: string
}

export function registerIpcHandlers(
  browser: BrowserController,
  workflow: WorkflowManager,
  meta?: Partial<RegisterIpcMeta>
): void {
  const resolvedMeta: RegisterIpcMeta = {
    id: meta?.id?.trim() || 'app',
    name: meta?.name?.trim() || 'Automation',
    version: meta?.version?.trim() || app.getVersion(),
    logFilePrefix: meta?.logFilePrefix?.trim() || 'app',
    configPath: meta?.configPath?.trim() || undefined
  }
  const resolveConfigPath = (): string => resolvedMeta.configPath ?? getConfigPath()

  backendLogger.subscribe((entry) => {
    if (entry.level !== 'debug') {
      broadcast(IPC_CHANNELS.APP_LOG, entry)
    }
  })

  browser.on('status', (status: BrowserStatus) => {
    broadcast(IPC_CHANNELS.BROWSER_STATUS_CHANGED, status)
  })

  browser.on('log', (entry: LogEntry) => {
    backendLogger.record(entry)
  })

  workflow.on('state', (snapshot: WorkflowSnapshot) => {
    broadcast(IPC_CHANNELS.WORKFLOW_STATE_CHANGED, snapshot)
  })

  workflow.on('event', (event: WorkflowEvent) => {
    pushBackendEvent(event)
  })

  workflow.on('log', (entry: LogEntry) => {
    backendLogger.record(entry)
  })

  ipcMain.handle(IPC_CHANNELS.PING, (): PingResult => ({
    status: 'ok',
    timestamp: new Date().toISOString()
  }))

  ipcMain.handle(IPC_CHANNELS.APP_GET_META, (): AppMeta => ({
    id: resolvedMeta.id,
    name: resolvedMeta.name,
    version: resolvedMeta.version
  }))

  ipcMain.handle(IPC_CHANNELS.BROWSER_DISCOVER, () => {
    const candidates = discoverBrowsers()
    backendLogger.debug(
      'browser',
      `扫描本机浏览器完成，发现 ${candidates.length} 个候选${
        candidates.length > 0 ? `: ${candidates.map((c) => c.name).join(', ')}` : ''
      }`
    )
    return candidates
  })

  ipcMain.handle(IPC_CHANNELS.BROWSER_PICK_EXECUTABLE, async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const picked = await pickBrowserExecutable(win)
    if (picked) {
      backendLogger.info('browser', `已选择自定义浏览器可执行文件: ${picked.executablePath}`)
    } else {
      backendLogger.debug('browser', '已取消选择浏览器可执行文件')
    }
    return picked
  })

  ipcMain.handle(IPC_CHANNELS.BROWSER_GET_STATUS, async () => {
    return await browser.getDetailedStatus()
  })

  ipcMain.handle(IPC_CHANNELS.BROWSER_LAUNCH, async (_, options: LaunchBrowserOptions) => {
    const viewportDesc = options.viewport
      ? `${options.viewport.width}x${options.viewport.height}`
      : '自适应'
    backendLogger.info(
      'browser',
      `正在启动浏览器: ${options.executablePath} (port=${options.cdpPort ?? 9222}, 视口=${viewportDesc})`
    )
    try {
      const status = await browser.launch(options)
      backendLogger.info(
        'browser',
        `浏览器已连接 (${status.cdpEndpoint}, 共 ${status.pages.length} 个标签页)`
      )
      return status
    } catch (error) {
      backendLogger.error('browser', `启动浏览器失败: ${formatErrorMessage(error)}`)
      throw error
    }
  })

  ipcMain.handle(IPC_CHANNELS.BROWSER_ATTACH, async (_, options: AttachBrowserOptions) => {
    const viewportDesc = options.viewport
      ? `${options.viewport.width}x${options.viewport.height}`
      : '自适应'
    backendLogger.info('browser', `正在连接 CDP: ${options.cdpEndpoint} (视口=${viewportDesc})`)
    try {
      const status = await browser.attach(options)
      backendLogger.info(
        'browser',
        `已接入外部浏览器 (${status.cdpEndpoint}, 共 ${status.pages.length} 个标签页)`
      )
      return status
    } catch (error) {
      backendLogger.error('browser', `连接 CDP 失败: ${formatErrorMessage(error)}`)
      throw error
    }
  })

  ipcMain.handle(IPC_CHANNELS.BROWSER_DISCONNECT, async () => {
    try {
      const status = await browser.disconnect()
      backendLogger.info('browser', '已断开浏览器 CDP 连接')
      return status
    } catch (error) {
      backendLogger.error('browser', `断开浏览器连接失败: ${formatErrorMessage(error)}`)
      throw error
    }
  })

  ipcMain.handle(IPC_CHANNELS.BROWSER_CLOSE, async () => {
    backendLogger.warn('browser', '正在关闭驻场浏览器')
    try {
      const status = await browser.closeBrowser()
      backendLogger.info('browser', '已关闭驻场浏览器')
      return status
    } catch (error) {
      backendLogger.error('browser', `关闭驻场浏览器失败: ${formatErrorMessage(error)}`)
      throw error
    }
  })

  ipcMain.handle(IPC_CHANNELS.BROWSER_LIST_PAGES, async () => {
    return await browser.listPages()
  })

  ipcMain.handle(IPC_CHANNELS.BROWSER_FOCUS_PAGE, async (_, index: number) => {
    try {
      return await browser.focusPage(index)
    } catch (error) {
      backendLogger.error('browser', `切换标签页 #${index + 1} 失败: ${formatErrorMessage(error)}`)
      throw error
    }
  })

  ipcMain.handle(IPC_CHANNELS.BROWSER_NAVIGATE, async (_, url: string) => {
    backendLogger.info('browser', `导航至: ${url}`)
    try {
      return await browser.navigate(url)
    } catch (error) {
      backendLogger.error('browser', `导航失败 (${url}): ${formatErrorMessage(error)}`)
      throw error
    }
  })

  ipcMain.handle(IPC_CHANNELS.WORKFLOW_LIST_PIPELINES, () => {
    return workflow.listPipelines()
  })

  ipcMain.handle(IPC_CHANNELS.WORKFLOW_GET_INTERFACE, () => {
    return workflow.getProjectInterface()
  })

  ipcMain.handle(IPC_CHANNELS.WORKFLOW_GET_STATE, () => {
    return workflow.getState()
  })

  ipcMain.handle(IPC_CHANNELS.WORKFLOW_START, async (_, pipelineId: string) => {
    try {
      return await workflow.start(pipelineId)
    } catch (error) {
      backendLogger.error(
        'workflow',
        `启动任务流失败 (${pipelineId}): ${formatErrorMessage(error)}`,
        { taskName: pipelineId }
      )
      throw error
    }
  })

  ipcMain.handle(IPC_CHANNELS.WORKFLOW_START_QUEUE, async (_, request: StartQueueRequest) => {
    try {
      return await workflow.startQueue(request)
    } catch (error) {
      backendLogger.error('workflow', `启动任务队列失败: ${formatErrorMessage(error)}`)
      throw error
    }
  })

  ipcMain.handle(IPC_CHANNELS.WORKFLOW_PAUSE, () => {
    return workflow.pause()
  })

  ipcMain.handle(IPC_CHANNELS.WORKFLOW_RESUME, () => {
    return workflow.resume()
  })

  ipcMain.handle(IPC_CHANNELS.WORKFLOW_STOP, () => {
    return workflow.stop()
  })

  ipcMain.handle(IPC_CHANNELS.WORKFLOW_GET_CONFIG, async () => {
    const configPath = resolveConfigPath()
    const config = await loadUserWorkflowConfigAsync(configPath, (error, isMissing) => {
      if (isMissing) {
        backendLogger.debug('system', `未发现历史工作流配置文件，将使用默认配置: ${configPath}`)
      } else {
        backendLogger.warn(
          'system',
          `读取工作流配置失败，将回退到默认配置 (${configPath}): ${formatErrorMessage(error)}`
        )
      }
    })
    if (config) {
      backendLogger.debug(
        'system',
        `已加载工作流配置（${config.selectedTasks?.length ?? 0} 个任务）`
      )
    }
    return config
  })

  ipcMain.handle(IPC_CHANNELS.WORKFLOW_SAVE_CONFIG, async (_, config: UserWorkflowConfig) => {
    const configPath = resolveConfigPath()
    try {
      await saveUserWorkflowConfigAsync(configPath, config, workflow.getProjectInterface())
      backendLogger.debug(
        'system',
        `已保存工作流配置（${config.selectedTasks?.length ?? 0} 个任务）`
      )
    } catch (error) {
      backendLogger.error(
        'system',
        `保存工作流配置失败 (${configPath}): ${formatErrorMessage(error)}`
      )
      throw error
    }
  })

  ipcMain.handle(
    IPC_CHANNELS.DIALOG_PICK_PATH,
    async (event, mode: PickPathMode, extensions?: string[]) => {
      const win = BrowserWindow.fromWebContents(event.sender)
      const options: Electron.OpenDialogOptions = {
        properties: [mode === 'directory' ? 'openDirectory' : 'openFile']
      }
      if (mode === 'file') {
        const allowed = normalizeFileExtensions(extensions)
        if (allowed.length) {
          options.filters = [{ name: '支持的文件', extensions: allowed }]
        }
      }
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      const picked = result.canceled ? null : (result.filePaths[0] ?? null)
      if (picked) {
        backendLogger.debug('system', `已选择${mode === 'directory' ? '目录' : '文件'}: ${picked}`)
      } else {
        backendLogger.debug('system', `用户取消了${mode === 'directory' ? '目录' : '文件'}选择`)
      }
      return picked
    }
  )

  ipcMain.handle(IPC_CHANNELS.APP_GET_LOGS, (): LogEntry[] => {
    return backendLogger.getUiLogs()
  })

  ipcMain.handle(
    IPC_CHANNELS.APP_EXPORT_LOGS,
    async (event, request: ExportLogsRequest): Promise<ExportLogsResult> => {
      const win = BrowserWindow.fromWebContents(event.sender)
      const saveOptions: Electron.SaveDialogOptions = {
        title: '导出日志压缩包',
        defaultPath: buildExportFilename(resolvedMeta.logFilePrefix),
        filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }]
      }
      const result = win
        ? await dialog.showSaveDialog(win, saveOptions)
        : await dialog.showSaveDialog(saveOptions)
      if (result.canceled || !result.filePath) {
        backendLogger.debug('system', '用户取消了日志导出')
        return { canceled: true }
      }

      const backendLogsSnapshot = backendLogger.getLogs()
      const frontendLogs = Array.isArray(request?.frontendLogs) ? request.frontendLogs : []
      const frontendEvents = Array.isArray(request?.workflowEvents) ? request.workflowEvents : []

      const meta = {
        exportedAt: new Date().toISOString(),
        appVersion: app.getVersion(),
        platform: process.platform,
        arch: process.arch,
        electron: process.versions.electron,
        node: process.versions.node,
        counts: {
          backendLogs: backendLogsSnapshot.length,
          backendEvents: backendEvents.length,
          frontendLogs: frontendLogs.length,
          frontendEvents: frontendEvents.length
        },
        workflowState: workflow.getState(),
        browserStatus: browser.getStatus()
      }

      try {
        const zipEntries = [
          { name: 'meta.json', data: Buffer.from(JSON.stringify(meta, null, 2), 'utf8') },
          {
            name: 'backend/logs.log',
            data: Buffer.from(formatLogLines(backendLogsSnapshot), 'utf8')
          },
          {
            name: 'backend/workflow-events.json',
            data: Buffer.from(JSON.stringify(backendEvents, null, 2), 'utf8')
          },
          { name: 'frontend/logs.log', data: Buffer.from(formatLogLines(frontendLogs), 'utf8') },
          ...(frontendEvents.length > 0
            ? [
                {
                  name: 'frontend/workflow-events.json',
                  data: Buffer.from(JSON.stringify(frontendEvents, null, 2), 'utf8')
                }
              ]
            : [])
        ]
        const zipBuffer = await createZipBufferAsync(zipEntries)

        await writeFile(result.filePath, zipBuffer)
        backendLogger.info(
          'system',
          `已导出日志压缩包: ${result.filePath} (后端 ${backendLogsSnapshot.length} 条 / 前端 ${frontendLogs.length} 条)`
        )
        return { canceled: false, filePath: result.filePath }
      } catch (error) {
        backendLogger.error(
          'system',
          `写入日志压缩包失败 (${result.filePath}): ${formatErrorMessage(error)}`
        )
        throw error
      }
    }
  )
}
