import { describe, expect, it } from 'vitest'
import type { ResolvedProjectInterface } from '@browser-auto-assistant/sdk/interface'
import {
  migrateConfigToSavedTasks,
  sanitizeOptionValues
} from '../src/renderer/src/utils/taskQueueHelpers'

const iface: ResolvedProjectInterface = {
  interface_version: 2,
  name: 'ui-helper-test',
  group: [],
  global_option: ['mode'],
  preset: [],
  option: {
    mode: {
      type: 'select',
      default_case: 'fast',
      cases: [{ name: 'fast' }, { name: 'safe' }]
    },
    flags: {
      type: 'checkbox',
      cases: [{ name: 'a' }, { name: 'b' }]
    },
    form: {
      type: 'input',
      inputs: [
        { name: 'host', default: 'localhost' },
        { name: 'port', default: '8080' }
      ]
    }
  },
  task: [{ name: 'job', entry: 'job_entry', option: ['mode', 'flags', 'form'] }]
}

describe('taskQueueHelpers option sanitization', () => {
  it('falls back stale select cases, drops unknown checkbox values, and merges missing input defaults', () => {
    const sanitized = sanitizeOptionValues(['mode', 'flags', 'form'], iface.option, {
      mode: 'removed_case',
      flags: ['b', 'ghost_flag'],
      form: { host: '127.0.0.1' },
      deleted_opt: 'ignored'
    })

    expect(sanitized).toEqual({
      mode: 'fast',
      flags: ['b'],
      form: { host: '127.0.0.1', port: '8080' }
    })
  })

  it('normalizes persisted saved tasks during migration', () => {
    const tasks = migrateConfigToSavedTasks(iface, {
      selectedTasks: [
        {
          id: 't1',
          taskName: 'job',
          enabled: true,
          expanded: false,
          options: {
            mode: 'obsolete',
            form: { host: 'example.com' }
          }
        }
      ],
      globalOptions: {}
    })

    expect(tasks).toHaveLength(1)
    expect(tasks[0].options).toEqual({
      mode: 'fast',
      flags: [],
      form: { host: 'example.com', port: '8080' }
    })
  })

  it('coerces non-string input fields back to defaults and drops unrelated task options', () => {
    const sanitized = sanitizeOptionValues(['form'], iface.option, {
      mode: 'safe',
      form: {
        host: 123 as unknown as string,
        port: null as unknown as string,
        removedField: 'stale'
      }
    })

    expect(sanitized).toEqual({
      form: { host: 'localhost', port: '8080' }
    })
  })
})
