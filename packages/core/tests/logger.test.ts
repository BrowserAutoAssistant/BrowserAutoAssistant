import { inflateRawSync } from 'zlib'
import { describe, expect, it } from 'vitest'
import { BackendLogger, formatLogLine, formatLogLines } from '../src/logger'
import { createZipBuffer, createZipBufferAsync } from '../src/utils/zip'

describe('BackendLogger', () => {
  it('stores all levels in buffer while filtering debug out of UI logs', () => {
    const logger = new BackendLogger()
    const received: string[] = []
    const unsub = logger.subscribe((entry) => received.push(`${entry.level}:${entry.message}`))

    logger.debug('system', 'internal detail')
    logger.info('browser', 'connected')
    logger.warn('workflow', 'retrying', { taskName: 't1', nodeId: 'n1' })
    logger.error('system', 'boom')
    unsub()

    expect(logger.getLogs()).toHaveLength(4)
    expect(logger.getUiLogs().map((e) => e.level)).toEqual(['info', 'warn', 'error'])
    expect(received).toEqual([
      'debug:internal detail',
      'info:connected',
      'warn:retrying',
      'error:boom'
    ])
  })

  it('formats log lines with optional taskName and nodeId', () => {
    const logger = new BackendLogger()
    const entry = logger.warn('workflow', 'slow response', { taskName: 'login', nodeId: 'submit' })
    const line = formatLogLine(entry)
    expect(line).toContain('[WARN] [workflow] [login] (submit) slow response')
    expect(formatLogLines([entry])).toBe(line)
  })
})

describe('createZipBufferAsync', () => {
  it('builds a valid ZIP archive with matching CRC32 and deflated payload', async () => {
    const payload = Buffer.from('hello eaa zip compression test '.repeat(20), 'utf8')
    const entries = [
      { name: 'meta.json', data: Buffer.from('{"ok":true}', 'utf8') },
      { name: 'backend/logs.log', data: payload }
    ]

    const syncZip = createZipBuffer(entries)
    const asyncZip = await createZipBufferAsync(entries)

    expect(asyncZip.readUInt32LE(0)).toBe(0x04034b50)
    expect(asyncZip.length).toBe(syncZip.length)

    // Verify first entry's CRC32 matches between sync and async, and second entry inflates cleanly
    const firstNameLen = asyncZip.readUInt16LE(26)
    const firstCompLen = asyncZip.readUInt32LE(18)
    expect(asyncZip.readUInt32LE(14)).toBe(syncZip.readUInt32LE(14))

    const secondOffset = 30 + firstNameLen + firstCompLen
    const secondNameLen = asyncZip.readUInt16LE(secondOffset + 26)
    const secondCompLen = asyncZip.readUInt32LE(secondOffset + 18)
    const secondCompressed = asyncZip.subarray(
      secondOffset + 30 + secondNameLen,
      secondOffset + 30 + secondNameLen + secondCompLen
    )
    expect(inflateRawSync(secondCompressed).toString('utf8')).toBe(payload.toString('utf8'))
  })
})
