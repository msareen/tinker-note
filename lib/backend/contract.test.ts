import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHttpBackend } from './HttpBackend'
import { MemoryBackend } from './MemoryBackend'
import { encodeEnvelope } from '@/lib/crypto/envelope'
import type { BackendResult, NotesBackend } from './types'

/**
 * One suite, two implementations: `MemoryBackend` and `HttpBackend` over the
 * real server (`createApp().fetch`, a throwaway plaintext account). A future
 * `LocalFsBackend` is held to the same suite by adding it to `targets`.
 *
 * Notes start with frontmatter because the server prepends `date`/`source`
 * to a note without any (a server policy a local backend need not copy).
 */
const note = (body: string) => `---\ntitle: t\n---\n\n${body}\n`

function must<T>(r: BackendResult<T>): T {
  if (!r.ok) throw new Error(`expected ok, got ${r.status} ${r.code}: ${r.error}`)
  return r.data
}
function code(r: BackendResult<unknown>): string {
  return r.ok ? 'ok' : r.code
}
function paths(nodes: { path: string; children?: any[] }[]): string[] {
  return nodes.flatMap((n) => [n.path, ...(n.children ? paths(n.children) : [])]).sort()
}

type Target = { name: string; make: () => Promise<NotesBackend>; teardown?: () => Promise<void> }

const savedEnv = { ...process.env }
const savedFetch = globalThis.fetch
let dir = ''
let cookie = ''
let app: { fetch: (r: Request) => Response | Promise<Response> }
let serverReady: Promise<void>

async function startServer(): Promise<void> {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tinker-backend-'))
  process.env.ORGANIZER_DIR = dir
  process.env.NEXTAUTH_URL = 'http://localhost:3097'
  process.env.NEXTAUTH_SECRET = 'test-secret-test-secret-test-secret'
  delete process.env.MCP_PORT
  const { writeUsers, ensureUserVaultDir } = await import('@/lib/fileSystem')
  const { setAuthRecord } = await import('@/lib/authStore')
  await writeUsers([{ email: 'b@example.com', folderName: 'b', registeredAt: new Date().toISOString(), approval: 'approved' }])
  await ensureUserVaultDir('b@example.com')
  await setAuthRecord('b@example.com', 'proof-proof-proof')
  const { createApp } = await import('@/server/app')
  app = createApp()

  const jar: Record<string, string> = {}
  const absorb = (res: Response) => {
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const eq = pair.indexOf('=')
      jar[pair.slice(0, eq)] = pair.slice(eq + 1)
    }
  }
  const header = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ')
  const csrf = await app.fetch(new Request('http://localhost:3097/api/auth/csrf'))
  absorb(csrf)
  const { csrfToken } = (await csrf.json()) as { csrfToken: string }
  const login = await app.fetch(
    new Request('http://localhost:3097/api/auth/callback/credentials', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: header(), 'x-forwarded-for': '10.9.9.9' },
      body: new URLSearchParams({ csrfToken, email: 'b@example.com', authProof: 'proof-proof-proof', json: 'true' }),
    }),
  )
  absorb(login)
  cookie = header()
  // HttpBackend issues relative fetches; route them into the in-process server.
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, 'http://localhost:3097')
    const headers = new Headers(init?.headers)
    headers.set('cookie', cookie)
    return Promise.resolve(app.fetch(new Request(url, { ...init, headers })))
  }) as unknown as typeof fetch
}

const targets: Target[] = [
  { name: 'MemoryBackend', make: async () => new MemoryBackend() },
  {
    name: 'HttpBackend (real server)',
    make: async () => {
      await serverReady
      // A clean vault per scenario: remove everything the previous one made.
      const b = createHttpBackend()
      const tree = must(await b.tree({ invalidate: true })).tree
      for (const n of tree) {
        if (n.type === 'file') await b.remove(n.path)
        else await fs.rm(path.join(dir, 'b', n.path), { recursive: true, force: true })
      }
      await b.recycle.empty()
      for (const e of must(await b.pluginData.list()).entries) await b.pluginData.remove(e.plugin, e.key)
      for (const id of Object.keys(must(await b.pluginStates.get()).states)) await b.pluginStates.set(id, null)
      return b
    },
  },
]

beforeAll(() => {
  serverReady = startServer()
  return serverReady
})
afterAll(async () => {
  globalThis.fetch = savedFetch
  process.env = savedEnv
  if (dir) await fs.rm(dir, { recursive: true, force: true })
})

for (const target of targets) {
  describe(`NotesBackend contract: ${target.name}`, () => {
    test('create then read round-trips content; a duplicate create is `exists`', async () => {
      const b = await target.make()
      expect(must(await b.create('a.md', note('one'))).path).toBe('a.md')
      const read = must(await b.read('a.md'))
      expect(read.content).toBe(note('one'))
      expect(read.mtime).toBeGreaterThan(0)
      const dup = await b.create('a.md', note('two'))
      expect(code(dup)).toBe('exists')
      expect(dup.ok ? 0 : dup.status).toBe(409)
      expect(must(await b.read('a.md')).content).toBe(note('one'))
    })

    test('reading a missing note is `not-found` (404)', async () => {
      const b = await target.make()
      const r = await b.read('nope.md')
      expect(code(r)).toBe('not-found')
      expect(r.ok ? 0 : r.status).toBe(404)
    })

    test('update overwrites, and a supplied mtime is stamped on the note', async () => {
      const b = await target.make()
      must(await b.create('a.md', note('one')))
      const out = must(await b.update('a.md', note('two'), { mtime: 1_700_000_000 }))
      expect(out.mtime).toBe(1_700_000_000)
      const read = must(await b.read('a.md'))
      expect(read.content).toBe(note('two'))
      expect(read.mtime).toBe(1_700_000_000)
    })

    test('creating inside a new folder creates the folders; the tree nests them', async () => {
      const b = await target.make()
      must(await b.create('x/y/z.md', note('deep')))
      must(await b.create('top.md', note('top')))
      const { tree } = must(await b.tree({ invalidate: true }))
      expect(paths(tree)).toEqual(['top.md', 'x', 'x/y', 'x/y/z.md'])
      const x = tree.find((n) => n.path === 'x')!
      expect(x.type).toBe('folder')
      expect(x.children![0].path).toBe('x/y')
      const file = tree.find((n) => n.path === 'top.md')!
      expect(file.type).toBe('file')
      expect(typeof file.mtime).toBe('number')
    })

    test('rename moves a note; renaming onto an existing note is `exists` and loses nothing', async () => {
      const b = await target.make()
      must(await b.create('a.md', note('A')))
      must(await b.create('b.md', note('B')))
      expect(code(await b.rename('a.md', 'b.md'))).toBe('exists')
      expect(must(await b.read('a.md')).content).toBe(note('A'))
      expect(must(await b.read('b.md')).content).toBe(note('B'))
      must(await b.rename('a.md', 'moved/a2.md'))
      expect(code(await b.read('a.md'))).toBe('not-found')
      expect(must(await b.read('moved/a2.md')).content).toBe(note('A'))
    })

    test('renaming a folder moves everything under it', async () => {
      const b = await target.make()
      must(await b.create('f/one.md', note('1')))
      must(await b.create('f/sub/two.md', note('2')))
      must(await b.rename('f', 'g'))
      const { tree } = must(await b.tree({ invalidate: true }))
      expect(paths(tree)).toEqual(['g', 'g/one.md', 'g/sub', 'g/sub/two.md'])
    })

    test('mkdir then rmdir works for an empty folder; a non-empty one is a `conflict` (409)', async () => {
      const b = await target.make()
      must(await b.mkdir('empty'))
      must(await b.create('full/n.md', note('n')))
      const blocked = await b.rmdir('full')
      expect(code(blocked)).toBe('conflict')
      expect(blocked.ok ? 0 : blocked.status).toBe(409)
      must(await b.rmdir('empty'))
      expect(paths(must(await b.tree({ invalidate: true })).tree)).toEqual(['full', 'full/n.md'])
    })

    test('remove sends a note to the recycle bin and restore brings it back', async () => {
      const b = await target.make()
      must(await b.create('gone.md', note('bye')))
      must(await b.remove('gone.md'))
      expect(code(await b.read('gone.md'))).toBe('not-found')
      const { entries } = must(await b.recycle.list())
      expect(entries).toHaveLength(1)
      expect(entries[0].fileName).toBe('gone.md')
      expect(must(await b.recycle.read(entries[0].id)).content).toBe(note('bye'))
      const restored = must(await b.recycle.restore(entries[0].id, 'rename'))
      expect(restored.restoredPath).toBe('gone.md')
      expect(must(await b.read('gone.md')).content).toBe(note('bye'))
      expect(must(await b.recycle.list()).entries).toHaveLength(0)
    })

    test('restoring over an existing note renames instead of overwriting', async () => {
      const b = await target.make()
      must(await b.create('same.md', note('old')))
      must(await b.remove('same.md'))
      must(await b.create('same.md', note('new')))
      const [entry] = must(await b.recycle.list()).entries
      const restored = must(await b.recycle.restore(entry.id, 'rename'))
      expect(restored.restoredPath).toBe('same (restored 1).md')
      expect(must(await b.read('same.md')).content).toBe(note('new'))
      expect(must(await b.read(restored.restoredPath!)).content).toBe(note('old'))
    })

    test('recycle: a missing id is `not-found`; remove and empty clear the bin', async () => {
      const b = await target.make()
      expect(code(await b.recycle.read('nope'))).toBe('not-found')
      expect(code(await b.recycle.restore('nope', 'rename'))).toBe('not-found')
      expect(code(await b.recycle.remove('nope'))).toBe('not-found')
      must(await b.create('a.md', note('a')))
      must(await b.create('b.md', note('b')))
      must(await b.remove('a.md'))
      must(await b.remove('b.md'))
      const ids = must(await b.recycle.list()).entries.map((e) => e.id)
      must(await b.recycle.remove(ids[0]))
      expect(must(await b.recycle.list()).entries).toHaveLength(1)
      must(await b.recycle.empty())
      expect(must(await b.recycle.list()).entries).toHaveLength(0)
    })

    test('copy duplicates with the " copy" naming rule and reports it', async () => {
      const b = await target.make()
      must(await b.create('a.md', note('A')))
      const first = must(await b.copy([{ path: 'a.md', type: 'file' }], ''))
      expect(first.copied).toEqual([{ oldPath: 'a.md', newPath: 'a copy.md' }])
      const second = must(await b.copy([{ path: 'a.md', type: 'file' }], ''))
      expect(second.copied[0].newPath).toBe('a copy 2.md')
      expect(must(await b.read('a copy.md')).content).toBe(note('A'))
    })

    test('order: a saved folder order is returned; setMany saves several; an empty batch is invalid', async () => {
      const b = await target.make()
      must(await b.create('a.md', note('a')))
      must(await b.create('b.md', note('b')))
      must(await b.mkdir('dir'))
      must(await b.order.set('', ['b.md', 'dir', 'a.md']))
      const names = (list: { name: string }[]) => list.map((n) => n.name)
      expect(names(must(await b.tree()).tree)).toEqual(['b.md', 'dir', 'a.md'])
      must(await b.order.setMany([{ folderPath: 'dir', order: [] }, { folderPath: '', order: ['a.md', 'b.md', 'dir'] }]))
      expect(names(must(await b.tree()).tree)).toEqual(['a.md', 'b.md', 'dir'])
      expect(Object.keys(must(await b.order.get()).ordering).length).toBeGreaterThan(0)
      const empty = await b.order.setMany([])
      expect(code(empty)).toBe('invalid')
    })

    test('order: pin and unpin show up in the tree', async () => {
      const b = await target.make()
      must(await b.create('a.md', note('a')))
      must(await b.order.pin('a.md', true))
      expect(must(await b.tree()).pinned).toContain('a.md')
      must(await b.order.pin('a.md', false))
      expect(must(await b.tree()).pinned ?? []).not.toContain('a.md')
    })

    test('recents: what was saved is what comes back', async () => {
      const b = await target.make()
      must(await b.recents.set(['x.md', 'y.md']))
      expect(must(await b.recents.get()).recents).toEqual(['x.md', 'y.md'])
      must(await b.recents.set([]))
      expect(must(await b.recents.get()).recents).toEqual([])
    })

    test('manifest lists every note with its mtime', async () => {
      const b = await target.make()
      must(await b.create('a.md', note('A')))
      must(await b.update('d/b.md', note('B'), { mtime: 1_700_000_123 }))
      const { notes } = must(await b.manifest())
      expect(Object.keys(notes).sort()).toEqual(['a.md', 'd/b.md'])
      expect(notes['d/b.md'].mtime).toBe(1_700_000_123)
    })

    test('media: upload, list, read, rename, remove', async () => {
      const b = await target.make()
      const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
      const form = new FormData()
      form.set('file', new File([png], 'pic.png', { type: 'image/png' }))
      const { entry } = must(await b.media.upload(form))
      expect(entry.name).toBe('pic.png')
      expect(must(await b.media.list()).entries.map((e) => e.id)).toContain(entry.id)
      const got = must(await b.media.read(entry.filename))
      expect(Array.from(got.bytes)).toEqual(Array.from(png))
      must(await b.media.rename(entry.id, 'renamed.png'))
      expect(must(await b.media.list()).entries.find((e) => e.id === entry.id)!.name).toBe('renamed.png')
      expect(b.media.url(entry.filename)).toBe(`/api/media?path=${encodeURIComponent(entry.filename)}`)
      must(await b.media.remove(entry.filename))
      expect(code(await b.media.read(entry.filename))).toBe('not-found')
      expect(code(await b.media.remove(entry.filename))).toBe('not-found')
    })
  })
}

// ── Plugin storage ─────────────────────────────────────────────────────────
for (const target of targets) {
  describe(`NotesBackend plugin data: ${target.name}`, () => {
    test('write then read round-trips, and a supplied mtime is kept', async () => {
      const b = await target.make()
      must(await b.pluginData.write('tasks', 'list', '{"a":1}', { mtime: 1_700_000_000 }))
      const read = must(await b.pluginData.read('tasks', 'list'))
      expect(read).toMatchObject({ plugin: 'tasks', key: 'list', content: '{"a":1}', mtime: 1_700_000_000 })
      must(await b.pluginData.write('tasks', 'list', '{"a":2}'))
      expect(must(await b.pluginData.read('tasks', 'list')).content).toBe('{"a":2}')
    })

    test('reading a missing value is `not-found` (404)', async () => {
      const b = await target.make()
      const r = await b.pluginData.read('tasks', 'nope')
      expect(code(r)).toBe('not-found')
      expect(r.ok ? 0 : r.status).toBe(404)
    })

    test('list is sorted and can be narrowed to one plugin', async () => {
      const b = await target.make()
      must(await b.pluginData.write('tasks', 'b', '1'))
      must(await b.pluginData.write('tasks', 'a', '2'))
      must(await b.pluginData.write('reminders', 'z', '3'))
      expect(must(await b.pluginData.list()).entries.map((e) => `${e.plugin}/${e.key}`)).toEqual(['reminders/z', 'tasks/a', 'tasks/b'])
      expect(must(await b.pluginData.list('tasks')).entries.map((e) => e.key)).toEqual(['a', 'b'])
    })

    test('remove takes one value or a whole plugin, and removing nothing succeeds', async () => {
      const b = await target.make()
      must(await b.pluginData.write('tasks', 'a', '1'))
      must(await b.pluginData.write('tasks', 'b', '2'))
      must(await b.pluginData.write('reminders', 'z', '3'))
      must(await b.pluginData.remove('tasks', 'a'))
      must(await b.pluginData.remove('tasks', 'a'))
      expect(must(await b.pluginData.list('tasks')).entries.map((e) => e.key)).toEqual(['b'])
      must(await b.pluginData.remove('tasks'))
      expect(must(await b.pluginData.list()).entries.map((e) => e.plugin)).toEqual(['reminders'])
    })

    test('names that could escape the plugin folder are `invalid`', async () => {
      const b = await target.make()
      expect(code(await b.pluginData.write('tasks', '../escape', 'x'))).toBe('invalid')
      expect(code(await b.pluginData.write('../tasks', 'k', 'x'))).toBe('invalid')
      expect(code(await b.pluginData.write('Tasks', 'k', 'x'))).toBe('invalid')
      expect(must(await b.pluginData.list()).entries).toEqual([])
    })

    test('plugin data never shows up as a note', async () => {
      const b = await target.make()
      must(await b.pluginData.write('tasks', 'list', '{}'))
      expect(paths(must(await b.tree({ invalidate: true })).tree)).toEqual([])
      expect(Object.keys(must(await b.manifest()).notes)).toEqual([])
    })
  })
}

for (const target of targets) {
  describe(`NotesBackend plugin states: ${target.name}`, () => {
    test('a choice is remembered, replaced, and forgotten with null', async () => {
      const b = await target.make()
      expect(must(await b.pluginStates.get()).states).toEqual({})
      expect(must(await b.pluginStates.set('terminal', 'disabled')).states).toEqual({ terminal: 'disabled' })
      must(await b.pluginStates.set('tasks', 'enabled'))
      must(await b.pluginStates.set('terminal', 'removed'))
      expect(must(await b.pluginStates.get()).states).toEqual({ terminal: 'removed', tasks: 'enabled' })
      expect(must(await b.pluginStates.set('terminal', null)).states).toEqual({ tasks: 'enabled' })
    })

    test('saving recents does not drop the choices (they share one state file on the server)', async () => {
      const b = await target.make()
      must(await b.pluginStates.set('terminal', 'disabled'))
      must(await b.recents.set([]))
      expect(must(await b.pluginStates.get()).states).toEqual({ terminal: 'disabled' })
    })
  })
}

describe('HttpBackend plugin states: input is checked', () => {
  const put = (body: unknown) =>
    fetch('/api/app-state/plugins', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

  test('a bad id or state is a 400 and changes nothing', async () => {
    await serverReady
    const before = must(await createHttpBackend().pluginStates.get()).states
    expect((await put({ id: '../x', state: 'enabled' })).status).toBe(400)
    expect((await put({ id: 'Terminal', state: 'enabled' })).status).toBe(400)
    expect((await put({ id: 'terminal', state: 'maybe' })).status).toBe(400)
    expect((await put({ id: 'terminal' })).status).toBe(400)
    expect(must(await createHttpBackend().pluginStates.get()).states).toEqual(before)
  })

  test('an API key (Bearer) cannot change what runs in the app', async () => {
    await serverReady
    const res = await fetch('/api/app-state/plugins', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: 'Bearer not-a-real-token' },
      body: JSON.stringify({ id: 'terminal', state: 'enabled' }),
    })
    expect(res.status).toBe(403)
  })
})

describe('HttpBackend plugin data: the server judges it like a note', () => {
  // A structurally valid envelope (the server reads only the header); `gen` is what the guard compares.
  const envelopeAt = (gen: number) =>
    encodeEnvelope({ tnk: 1, id: 'rec-1', alg: 'A256GCM', gen, rk: 'AAAA', iv: 'AAAA', plen: 4 }, 'AAAAAAAA')
  const ENVELOPE = envelopeAt(1)
  type VaultStore = typeof import('@/lib/vaultStore')
  const vaultRecord = (state: 'running' | 'done', gen = 1, direction?: 'encrypting' | 'decrypting') => ({
    version: 1 as const,
    gen,
    kdf: { alg: 'argon2id' as const, m: 1, t: 1, p: 1, salt: 's' },
    kekSource: 'separate-password' as const,
    enrollment: { state, ...(direction ? { direction } : {}) },
    wraps: { password: { alg: 'AES-KW' as const, ct: 'c', createdAt: 'now' }, devices: {} },
    identity: { x25519Pub: 'p', wrappedPriv: { iv: 'i', ct: 'c' } },
  })
  const userDir = () => path.join(dir, 'b')
  async function clean(vault: VaultStore) {
    const current = await vault.readVault(userDir())
    if (current) await fs.rm(path.join(userDir(), '.vault.json'), { force: true })
    await fs.rm(path.join(userDir(), '.vault-tombstone.json'), { force: true })
    await fs.rm(path.join(userDir(), '.plugin-data'), { recursive: true, force: true })
  }

  test('an envelope with no vault is refused (`no-vault`); plaintext is fine', async () => {
    await serverReady
    const vault = await import('@/lib/vaultStore')
    await clean(vault)
    const b = createHttpBackend()
    expect(code(await b.pluginData.write('tasks', 'k', ENVELOPE))).toBe('no-vault')
    must(await b.pluginData.write('tasks', 'k', '{"p":1}'))
  })

  test('once the vault is encrypted ("done"), plaintext is refused and an envelope is kept', async () => {
    await serverReady
    const vault = await import('@/lib/vaultStore')
    await clean(vault)
    await vault.updateVault(userDir(), vaultRecord('done'), 0, { create: true })
    const b = createHttpBackend()
    expect(code(await b.pluginData.write('tasks', 'k', '{"p":1}'))).toBe('vault-encrypted')
    must(await b.pluginData.write('tasks', 'k', ENVELOPE))
    expect(must(await b.pluginData.read('tasks', 'k')).content).toBe(ENVELOPE)
    await clean(vault)
  })

  test('an envelope from a replaced key (gen below the vault’s) is refused', async () => {
    await serverReady
    const vault = await import('@/lib/vaultStore')
    await clean(vault)
    await vault.updateVault(userDir(), vaultRecord('done', 3), 0, { create: true })
    const b = createHttpBackend()
    expect(code(await b.pluginData.write('tasks', 'k', envelopeAt(2)))).toBe('stale-vault')
    must(await b.pluginData.write('tasks', 'k', envelopeAt(3))) // the current generation is accepted
    await clean(vault)
  })

  test('the server will not mark enrollment "done" over plaintext plugin data, nor delete the vault over an envelope', async () => {
    await serverReady
    const vault = await import('@/lib/vaultStore')
    const { scanVault } = await import('@/lib/vaultScan')
    await clean(vault)
    const running = await vault.updateVault(userDir(), vaultRecord('running', 1, 'encrypting'), 0, { create: true })
    const b = createHttpBackend()
    must(await b.pluginData.write('tasks', 'k', '{"p":1}')) // plaintext is allowed while running
    expect(await scanVault(userDir())).toMatchObject({ plaintextPluginData: 1, envelopePluginData: 0 })

    const done = await fetch('/api/vault', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedRev: running.rev, vault: vaultRecord('done') }),
    })
    expect(done.status).toBe(409)
    expect(((await done.json()) as { error: string }).error).toBe('enrollment-incomplete')

    // Convert it; now "done" is accepted.
    must(await b.pluginData.write('tasks', 'k', ENVELOPE))
    const ok = await fetch('/api/vault', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedRev: running.rev, vault: vaultRecord('done') }),
    })
    expect(ok.status).toBe(200)
    await clean(vault)
  })

  test('writes are recorded in the activity log by path, never by content', async () => {
    await serverReady
    const vault = await import('@/lib/vaultStore')
    await clean(vault)
    const b = createHttpBackend()
    must(await b.pluginData.write('tasks', 'audit-me', '{"secret":"do-not-log"}'))
    const log = await fs.readFile(path.join(userDir(), '.audit.json'), 'utf-8')
    expect(log).toContain('plugin-data-write')
    expect(log).toContain('.plugin-data/tasks/audit-me.json')
    expect(log).not.toContain('do-not-log')
  })
})

describe('HttpBackend error mapping', () => {
  test('a network failure throws OfflineError, which is still a TypeError', async () => {
    const real = globalThis.fetch
    globalThis.fetch = (() => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof fetch
    try {
      const err = await createHttpBackend().read('a.md').catch((e) => e)
      expect(err).toBeInstanceOf(TypeError)
      expect(err.name).toBe('OfflineError')
      expect(err.message).toBe('Failed to fetch')
    } finally {
      globalThis.fetch = real
    }
  })

  test('status and server message map to typed codes', async () => {
    const { classifyFailure } = await import('./HttpBackend')
    expect(classifyFailure(401, 'x')).toBe('unauthorized')
    expect(classifyFailure(403, 'x')).toBe('forbidden')
    expect(classifyFailure(404, 'x')).toBe('not-found')
    expect(classifyFailure(409, 'File already exists')).toBe('exists')
    expect(classifyFailure(409, 'vault-encrypted')).toBe('vault-encrypted')
    expect(classifyFailure(409, 'stale-vault')).toBe('stale-vault')
    expect(classifyFailure(409, 'no-vault')).toBe('no-vault')
    expect(classifyFailure(409, 'Folder is not empty')).toBe('conflict')
    expect(classifyFailure(400, 'path required')).toBe('invalid')
    expect(classifyFailure(500, 'boom')).toBe('server')
  })
})
