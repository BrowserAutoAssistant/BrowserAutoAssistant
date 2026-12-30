import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import type {
  Pipeline,
  ResolvedProjectInterface,
  TaskDefinition
} from '@browser-auto-assistant/sdk'
import {
  loadUserWorkflowConfig,
  loadUserWorkflowConfigAsync,
  saveUserWorkflowConfig,
  saveUserWorkflowConfigAsync
} from '../src/workflow/config-store'
import {
  applyPipelineOverrides,
  findUnknownOverrideNodes,
  maskSensitiveOptions,
  resolveTaskOverrides,
  stripSensitiveOptions
} from '../src/workflow/option-resolver'

function createBaseInterface(): ResolvedProjectInterface {
  return {
    interface_version: 2,
    name: 'test-iface',
    group: [],
    global_option: ['global_delay'],
    preset: [],
    task: [],
    option: {
      global_delay: {
        type: 'select',
        default_case: 'normal',
        cases: [
          {
            name: 'normal',
            pipeline_override: {
              step1: { preDelayMs: 200, params: { from: 'global', keep: true } }
            }
          }
        ]
      },
      mode: {
        type: 'select',
        default_case: 'simple',
        cases: [
          { name: 'simple' },
          {
            name: 'custom',
            option: ['custom_input'],
            pipeline_override: {
              step1: { preDelayMs: 50, params: { from: 'task-option' } }
            }
          }
        ]
      },
      custom_input: {
        type: 'input',
        inputs: [
          {
            name: 'url',
            pipeline_type: 'string',
            verify: '^https?://.+',
            pattern_msg: 'URL 格式非法'
          },
          {
            name: 'retries',
            pipeline_type: 'int',
            default: '3'
          },
          {
            name: 'enabled',
            pipeline_type: 'bool',
            default: 'true'
          }
        ],
        pipeline_override: {
          step1: {
            params: {
              url: '{url}',
              retries: '{retries}',
              enabled: '{enabled}',
              summary: '{url}#{retries}'
            }
          }
        }
      },
      flags: {
        type: 'checkbox',
        min_count: 1,
        max_count: 2,
        cases: [
          { name: 'first', pipeline_override: { step1: { params: { order: 'first' } } } },
          { name: 'second', pipeline_override: { step1: { params: { order: 'second' } } } },
          { name: 'third', pipeline_override: { step1: { params: { order: 'third' } } } }
        ]
      },
      cycle_a: {
        type: 'select',
        cases: [{ name: 'go', option: ['cycle_b'] }]
      },
      cycle_b: {
        type: 'select',
        cases: [{ name: 'go', option: ['cycle_a'] }]
      },
      secret: {
        type: 'input',
        inputs: [{ name: 'username' }, { name: 'apiKey', password: true }]
      }
    }
  }
}

describe('option-resolver', () => {
  it('merges global_option < task.pipeline_override < task.option with cascading input casting', () => {
    const iface = createBaseInterface()
    const task: TaskDefinition = {
      name: 't1',
      entry: 'step1',
      pipeline_override: {
        step1: { preDelayMs: 100, params: { from: 'task', taskOnly: 1 } }
      },
      option: ['mode']
    }

    const resolved = resolveTaskOverrides(
      iface,
      task,
      {},
      {
        mode: 'custom',
        custom_input: { url: 'https://example.com', retries: '5', enabled: 'false' }
      }
    )

    expect(resolved.overrides.step1?.preDelayMs).toBe(50)
    expect(resolved.overrides.step1?.params).toEqual({
      from: 'task-option',
      keep: true,
      taskOnly: 1,
      url: 'https://example.com',
      retries: 5,
      enabled: false,
      summary: 'https://example.com#5'
    })
  })

  it('applies checkbox overrides in definition order and enforces min/max count', () => {
    const iface = createBaseInterface()
    const task: TaskDefinition = { name: 't_cb', entry: 'step1', option: ['flags'] }

    // 传入顺序与定义顺序相反：second 仍应覆盖 first
    const ok = resolveTaskOverrides(iface, task, {}, { flags: ['second', 'first'] })
    expect(ok.overrides.step1?.params?.order).toBe('second')
    expect(ok.options.flags).toEqual(['first', 'second'])

    expect(() => resolveTaskOverrides(iface, task, {}, { flags: [] })).toThrow(/至少需要选择 1 项/)
    expect(() =>
      resolveTaskOverrides(iface, task, {}, { flags: ['first', 'second', 'third'] })
    ).toThrow(/最多只能选择 2 项/)
  })

  it('throws pattern_msg on invalid input regex and detects circular options', () => {
    const iface = createBaseInterface()
    const task: TaskDefinition = { name: 't_in', entry: 'step1', option: ['custom_input'] }

    expect(() =>
      resolveTaskOverrides(iface, task, {}, { custom_input: { url: 'not-a-url' } })
    ).toThrow('URL 格式非法')

    const cycleTask: TaskDefinition = { name: 't_cycle', entry: 'step1', option: ['cycle_a'] }
    expect(() => resolveTaskOverrides(iface, cycleTask, {}, {})).toThrow(/循环引用/)

    // 严格整数校验：不静默截断非纯整数
    expect(() =>
      resolveTaskOverrides(
        iface,
        task,
        {},
        { custom_input: { url: 'https://example.com', retries: '12abc' } }
      )
    ).toThrow(/需要整数值/)
    expect(() =>
      resolveTaskOverrides(
        iface,
        task,
        {},
        { custom_input: { url: 'https://example.com', retries: '3.14' } }
      )
    ).toThrow(/需要整数值/)
  })

  it('clones pipeline nodes without mutating the registered template', () => {
    const pipeline: Pipeline = {
      step1: {
        name: 'Original',
        next: ['step2'],
        params: { a: 1, b: 2 }
      },
      step2: { name: 'Step 2', next: [] }
    }

    const overridden = applyPipelineOverrides(pipeline, {
      step1: {
        next: 'step2',
        onError: 'step2' as unknown as string[],
        postWaitFreezes: { quietMs: 300, selector: '#app' },
        params: { b: 99, c: 3 }
      }
    })

    expect(overridden.step1.next).toEqual(['step2'])
    expect(overridden.step1.onError).toEqual(['step2'])
    expect(overridden.step1.postWaitFreezes).toEqual({ quietMs: 300, selector: '#app' })
    expect(overridden.step1.params).toEqual({ a: 1, b: 99, c: 3 })
    // 原始模板未被污染
    expect(pipeline.step1.params).toEqual({ a: 1, b: 2 })
    expect(pipeline.step1.postWaitFreezes).toBeUndefined()

    expect(
      findUnknownOverrideNodes(pipeline, {
        step1: { preDelayMs: 10 },
        missing_node: { preDelayMs: 20 }
      })
    ).toEqual(['missing_node'])
  })

  it('masks password fields in logs', () => {
    const iface = createBaseInterface()
    const masked = maskSensitiveOptions(iface, {
      secret: { username: 'alice', apiKey: 'sk-123456' },
      mode: 'simple'
    })
    expect(masked).toEqual({
      secret: { username: 'alice', apiKey: '******' },
      mode: 'simple'
    })
  })

  it('ignores the legacy queue setting on load and drops it on save', () => {
    const dir = mkdtempSync(join(tmpdir(), 'baa-config-test-'))
    try {
      const configPath = join(dir, 'workflow-config.json')
      const config = {
        activePreset: 'daily',
        taskOrder: ['login'],
        enabledTasks: ['login'],
        taskOptions: { login: { mode: 'simple' } },
        globalOptions: { global_delay: 'normal' }
      }
      const legacy = { ...config, continueOnError: true }
      writeFileSync(configPath, JSON.stringify(legacy), 'utf-8')
      const loaded = loadUserWorkflowConfig(configPath)
      expect(loaded).toEqual(config)

      for (const iface of [createBaseInterface(), null]) {
        saveUserWorkflowConfig(configPath, legacy, iface)
        expect(JSON.parse(readFileSync(configPath, 'utf-8'))).toEqual(config)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('strips password fields before persisting workflow config to disk', () => {
    const iface = createBaseInterface()
    const stripped = stripSensitiveOptions(iface, {
      secret: { username: 'alice', apiKey: 'sk-123456' },
      mode: 'simple'
    })
    expect(stripped).toEqual({
      secret: { username: 'alice' },
      mode: 'simple'
    })

    const dir = mkdtempSync(join(tmpdir(), 'baa-config-test-'))
    try {
      const configPath = join(dir, 'workflow-config.json')
      saveUserWorkflowConfig(
        configPath,
        {
          selectedTasks: [
            {
              id: 't1',
              taskName: 'login',
              enabled: true,
              expanded: false,
              options: {
                secret: { username: 'alice', apiKey: 'plain-secret-password' }
              }
            }
          ],
          globalOptions: {
            secret: { username: 'global-user', apiKey: 'global-secret' }
          }
        },
        iface
      )

      const raw = readFileSync(configPath, 'utf-8')
      expect(raw).not.toContain('plain-secret-password')
      expect(raw).not.toContain('global-secret')

      const loaded = loadUserWorkflowConfig(configPath)
      expect(loaded?.selectedTasks?.[0]?.options).toEqual({
        secret: { username: 'alice' }
      })
      expect(loaded?.globalOptions).toEqual({
        secret: { username: 'global-user' }
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('persists and loads workflow config asynchronously without racing concurrent saves', async () => {
    const iface = createBaseInterface()
    const dir = mkdtempSync(join(tmpdir(), 'baa-config-async-test-'))
    try {
      const configPath = join(dir, 'workflow-config.json')
      await Promise.all([
        saveUserWorkflowConfigAsync(
          configPath,
          { activePreset: 'first', globalOptions: { mode: 'simple' } },
          iface
        ),
        saveUserWorkflowConfigAsync(
          configPath,
          {
            activePreset: 'second',
            globalOptions: { secret: { username: 'bob', apiKey: 'secret-value' } }
          },
          iface
        )
      ])

      const loaded = await loadUserWorkflowConfigAsync(configPath)
      expect(loaded?.activePreset).toBe('second')
      expect(loaded?.globalOptions).toEqual({ secret: { username: 'bob' } })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
