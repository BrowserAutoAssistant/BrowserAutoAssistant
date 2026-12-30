import { describe, expect, it } from 'vitest'
import type {
  Pipeline,
  ResolvedProjectInterface,
  WorkflowBrowserPort
} from '@browser-auto-assistant/sdk'
import { formatFocusMessage, resolveFocusEntry } from '../src/workflow/focus'
import { WorkflowManager } from '../src/workflow/runner'
import type { LogEntry, WorkflowEvent } from '../src/types'

const fakeBrowser: WorkflowBrowserPort = {
  getActivePage: () => null,
  requireActivePage: async () => {
    throw new Error('no page')
  }
}

function waitForDone(manager: WorkflowManager): Promise<void> {
  return new Promise((resolve) => {
    const state = manager.getState()
    if (
      state.runState === 'completed' ||
      state.runState === 'error' ||
      state.runState === 'stopped'
    ) {
      resolve()
      return
    }
    const handler = (ev: { type: string }): void => {
      if (ev.type === 'queue:done' || ev.type === 'flow:done') {
        manager.off('event', handler)
        resolve()
      }
    }
    manager.on('event', handler)
  })
}

describe('workflow focus helpers', () => {
  it('resolves string shorthand based on whether node has action', () => {
    expect(resolveFocusEntry('已命中', 'onRecognized', false)).toEqual({
      message: '已命中',
      level: 'info'
    })
    expect(resolveFocusEntry('已命中', 'onActionSucceeded', false)).toBeNull()

    expect(resolveFocusEntry('已点击', 'onRecognized', true)).toBeNull()
    expect(resolveFocusEntry('已点击', 'onActionSucceeded', true)).toEqual({
      message: '已点击',
      level: 'info'
    })
  })

  it('formats placeholders from state, params, match, and error', () => {
    const rendered = formatFocusMessage(
      '{name}({nodeId}) -> {state.code} / {params.tag} / {data} / {error}',
      {
        name: '填入编号',
        nodeId: 'fill_code',
        taskName: 'review',
        state: { code: 'H-001' },
        params: { tag: 'v2' },
        match: { matched: true, data: 'hit', reason: 'ok' },
        error: 'boom'
      }
    )
    expect(rendered).toBe('填入编号(fill_code) -> H-001 / v2 / hit / boom')
  })
})

describe('WorkflowManager focus lifecycle', () => {
  it('emits focus logs, node:focus events, and snapshot.lastFocusMessage for both reco-only and action nodes', async () => {
    const pipeline: Pipeline = {
      start: {
        name: '入口',
        preDelayMs: 0,
        postDelayMs: 0,
        action: (ctx) => {
          ctx.state.code = 'A-100'
        },
        focus: {
          onActionStart: '准备开始: {name}',
          onActionSucceeded: '已写入状态: {state.code}'
        },
        next: ['check_only']
      },
      check_only: {
        name: '纯识别节点',
        preDelayMs: 0,
        postDelayMs: 0,
        recognize: () => ({ matched: true, reason: 'ok', data: 'checked' }),
        focus: '已确认选中状态 ({data})',
        next: ['finish_action']
      },
      finish_action: {
        name: '收尾动作',
        preDelayMs: 0,
        postDelayMs: 0,
        recognize: () => ({ matched: true, reason: 'ok' }),
        action: () => {},
        focus: '收尾完成: {state.code}',
        next: []
      }
    }

    const manager = new WorkflowManager(fakeBrowser)
    manager.register(pipeline)

    const focusEvents: WorkflowEvent[] = []
    const logs: LogEntry[] = []
    manager.on('event', (ev: WorkflowEvent) => {
      if (ev.type === 'node:focus') focusEvents.push(ev)
    })
    manager.on('log', (entry: LogEntry) => logs.push(entry))

    const done = waitForDone(manager)
    await manager.start('start')
    await done

    expect(manager.getState().runState).toBe('completed')
    expect(focusEvents.map((e) => e.message)).toEqual([
      '准备开始: 入口',
      '已写入状态: A-100',
      '已确认选中状态 (checked)',
      '收尾完成: A-100'
    ])
    expect(manager.getState().lastFocusMessage).toBe('收尾完成: A-100')
    for (const msg of focusEvents.map((e) => e.message)) {
      expect(logs.some((l) => l.message === msg)).toBe(true)
    }
  })

  it('supports onActionFailed, onTimeout, and pipeline_override focus', async () => {
    const pipeline: Pipeline = {
      entry_node: {
        name: '超时节点',
        preDelayMs: 0,
        postDelayMs: 0,
        timeoutMs: 30,
        rateLimitMs: 10,
        focus: {
          onTimeout: { message: '等待超时: {nodeId}', level: 'warn' }
        },
        next: ['never_match'],
        onError: ['fallback_fail']
      },
      never_match: {
        recognize: () => ({ matched: false, reason: 'not ready' })
      },
      fallback_fail: {
        preDelayMs: 0,
        postDelayMs: 0,
        action: () => {
          throw new Error('bad state')
        },
        focus: {
          onActionFailed: '动作异常: {error}'
        }
      }
    }

    const iface: ResolvedProjectInterface = {
      interface_version: 2,
      name: 'focus-override-test',
      group: [],
      global_option: [],
      option: {},
      preset: [],
      task: [
        {
          name: 't1',
          entry: 'entry_node',
          pipeline_override: {
            entry_node: {
              focus: {
                onTimeout: '覆写后的超时提示: {nodeId}'
              }
            }
          }
        }
      ]
    }

    const manager = new WorkflowManager(fakeBrowser)
    manager.register(pipeline)
    manager.setProjectInterface(iface)

    const focusEvents: WorkflowEvent[] = []
    manager.on('event', (ev: WorkflowEvent) => {
      if (ev.type === 'node:focus') focusEvents.push(ev)
    })

    const done = waitForDone(manager)
    await manager.startQueue({
      tasks: [{ taskName: 't1', options: {} }],
      globalOptions: {}
    })
    await done

    expect(manager.getState().runState).toBe('error')
    expect(focusEvents.map((e) => e.message)).toEqual([
      '覆写后的超时提示: entry_node',
      '动作异常: bad state'
    ])
  })
})
