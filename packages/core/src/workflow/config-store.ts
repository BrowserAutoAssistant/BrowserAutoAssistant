import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { mkdir, readFile, rename, writeFile } from 'fs/promises'
import { dirname } from 'path'
import type {
  OptionValueMap,
  ResolvedProjectInterface,
  UserWorkflowConfig
} from '@browser-auto-assistant/sdk'
import { stripSensitiveOptions } from './option-resolver'

const pendingWriteChains = new Map<string, Promise<void>>()

export function sanitizeUserWorkflowConfig(
  config: UserWorkflowConfig,
  iface?: ResolvedProjectInterface | null
): UserWorkflowConfig {
  const sanitizeOptions = (options: OptionValueMap): OptionValueMap =>
    iface ? stripSensitiveOptions(iface, options) : options

  return {
    activePreset: config.activePreset,
    selectedTasks: config.selectedTasks?.map((task) => ({
      ...task,
      options: sanitizeOptions(task.options)
    })),
    taskOrder: config.taskOrder,
    enabledTasks: config.enabledTasks,
    taskOptions: config.taskOptions
      ? Object.fromEntries(
          Object.entries(config.taskOptions).map(([name, options]) => [
            name,
            sanitizeOptions(options)
          ])
        )
      : undefined,
    globalOptions: sanitizeOptions(config.globalOptions)
  }
}

function parseUserWorkflowConfig(
  raw: string,
  onError?: (error: unknown, isMissing: boolean) => void
): UserWorkflowConfig | null {
  const parsed: unknown = JSON.parse(raw)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    onError?.(new Error('配置文件根节点不是有效的 JSON 对象'), false)
    return null
  }
  const obj = parsed as Partial<UserWorkflowConfig>
  return {
    activePreset: typeof obj.activePreset === 'string' ? obj.activePreset : undefined,
    selectedTasks: Array.isArray(obj.selectedTasks) ? obj.selectedTasks : undefined,
    taskOrder: Array.isArray(obj.taskOrder) ? obj.taskOrder : [],
    enabledTasks: Array.isArray(obj.enabledTasks) ? obj.enabledTasks : [],
    taskOptions: obj.taskOptions && typeof obj.taskOptions === 'object' ? obj.taskOptions : {},
    globalOptions:
      obj.globalOptions && typeof obj.globalOptions === 'object' ? obj.globalOptions : {}
  }
}

export function loadUserWorkflowConfig(
  filePath: string,
  onError?: (error: unknown, isMissing: boolean) => void
): UserWorkflowConfig | null {
  try {
    const raw = readFileSync(filePath, 'utf-8')
    return parseUserWorkflowConfig(raw, onError)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    onError?.(error, code === 'ENOENT')
    return null
  }
}

export async function loadUserWorkflowConfigAsync(
  filePath: string,
  onError?: (error: unknown, isMissing: boolean) => void
): Promise<UserWorkflowConfig | null> {
  try {
    const raw = await readFile(filePath, 'utf-8')
    return parseUserWorkflowConfig(raw, onError)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    onError?.(error, code === 'ENOENT')
    return null
  }
}

export function saveUserWorkflowConfig(
  filePath: string,
  config: UserWorkflowConfig,
  iface?: ResolvedProjectInterface | null
): void {
  const sanitized = sanitizeUserWorkflowConfig(config, iface)
  mkdirSync(dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp`
  writeFileSync(tmpPath, JSON.stringify(sanitized, null, 2), 'utf-8')
  renameSync(tmpPath, filePath)
}

export function saveUserWorkflowConfigAsync(
  filePath: string,
  config: UserWorkflowConfig,
  iface?: ResolvedProjectInterface | null
): Promise<void> {
  const sanitized = sanitizeUserWorkflowConfig(config, iface)
  const serialized = JSON.stringify(sanitized, null, 2)
  const previous = pendingWriteChains.get(filePath) ?? Promise.resolve()

  const writeOp = previous
    .catch(() => {})
    .then(async () => {
      await mkdir(dirname(filePath), { recursive: true })
      const tmpPath = `${filePath}.tmp`
      await writeFile(tmpPath, serialized, 'utf-8')
      await rename(tmpPath, filePath)
    })

  const tracked = writeOp.finally(() => {
    if (pendingWriteChains.get(filePath) === tracked) {
      pendingWriteChains.delete(filePath)
    }
  })
  pendingWriteChains.set(filePath, tracked)
  return writeOp
}
