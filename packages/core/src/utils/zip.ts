import { promisify } from 'util'
import { crc32 as nativeCrc32, deflateRaw, deflateRawSync } from 'zlib'

const deflateRawAsync = promisify(deflateRaw)

export interface ZipEntry {
  name: string
  data: Buffer
}

interface CompressedZipEntry {
  name: string
  rawLength: number
  compressed: Buffer
  crc: number
}

let fallbackCrcTable: Uint32Array | null = null

function computeCrc32(buffer: Buffer): number {
  if (typeof nativeCrc32 === 'function') {
    return nativeCrc32(buffer) >>> 0
  }
  if (!fallbackCrcTable) {
    const table = new Uint32Array(256)
    for (let i = 0; i < 256; i++) {
      let c = i
      for (let j = 0; j < 8; j++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      }
      table[i] = c >>> 0
    }
    fallbackCrcTable = table
  }
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i++) {
    crc = fallbackCrcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function getDosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear()) - 1980
  const month = date.getMonth() + 1
  const day = date.getDate()
  const hours = date.getHours()
  const minutes = date.getMinutes()
  const seconds = Math.floor(date.getSeconds() / 2)
  return {
    time: ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f),
    date: ((year & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f)
  }
}

function assembleZipBuffer(entries: CompressedZipEntry[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  const { time: dosTime, date: dosDate } = getDosDateTime(new Date())
  let offset = 0

  for (const entry of entries) {
    const fileNameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8')
    const { compressed, crc, rawLength } = entry

    // Local file header (30 bytes + filename)
    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0) // signature
    localHeader.writeUInt16LE(20, 4) // version needed
    localHeader.writeUInt16LE(0x0800, 6) // flags: UTF-8
    localHeader.writeUInt16LE(8, 8) // compression: deflate
    localHeader.writeUInt16LE(dosTime, 10)
    localHeader.writeUInt16LE(dosDate, 12)
    localHeader.writeUInt32LE(crc, 14)
    localHeader.writeUInt32LE(compressed.length, 18)
    localHeader.writeUInt32LE(rawLength, 22)
    localHeader.writeUInt16LE(fileNameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28) // extra field length

    localParts.push(localHeader, fileNameBuf, compressed)

    // Central directory header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0) // signature
    centralHeader.writeUInt16LE(20, 4) // version made by
    centralHeader.writeUInt16LE(20, 6) // version needed
    centralHeader.writeUInt16LE(0x0800, 8) // flags: UTF-8
    centralHeader.writeUInt16LE(8, 10) // compression: deflate
    centralHeader.writeUInt16LE(dosTime, 12)
    centralHeader.writeUInt16LE(dosDate, 14)
    centralHeader.writeUInt32LE(crc, 16)
    centralHeader.writeUInt32LE(compressed.length, 20)
    centralHeader.writeUInt32LE(rawLength, 24)
    centralHeader.writeUInt16LE(fileNameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30) // extra length
    centralHeader.writeUInt16LE(0, 32) // comment length
    centralHeader.writeUInt16LE(0, 34) // disk number
    centralHeader.writeUInt16LE(0, 36) // internal attrs
    centralHeader.writeUInt32LE(0, 38) // external attrs
    centralHeader.writeUInt32LE(offset, 42) // local header offset

    centralParts.push(centralHeader, fileNameBuf)

    offset += localHeader.length + fileNameBuf.length + compressed.length
  }

  const centralDirBuffer = Buffer.concat(centralParts)

  // End of central directory record (22 bytes)
  const endRecord = Buffer.alloc(22)
  endRecord.writeUInt32LE(0x06054b50, 0) // signature
  endRecord.writeUInt16LE(0, 4) // disk number
  endRecord.writeUInt16LE(0, 6) // central dir start disk
  endRecord.writeUInt16LE(entries.length, 8)
  endRecord.writeUInt16LE(entries.length, 10)
  endRecord.writeUInt32LE(centralDirBuffer.length, 12)
  endRecord.writeUInt32LE(offset, 16)
  endRecord.writeUInt16LE(0, 20) // comment length

  return Buffer.concat([...localParts, centralDirBuffer, endRecord])
}

/**
 * 纯 Node.js 构建标准 ZIP 文件（使用 zlib deflate，UTF-8 文件名）。
 * 零外部依赖，跨平台支持 Linux / Windows / macOS。
 */
export function createZipBuffer(entries: ZipEntry[]): Buffer {
  const compressedEntries: CompressedZipEntry[] = entries.map((entry) => ({
    name: entry.name,
    rawLength: entry.data.length,
    compressed: deflateRawSync(entry.data),
    crc: computeCrc32(entry.data)
  }))
  return assembleZipBuffer(compressedEntries)
}

/**
 * 异步并发压缩构建标准 ZIP 文件，避免在导出日志时阻塞主进程事件循环。
 */
export async function createZipBufferAsync(entries: ZipEntry[]): Promise<Buffer> {
  const compressedEntries = await Promise.all(
    entries.map(async (entry): Promise<CompressedZipEntry> => ({
      name: entry.name,
      rawLength: entry.data.length,
      compressed: await deflateRawAsync(entry.data),
      crc: computeCrc32(entry.data)
    }))
  )
  return assembleZipBuffer(compressedEntries)
}
