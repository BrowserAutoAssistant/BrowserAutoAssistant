import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  PLUGIN_API_VERSION,
  defineProjectPlugin,
  resolvePluginPipeline
} from '@browser-auto-assistant/sdk'
import {
  loadExternalProject,
  resolveAppIdentity,
  resolveBundledProject,
  resolveExternalProjectDir,
  resolveProjectDefinition,
  resolveRuntimeProject,
  resolveUserConfigPath
} from '../src/main/project-loader'

const tempDirs: string[] = []

function makeTempDir(prefix = 'baa-project-loader-'): string {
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

describe('project-loader', () => {
  it('resolves external project dir with CLI --project-dir taking precedence over BAA_PROJECT_DIR', () => {
    expect(
      resolveExternalProjectDir(['--project-dir=/tmp/cli-proj'], {
        BAA_PROJECT_DIR: '/tmp/env-proj'
      })
    ).toBe('/tmp/cli-proj')

    expect(
      resolveExternalProjectDir(
        ['--foo', '--project-dir', 'rel-proj'],
        { BAA_PROJECT_DIR: '/tmp/env' },
        '/work'
      )
    ).toBe('/work/rel-proj')

    expect(resolveExternalProjectDir([], { BAA_PROJECT_DIR: 'env-proj' }, '/work')).toBe(
      '/work/env-proj'
    )

    expect(resolveExternalProjectDir([], {})).toBeNull()
  })

  it('dynamically loads external ESM plugin, interface.json, and icon from external directory', async () => {
    const dir = makeTempDir()
    writeFileSync(
      join(dir, 'plugin.mjs'),
      `export const projectPlugin = {
        id: 'ext-demo',
        name: 'External Demo',
        pipelines: [
          {
            demo_entry: { name: 'Demo Entry', next: [] }
          }
        ]
      }\n`,
      'utf-8'
    )
    writeFileSync(
      join(dir, 'interface.json'),
      JSON.stringify({
        interface_version: 2,
        name: 'ext-demo',
        task: [{ name: 'demo', entry: 'demo_entry' }]
      }),
      'utf-8'
    )
    writeFileSync(join(dir, 'icon.png'), 'fake-png', 'utf-8')

    const runtime = await loadExternalProject(dir)
    expect(runtime.source).toBe('external')
    expect(runtime.isolateUserConfig).toBe(true)
    expect(runtime.plugin?.id).toBe('ext-demo')
    expect(runtime.plugin?.name).toBe('External Demo')
    expect(runtime.interfacePath).toBe(join(dir, 'interface.json'))
    expect(runtime.icon).toBe(join(dir, 'icon.png'))

    const pipeline = resolvePluginPipeline(runtime.plugin!)
    expect(pipeline.demo_entry?.name).toBe('Demo Entry')
  })

  it('supports custom manifest paths in project.json and rejects invalid external dirs', async () => {
    const dir = makeTempDir()
    mkdirSync(join(dir, 'custom'), { recursive: true })
    writeFileSync(
      join(dir, 'project.json'),
      JSON.stringify({
        entry: 'custom/entry.cjs',
        interfaceRelativePath: 'custom/iface.json',
        icon: 'custom/logo.png'
      }),
      'utf-8'
    )
    writeFileSync(
      join(dir, 'custom/entry.cjs'),
      `module.exports = {
        id: 'cjs-demo',
        pipelines: [{ cjs_start: { name: 'CJS Start' } }]
      }\n`,
      'utf-8'
    )
    writeFileSync(join(dir, 'custom/iface.json'), '{}', 'utf-8')
    writeFileSync(join(dir, 'custom/logo.png'), 'png', 'utf-8')

    const runtime = await loadExternalProject(dir)
    expect(runtime.plugin?.id).toBe('cjs-demo')
    expect(runtime.interfacePath).toBe(join(dir, 'custom/iface.json'))
    expect(runtime.icon).toBe(join(dir, 'custom/logo.png'))

    await expect(loadExternalProject(join(dir, 'does-not-exist'))).rejects.toThrow(
      /外部项目目录不存在/
    )
  })

  it('falls back to bundled project or shell mode when no external project dir is provided', async () => {
    const bundledDir = makeTempDir()
    mkdirSync(join(bundledDir, 'assets'), { recursive: true })
    writeFileSync(join(bundledDir, 'interface.json'), '{}', 'utf-8')
    writeFileSync(join(bundledDir, 'assets/icon.png'), 'png', 'utf-8')

    const bundledPlugin = defineProjectPlugin({
      id: 'bundled-app',
      name: 'Bundled App',
      pipelines: [{ start: { name: 'Start' } }]
    })

    const bundled = resolveBundledProject({
      plugin: bundledPlugin,
      projectDir: bundledDir
    })
    expect(bundled.source).toBe('bundled')
    expect(bundled.isolateUserConfig).toBe(false)
    expect(bundled.interfacePath).toBe(join(bundledDir, 'interface.json'))
    expect(bundled.icon).toBe(join(bundledDir, 'assets/icon.png'))

    // 生产构建不注入源码目录时，从未打包产物 out/main 回溯到项目根目录
    mkdirSync(join(bundledDir, 'out/main'), { recursive: true })
    const fromBuildOutput = resolveBundledProject(
      { plugin: bundledPlugin, projectDir: null },
      { mainDir: join(bundledDir, 'out/main') }
    )
    expect(fromBuildOutput.interfacePath).toBe(join(bundledDir, 'interface.json'))
    expect(fromBuildOutput.icon).toBe(join(bundledDir, 'assets/icon.png'))

    const shellRuntime = await resolveRuntimeProject({
      bundledProject: null,
      argv: [],
      env: {}
    })
    expect(shellRuntime.source).toBe('shell')
    expect(shellRuntime.plugin).toBeNull()
    expect(shellRuntime.interfacePath).toBeNull()
  })

  it('isolates userData config path for external projects while keeping bundled path compatible', () => {
    expect(resolveUserConfigPath('/user-data', 'bundled-demo', false)).toBe(
      '/user-data/workflow-config.json'
    )
    expect(resolveUserConfigPath('/user-data', 'ext-demo', true)).toBe(
      '/user-data/projects/ext-demo/workflow-config.json'
    )

    const shellIdentity = resolveAppIdentity(null, null, '1.0.0')
    expect(shellIdentity).toEqual({
      id: 'app',
      name: 'Automation',
      version: '1.0.0',
      appUserModelId: 'com.automation.app',
      logFilePrefix: 'app'
    })
  })

  it('rejects external projects with incompatible apiVersion in manifest or plugin module', async () => {
    const badManifestDir = makeTempDir()
    writeFileSync(
      join(badManifestDir, 'project.json'),
      JSON.stringify({
        apiVersion: PLUGIN_API_VERSION + 1,
        sdkVersion: '2.0.0',
        entry: 'plugin.mjs'
      }),
      'utf-8'
    )
    // 即使入口文件不存在，清单版本不兼容也应提前拦截
    await expect(loadExternalProject(badManifestDir)).rejects.toThrow(/不兼容.*2\.0\.0/)

    const badPluginDir = makeTempDir()
    writeFileSync(
      join(badPluginDir, 'plugin.mjs'),
      `export const projectPlugin = {
        apiVersion: ${PLUGIN_API_VERSION + 2},
        id: 'future-plugin',
        pipelines: [{ start: { name: 'Start' } }]
      }\n`,
      'utf-8'
    )
    await expect(loadExternalProject(badPluginDir)).rejects.toThrow(/不兼容/)

    const okDir = makeTempDir()
    writeFileSync(
      join(okDir, 'project.json'),
      JSON.stringify({
        apiVersion: PLUGIN_API_VERSION,
        sdkVersion: '1.0.0',
        entry: 'plugin.mjs'
      }),
      'utf-8'
    )
    writeFileSync(
      join(okDir, 'plugin.mjs'),
      `export const projectPlugin = {
        apiVersion: ${PLUGIN_API_VERSION},
        id: 'ok-plugin',
        pipelines: [{ start: { name: 'Start' } }]
      }\n`,
      'utf-8'
    )
    const loaded = await loadExternalProject(okDir)
    expect(loaded.plugin?.apiVersion).toBe(PLUGIN_API_VERSION)
  })

  it('allows a legacy runtime plugin while release validation requires explicit versions', async () => {
    const dir = makeTempDir()
    writeFileSync(join(dir, 'plugin.mjs'), 'export const projectPlugin = { pipelines: [{}] }')
    const project = await loadExternalProject(dir)
    expect(project.legacyPluginVersion).toBe(true)
    await expect(loadExternalProject(dir, { release: true })).rejects.toThrow(/缺少清单/)

    writeFileSync(
      join(dir, 'project.json'),
      JSON.stringify({ apiVersion: PLUGIN_API_VERSION, sdkVersion: '1.0.0', entry: 'plugin.mjs' })
    )
    await expect(loadExternalProject(dir, { release: true })).rejects.toThrow(/apiVersion.*id/)
  })

  it('validates task entries against the merged pipeline and reports the fragment path', async () => {
    const dir = makeTempDir()
    writeFileSync(
      join(dir, 'project.json'),
      JSON.stringify({ apiVersion: PLUGIN_API_VERSION, sdkVersion: '1.0.0', entry: 'plugin.mjs' })
    )
    writeFileSync(
      join(dir, 'plugin.mjs'),
      `export const projectPlugin = {
        apiVersion: ${PLUGIN_API_VERSION},
        id: 'greeting',
        pipelines: [{ start: { next: ['finish'] } }, { finish: { name: 'Finish' } }]
      }`
    )
    writeFileSync(
      join(dir, 'interface.json'),
      JSON.stringify({ interface_version: 2, import: ['greeting.json'] })
    )
    const fragment = join(dir, 'greeting.json')
    const project = await loadExternalProject(dir, { release: true })
    writeFileSync(fragment, JSON.stringify({ task: [{ name: 'greeting', entry: 'finish' }] }))
    expect(resolveProjectDefinition(project).projectInterface?.task[0]?.entry).toBe('finish')

    writeFileSync(fragment, JSON.stringify({ task: [{ name: 'greeting', entry: 'missing' }] }))
    expect(() => resolveProjectDefinition(project)).toThrow(
      `任务 "greeting" 引用了不存在的入口节点 "missing" (${fragment})`
    )
  })

  it('blocks external project loading by default in bundled mode unless explicitly opted in', async () => {
    const extDir = makeTempDir('baa-ext-override-')
    writeFileSync(
      join(extDir, 'plugin.mjs'),
      `export const projectPlugin = {
        apiVersion: ${PLUGIN_API_VERSION},
        id: 'ext-override',
        pipelines: [{ ext_start: { name: 'External Start' } }]
      }\n`,
      'utf-8'
    )

    const bundledPlugin = defineProjectPlugin({
      id: 'bundled-only',
      name: 'Bundled Only',
      pipelines: [{ start: { name: 'Start' } }]
    })

    // 内嵌模式下默认忽略 --project-dir 与 BAA_PROJECT_DIR，避免独立安装包执行外部代码
    const blocked = await resolveRuntimeProject({
      bundledProject: { plugin: bundledPlugin },
      argv: [`--project-dir=${extDir}`],
      env: { BAA_PROJECT_DIR: extDir }
    })
    expect(blocked.source).toBe('bundled')
    expect(blocked.plugin?.id).toBe('bundled-only')
    expect(blocked.ignoredExternalProjectDir).toBe(extDir)

    // 显式开启 allowExternalProject 时允许覆盖
    const allowed = await resolveRuntimeProject({
      bundledProject: { plugin: bundledPlugin },
      allowExternalProject: true,
      argv: [`--project-dir=${extDir}`],
      env: {}
    })
    expect(allowed.source).toBe('external')
    expect(allowed.plugin?.id).toBe('ext-override')
    expect(allowed.ignoredExternalProjectDir).toBeUndefined()

    // 纯通用壳模式默认允许外部项目加载
    const shellLoaded = await resolveRuntimeProject({
      bundledProject: null,
      argv: [],
      env: { BAA_PROJECT_DIR: extDir }
    })
    expect(shellLoaded.source).toBe('external')
    expect(shellLoaded.plugin?.id).toBe('ext-override')
  })

  it('loads prebuilt resources/bundled-plugin as bundled mode and respects baa-bundle.json policy', async () => {
    const resourcesDir = makeTempDir('baa-resources-')
    const bundledPluginDir = join(resourcesDir, 'bundled-plugin')
    mkdirSync(bundledPluginDir, { recursive: true })
    writeFileSync(
      join(bundledPluginDir, 'project.json'),
      JSON.stringify({
        apiVersion: PLUGIN_API_VERSION,
        sdkVersion: '1.0.0',
        entry: 'plugin.mjs'
      }),
      'utf-8'
    )
    writeFileSync(
      join(bundledPluginDir, 'plugin.mjs'),
      `export const projectPlugin = {
        apiVersion: ${PLUGIN_API_VERSION},
        id: 'prebuilt-bundled',
        name: 'Prebuilt Bundled App',
        pipelines: [{ start: { name: 'Start' } }]
      }\n`,
      'utf-8'
    )
    writeFileSync(
      join(bundledPluginDir, 'interface.json'),
      JSON.stringify({
        interface_version: 2,
        name: 'prebuilt-bundled',
        task: [{ name: 'run', entry: 'start' }]
      }),
      'utf-8'
    )

    const extDir = makeTempDir('baa-ext-override-2-')
    writeFileSync(
      join(extDir, 'plugin.mjs'),
      `export const projectPlugin = {
        apiVersion: ${PLUGIN_API_VERSION},
        id: 'ext-override-2',
        pipelines: [{ ext_start: { name: 'External Start' } }]
      }\n`,
      'utf-8'
    )

    // 预构建壳发现 resources/bundled-plugin 时以 bundled 模式加载，且默认忽略外部目录覆盖
    const blocked = await resolveRuntimeProject({
      bundledProject: null,
      allowExternalProject: true,
      argv: [`--project-dir=${extDir}`],
      env: {},
      bundledContext: { resourcesPath: resourcesDir }
    })
    expect(blocked.source).toBe('bundled')
    expect(blocked.isolateUserConfig).toBe(false)
    expect(blocked.plugin?.id).toBe('prebuilt-bundled')
    expect(blocked.interfacePath).toBe(join(bundledPluginDir, 'interface.json'))
    expect(blocked.ignoredExternalProjectDir).toBe(extDir)

    // 显式在 baa-bundle.json 放开外部覆盖策略时允许切换
    writeFileSync(
      join(bundledPluginDir, 'baa-bundle.json'),
      JSON.stringify({ allowExternalProject: true }),
      'utf-8'
    )
    const allowed = await resolveRuntimeProject({
      bundledProject: null,
      allowExternalProject: true,
      argv: [`--project-dir=${extDir}`],
      env: {},
      bundledContext: { resourcesPath: resourcesDir }
    })
    expect(allowed.source).toBe('external')
    expect(allowed.plugin?.id).toBe('ext-override-2')
  })
})
