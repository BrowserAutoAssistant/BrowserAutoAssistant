import { EventEmitter } from 'events'
import { describe, expect, it } from 'vitest'
import type {
  Pipeline,
  ResolvedProjectInterface,
  WorkflowBrowserPort
} from '@browser-auto-assistant/sdk'
import type { WorkflowSnapshot } from '../src/types'
import { WorkflowManager } from '../src/workflow/runner'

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
      if (ev.type === 'queue:done') {
        manager.off('event', handler)
        resolve()
      }
    }
    manager.on('event', handler)
  })
}

describe('WorkflowManager.startQueue', () => {
  for (const { failure, request } of [
    { failure: 'exception', request: 'current' },
    { failure: 'failTask', request: 'current' },
    { failure: 'exception', request: 'legacy' },
    { failure: 'failTask', request: 'legacy' }
  ]) {
    it(`stops on ${failure} and preserves the error for a ${request} request`, async () => {
      const logOrder: string[] = []
      const manager = new WorkflowManager(fakeBrowser)
      const failureStates: WorkflowSnapshot[] = []
      manager.on('state', (state: WorkflowSnapshot) => {
        if (state.queue.some((task) => task.status === 'failed')) failureStates.push(state)
      })
      manager.register({
        run: {
          preDelayMs: 0,
          postDelayMs: 0,
          action: (ctx) => {
            logOrder.push(`${ctx.taskName}:${String(ctx.params.label)}`)
            if (!ctx.params.shouldFail) return
            if (failure === 'failTask') ctx.failTask('rejected')
            throw new Error('boom')
          }
        }
      })
      manager.setProjectInterface({
        interface_version: 2,
        name: 'queue-test',
        group: [],
        global_option: [],
        option: {},
        preset: [],
        task: [
          {
            name: 'task_a',
            entry: 'run',
            pipeline_override: { run: { params: { label: 'A' } } }
          },
          {
            name: 'task_b',
            entry: 'run',
            pipeline_override: { run: { params: { label: 'B', shouldFail: true } } }
          }
        ]
      })

      const done = waitForDone(manager)
      await manager.startQueue({
        tasks: ['task_a', 'task_b', 'task_a', 'task_b'].map((taskName) => ({
          taskName,
          options: {}
        })),
        globalOptions: {},
        ...(request === 'legacy' ? { continueOnError: true } : {})
      })
      await done

      const state = manager.getState()
      const message = failure === 'failTask' ? 'rejected' : 'boom'
      expect(logOrder).toEqual(['task_a:A', 'task_b:B'])
      expect(state.runState).toBe('error')
      expect(state.error).toBe(message)
      expect(state.queue[1].error).toBe(message)
      expect(state.queue.map((q) => q.status)).toEqual([
        'completed',
        'failed',
        'skipped',
        'skipped'
      ])
      expect(failureStates).toEqual([state])
    })
  }

  it('supports pause, resume, and stop across a running queue', async () => {
    const pipeline: Pipeline = {
      step: {
        preDelayMs: 60,
        postDelayMs: 0,
        next: []
      }
    }

    const iface: ResolvedProjectInterface = {
      interface_version: 2,
      name: 'pause-test',
      group: [],
      global_option: [],
      option: {},
      preset: [],
      task: [
        { name: 't1', entry: 'step' },
        { name: 't2', entry: 'step' }
      ]
    }

    const manager = new WorkflowManager(fakeBrowser)
    manager.register(pipeline)
    manager.setProjectInterface(iface)

    const done = waitForDone(manager)
    await manager.startQueue({
      tasks: [
        { taskName: 't1', options: {} },
        { taskName: 't2', options: {} }
      ],
      globalOptions: {}
    })

    const paused = manager.pause()
    expect(paused.runState).toBe('paused')

    const resumed = manager.resume()
    expect(resumed.runState).toBe('running')

    const stopped = manager.stop()
    expect(stopped.runState).toBe('stopped')

    await done
    expect(manager.getState().runState).toBe('stopped')
    expect(manager.getState().queue.map((q) => q.status)).toEqual(['stopped', 'stopped'])
  })

  it('tracks duplicate task instances independently by id', async () => {
    const seenIds: string[] = []
    const pipeline: Pipeline = {
      run: {
        preDelayMs: 0,
        postDelayMs: 0,
        action: async (ctx) => {
          seenIds.push(String(ctx.options.tag ?? ''))
        },
        next: []
      }
    }

    const iface: ResolvedProjectInterface = {
      interface_version: 2,
      name: 'dup-test',
      group: [],
      global_option: [],
      option: {
        tag: {
          type: 'select',
          cases: [{ name: 'first' }, { name: 'second' }]
        }
      },
      preset: [],
      task: [{ name: 'repeat_me', entry: 'run', option: ['tag'] }]
    }

    const manager = new WorkflowManager(fakeBrowser)
    manager.register(pipeline)
    manager.setProjectInterface(iface)

    const done = waitForDone(manager)
    await manager.startQueue({
      tasks: [
        { id: 'inst-1', taskName: 'repeat_me', options: { tag: 'first' } },
        { id: 'inst-2', taskName: 'repeat_me', options: { tag: 'second' } }
      ],
      globalOptions: {}
    })
    await done

    expect(seenIds).toEqual(['first', 'second'])
    expect(manager.getState().queue.map((q) => ({ id: q.id, status: q.status }))).toEqual([
      { id: 'inst-1', status: 'completed' },
      { id: 'inst-2', status: 'completed' }
    ])
  })

  it('runs preWaitFreezes and postWaitFreezes around node action and falls back to onError on timeout', async () => {
    const timeline: string[] = []
    let domReadCount = 0
    const domSnapshots = [
      '<div>loading</div>',
      '<div>ready</div>',
      '<div>ready</div>',
      '<div>after</div>',
      '<div>after</div>'
    ]

    const makePage = (): {
      locator: () => { first: () => { innerHTML: () => Promise<string> } }
    } => ({
      locator: () => ({
        first: () => ({
          innerHTML: async () => {
            if (domSnapshots.length === 0) {
              domReadCount += 1
              return `<div>tick-${domReadCount}</div>`
            }
            const idx = Math.min(domReadCount, domSnapshots.length - 1)
            domReadCount += 1
            return domSnapshots[idx]
          }
        })
      })
    })

    const dynamicBrowser = {
      getActivePage: () => makePage(),
      requireActivePage: async () => makePage()
    } as unknown as WorkflowBrowserPort

    const pipeline: Pipeline = {
      step: {
        preDelayMs: 0,
        postDelayMs: 0,
        preWaitFreezes: { quietMs: 20, intervalMs: 10, timeoutMs: 500 },
        postWaitFreezes: { quietMs: 20, intervalMs: 10, timeoutMs: 500 },
        action: async () => {
          timeline.push(`action:${domReadCount}`)
        },
        next: ['unstable']
      },
      unstable: {
        preDelayMs: 0,
        postDelayMs: 0,
        postWaitFreezes: { quietMs: 100, intervalMs: 10, timeoutMs: 40 },
        action: async () => {
          // 每次读取返回不同 DOM，确保触发超时
          domSnapshots.length = 0
          timeline.push('unstable_action')
        },
        onError: ['fallback'],
        next: []
      },
      fallback: {
        preDelayMs: 0,
        postDelayMs: 0,
        action: async () => {
          timeline.push('fallback')
        },
        next: []
      }
    }

    const iface: ResolvedProjectInterface = {
      interface_version: 2,
      name: 'freeze-test',
      group: [],
      global_option: [],
      option: {},
      preset: [],
      task: [{ name: 't_freeze', entry: 'step' }]
    }

    const manager = new WorkflowManager(dynamicBrowser)
    manager.register(pipeline)
    manager.setProjectInterface(iface)

    const done = waitForDone(manager)
    await manager.startQueue({
      tasks: [{ taskName: 't_freeze', options: {} }],
      globalOptions: {}
    })
    await done

    expect(manager.getState().runState).toBe('completed')
    // preWaitFreezes 在 action 之前已采样至少 3 次（loading -> ready -> ready）
    expect(Number(timeline[0]?.split(':')[1])).toBeGreaterThanOrEqual(3)
    expect(timeline.slice(1)).toEqual(['unstable_action', 'fallback'])
  })

  it('prevents starting a new run while a stopped run is still unwinding', async () => {
    let releaseAction!: () => void
    const actionStarted = new Promise<void>((resolve) => {
      releaseAction = resolve
    })
    let finishBlockedAction!: () => void
    const blockedAction = new Promise<void>((resolve) => {
      finishBlockedAction = resolve
    })
    let runs = 0

    const pipeline: Pipeline = {
      slow: {
        preDelayMs: 0,
        postDelayMs: 0,
        action: async () => {
          runs += 1
          if (runs === 1) {
            releaseAction()
            await blockedAction
          }
        },
        next: []
      }
    }

    const iface: ResolvedProjectInterface = {
      interface_version: 2,
      name: 'stop-race-test',
      group: [],
      global_option: [],
      option: {},
      preset: [],
      task: [{ name: 't_slow', entry: 'slow' }]
    }

    const manager = new WorkflowManager(fakeBrowser)
    manager.register(pipeline)
    manager.setProjectInterface(iface)

    const firstDone = new Promise<void>((resolve) => {
      const handler = (ev: { type: string }): void => {
        if (ev.type === 'queue:done') {
          manager.off('event', handler)
          resolve()
        }
      }
      manager.on('event', handler)
    })

    await manager.startQueue({
      tasks: [{ taskName: 't_slow', options: {} }],
      globalOptions: {}
    })
    await actionStarted

    manager.stop()
    expect(manager.getState().stopping).toBe(true)
    await expect(
      manager.startQueue({
        tasks: [{ taskName: 't_slow', options: {} }],
        globalOptions: {}
      })
    ).rejects.toThrow(/正在停止清理中/)

    finishBlockedAction()
    await firstDone
    expect(manager.getState().stopping).toBe(false)

    const secondDone = new Promise<void>((resolve) => {
      const handler = (ev: { type: string }): void => {
        if (ev.type === 'queue:done') {
          manager.off('event', handler)
          resolve()
        }
      }
      manager.on('event', handler)
    })

    await manager.startQueue({
      tasks: [{ taskName: 't_slow', options: {} }],
      globalOptions: {}
    })
    await secondDone

    expect(runs).toBe(2)
    expect(manager.getState().runState).toBe('completed')
  })

  it('excludes internal next/onError nodes from listPipelines', () => {
    const manager = new WorkflowManager(fakeBrowser)
    manager.register({
      entry_a: {
        name: '入口 A',
        next: ['step_b'],
        onError: ['fallback_node']
      },
      step_b: {
        recognize: () => ({ matched: true }),
        next: ['internal_loop']
      },
      internal_loop: {
        next: ['step_b']
      },
      fallback_node: {
        next: []
      }
    })

    expect(manager.listPipelines().map((p) => p.id)).toEqual(['entry_a'])
  })

  it('does not count paused duration against candidate recognition timeoutMs', async () => {
    let checks = 0
    let ready = false

    const pipeline: Pipeline = {
      start: {
        preDelayMs: 0,
        postDelayMs: 0,
        timeoutMs: 80,
        rateLimitMs: 15,
        next: ['wait_ready']
      },
      wait_ready: {
        preDelayMs: 0,
        postDelayMs: 0,
        recognize: () => {
          checks += 1
          return { matched: ready }
        },
        next: []
      }
    }

    const iface: ResolvedProjectInterface = {
      interface_version: 2,
      name: 'pause-timeout-test',
      group: [],
      global_option: [],
      option: {},
      preset: [],
      task: [{ name: 't_pause', entry: 'start' }]
    }

    const manager = new WorkflowManager(fakeBrowser)
    manager.register(pipeline)
    manager.setProjectInterface(iface)

    const done = waitForDone(manager)
    await manager.startQueue({
      tasks: [{ taskName: 't_pause', options: {} }],
      globalOptions: {}
    })

    await new Promise((resolve) => setTimeout(resolve, 25))
    manager.pause()
    // 暂停 120ms，超过节点本身的 timeoutMs (80ms)
    await new Promise((resolve) => setTimeout(resolve, 120))
    manager.resume()
    await new Promise((resolve) => setTimeout(resolve, 20))
    ready = true

    await done
    expect(checks).toBeGreaterThanOrEqual(2)
    expect(manager.getState().runState).toBe('completed')
  })

  it('passes remaining timeout to waitForDomStable and aborts hanging innerHTML on stop', async () => {
    const receivedTimeouts: number[] = []
    let releaseInnerHtmlStarted!: () => void
    const innerHtmlStarted = new Promise<void>((resolve) => {
      releaseInnerHtmlStarted = resolve
    })

    const hangingPage = {
      locator: () => ({
        first: () => ({
          innerHTML: (opts?: { timeout?: number }) => {
            if (opts?.timeout !== undefined) {
              receivedTimeouts.push(opts.timeout)
            }
            releaseInnerHtmlStarted()
            return new Promise<string>(() => {
              // intentionally never resolves to simulate missing selector wait
            })
          }
        })
      })
    }

    const hangingBrowser = {
      getActivePage: () => hangingPage,
      requireActivePage: async () => hangingPage
    } as unknown as WorkflowBrowserPort

    const pipeline: Pipeline = {
      freeze_step: {
        preDelayMs: 0,
        postDelayMs: 0,
        preWaitFreezes: { quietMs: 20, timeoutMs: 250, intervalMs: 10 },
        next: []
      }
    }

    const iface: ResolvedProjectInterface = {
      interface_version: 2,
      name: 'freeze-abort-test',
      group: [],
      global_option: [],
      option: {},
      preset: [],
      task: [{ name: 't_freeze_abort', entry: 'freeze_step' }]
    }

    const manager = new WorkflowManager(hangingBrowser)
    manager.register(pipeline)
    manager.setProjectInterface(iface)

    const done = waitForDone(manager)
    await manager.startQueue({
      tasks: [{ taskName: 't_freeze_abort', options: {} }],
      globalOptions: {}
    })

    await innerHtmlStarted
    expect(receivedTimeouts.length).toBeGreaterThan(0)
    expect(receivedTimeouts[0]).toBeLessThanOrEqual(250)

    const stopStartedAt = Date.now()
    manager.stop()
    await done

    expect(Date.now() - stopStartedAt).toBeLessThan(200)
    expect(manager.getState().runState).toBe('stopped')
  })

  it('keeps stopped state when stop() is called during terminal action with postDelayMs=0', async () => {
    let signalActionStarted!: () => void
    const actionStarted = new Promise<void>((resolve) => {
      signalActionStarted = resolve
    })
    let releaseAction!: () => void
    const blocked = new Promise<void>((resolve) => {
      releaseAction = resolve
    })

    const pipeline: Pipeline = {
      terminal: {
        preDelayMs: 0,
        postDelayMs: 0,
        action: async () => {
          signalActionStarted()
          await blocked
        },
        next: []
      }
    }

    const iface: ResolvedProjectInterface = {
      interface_version: 2,
      name: 'stop-terminal-test',
      group: [],
      global_option: [],
      option: {},
      preset: [],
      task: [{ name: 't_terminal', entry: 'terminal' }]
    }

    const manager = new WorkflowManager(fakeBrowser)
    manager.register(pipeline)
    manager.setProjectInterface(iface)

    const done = waitForDone(manager)
    await manager.startQueue({
      tasks: [{ taskName: 't_terminal', options: {} }],
      globalOptions: {}
    })

    await actionStarted
    manager.stop()
    releaseAction()
    await done

    expect(manager.getState().runState).toBe('stopped')
    expect(manager.getState().queue[0]?.status).toBe('stopped')
  })

  it('treats ctx.stopTask() inside recognize as clean completion and guards pauseForManual on abort', async () => {
    const executed: string[] = []
    const pipeline: Pipeline = {
      start: {
        preDelayMs: 0,
        postDelayMs: 0,
        next: ['early_stop']
      },
      early_stop: {
        recognize: (ctx) => {
          return ctx.stopTask('already satisfied')
        },
        next: []
      },
      follow_up: {
        preDelayMs: 0,
        postDelayMs: 0,
        action: (ctx) => {
          executed.push(ctx.taskName)
        }
      }
    }

    const iface: ResolvedProjectInterface = {
      interface_version: 2,
      name: 'reco-stop-test',
      group: [],
      global_option: [],
      option: {},
      preset: [],
      task: [
        { name: 't_reco_stop', entry: 'start' },
        { name: 't_next', entry: 'follow_up' }
      ]
    }

    const manager = new WorkflowManager(fakeBrowser)
    manager.register(pipeline)
    manager.setProjectInterface(iface)

    const done = waitForDone(manager)
    await manager.startQueue({
      tasks: [
        { taskName: 't_reco_stop', options: {} },
        { taskName: 't_next', options: {} }
      ],
      globalOptions: {}
    })
    await done

    expect(manager.getState().runState).toBe('completed')
    expect(manager.getState().queue.map((q) => q.status)).toEqual(['completed', 'completed'])
    expect(executed).toEqual(['t_next'])

    // pauseForManual called after abort should not emit flow:paused
    let signalStarted!: () => void
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve
    })
    let releaseWait!: () => void
    const waitGate = new Promise<void>((resolve) => {
      releaseWait = resolve
    })
    const pausedEvents: string[] = []

    const manager2 = new WorkflowManager(fakeBrowser)
    manager2.register({
      manual_node: {
        preDelayMs: 0,
        postDelayMs: 0,
        action: async (ctx) => {
          signalStarted()
          await waitGate
          await ctx.pauseForManual('need user')
        },
        next: []
      }
    })
    manager2.on('event', (ev: { type: string }) => {
      if (ev.type === 'flow:paused') pausedEvents.push(ev.type)
    })

    const done2 = new Promise<void>((resolve) => {
      const handler = (ev: { type: string }): void => {
        if (ev.type === 'flow:done') {
          manager2.off('event', handler)
          resolve()
        }
      }
      manager2.on('event', handler)
    })

    await manager2.start('manual_node')
    await started
    manager2.stop()
    releaseWait()
    await done2

    expect(pausedEvents).toEqual([])
    expect(manager2.getState().runState).toBe('stopped')
  })

  it('clears session state when browser enters error state', async () => {
    const emitter = new EventEmitter()
    const statefulBrowser: WorkflowBrowserPort = Object.assign(emitter, {
      getActivePage: () => null,
      requireActivePage: async () => {
        throw new Error('no page')
      }
    })

    const manager = new WorkflowManager(statefulBrowser)
    manager.register({
      seed: {
        preDelayMs: 0,
        postDelayMs: 0,
        action: (ctx) => {
          ctx.session.token = 'abc'
        },
        next: []
      }
    })

    const done = new Promise<void>((resolve) => {
      const handler = (ev: { type: string }): void => {
        if (ev.type === 'flow:done') {
          manager.off('event', handler)
          resolve()
        }
      }
      manager.on('event', handler)
    })

    await manager.start('seed')
    await done
    expect(manager.getSession()).toEqual({ token: 'abc' })

    emitter.emit('status', { state: 'error' })
    expect(manager.getSession()).toEqual({})
  })

  it('treats transient recognizer exceptions as non-match and falls back to onError on timeout', async () => {
    const timeline: string[] = []
    let flakyAttempts = 0

    const manager = new WorkflowManager(fakeBrowser)
    manager.register({
      start: {
        preDelayMs: 0,
        postDelayMs: 0,
        timeoutMs: 40,
        rateLimitMs: 10,
        next: ['always_throws'],
        onError: ['recover']
      },
      always_throws: {
        recognize: () => {
          flakyAttempts += 1
          throw new Error('Execution context was destroyed')
        },
        next: []
      },
      recover: {
        preDelayMs: 0,
        postDelayMs: 0,
        action: () => {
          timeline.push('recovered')
        },
        next: []
      }
    })

    const done = new Promise<void>((resolve) => {
      const handler = (ev: { type: string }): void => {
        if (ev.type === 'flow:done') {
          manager.off('event', handler)
          resolve()
        }
      }
      manager.on('event', handler)
    })

    await manager.start('start')
    await done

    expect(flakyAttempts).toBeGreaterThanOrEqual(2)
    expect(timeline).toEqual(['recovered'])
    expect(manager.getState().runState).toBe('completed')
  })

  it('does not count paused duration against preWaitFreezes timeout', async () => {
    let ticks = 0
    let stable = false

    const page = {
      locator: () => ({
        first: () => ({
          innerHTML: async () => {
            ticks += 1
            return stable ? '<div>stable</div>' : `<div>changing-${ticks}</div>`
          }
        })
      })
    }
    const browser = {
      getActivePage: () => page,
      requireActivePage: async () => page
    } as unknown as WorkflowBrowserPort

    const manager = new WorkflowManager(browser)
    manager.register({
      wait_node: {
        preDelayMs: 0,
        postDelayMs: 0,
        preWaitFreezes: { quietMs: 25, intervalMs: 10, timeoutMs: 80 },
        next: []
      }
    })

    const done = new Promise<void>((resolve) => {
      const handler = (ev: { type: string }): void => {
        if (ev.type === 'flow:done') {
          manager.off('event', handler)
          resolve()
        }
      }
      manager.on('event', handler)
    })

    await manager.start('wait_node')
    await new Promise((resolve) => setTimeout(resolve, 25))
    manager.pause()
    // 暂停 120ms，超过 preWaitFreezes 本身的 80ms timeout
    await new Promise((resolve) => setTimeout(resolve, 120))
    stable = true
    manager.resume()

    await done
    expect(manager.getState().runState).toBe('completed')
  })

  it('uses locator.evaluate MutationObserver path in waitForDomStable without reading innerHTML', async () => {
    let evaluateCalls = 0
    let innerHtmlCalls = 0
    const receivedArgs: Array<{ quietMs: number; initialQuietMs: number; maxWaitMs: number }> = []

    const page = {
      locator: () => ({
        first: () => ({
          innerHTML: async () => {
            innerHtmlCalls += 1
            return '<div>fallback</div>'
          },
          evaluate: async (
            _fn: unknown,
            arg: { quietMs: number; initialQuietMs: number; maxWaitMs: number }
          ) => {
            evaluateCalls += 1
            receivedArgs.push(arg)
            if (evaluateCalls === 1) {
              return { status: 'pending', quietElapsedMs: 15 }
            }
            return { status: 'stable' }
          }
        })
      })
    }
    const browser = {
      getActivePage: () => page,
      requireActivePage: async () => page
    } as unknown as WorkflowBrowserPort

    const manager = new WorkflowManager(browser)
    manager.register({
      observer_node: {
        preDelayMs: 0,
        postDelayMs: 0,
        postWaitFreezes: { quietMs: 50, timeoutMs: 500 },
        next: []
      }
    })

    const done = new Promise<void>((resolve) => {
      const handler = (ev: { type: string }): void => {
        if (ev.type === 'flow:done') {
          manager.off('event', handler)
          resolve()
        }
      }
      manager.on('event', handler)
    })

    await manager.start('observer_node')
    await done

    expect(manager.getState().runState).toBe('completed')
    expect(innerHtmlCalls).toBe(0)
    expect(evaluateCalls).toBe(2)
    expect(receivedArgs[0]?.initialQuietMs).toBe(50)
    expect(receivedArgs[1]?.initialQuietMs).toBe(35)
  })

  it('exposes only narrowed BrowserSession methods to task actions at runtime', async () => {
    const hostController = {
      getActivePage: () => null,
      requireActivePage: async () => {
        throw new Error('no page')
      },
      closeBrowser: () => 'host-only',
      launch: () => 'host-only'
    }

    let exposedKeys: string[] = []
    const manager = new WorkflowManager(hostController)
    manager.register({
      inspect: {
        preDelayMs: 0,
        postDelayMs: 0,
        action: (ctx) => {
          exposedKeys = Object.keys(ctx.browser).sort()
        },
        next: []
      }
    })

    const done = new Promise<void>((resolve) => {
      const handler = (ev: { type: string }): void => {
        if (ev.type === 'flow:done') {
          manager.off('event', handler)
          resolve()
        }
      }
      manager.on('event', handler)
    })

    await manager.start('inspect')
    await done

    expect(exposedKeys).toEqual(['getActivePage', 'requireActivePage'])
  })
})
