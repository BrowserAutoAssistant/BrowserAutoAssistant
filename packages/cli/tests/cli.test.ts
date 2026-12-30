import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { PLUGIN_API_VERSION } from '@browser-auto-assistant/sdk'
import { buildPlugin, validatePlugin } from '../src/index'

const tempDirs: string[] = []

function makeTempDir(prefix = 'baa-cli-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('@browser-auto-assistant/cli', () => {
  it('builds and validates a standalone plugin directory with interface fragments', async () => {
    const projectDir = makeTempDir()
    mkdirSync(join(projectDir, 'src'), { recursive: true })
    mkdirSync(join(projectDir, 'tasks'), { recursive: true })

    writeFileSync(
      join(projectDir, 'package.json'),
      JSON.stringify({
        name: 'demo-plugin',
        version: '0.1.0',
        type: 'module',
        dependencies: {
          '@browser-auto-assistant/sdk': '^1.0.0'
        }
      }),
      'utf-8'
    )

    writeFileSync(
      join(projectDir, 'src/index.ts'),
      `import { definePipeline, defineProjectPlugin } from '@browser-auto-assistant/sdk'

const pipeline = definePipeline({
  start: {
    name: 'Start',
    next: []
  }
})

export const projectPlugin = defineProjectPlugin({
  id: 'demo-plugin',
  name: 'Demo Plugin',
  pipelines: [pipeline]
})
`,
      'utf-8'
    )

    writeFileSync(
      join(projectDir, 'interface.json'),
      JSON.stringify({
        interface_version: 2,
        name: 'demo-plugin',
        import: ['tasks/main.json']
      }),
      'utf-8'
    )

    writeFileSync(
      join(projectDir, 'tasks/main.json'),
      JSON.stringify({
        task: [{ name: 'run', label: 'Run Demo', entry: 'start' }]
      }),
      'utf-8'
    )

    const result = await buildPlugin({ projectDir })
    expect(result.pluginId).toBe('demo-plugin')
    expect(result.taskCount).toBe(1)
    expect(result.manifest.apiVersion).toBe(PLUGIN_API_VERSION)
    expect(result.manifest.entry).toBe('plugin.mjs')
    expect(existsSync(join(result.outDir, 'plugin.mjs'))).toBe(true)
    expect(existsSync(join(result.outDir, 'interface.json'))).toBe(true)
    expect(existsSync(join(result.outDir, 'tasks/main.json'))).toBe(true)

    const manifestOnDisk = JSON.parse(readFileSync(join(result.outDir, 'project.json'), 'utf-8'))
    expect(manifestOnDisk.apiVersion).toBe(PLUGIN_API_VERSION)

    const validated = await validatePlugin(result.outDir)
    expect(validated.project.plugin?.id).toBe('demo-plugin')
    expect(validated.projectInterface?.task[0]?.entry).toBe('start')
  })

  it('rejects a plugin when a task references a missing pipeline entry node', async () => {
    const projectDir = makeTempDir()
    mkdirSync(join(projectDir, 'src'), { recursive: true })

    writeFileSync(
      join(projectDir, 'package.json'),
      JSON.stringify({
        name: 'broken-plugin',
        type: 'module',
        dependencies: {
          '@browser-auto-assistant/sdk': '^1.0.0'
        }
      }),
      'utf-8'
    )

    writeFileSync(
      join(projectDir, 'src/index.ts'),
      `import { definePipeline, defineProjectPlugin } from '@browser-auto-assistant/sdk'
export const projectPlugin = defineProjectPlugin({
  id: 'broken-plugin',
  pipelines: [definePipeline({ start: { name: 'Start' } })]
})
`,
      'utf-8'
    )

    writeFileSync(
      join(projectDir, 'interface.json'),
      JSON.stringify({
        interface_version: 2,
        task: [{ name: 'bad', entry: 'does_not_exist' }]
      }),
      'utf-8'
    )

    await expect(buildPlugin({ projectDir })).rejects.toThrow(/does_not_exist/)
    expect(existsSync(join(projectDir, 'dist-plugin'))).toBe(false)
  })
})
