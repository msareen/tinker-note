import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createSecurityHarness, CANARY_TEXT, type SecurityHarness } from './testing/securityHarness'

/**
 * S-01 (feature/security-hardening, Phase 1): nothing a user can write into
 * their vault, or into the metadata files inside it, may make the server touch
 * a file outside that vault, and the notes API must not write the server's own
 * hidden files.
 *
 * Every "traversing name" below is one the server joined into a path without a
 * check before the fix. The canary lives at the organizer root, outside both
 * vaults.
 */
let h: SecurityHarness

beforeAll(async () => {
  h = await createSecurityHarness()
})
afterAll(async () => {
  await h.cleanup()
})

const TRAVERSING_NAMES = [
  '../../.canary', // up out of .recycle/ and the vault
  '../.canary',
  path.join(process.platform === 'win32' ? 'C:\\' : '/', 'etc', 'passwd'),
  'a/b',
  '..\\..\\.canary',
]

async function seedRecycleIndex(dir: string, name: string, id = 'evil-1') {
  await fs.mkdir(path.join(dir, '.recycle'), { recursive: true })
  await fs.writeFile(
    path.join(dir, '.recycle', '.recycle.json'),
    JSON.stringify({
      version: 1,
      entries: [
        {
          id,
          fileName: 'x.md',
          fileRecycleName: name,
          fileLocation: '',
          deletedAt: new Date().toISOString(),
          size: 1,
        },
      ],
    }),
  )
}

async function seedMediaIndex(dir: string, filename: string, id = 'media-evil') {
  await fs.mkdir(path.join(dir, '.media'), { recursive: true })
  await fs.writeFile(
    path.join(dir, '.media.json'),
    JSON.stringify({
      version: 1,
      entries: [
        { id, name: 'x', filename, type: 'image/png', size: 1, uploadedAt: new Date().toISOString() },
      ],
    }),
  )
}

describe('S-01: recycle bin names read back from .recycle.json', () => {
  for (const name of TRAVERSING_NAMES) {
    test(`S-01: recycle read/replace/purge/restore ignore fileRecycleName ${JSON.stringify(name)}`, async () => {
      await seedRecycleIndex(h.mallory.dir, name)

      const read = await h.json('/api/recycle?id=evil-1', h.mallory, 'GET')
      expect(JSON.stringify(read.body)).not.toContain(CANARY_TEXT)

      await h.json('/api/recycle', h.mallory, 'PUT', { id: 'evil-1', content: 'pwned' })
      expect(await h.canaryIntact()).toBe(true)

      await h.json('/api/recycle/restore', h.mallory, 'POST', { id: 'evil-1' })
      expect(await h.canaryIntact()).toBe(true)

      await h.json('/api/recycle?id=evil-1', h.mallory, 'DELETE')
      expect(await h.canaryIntact()).toBe(true)
    })
  }

  test('S-01: purge-all does not follow a traversing entry either', async () => {
    await seedRecycleIndex(h.mallory.dir, '../../.canary')
    await h.json('/api/recycle?all=1', h.mallory, 'DELETE')
    expect(await h.canaryIntact()).toBe(true)
  })

  test('S-01: a traversing fileLocation cannot restore a note outside the vault', async () => {
    await fs.mkdir(path.join(h.mallory.dir, '.recycle'), { recursive: true })
    await fs.writeFile(path.join(h.mallory.dir, '.recycle', 'x__1.md'), 'note body')
    await fs.writeFile(
      path.join(h.mallory.dir, '.recycle', '.recycle.json'),
      JSON.stringify({
        version: 1,
        entries: [
          { id: 'loc-1', fileName: 'planted.md', fileRecycleName: 'x__1.md', fileLocation: '../alice', deletedAt: new Date().toISOString(), size: 9 },
        ],
      }),
    )
    await h.json('/api/recycle/restore', h.mallory, 'POST', { id: 'loc-1' })
    const planted = await fs.stat(path.join(h.alice.dir, 'planted.md')).then(() => true, () => false)
    expect(planted).toBe(false)
  })

  test('S-01: a normal delete, list, read, restore and purge still work (regression)', async () => {
    await fs.rm(path.join(h.alice.dir, '.recycle'), { recursive: true, force: true })
    expect((await h.json('/api/files', h.alice, 'POST', { path: 'keep.md', content: 'hello' })).status).toBe(200)
    expect((await h.json('/api/files?path=keep.md', h.alice, 'DELETE')).status).toBe(200)

    const list = await h.json('/api/recycle', h.alice, 'GET')
    expect(list.body.entries).toHaveLength(1)
    const id = list.body.entries[0].id

    const read = await h.json(`/api/recycle?id=${id}`, h.alice, 'GET')
    expect(read.body.content).toContain('hello')

    const restored = await h.json('/api/recycle/restore', h.alice, 'POST', { id })
    expect(restored.status).toBe(200)
    expect(restored.body.restoredPath).toBe('keep.md')
    expect(await fs.readFile(path.join(h.alice.dir, 'keep.md'), 'utf-8')).toContain('hello')

    await h.json('/api/files?path=keep.md', h.alice, 'DELETE')
    const again = await h.json('/api/recycle', h.alice, 'GET')
    expect((await h.json(`/api/recycle?id=${again.body.entries[0].id}`, h.alice, 'DELETE')).status).toBe(200)
    expect((await h.json('/api/recycle', h.alice, 'GET')).body.entries).toHaveLength(0)
  })
})

describe('S-01: media names read back from .media.json', () => {
  for (const name of TRAVERSING_NAMES) {
    test(`S-01: PUT /api/media (replace) ignores filename ${JSON.stringify(name)}`, async () => {
      await seedMediaIndex(h.mallory.dir, name)
      const form = new FormData()
      form.set('id', 'media-evil')
      form.set('file', new File([new Uint8Array([1, 2, 3])], 'x.png', { type: 'image/png' }))
      await h.call('/api/media', { method: 'PUT', cookie: h.mallory.cookie, body: form })
      expect(await h.canaryIntact()).toBe(true)
    })
  }

  test('S-01: deleteMediaEntry does not unlink a traversing filename', async () => {
    await seedMediaIndex(h.mallory.dir, '../../.canary')
    const { deleteMediaEntry } = await import('./media')
    await deleteMediaEntry(h.mallory.dir, 'media-evil').catch(() => {})
    expect(await h.canaryIntact()).toBe(true)
  })

  test('S-01: replaceMediaContent does not write a traversing filename', async () => {
    await seedMediaIndex(h.mallory.dir, '../../.canary')
    const { replaceMediaContent } = await import('./media')
    await replaceMediaContent(h.mallory.dir, 'media-evil', Buffer.from('pwned'), undefined).catch(() => {})
    expect(await h.canaryIntact()).toBe(true)
  })

  test('S-01: a normal upload, fetch and delete still work (regression)', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    await fs.rm(path.join(h.alice.dir, '.media.json'), { force: true })
    const form = new FormData()
    form.set('file', new File([png], 'pic.png', { type: 'image/png' }))
    const up = await h.call('/api/media/upload', { method: 'POST', cookie: h.alice.cookie, body: form })
    expect(up.status).toBe(200)
    const { entry } = (await up.json()) as { entry: { filename: string } }

    const got = await h.call(`/api/media?path=${encodeURIComponent(entry.filename)}`, { cookie: h.alice.cookie })
    expect(got.status).toBe(200)
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(png)

    const del = await h.json(`/api/media?path=${encodeURIComponent(entry.filename)}`, h.alice, 'DELETE')
    expect(del.status).toBe(200)
  })
})

describe('S-01: the notes API refuses hidden and traversing targets', () => {
  const HIDDEN = [
    '.recycle/.recycle.json',
    '.media.json',
    '.vault.json',
    '.app-state.json',
    'a/.hidden/x.md',
    '.hidden.md',
    '%2e%2e/x.md',
    '../alice/x.md',
    'a//b.md',
    'a\\b.md',
    '/abs.md',
    'a/./b.md',
    'x\0.md',
  ]

  for (const p of HIDDEN) {
    test(`S-01: POST and PUT /api/files refuse ${JSON.stringify(p)}`, async () => {
      const post = await h.json('/api/files', h.mallory, 'POST', { path: p, content: 'x' })
      expect(post.status).toBe(400)
      expect(post.body.error).toBe('invalid-path')
      const put = await h.json('/api/files', h.mallory, 'PUT', { path: p, content: 'x' })
      expect(put.status).toBe(400)
      expect(await h.canaryIntact()).toBe(true)
    })
  }

  test('S-01: the server metadata files were not created by the refused writes', async () => {
    for (const f of ['.recycle/.recycle.json', '.media.json', '.vault.json', '.app-state.json']) {
      // mallory may have a legitimate one from the tests above; none may hold "x".
      const text = await fs.readFile(path.join(h.mallory.dir, f), 'utf-8').catch(() => '')
      expect(text).not.toBe('x')
    }
  })

  test('S-01: GET and DELETE /api/files refuse a hidden path', async () => {
    expect((await h.json('/api/files?path=.vault.json', h.mallory, 'GET')).status).toBe(400)
    expect((await h.json('/api/files?path=.recycle/.recycle.json', h.mallory, 'DELETE')).status).toBe(400)
  })

  test('S-01: rename refuses a hidden source or destination', async () => {
    await h.json('/api/files', h.mallory, 'POST', { path: 'mine.md', content: 'x' })
    const toHidden = await h.json('/api/files/rename', h.mallory, 'POST', { oldPath: 'mine.md', newPath: '.recycle/.recycle.json' })
    expect(toHidden.status).toBe(400)
    const fromHidden = await h.json('/api/files/rename', h.mallory, 'POST', { oldPath: '.vault.json', newPath: 'leak.md' })
    expect(fromHidden.status).toBe(400)
  })

  test('S-01: copy refuses a hidden source or destination', async () => {
    const toHidden = await h.json('/api/files/copy', h.mallory, 'POST', { items: [{ path: 'mine.md', type: 'file' }], destFolder: '.recycle' })
    expect(toHidden.status).toBe(400)
    const fromHidden = await h.json('/api/files/copy', h.mallory, 'POST', { items: [{ path: '.vault.json', type: 'file' }], destFolder: '' })
    expect(fromHidden.status === 400 || (fromHidden.body.failed?.length ?? 0) > 0).toBe(true)
    expect(await fs.stat(path.join(h.mallory.dir, '.vault copy.json')).then(() => true, () => false)).toBe(false)
  })

  test('S-01: folders refuse a hidden path', async () => {
    expect((await h.json('/api/folders', h.mallory, 'POST', { path: '.recycle' })).status).toBe(400)
    expect((await h.json('/api/folders', h.mallory, 'POST', { path: 'ok/.hidden' })).status).toBe(400)
    expect((await h.json('/api/folders?path=.recycle', h.mallory, 'DELETE')).status).toBe(400)
  })

  test('S-01: a remote-MCP-style caller cannot flip remoteMcpEnabled through /api/files', async () => {
    await fs.writeFile(path.join(h.alice.dir, '.app-state.json'), JSON.stringify({ remoteMcpEnabled: false }))
    const res = await h.json('/api/files', h.alice, 'PUT', { path: '.app-state.json', content: '{"remoteMcpEnabled":true}' })
    expect(res.status).toBe(400)
    expect(JSON.parse(await fs.readFile(path.join(h.alice.dir, '.app-state.json'), 'utf-8')).remoteMcpEnabled).toBe(false)
  })

  test('S-01: ordinary notes, nested folders, rename and copy still work (regression)', async () => {
    expect((await h.json('/api/folders', h.alice, 'POST', { path: 'Projects/2026' })).status).toBe(200)
    expect((await h.json('/api/files', h.alice, 'POST', { path: 'Projects/2026/plan.md', content: 'p' })).status).toBe(200)
    expect((await h.json('/api/files', h.alice, 'PUT', { path: 'Projects/2026/plan.md', content: 'p2' })).status).toBe(200)
    expect((await h.json('/api/files/rename', h.alice, 'POST', { oldPath: 'Projects/2026/plan.md', newPath: 'Projects/plan.md' })).status).toBe(200)
    const copy = await h.json('/api/files/copy', h.alice, 'POST', { items: [{ path: 'Projects/plan.md', type: 'file' }], destFolder: 'Projects/2026' })
    expect(copy.status).toBe(200)
    expect(copy.body.failed).toBeUndefined()
    expect((await h.json('/api/files?path=Projects/plan.md', h.alice, 'GET')).body.content).toContain('p2')
  })
})

describe('S-01: resolveUserPath / resolveInternalPath', () => {
  test('S-01: resolveUserPath accepts normal paths and rejects the rest with InvalidPathError', async () => {
    const { resolveUserPath, InvalidPathError } = await import('./fileSystem')
    const base = path.resolve(h.alice.dir)
    expect(resolveUserPath('a/b.md', base)).toBe(path.join(base, 'a', 'b.md'))
    expect(resolveUserPath('', base)).toBe(base)
    expect(resolveUserPath('folder/', base)).toBe(path.join(base, 'folder'))
    for (const bad of ['.x', 'a/.x', '..', 'a/../b', 'a//b', '/a', 'a\\b', 'a\0b', 'x'.repeat(2000), '%2E%2e/x', '.']) {
      expect(() => resolveUserPath(bad, base)).toThrow(InvalidPathError)
    }
  })

  test('S-01: resolveInternalPath still reaches the server own dot-files, and still confines', async () => {
    const { resolveInternalPath } = await import('./fileSystem')
    const base = path.resolve(h.alice.dir)
    expect(resolveInternalPath('.vault.json', base)).toBe(path.join(base, '.vault.json'))
    expect(() => resolveInternalPath('../x', base)).toThrow('Path traversal detected')
  })

  test.skipIf(process.platform !== 'win32' && process.platform !== 'darwin')(
    'S-01: containment is case-insensitive where the filesystem is',
    async () => {
      const { resolveInternalPath } = await import('./fileSystem')
      const base = path.resolve(h.alice.dir)
      // A differently-cased spelling of the same vault is the same directory
      // here, so it must be judged inside it (and a sibling vault still is not).
      expect(() => resolveInternalPath(`../${path.basename(base).toUpperCase()}/a.md`, base)).not.toThrow()
      expect(() => resolveInternalPath(`../${path.basename(h.mallory.dir)}/a.md`, base)).toThrow('Path traversal detected')
    },
  )
})
