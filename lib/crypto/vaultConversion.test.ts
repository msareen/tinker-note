import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as keyring from './keyring'
import { isEnvelope } from './envelope'
import { _resetForTests as resetRecordIds } from './recordIds'
import { runConversion, type ConversionIO } from './vaultConversion'
import type { Bytes } from './primitives'
import type { MediaEntry } from '@/types/api'

beforeEach(() => {
  keyring.lock()
  resetRecordIds()
})
afterEach(() => {
  keyring.lock()
  resetRecordIds()
})

/** An in-memory vault standing in for the server, shaped like the real routes. */
function fakeServer(seed: {
  notes?: Record<string, string>
  recycle?: Record<string, string>
  media?: { entry: MediaEntry; bytes: Bytes }[]
  plugin?: Record<string, string>
}) {
  const notes = new Map(Object.entries(seed.notes ?? {}).map(([p, c]) => [p, { content: c, mtime: 1_700_000_000 }]))
  const recycle = new Map(Object.entries(seed.recycle ?? {}))
  const media = new Map((seed.media ?? []).map((m) => [m.entry.id, { entry: { ...m.entry }, bytes: m.bytes }]))
  const plugin = new Map(Object.entries(seed.plugin ?? {}).map(([id, c]) => [id, { content: c, mtime: 1_690_000_000 }]))
  const writes: string[] = []
  const failWrites = new Set<string>()
  const vanish = new Set<string>()

  const io: ConversionIO = {
    listNotePaths: async () => [...notes.keys()],
    readNote: async (path) => (vanish.has(path) ? null : (notes.get(path) ?? null)),
    writeNote: async (path, content, mtime) => {
      if (failWrites.has(path)) throw new Error('disk full')
      writes.push(path)
      notes.set(path, { content, mtime })
    },
    listRecycle: async () => [...recycle.keys()].map((id) => ({ id, fileName: `${id}.md` })),
    readRecycle: async (id) => recycle.get(id) ?? null,
    writeRecycle: async (id, content) => void recycle.set(id, content),
    listPluginData: async () => [...plugin.keys()].map((id) => ({ plugin: id.split('/')[0], key: id.split('/')[1] })),
    readPluginData: async (r) => plugin.get(`${r.plugin}/${r.key}`) ?? null,
    writePluginData: async (r, content, mtime) => {
      if (failWrites.has(`${r.plugin}/${r.key}`)) throw new Error('disk full')
      plugin.set(`${r.plugin}/${r.key}`, { content, mtime })
    },
    listAttachments: async () => [...media.values()].map((m) => ({ ...m.entry })),
    readAttachment: async (entry) => media.get(entry.id)?.bytes ?? null,
    writeAttachment: async (entry, bytes, encryption) => {
      const cur = media.get(entry.id)!
      cur.bytes = bytes
      cur.entry.size = bytes.length
      if (encryption) cur.entry.encryption = encryption
      else delete cur.entry.encryption
    },
  }
  return { io, notes, recycle, media, plugin, writes, failWrites, vanish }
}

const bytesOf = (...n: number[]) => new Uint8Array(n) as Bytes
const entry = (id: string): MediaEntry => ({
  id,
  name: `${id}.png`,
  filename: `${id}.png`,
  type: 'image/png',
  size: 4,
  uploadedAt: '2026-01-01T00:00:00Z',
})

const NOTES = {
  'a.md': '---\ndate: x\n---\n\nSecret alpha phrase',
  'dir/b.md': '---\ndate: y\n---\n\nSecret beta phrase',
  'bom.md': '﻿---\ndate: z\n---\n\nStarts with a byte-order mark',
}

async function unlockedVault() {
  await keyring.createVault('a long enough vault password')
}

describe('runConversion — encrypt', () => {
  test('encrypts notes, deleted notes and attachments, and every one decrypts back', async () => {
    await unlockedVault()
    const png = bytesOf(137, 80, 78, 71, 1, 2, 3, 4)
    const s = fakeServer({ notes: NOTES, recycle: { r1: 'deleted secret' }, media: [{ entry: entry('m1'), bytes: png }] })

    const result = await runConversion('encrypt', s.io)

    expect(result.failed).toEqual([])
    expect(result.converted).toEqual({ note: 3, recycle: 1, attachment: 1, 'plugin-data': 0 })

    for (const [path, original] of Object.entries(NOTES)) {
      const stored = s.notes.get(path)!.content
      expect(isEnvelope(stored)).toBe(true)
      expect(stored).not.toContain('Secret')
      expect(await keyring.decryptNote(stored, path)).toBe(original)
    }
    expect(isEnvelope(s.recycle.get('r1')!)).toBe(true)
    expect(s.recycle.get('r1')).not.toContain('deleted secret')

    const m = s.media.get('m1')!
    expect(m.entry.encryption).toBeDefined()
    expect(m.bytes).not.toEqual(png)
    expect(await keyring.decryptAttachmentDownload(m.bytes, m.entry.encryption!, 'm1')).toEqual(png)
  })

  test('preserves each note\'s modification time', async () => {
    await unlockedVault()
    const s = fakeServer({ notes: { 'a.md': NOTES['a.md'] } })
    s.notes.get('a.md')!.mtime = 1_650_000_000
    await runConversion('encrypt', s.io)
    expect(s.notes.get('a.md')!.mtime).toBe(1_650_000_000)
  })

  test('is resumable: a second run skips what is already done and converts nothing', async () => {
    await unlockedVault()
    const s = fakeServer({ notes: NOTES, recycle: { r1: 'x' }, media: [{ entry: entry('m1'), bytes: bytesOf(1, 2, 3) }] })
    await runConversion('encrypt', s.io)
    const before = new Map([...s.notes].map(([p, n]) => [p, n.content]))

    const second = await runConversion('encrypt', s.io)

    expect(second.converted).toEqual({ note: 0, recycle: 0, attachment: 0, 'plugin-data': 0 })
    expect(second.skipped).toEqual({ note: 3, recycle: 1, attachment: 1, 'plugin-data': 0 })
    for (const [p, c] of before) expect(s.notes.get(p)!.content).toBe(c) // untouched, not re-encrypted
  })

  test('picks up where a half-finished run left off', async () => {
    await unlockedVault()
    const s = fakeServer({ notes: NOTES })
    s.notes.set('a.md', { content: await keyring.encryptNote(NOTES['a.md'], 'a.md'), mtime: 1 })
    const encryptedAlready = s.notes.get('a.md')!.content

    const result = await runConversion('encrypt', s.io)

    expect(result.converted.note).toBe(2)
    expect(result.skipped.note).toBe(1)
    expect(s.notes.get('a.md')!.content).toBe(encryptedAlready)
  })

  test('one failing note does not stop the rest, and a retry finishes it', async () => {
    await unlockedVault()
    const s = fakeServer({ notes: NOTES })
    s.failWrites.add('dir/b.md')

    const first = await runConversion('encrypt', s.io)
    expect(first.failed).toHaveLength(1)
    expect(first.failed[0]).toMatchObject({ kind: 'note', label: 'dir/b.md' })
    expect(first.failed[0].reason).toContain('disk full')
    expect(first.converted.note).toBe(2)
    expect(isEnvelope(s.notes.get('dir/b.md')!.content)).toBe(false) // original left intact

    s.failWrites.clear()
    const second = await runConversion('encrypt', s.io)
    expect(second.failed).toEqual([])
    expect(second.converted.note).toBe(1)
  })

  test('a note deleted mid-run is skipped, not an error', async () => {
    await unlockedVault()
    const s = fakeServer({ notes: NOTES })
    s.vanish.add('a.md')
    const result = await runConversion('encrypt', s.io)
    expect(result.failed).toEqual([])
    expect(result.skipped.note).toBe(1)
    expect(result.converted.note).toBe(2)
  })

  test('with the vault locked every item fails, and nothing is written', async () => {
    await unlockedVault()
    keyring.lock()
    const s = fakeServer({ notes: NOTES })
    const result = await runConversion('encrypt', s.io)
    expect(result.converted.note).toBe(0)
    expect(result.failed).toHaveLength(3)
    expect(s.writes).toEqual([])
    for (const [p, original] of Object.entries(NOTES)) expect(s.notes.get(p)!.content).toBe(original)
  })

  test('a pre-aborted signal converts nothing and reports aborted', async () => {
    await unlockedVault()
    const s = fakeServer({ notes: NOTES })
    const controller = new AbortController()
    controller.abort()
    const result = await runConversion('encrypt', s.io, { signal: controller.signal })
    expect(result.aborted).toBe(true)
    expect(s.writes).toEqual([])
  })

  test('includeRecycle: false leaves the bin alone', async () => {
    await unlockedVault()
    const s = fakeServer({ notes: { 'a.md': NOTES['a.md'] }, recycle: { r1: 'plain' } })
    await runConversion('encrypt', s.io, { includeRecycle: false })
    expect(s.recycle.get('r1')).toBe('plain')
  })

  test('reports progress through each phase', async () => {
    await unlockedVault()
    const s = fakeServer({ notes: NOTES, recycle: { r1: 'x' }, media: [{ entry: entry('m1'), bytes: bytesOf(9) }] })
    const seen: string[] = []
    await runConversion('encrypt', s.io, { onProgress: (p) => seen.push(`${p.phase}:${p.done}/${p.total}`) })
    expect(seen).toContain('note:3/3')
    expect(seen).toContain('recycle:1/1')
    expect(seen).toContain('attachment:1/1')
  })
})

describe('runConversion — decrypt', () => {
  test('round-trips: encrypt then decrypt gives back the original bytes of everything', async () => {
    await unlockedVault()
    const png = bytesOf(137, 80, 78, 71, 9, 8, 7, 6)
    const s = fakeServer({ notes: NOTES, recycle: { r1: 'deleted secret' }, media: [{ entry: entry('m1'), bytes: png }] })

    await runConversion('encrypt', s.io)
    const result = await runConversion('decrypt', s.io)

    expect(result.failed).toEqual([])
    expect(result.converted).toEqual({ note: 3, recycle: 1, attachment: 1, 'plugin-data': 0 })
    for (const [path, original] of Object.entries(NOTES)) expect(s.notes.get(path)!.content).toBe(original)
    expect(s.recycle.get('r1')).toBe('deleted secret')
    const m = s.media.get('m1')!
    expect(m.bytes).toEqual(png)
    expect(m.entry.encryption).toBeUndefined()
  })

  test('is resumable and a no-op on an already-plaintext vault', async () => {
    await unlockedVault()
    const s = fakeServer({ notes: NOTES, media: [{ entry: entry('m1'), bytes: bytesOf(1, 2) }] })
    const result = await runConversion('decrypt', s.io)
    expect(result.converted).toEqual({ note: 0, recycle: 0, attachment: 0, 'plugin-data': 0 })
    expect(result.skipped.note).toBe(3)
    expect(s.writes).toEqual([])
  })

  test('refuses to touch a note encrypted under a different vault, leaving it as it was', async () => {
    await unlockedVault()
    const foreign = await (async () => {
      await keyring.createVault('some other vault password!!')
      const env = await keyring.encryptNote('not yours', 'x.md')
      keyring.lock()
      return env
    })()
    await unlockedVault()
    const s = fakeServer({ notes: { 'x.md': foreign } })

    const result = await runConversion('decrypt', s.io)

    expect(result.failed).toHaveLength(1)
    expect(s.notes.get('x.md')!.content).toBe(foreign)
  })
})

describe('runConversion — plugin data', () => {
  const PLUGIN = { 'tasks/list': '{"items":["buy milk"]}', 'reminders/due': '[]' }

  test('encrypts what plugins stored, bound to the path the client will read it from', async () => {
    await unlockedVault()
    const s = fakeServer({ plugin: PLUGIN })

    const result = await runConversion('encrypt', s.io)

    expect(result.failed).toEqual([])
    expect(result.converted['plugin-data']).toBe(2)
    const stored = s.plugin.get('tasks/list')!
    expect(isEnvelope(stored.content)).toBe(true)
    expect(stored.content).not.toContain('milk')
    expect(stored.mtime).toBe(1_690_000_000) // times are kept
    expect(await keyring.decryptNote(stored.content, '.plugin-data/tasks/list.json')).toBe(PLUGIN['tasks/list'])
  })

  test('decrypts it again, and a second run is a no-op either way', async () => {
    await unlockedVault()
    const s = fakeServer({ plugin: PLUGIN })
    await runConversion('encrypt', s.io)
    const again = await runConversion('encrypt', s.io)
    expect(again.converted['plugin-data']).toBe(0)
    expect(again.skipped['plugin-data']).toBe(2)

    const back = await runConversion('decrypt', s.io)
    expect(back.converted['plugin-data']).toBe(2)
    expect(s.plugin.get('tasks/list')!.content).toBe(PLUGIN['tasks/list'])
    expect(s.plugin.get('reminders/due')!.content).toBe(PLUGIN['reminders/due'])
    expect((await runConversion('decrypt', s.io)).converted['plugin-data']).toBe(0)
  })

  test('one value that fails to write is reported and leaves the others converted', async () => {
    await unlockedVault()
    const s = fakeServer({ plugin: PLUGIN })
    s.failWrites.add('tasks/list')
    const result = await runConversion('encrypt', s.io)
    expect(result.failed.map((f) => `${f.kind}:${f.label}`)).toEqual(['plugin-data:.plugin-data/tasks/list.json'])
    expect(s.plugin.get('tasks/list')!.content).toBe(PLUGIN['tasks/list']) // untouched
    expect(isEnvelope(s.plugin.get('reminders/due')!.content)).toBe(true)
  })

  test('can be left out', async () => {
    await unlockedVault()
    const s = fakeServer({ plugin: PLUGIN })
    await runConversion('encrypt', s.io, { includePluginData: false })
    expect(s.plugin.get('tasks/list')!.content).toBe(PLUGIN['tasks/list'])
  })
})
