import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'

/**
 * Phase 6: the sync engine runs against `MemoryBackend` (with `sync` switched on)
 * and a fake IndexedDB — no server, no session, no keyring.
 */
GlobalRegistrator.register()
// @ts-expect-error fake-indexeddb ships types its package exports do not resolve
await import('fake-indexeddb/auto')
const { runSyncPass } = await import('./syncEngine')
const { enqueue, count } = await import('./mutationQueue')
const { getAllNotes, getNote, putNote, clearAllNotes, getSyncMeta } = await import('@/lib/noteCache')
const { setBackend, setUnauthorizedHandler } = await import('@/lib/activeBackend')
const { MemoryBackend } = await import('@/lib/backend/MemoryBackend')
const { createHttpBackend } = await import('@/lib/backend/HttpBackend')
const { OfflineError } = await import('@/lib/backend/types')
const { _resetSyncPauseForTests, pauseSync } = await import('@/lib/syncPause')

afterAll(async () => {
  setBackend(createHttpBackend())
  setUnauthorizedHandler(null)
  await GlobalRegistrator.unregister()
})

let server: InstanceType<typeof MemoryBackend>
let t = 1_000

beforeEach(async () => {
  _resetSyncPauseForTests()
  setUnauthorizedHandler(null)
  await clearAllNotes()
  // Drain anything a previous test left queued.
  const { peekAll, remove } = await import('./mutationQueue')
  for (const m of await peekAll()) await remove(m.id)
  t = 1_000
  server = new MemoryBackend({ now: () => ++t, capabilities: { sync: true } })
  setBackend(server)
})

const note = (n: string) => `---\ndate: 2026-01-01\n---\n${n}\n`
const cached = (path: string, content: string, mtime: number, dirty = false) =>
  ({ path, content, mtime, syncedAt: 1, dirty })

describe('sync engine on MemoryBackend', () => {
  test('pulls a note the cache has never seen', async () => {
    await server.create('a.md', note('a'))
    expect(await runSyncPass()).toBe(true)
    expect((await getNote('a.md'))?.content).toBe(note('a'))
  })

  test('pulls a newer server copy over a clean cached note', async () => {
    await server.create('a.md', note('old'))
    await runSyncPass()
    await server.update('a.md', note('new'), { mtime: 5_000 })
    expect(await runSyncPass()).toBe(true)
    expect((await getNote('a.md'))?.content).toBe(note('new'))
  })

  test('dirty beats mtime: a locally edited note is pushed, never overwritten by a newer server copy', async () => {
    await server.create('a.md', note('server'))
    await server.update('a.md', note('server'), { mtime: 9_000 })
    await putNote(cached('a.md', note('local edit'), 2_000, true))
    await runSyncPass()
    const onServer = await server.read('a.md')
    expect(onServer.ok && onServer.data.content).toBe(note('local edit'))
    expect((await getNote('a.md'))?.dirty).toBe(false)
  })

  test('a clean cached note the server no longer has is dropped; a dirty one is re-pushed', async () => {
    await putNote(cached('gone.md', note('x'), 1_000))
    await putNote(cached('mine.md', note('y'), 1_000, true))
    await runSyncPass()
    expect(await getNote('gone.md')).toBeUndefined()
    const mine = await server.read('mine.md')
    expect(mine.ok && mine.data.content).toBe(note('y'))
  })

  test('replays queued structural mutations in order and empties the queue', async () => {
    await enqueue({ kind: 'createFolder', path: 'dir', ts: 1 })
    await enqueue({ kind: 'createFile', path: 'dir/n.md', content: note('n'), ts: 2 })
    await enqueue({ kind: 'rename', oldPath: 'dir/n.md', newPath: 'dir/m.md', ts: 3 })
    await runSyncPass()
    expect(await count()).toBe(0)
    expect((await server.read('dir/m.md')).ok).toBe(true)
    expect((await server.read('dir/n.md')).ok).toBe(false)
  })

  test('a replayed mutation the server reports as already done is dropped, not retried forever', async () => {
    await server.create('a.md', note('a'))
    await enqueue({ kind: 'createFile', path: 'a.md', content: note('dup'), ts: 1 }) // 409 exists
    await enqueue({ kind: 'deleteFile', path: 'missing.md', ts: 2 }) // 404
    await runSyncPass()
    expect(await count()).toBe(0)
    const a = await server.read('a.md')
    expect(a.ok && a.data.content).toBe(note('a'))
  })

  test('a network failure aborts the pass, records the server as offline and keeps the queue', async () => {
    await enqueue({ kind: 'createFolder', path: 'dir', ts: 1 })
    server.manifest = async () => { throw new OfflineError('down') }
    expect(await runSyncPass()).toBe(false)
    expect(await count()).toBe(1)
    const meta = await getSyncMeta()
    expect(meta?.piOnline).toBe(false)
    expect(meta?.pendingMutations).toBe(1)
  })

  test('a 401 is reported to the unauthorized handler with the login URL', async () => {
    const got: string[] = []
    setUnauthorizedHandler(({ callbackUrl }) => { got.push(callbackUrl) })
    server.manifest = async () => ({ ok: false, status: 401, code: 'unauthorized', error: 'Unauthorized', body: null })
    expect(await runSyncPass()).toBe(false)
    expect(got).toEqual(['/login'])
  })

  test('does nothing while paused, or when the backend has no sync capability', async () => {
    await server.create('a.md', note('a'))
    const resume = pauseSync()
    expect(await runSyncPass()).toBe(false)
    expect(await getAllNotes()).toHaveLength(0)
    resume()
    server.capabilities = { ...server.capabilities, sync: false }
    expect(await runSyncPass()).toBe(false)
    expect(await getAllNotes()).toHaveLength(0)
  })

  test('a clean run records the server as online with nothing pending', async () => {
    await server.create('a.md', note('a'))
    await runSyncPass()
    const meta = await getSyncMeta()
    expect(meta?.piOnline).toBe(true)
    expect(meta?.pendingMutations).toBe(0)
  })
})
