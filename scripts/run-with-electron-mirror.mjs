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

const result = spawnSync(executable, args, {
  stdio: 'inherit',
  env: {
    ...process.env,
    ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
    ELECTRON_BUILDER_BINARIES_MIRROR:
      process.env.ELECTRON_BUILDER_BINARIES_MIRROR ||
      'https://npmmirror.com/mirrors/electron-builder-binaries/'
  },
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
