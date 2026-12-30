import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildPlugin, runPluginDev, validatePlugin } from './index'

function readCliVersion(): string {
  try {
    const pkgPath = resolve(dirname(fileURLToPath(import.meta.url)), '../package.json')
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: string }
    return pkg.version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}

function printHelp(): void {
  console.log(`baa v${readCliVersion()} — BrowserAutoAssistant Plugin CLI

Usage:
  baa build [projectDir] [--out <dir>] [--no-validate]
  baa validate [pluginDir]
  baa dev [projectDir] [--shell <path>] [--out <dir>] [--watch]
  baa --version
  baa --help
`)
}

function parseFlags(args: readonly string[]): {
  positional: string[]
  outDir?: string
  shellPath?: string
  validate: boolean
  watch: boolean
} {
  const positional: string[] = []
  let outDir: string | undefined
  let shellPath: string | undefined
  let validate = true
  let watch = false

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--out' || arg === '-o') {
      outDir = args[i + 1]
      i += 1
      continue
    }
    if (arg.startsWith('--out=')) {
      outDir = arg.slice('--out='.length)
      continue
    }
    if (arg === '--shell') {
      shellPath = args[i + 1]
      i += 1
      continue
    }
    if (arg.startsWith('--shell=')) {
      shellPath = arg.slice('--shell='.length)
      continue
    }
    if (arg === '--no-validate') {
      validate = false
      continue
    }
    if (arg === '--watch' || arg === '-w') {
      watch = true
      continue
    }
    if (!arg.startsWith('-')) {
      positional.push(arg)
    }
  }

  return { positional, outDir, shellPath, validate, watch }
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2)

  if (!command || command === '-h' || command === '--help' || command === 'help') {
    printHelp()
    return
  }

  if (command === '-v' || command === '--version') {
    console.log(readCliVersion())
    return
  }

  const parsed = parseFlags(rest)

  switch (command) {
    case 'build': {
      const result = await buildPlugin({
        projectDir: parsed.positional[0],
        outDir: parsed.outDir,
        validate: parsed.validate
      })
      console.log(`已生成${parsed.validate ? '并校验' : ''}外置业务插件包: ${result.outDir}`)
      break
    }
    case 'validate': {
      const targetDir = resolve(parsed.positional[0] ?? 'dist-plugin')
      await validatePlugin(targetDir)
      console.log(`插件校验通过: ${targetDir}`)
      break
    }
    case 'dev': {
      await runPluginDev({
        projectDir: parsed.positional[0],
        outDir: parsed.outDir,
        shellPath: parsed.shellPath,
        watch: parsed.watch
      })
      break
    }
    default: {
      console.error(`未知命令: ${command}`)
      printHelp()
      process.exitCode = 1
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
