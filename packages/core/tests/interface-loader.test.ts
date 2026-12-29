import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadProjectInterface } from '../src/workflow/interface-loader'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'baa-iface-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('loadProjectInterface', () => {
  it('merges import fragments following PI V2 rules', () => {
    const dir = makeTempDir()
    mkdirSync(join(dir, 'tasks'), { recursive: true })

    writeFileSync(
      join(dir, 'interface.json'),
      JSON.stringify({
        interface_version: 2,
        name: 'demo',
        group: [{ name: 'daily', label: '日常' }],
        global_option: ['opt_global'],
        option: {
          opt_global: {
            type: 'select',
            cases: [{ name: 'A' }]
          },
          opt_override: {
            type: 'select',
            cases: [{ name: 'main' }]
          }
        },
        task: [{ name: 't_main', entry: 'node_a', group: ['daily'] }],
        preset: [{ name: 'p_main', task: [{ name: 't_main' }] }],
        import: ['tasks/part1.json']
      })
    )

    writeFileSync(
      join(dir, 'tasks/part1.json'),
      JSON.stringify({
        group: [
          { name: 'daily', label: '被去重的日常' },
          { name: 'weekly', label: '周常' }
        ],
        global_option: ['opt_global', 'opt_override'],
        option: {
          opt_override: {
            type: 'select',
            cases: [{ name: 'imported' }]
          }
        },
        task: [{ name: 't_imp', entry: 'node_b', group: ['weekly'] }],
        preset: [{ name: 'p_imp', task: [{ name: 't_imp' }] }]
      })
    )

    const resolved = loadProjectInterface(join(dir, 'interface.json'))

    // group 按 name 去重，保留先出现项
    expect(resolved.group.map((g) => `${g.name}:${g.label}`)).toEqual(['daily:日常', 'weekly:周常'])
    // global_option 去重，保留先出现项
    expect(resolved.global_option).toEqual(['opt_global', 'opt_override'])
    // option 同名键以后导入文件为准
    expect(resolved.option.opt_override.cases?.[0]?.name).toBe('imported')
    // task / preset 追加到末尾
    expect(resolved.task.map((t) => t.name)).toEqual(['t_main', 't_imp'])
    expect(resolved.preset.map((p) => p.name)).toEqual(['p_main', 'p_imp'])
  })

  it('rejects password input with default value', () => {
    const dir = makeTempDir()
    writeFileSync(
      join(dir, 'interface.json'),
      JSON.stringify({
        interface_version: 2,
        name: 'demo',
        option: {
          secret_opt: {
            type: 'input',
            inputs: [
              {
                name: 'token',
                password: true,
                default: 'plaintext-secret'
              }
            ]
          }
        },
        task: []
      })
    )

    expect(() => loadProjectInterface(join(dir, 'interface.json'))).toThrow(/password=true/)
  })

  it('falls back to a generic project name when name is omitted in interface.json', () => {
    const dir = makeTempDir()
    writeFileSync(
      join(dir, 'interface.json'),
      JSON.stringify({
        interface_version: 2,
        task: []
      })
    )
    const resolved = loadProjectInterface(join(dir, 'interface.json'))
    expect(resolved.name).toBe('automation-project')
  })

  it('rejects invalid default_case and preset references to unknown tasks', () => {
    const dir = makeTempDir()
    writeFileSync(
      join(dir, 'bad-default.json'),
      JSON.stringify({
        interface_version: 2,
        name: 'demo',
        option: {
          mode: {
            type: 'select',
            default_case: 'nonexistent',
            cases: [{ name: 'a' }]
          }
        },
        task: []
      })
    )
    expect(() => loadProjectInterface(join(dir, 'bad-default.json'))).toThrow(/default_case/)

    writeFileSync(
      join(dir, 'bad-preset.json'),
      JSON.stringify({
        interface_version: 2,
        name: 'demo',
        task: [{ name: 'real_task', entry: 'node_a' }],
        preset: [{ name: 'p1', task: [{ name: 'ghost_task' }] }]
      })
    )
    expect(() => loadProjectInterface(join(dir, 'bad-preset.json'))).toThrow(/未定义的任务/)
  })

  it('rejects missing task entry, duplicate preset names, and invalid verify regex', () => {
    const dir = makeTempDir()

    writeFileSync(
      join(dir, 'missing-entry.json'),
      JSON.stringify({
        interface_version: 2,
        name: 'demo',
        task: [{ name: 't1', entry: '   ' }]
      })
    )
    expect(() => loadProjectInterface(join(dir, 'missing-entry.json'))).toThrow(/entry/)

    writeFileSync(
      join(dir, 'dup-preset.json'),
      JSON.stringify({
        interface_version: 2,
        name: 'demo',
        task: [{ name: 't1', entry: 'node_a' }],
        preset: [
          { name: 'daily', task: [{ name: 't1' }] },
          { name: 'daily', task: [{ name: 't1' }] }
        ]
      })
    )
    expect(() => loadProjectInterface(join(dir, 'dup-preset.json'))).toThrow(/重复的预设名/)

    writeFileSync(
      join(dir, 'bad-regex.json'),
      JSON.stringify({
        interface_version: 2,
        name: 'demo',
        option: {
          inp: {
            type: 'input',
            inputs: [{ name: 'code', verify: '[unclosed(' }]
          }
        },
        task: []
      })
    )
    expect(() => loadProjectInterface(join(dir, 'bad-regex.json'))).toThrow(/verify 正则/)
  })

  it('rejects unknown option types, duplicate case names, empty select cases, malformed presets, and cycles', () => {
    const dir = makeTempDir()

    writeFileSync(
      join(dir, 'bad-type.json'),
      JSON.stringify({
        interface_version: 2,
        name: 'demo',
        option: {
          mode: { type: 'radio', cases: [{ name: 'a' }] }
        },
        task: []
      })
    )
    expect(() => loadProjectInterface(join(dir, 'bad-type.json'))).toThrow(/不支持的 type/)

    writeFileSync(
      join(dir, 'empty-select.json'),
      JSON.stringify({
        interface_version: 2,
        name: 'demo',
        option: {
          mode: { type: 'select', cases: [] }
        },
        task: []
      })
    )
    expect(() => loadProjectInterface(join(dir, 'empty-select.json'))).toThrow(/至少需要包含 1 个/)

    writeFileSync(
      join(dir, 'dup-case.json'),
      JSON.stringify({
        interface_version: 2,
        name: 'demo',
        option: {
          mode: { type: 'select', cases: [{ name: 'a' }, { name: 'a' }] }
        },
        task: []
      })
    )
    expect(() => loadProjectInterface(join(dir, 'dup-case.json'))).toThrow(/重复的分支名/)

    writeFileSync(
      join(dir, 'bad-preset-task.json'),
      JSON.stringify({
        interface_version: 2,
        name: 'demo',
        task: [],
        preset: [{ name: 'p1' }]
      })
    )
    expect(() => loadProjectInterface(join(dir, 'bad-preset-task.json'))).toThrow(
      /task 字段必须是数组/
    )

    writeFileSync(
      join(dir, 'cycle.json'),
      JSON.stringify({
        interface_version: 2,
        name: 'demo',
        option: {
          opt_a: { type: 'select', cases: [{ name: 'go', option: ['opt_b'] }] },
          opt_b: { type: 'select', cases: [{ name: 'go', option: ['opt_a'] }] }
        },
        task: []
      })
    )
    expect(() => loadProjectInterface(join(dir, 'cycle.json'))).toThrow(/循环引用/)
  })
})
