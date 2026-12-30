import { dialog, type BrowserWindow } from 'electron'
import { createCustomBrowserCandidate, type BrowserCandidate } from '@browser-auto-assistant/core'

export async function pickBrowserExecutable(
  parentWindow?: BrowserWindow | null
): Promise<BrowserCandidate | null> {
  const filters =
    process.platform === 'win32' ? [{ name: '浏览器可执行文件', extensions: ['exe'] }] : undefined

  const options: Electron.OpenDialogOptions = {
    title: '选择 Chromium 内核浏览器可执行文件',
    properties: ['openFile'],
    filters
  }

  const result = parentWindow
    ? await dialog.showOpenDialog(parentWindow, options)
    : await dialog.showOpenDialog(options)

  if (result.canceled || result.filePaths.length === 0) {
    return null
  }

  return createCustomBrowserCandidate(result.filePaths[0])
}
