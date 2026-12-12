import * as keyring from './keyring'
import { isEnvelope } from './envelope'
import { pluginValuePath, type ConversionIO } from './vaultConversion'
import type { Bytes } from './primitives'

/**
 * A decrypted `.zip` of the vault's notes — the safety net behind both
 * "Encrypt existing notes" and "Disable encryption". Built entirely in the
 * browser, so plaintext never touches the server.
 *
 * A minimal "stored" (uncompressed) zip writer rather than a dependency: the
 * format is small, markdown barely benefits from compression at this size, and
 * a backup is the last place to be clever. It is **not** ZIP64 — {@link buildZip}
 * refuses (loudly) past 65,535 files or 4 GiB rather than writing a corrupt
 * archive.
 *
 * **Notes and deleted notes only.** Attachments are deliberately not included:
 * a vault's attachments can run to gigabytes, which a browser can't safely hold
 * in memory to zip. The wizard says so; it is not hidden.
 */

export interface ZipEntry {
  /** Forward-slash relative path. */
  name: string
  data: Uint8Array
  /** Seconds since epoch; defaults to now. */
  mtime?: number
}

const MAX_ENTRIES = 0xffff
const MAX_BYTES = 0xffffffff

let crcTable: Uint32Array | null = null

/** Standard CRC-32 (IEEE 802.3), as the zip format requires. */
export function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c >>> 0
    }
  }
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function dosDateTime(epochSeconds: number): { time: number; date: number } {
  const d = new Date(epochSeconds * 1000)
  // The zip format can't represent before 1980.
  const year = Math.max(1980, d.getUTCFullYear())
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  }
}

function safeName(name: string): string {
  const parts = name.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.')
  if (parts.some((p) => p === '..')) throw new Error(`refusing unsafe path in backup: ${name}`)
  return parts.join('/')
}

/** Builds an uncompressed zip. Names are UTF-8 (general-purpose flag bit 11). */
export function buildZip(entries: ZipEntry[]): Bytes {
  if (entries.length > MAX_ENTRIES) throw new Error('too many files for a zip backup')

  const enc = new TextEncoder()
  const nowSeconds = Math.floor(Date.now() / 1000)
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = enc.encode(safeName(entry.name))
    const { time, date } = dosDateTime(entry.mtime ?? nowSeconds)
    const crc = crc32(entry.data)
    const size = entry.data.length

    const local = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true) // version needed
    lv.setUint16(6, 0x0800, true) // UTF-8 names
    lv.setUint16(8, 0, true) // stored
    lv.setUint16(10, time, true)
    lv.setUint16(12, date, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, size, true)
    lv.setUint32(22, size, true)
    lv.setUint16(26, nameBytes.length, true)
    lv.setUint16(28, 0, true)
    local.set(nameBytes, 30)

    const central = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true) // version made by
    cv.setUint16(6, 20, true) // version needed
    cv.setUint16(8, 0x0800, true)
    cv.setUint16(10, 0, true)
    cv.setUint16(12, time, true)
    cv.setUint16(14, date, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, size, true)
    cv.setUint32(24, size, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true) // local header offset
    central.set(nameBytes, 46)

    locals.push(local, entry.data)
    centrals.push(central)
    offset += local.length + size
    if (offset > MAX_BYTES) throw new Error('backup too large for a zip')
  }

  const centralSize = centrals.reduce((n, c) => n + c.length, 0)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true)

  const total = offset + centralSize + end.length
  if (total > MAX_BYTES) throw new Error('backup too large for a zip')
  const out = new Uint8Array(total) as Bytes
  let pos = 0
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}

/**
 * Reads every note and deleted note through `io`, decrypting any envelope with
 * the current session, and returns them ready to zip. Notes keep their paths;
 * deleted notes go under `_recycle-bin/` and plugin data under `_plugin-data/`. Anything unreadable is reported in
 * `skipped` rather than silently dropped — a backup that quietly omits files is
 * worse than none.
 *
 * Needs an unlocked keyring if any note is encrypted.
 */
export async function collectDecryptedNotes(
  io: ConversionIO,
  onProgress?: (done: number, total: number) => void,
): Promise<{ entries: ZipEntry[]; skipped: string[] }> {
  const enc = new TextEncoder()
  const entries: ZipEntry[] = []
  const skipped: string[] = []

  const paths = await io.listNotePaths()
  const recycle = await io.listRecycle()
  const pluginData = await io.listPluginData()
  const total = paths.length + recycle.length + pluginData.length
  let done = 0

  for (const path of paths) {
    try {
      const file = await io.readNote(path)
      if (file) {
        const text = isEnvelope(file.content) ? await keyring.decryptNote(file.content, path) : file.content
        entries.push({ name: path, data: enc.encode(text), mtime: file.mtime })
      }
    } catch {
      skipped.push(path)
    }
    onProgress?.(++done, total)
  }

  for (const item of recycle) {
    try {
      const content = await io.readRecycle(item.id)
      if (content !== null) {
        const text = isEnvelope(content) ? await keyring.decryptNote(content, `.recycle/${item.id}`) : content
        entries.push({ name: `_recycle-bin/${item.fileName}`, data: enc.encode(text) })
      }
    } catch {
      skipped.push(`_recycle-bin/${item.fileName}`)
    }
    onProgress?.(++done, total)
  }

  // What plugins stored: JSON text, decrypted like a note (the envelope is bound to the same path).
  for (const ref of pluginData) {
    const name = `_plugin-data/${ref.plugin}/${ref.key}.json`
    try {
      const file = await io.readPluginData(ref)
      if (file) {
        const text = isEnvelope(file.content) ? await keyring.decryptNote(file.content, pluginValuePath(ref)) : file.content
        entries.push({ name, data: enc.encode(text), mtime: file.mtime })
      }
    } catch {
      skipped.push(name)
    }
    onProgress?.(++done, total)
  }

  return { entries, skipped }
}

/** Hands `bytes` to the browser as a file download. Browser-only. */
export function downloadBytes(filename: string, bytes: Bytes, mime = 'application/zip'): void {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoked on a delay: some browsers start the download asynchronously.
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
