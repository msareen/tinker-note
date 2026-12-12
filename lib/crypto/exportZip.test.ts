import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as keyring from './keyring'
import { _resetForTests as resetRecordIds } from './recordIds'
import { buildZip, collectDecryptedNotes, crc32 } from './exportZip'
import type { ConversionIO } from './vaultConversion'

beforeEach(() => {
  keyring.lock()
  resetRecordIds()
})
afterEach(() => {
  keyring.lock()
  resetRecordIds()
})

const dec = new TextDecoder()
const enc = new TextEncoder()

/** A deliberately independent zip reader, so the writer isn't tested against itself. */
function readZip(zip: Uint8Array): { name: string; data: Uint8Array; crc: number }[] {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  let eocd = zip.length - 22
  while (eocd >= 0 && v.getUint32(eocd, true) !== 0x06054b50) eocd--
  if (eocd < 0) throw new Error('no end-of-central-directory record')
  const count = v.getUint16(eocd + 10, true)
  let p = v.getUint32(eocd + 16, true)
  const out = []
  for (let i = 0; i < count; i++) {
    expect(v.getUint32(p, true)).toBe(0x02014b50)
    const crc = v.getUint32(p + 16, true)
    const size = v.getUint32(p + 24, true)
    const nameLen = v.getUint16(p + 28, true)
    const localOffset = v.getUint32(p + 42, true)
    const name = dec.decode(zip.subarray(p + 46, p + 46 + nameLen))
    expect(v.getUint32(localOffset, true)).toBe(0x04034b50)
    const dataStart = localOffset + 30 + v.getUint16(localOffset + 26, true) + v.getUint16(localOffset + 28, true)
    out.push({ name, data: zip.subarray(dataStart, dataStart + size), crc })
    p += 46 + nameLen
  }
  return out
}

describe('crc32', () => {
  test('matches the standard check value for "123456789"', () => {
    expect(crc32(enc.encode('123456789'))).toBe(0xcbf43926)
  })
  test('empty input is 0', () => {
    expect(crc32(new Uint8Array(0))).toBe(0)
  })
})

describe('buildZip', () => {
  test('round-trips names and contents, with correct checksums', () => {
    const zip = buildZip([
      { name: 'a.md', data: enc.encode('hello'), mtime: 1_700_000_000 },
      { name: 'dir/sub/b.md', data: enc.encode('wörld — ünïcode ✓') },
      { name: 'empty.md', data: new Uint8Array(0) },
    ])
    const files = readZip(zip)
    expect(files.map((f) => f.name)).toEqual(['a.md', 'dir/sub/b.md', 'empty.md'])
    expect(dec.decode(files[0].data)).toBe('hello')
    expect(dec.decode(files[1].data)).toBe('wörld — ünïcode ✓')
    expect(files[2].data.length).toBe(0)
    for (const f of files) expect(f.crc).toBe(crc32(f.data))
  })

  test('an empty archive is valid', () => {
    expect(readZip(buildZip([]))).toEqual([])
  })

  test('normalizes separators and rejects path traversal', () => {
    expect(readZip(buildZip([{ name: 'a\\b/c.md', data: enc.encode('x') }]))[0].name).toBe('a/b/c.md')
    expect(() => buildZip([{ name: '../escape.md', data: enc.encode('x') }])).toThrow()
    expect(() => buildZip([{ name: 'ok/../../escape.md', data: enc.encode('x') }])).toThrow()
  })

  test('clamps a pre-1980 mtime instead of corrupting the date field', () => {
    const files = readZip(buildZip([{ name: 'old.md', data: enc.encode('x'), mtime: 0 }]))
    expect(files).toHaveLength(1)
  })
})

describe('collectDecryptedNotes', () => {
  function io(notes: Record<string, string>, recycle: Record<string, string> = {}, plugin: Record<string, string> = {}): ConversionIO {
    const ref = (id: string) => ({ plugin: id.split('/')[0], key: id.split('/')[1] })
    return {
      listNotePaths: async () => Object.keys(notes),
      readNote: async (p) => (p in notes ? { content: notes[p], mtime: 1_700_000_000 } : null),
      writeNote: async () => {},
      listRecycle: async () => Object.keys(recycle).map((id) => ({ id, fileName: `${id}.md` })),
      readRecycle: async (id) => recycle[id] ?? null,
      writeRecycle: async () => {},
      listPluginData: async () => Object.keys(plugin).map(ref),
      readPluginData: async (r) => ((`${r.plugin}/${r.key}`) in plugin ? { content: plugin[`${r.plugin}/${r.key}`], mtime: 1_700_000_000 } : null),
      writePluginData: async () => {},
      listAttachments: async () => [],
      readAttachment: async () => null,
      writeAttachment: async () => {},
    }
  }

  test('decrypts envelopes and passes plaintext through, in one archive', async () => {
    await keyring.createVault('a long enough vault password')
    const secret = await keyring.encryptNote('the secret body', 'enc.md')
    const { entries, skipped } = await collectDecryptedNotes(io({ 'enc.md': secret, 'plain.md': 'plain body' }))
    expect(skipped).toEqual([])
    const byName = Object.fromEntries(entries.map((e) => [e.name, dec.decode(e.data)]))
    expect(byName).toEqual({ 'enc.md': 'the secret body', 'plain.md': 'plain body' })
  })

  test('puts deleted notes under _recycle-bin/', async () => {
    await keyring.createVault('a long enough vault password')
    const env = await keyring.encryptNote('deleted secret', '.recycle/r1')
    const { entries } = await collectDecryptedNotes(io({}, { r1: env, r2: 'plain deleted' }))
    expect(entries.map((e) => e.name).sort()).toEqual(['_recycle-bin/r1.md', '_recycle-bin/r2.md'])
    expect(dec.decode(entries.find((e) => e.name === '_recycle-bin/r1.md')!.data)).toBe('deleted secret')
  })

  test('includes plugin data, decrypted, under _plugin-data/', async () => {
    await keyring.createVault('a long enough vault password')
    const env = await keyring.encryptNote('{"tasks":["secret"]}', '.plugin-data/tasks/list.json')
    const { entries, skipped } = await collectDecryptedNotes(io({}, {}, { 'tasks/list': env, 'tasks/plain': '{"x":1}' }))
    expect(skipped).toEqual([])
    const byName = Object.fromEntries(entries.map((e) => [e.name, dec.decode(e.data)]))
    expect(byName).toEqual({ '_plugin-data/tasks/list.json': '{"tasks":["secret"]}', '_plugin-data/tasks/plain.json': '{"x":1}' })
  })

  test('reports plugin data it could not decrypt', async () => {
    await keyring.createVault('a long enough vault password')
    const mine = await keyring.encryptNote('{}', '.plugin-data/tasks/list.json')
    keyring.lock()
    await keyring.createVault('some entirely different one')
    const { entries, skipped } = await collectDecryptedNotes(io({}, {}, { 'tasks/list': mine }))
    expect(skipped).toEqual(['_plugin-data/tasks/list.json'])
    expect(entries).toEqual([])
  })

  test('reports a note it could not decrypt instead of silently dropping it', async () => {
    await keyring.createVault('a long enough vault password')
    const mine = await keyring.encryptNote('mine', 'a.md')
    keyring.lock()
    await keyring.createVault('some entirely different one')
    const { entries, skipped } = await collectDecryptedNotes(io({ 'a.md': mine, 'b.md': 'fine' }))
    expect(skipped).toEqual(['a.md'])
    expect(entries.map((e) => e.name)).toEqual(['b.md'])
  })

  test('reports progress', async () => {
    const seen: string[] = []
    await collectDecryptedNotes(io({ 'a.md': 'a', 'b.md': 'b' }, { r: 'c' }), (d, t) => seen.push(`${d}/${t}`))
    expect(seen).toEqual(['1/3', '2/3', '3/3'])
  })
})
