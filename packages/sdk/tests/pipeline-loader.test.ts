import { describe, expect, it } from 'vitest'
import {
  definePipeline,
  defineProjectPlugin,
  mergePipelineModules,
  mergePipelines,
  resolvePluginPipeline,
  type PipelineNodeId,
  type WorkflowDataStore
} from '../src/index'

describe('pipeline-loader', () => {
  it('merges explicit pipelines and resolves ProjectPlugin pipelines cleanly', () => {
    const p1 = definePipeline({
      entry_a: { name: 'Entry A', focus: '已启动', next: ['step_a'] },
      step_a: { name: 'Step A' }
    })
    const p2 = definePipeline({
      entry_b: { name: 'Entry B', next: [] }
    })

    const merged = mergePipelines([p1, p2], 'test')
    expect(Object.keys(merged)).toEqual(['entry_a', 'step_a', 'entry_b'])
    expect(merged.entry_a.focus).toBe('已启动')

    const plugin = defineProjectPlugin({
      id: 'demo',
      pipelines: [p1],
      loadPipeline: () => p2
    })
    const resolved = resolvePluginPipeline(plugin)
    expect(Object.keys(resolved)).toEqual(['entry_a', 'step_a', 'entry_b'])

    expect(() =>
      resolvePluginPipeline({
        pipelines: [p1],
        loadPipeline: () => ({ entry_a: { name: 'Conflict' } })
      })
    ).toThrow(/重复的 Pipeline 节点 "entry_a"/)
  })

  it('accepts focus string and FocusHookMap configurations', () => {
    const merged = mergePipelineModules({
      'a.ts': {
        demo: {
          step1: {
            name: 'Step 1',
            focus: 'done',
            next: ['step2']
          },
          step2: {
            name: 'Step 2',
            focus: {
              onRecognized: 'hit',
              onTimeout: { message: 'timed out', level: 'warn' }
            }
          }
        }
      }
    })
    expect(Object.keys(merged)).toEqual(['step1', 'step2'])
  })

  it('throws a clear error instead of silently dropping pipelines with unknown or invalid node fields', () => {
    expect(() =>
      mergePipelineModules({
        'broken.ts': {
          brokenPipeline: {
            ok_node: { name: 'ok', next: [] },
            bad_node: { name: 'bad', unknownField: 123 }
          }
        }
      })
    ).toThrow(/broken\.ts.*bad_node.*unknownField/)

    expect(() =>
      mergePipelineModules({
        'bad-focus.ts': {
          badFocusPipeline: {
            node1: { name: 'n1', focus: { invalidHook: 'oops' } }
          }
        }
      })
    ).toThrow(/focus/)

    expect(() =>
      mergePipelineModules({
        'bad-next.ts': {
          badNextPipeline: {
            node1: { name: 'n1', next: [123] }
          }
        }
      })
    ).toThrow(/next/)
  })

  it('throws on duplicate node IDs across pipeline files', () => {
    expect(() =>
      mergePipelineModules({
        'a.ts': { p1: { dup: { name: 'A' } } },
        'b.ts': { p2: { dup: { name: 'B' } } }
      })
    ).toThrow(/重复的 Pipeline 节点 "dup"/)
  })

  it('supports definePipeline with strict node ID and cross-file reference typing', () => {
    const base = definePipeline({
      start: { name: 'Start', next: ['end'] },
      end: { name: 'End' }
    })

    interface CustomState extends WorkflowDataStore {
      token?: string
    }

    const extended = definePipeline<CustomState, PipelineNodeId<typeof base>>()({
      entry: {
        name: 'Entry',
        action: (ctx) => {
          ctx.state.token = 'ok'
        },
        next: ['local_step', 'start'],
        onError: ['end']
      },
      local_step: {
        name: 'Local',
        // @ts-expect-error nonexistent node ID must be rejected by TypeScript
        next: ['missing_node_id']
      }
    })

    const merged = mergePipelineModules({
      'base.ts': { base },
      'extended.ts': { extended }
    })
    expect(Object.keys(merged)).toEqual(['start', 'end', 'entry', 'local_step'])
  })
})
