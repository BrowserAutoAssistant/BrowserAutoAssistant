import { describe, expect, it } from 'vitest'
import {
  WorkflowAbortedError,
  WorkflowTaskTerminateSignal,
  isWorkflowAbortedError,
  isWorkflowTaskTerminateSignal
} from '@browser-auto-assistant/sdk'

/** 模拟外置插件打包进 plugin.mjs 的另一份 SDK 副本（独立的模块实例与类身份） */
async function importForeignSdkCopy(): Promise<typeof import('../src/helpers/pause-gate')> {
  return (await import(
    /* @vite-ignore */ `../src/helpers/pause-gate.ts?foreign-copy=${Date.now()}`
  )) as typeof import('../src/helpers/pause-gate')
}

describe('workflow control signals', () => {
  it('recognizes signals thrown by a duplicated SDK copy', async () => {
    const foreign = await importForeignSdkCopy()
    expect(foreign.WorkflowTaskTerminateSignal).not.toBe(WorkflowTaskTerminateSignal)

    const terminate = new foreign.WorkflowTaskTerminateSignal('failed', '业务失败')
    const aborted = new foreign.WorkflowAbortedError()

    expect(terminate instanceof WorkflowTaskTerminateSignal).toBe(true)
    expect(isWorkflowTaskTerminateSignal(terminate)).toBe(true)
    expect(aborted instanceof WorkflowAbortedError).toBe(true)
    expect(isWorkflowAbortedError(aborted)).toBe(true)
  })

  it('does not confuse unrelated errors or the two signal kinds', () => {
    const plain = new Error('boom')
    expect(plain instanceof WorkflowTaskTerminateSignal).toBe(false)
    expect(plain instanceof WorkflowAbortedError).toBe(false)
    expect(new WorkflowAbortedError() instanceof WorkflowTaskTerminateSignal).toBe(false)
    expect(new WorkflowTaskTerminateSignal('completed') instanceof WorkflowAbortedError).toBe(false)
    expect(new WorkflowTaskTerminateSignal('completed') instanceof Error).toBe(true)
  })

  it('keeps default instanceof semantics for subclasses', () => {
    class CustomTerminate extends WorkflowTaskTerminateSignal {}
    expect(new CustomTerminate('failed') instanceof CustomTerminate).toBe(true)
    expect(new WorkflowTaskTerminateSignal('failed') instanceof CustomTerminate).toBe(false)
    expect(new CustomTerminate('failed') instanceof WorkflowTaskTerminateSignal).toBe(true)
  })
})
