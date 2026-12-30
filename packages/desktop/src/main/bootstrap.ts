import { app, shell, BrowserWindow } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import type { ProjectPlugin } from '@browser-auto-assistant/sdk'
import {
  BrowserController,
  WorkflowManager,
  backendLogger,
  formatErrorMessage
} from '@browser-auto-assistant/core'
import { registerIpcHandlers } from './ipc/register'
import {
  resolveAppIdentity,
  resolveProjectDefinition,
  resolveRuntimeProject,
  resolveUserConfigPath,
  type BundledProjectSource,
  type LoadedProjectRuntime,
  type ResolvedAppIdentity
} from './project-loader'

export { resolveAppIdentity, resolveUserConfigPath, type ResolvedAppIdentity }

export interface BootstrapAppOptions {
  /** 构建期默认绑定的业务项目（可选；若省略则作为通用壳启动） */
  bundledProject?: BundledProjectSource | null
  /** 是否允许运行期通过 --project-dir / BAA_PROJECT_DIR 加载外部项目目录（单业务内嵌模式默认关闭） */
  allowExternalProject?: boolean
  /** 兼容直接传入单项目插件的写法 */
  plugin?: ProjectPlugin
  icon?: string
  resolveInterfacePath?: (relativePath: string) => string | null
}

function createWindow(appName: string, icon?: string): void {
  const mainWindow = new BrowserWindow({
    title: appName,
    width: 900,
    height: 800,
    minWidth: 800,
    minHeight: 560,
    show: false,
    backgroundColor: '#eceff3',
    autoHideMenuBar: true,
    ...(process.platform === 'linux' && icon ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true
    }
  })

  mainWindow.on('ready-to-show', () => {
    backendLogger.debug('system', '主窗口 ready-to-show，显示窗口')
    mainWindow.show()
  })

  mainWindow.on('unresponsive', () => {
    backendLogger.warn('system', '主窗口无响应')
  })

  mainWindow.on('responsive', () => {
    backendLogger.info('system', '主窗口已恢复响应')
  })

  mainWindow.webContents.on('did-fail-load', (_, errorCode, errorDescription, validatedURL) => {
    backendLogger.error(
      'system',
      `渲染页面加载失败 (code=${errorCode}): ${errorDescription} [${validatedURL}]`
    )
  })

  mainWindow.webContents.on('render-process-gone', (_, details) => {
    backendLogger.error(
      'system',
      `渲染进程异常退出 (reason=${details.reason}, exitCode=${details.exitCode})`
    )
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    try {
      const parsed = new URL(details.url)
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        backendLogger.debug('system', `拦截新窗口打开，改为外部浏览器打开: ${details.url}`)
        void shell.openExternal(details.url)
      } else {
        backendLogger.warn('system', `已拦截非 HTTP(S) 外部链接打开请求: ${details.url}`)
      }
    } catch {
      backendLogger.warn('system', `已拦截无效外部链接打开请求: ${details.url}`)
    }
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    backendLogger.debug('system', `加载开发服务器页面: ${process.env['ELECTRON_RENDERER_URL']}`)
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    const rendererPath = join(__dirname, '../renderer/index.html')
    backendLogger.debug('system', `加载本地渲染页面: ${rendererPath}`)
    mainWindow.loadFile(rendererPath)
  }
}

export async function bootstrapApp(options: BootstrapAppOptions = {}): Promise<void> {
  process.on('uncaughtException', (error) => {
    backendLogger.error('system', `主进程未捕获异常: ${error.stack || formatErrorMessage(error)}`)
  })

  process.on('unhandledRejection', (reason) => {
    const detail = reason instanceof Error ? reason.stack || reason.message : String(reason)
    backendLogger.error('system', `主进程未处理的 Promise 拒绝: ${detail}`)
  })

  const bundledProject: BundledProjectSource | null =
    options.bundledProject ??
    (options.plugin ? { plugin: options.plugin, icon: options.icon } : null)

  let runtimeProject: LoadedProjectRuntime
  try {
    runtimeProject = await resolveRuntimeProject({
      bundledProject,
      allowExternalProject: options.allowExternalProject,
      bundledContext: {
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
        mainDir: __dirname,
        resolveInterfacePath: options.resolveInterfacePath
      }
    })
  } catch (error) {
    backendLogger.error('system', `加载业务项目失败: ${formatErrorMessage(error)}`)
    throw error
  }

  const browserController = new BrowserController({
    defaultUserDataDir: () => join(app.getPath('userData'), 'browser-profile')
  })
  const workflowManager = new WorkflowManager(browserController)

  if (runtimeProject.ignoredExternalProjectDir) {
    backendLogger.warn(
      'system',
      `已忽略外部项目目录 (${runtimeProject.ignoredExternalProjectDir})：当前为独立内嵌构建，默认禁止运行期加载外部插件；如需热切换请使用通用壳或构建时设置 BAA_ALLOW_EXTERNAL_PROJECT=1`
    )
  }

  if (runtimeProject.source === 'external') {
    backendLogger.info('system', `已从外部项目目录加载插件: ${runtimeProject.projectDir}`)
    if (runtimeProject.legacyPluginVersion) {
      backendLogger.warn('system', '外部插件缺少 apiVersion，请使用当前 SDK 重新构建插件。')
    }
  } else if (runtimeProject.source === 'shell') {
    backendLogger.warn(
      'system',
      '当前以通用壳模式运行（未绑定业务项目）。可通过 --project-dir 或 BAA_PROJECT_DIR 指定外部项目目录。'
    )
  }

  const { pipeline, projectInterface: loadedInterface } = resolveProjectDefinition(runtimeProject)
  if (pipeline) {
    workflowManager.register(pipeline)
    backendLogger.info(
      'workflow',
      `已加载 Pipeline 节点图（共 ${Object.keys(pipeline).length} 个节点）`
    )
  }
  if (loadedInterface) {
    workflowManager.setProjectInterface(loadedInterface)
    backendLogger.info(
      'workflow',
      `已加载项目配置 "${loadedInterface.label ?? loadedInterface.name}"（${loadedInterface.task.length} 个任务，${Object.keys(loadedInterface.option).length} 个选项，${loadedInterface.preset.length} 个预设）`
    )
    backendLogger.debug('workflow', `interface.json 路径: ${runtimeProject.interfacePath}`)
  } else if (runtimeProject.plugin) {
    backendLogger.warn('workflow', '未找到项目配置 interface.json，将以纯流水线模式运行')
  }

  let isQuitting = false

  app.on('before-quit', (event) => {
    if (isQuitting) return
    isQuitting = true
    event.preventDefault()
    backendLogger.info('system', '应用即将退出，停止任务流并断开浏览器连接')
    workflowManager.stop()
    void Promise.race([
      browserController.disconnect().catch(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, 2000))
    ]).finally(() => {
      app.quit()
    })
  })

  app.on('window-all-closed', () => {
    backendLogger.debug('system', '所有窗口已关闭')
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })

  await app.whenReady()

  const identity = resolveAppIdentity(runtimeProject.plugin, loadedInterface, app.getVersion())
  const configPath = resolveUserConfigPath(
    app.getPath('userData'),
    identity.id,
    runtimeProject.isolateUserConfig
  )

  backendLogger.info(
    'system',
    `应用启动 ${identity.name} v${identity.version} (${process.platform}/${process.arch}, Electron ${process.versions.electron}, Node ${process.versions.node})`
  )
  electronApp.setAppUserModelId(identity.appUserModelId)

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  registerIpcHandlers(browserController, workflowManager, {
    ...identity,
    configPath
  })
  createWindow(identity.name, runtimeProject.icon)

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) {
      backendLogger.debug('system', '应用重新激活，重建主窗口')
      createWindow(identity.name, runtimeProject.icon)
    }
  })
}
