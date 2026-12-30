import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [command, ...args] = process.argv.slice(2)

if (!command) {
  console.error('Usage: node scripts/run-with-electron-mirror.mjs <command> [...args]')
  process.exit(1)
}

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const executableName = process.platform === 'win32' ? `${command}.cmd` : command
const localExecutable = join(projectRoot, 'node_modules', '.bin', executableName)
const executable = existsSync(localExecutable)
  ? process.platform === 'win32'
    ? `"${localExecutable}"`
    : localExecutable
  : command

const isCi = process.env.CI === 'true' || process.env.CI === '1'
const env = { ...process.env }

// CI 环境（如 GitHub Actions）默认直连官方源；本地开发若未指定镜像则自动回退到国内加速镜像
if (!isCi) {
  env.ELECTRON_MIRROR = env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/'
  env.ELECTRON_BUILDER_BINARIES_MIRROR =
    env.ELECTRON_BUILDER_BINARIES_MIRROR ||
    'https://npmmirror.com/mirrors/electron-builder-binaries/'
}

const result = spawnSync(executable, args, {
  stdio: 'inherit',
  env,
  shell: process.platform === 'win32'
})

if (result.error) {
  console.error(result.error.message)
  process.exit(1)
}

if (result.signal) {
  process.kill(process.pid, result.signal)
}

process.exit(result.status ?? 1)
