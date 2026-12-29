import { describe, expect, it, vi } from 'vitest'
import { FrontendLogger } from '../src/renderer/src/utils/logger'

describe('FrontendLogger', () => {
  it('routes warn/error to UI listeners by default and respects explicit ui override', () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {})
    vi.spyOn(console, 'info').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})

    const logger = new FrontendLogger()
    const uiEntries: string[] = []
    const unsub = logger.subscribeUi((entry) => uiEntries.push(`${entry.level}:${entry.message}`))

    logger.debug('system', 'booting')
    logger.info('workflow', 'silent info')
    logger.info('workflow', 'visible info', { ui: true })
    logger.warn('browser', 'invalid port')
    logger.error('browser', 'ipc already logged', { ui: false })
    logger.error('system', 'uncaught error')
    unsub()

    expect(logger.getLogs()).toHaveLength(6)
    expect(uiEntries).toEqual(['info:visible info', 'warn:invalid port', 'error:uncaught error'])

    const infoSpy = vi.spyOn(console, 'info')
    logger.setAppName('CustomApp')
    expect(logger.getAppName()).toBe('CustomApp')
    logger.info('system', 'hello')
    expect(infoSpy).toHaveBeenLastCalledWith('[CustomApp][system] hello')

    vi.restoreAllMocks()
  })
})
