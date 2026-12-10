import { describe, expect, test } from 'bun:test'
import { MemoryBackend } from '@/lib/backend/MemoryBackend'
import { importToVault, normaliseForCompare, resolveRelative, type ImageFile, type ImportEnv, type ImportSource } from './importToVault'

const src = (relPath: string, text: string, onRead?: () => void): ImportSource => ({ relPath, read: async () => { onRead?.(); return text } })
const png: ImageFile = { name: 'x.png', type: 'image/png', bytes: new Uint8Array([1, 2, 3]) }

function setup(assets: Record<string, ImageFile> = {}) {
  const backend = new MemoryBackend()
  const uploaded: string[] = []
  const env: ImportEnv = {
    backend,
    readAsset: async (p) => assets[p] ?? null,
    uploadMedia: async (f) => {
      const form = new FormData()
      form.append('file', new File([f.bytes as BlobPart], f.name, { type: f.type }))
      const r = await backend.media.upload(form)
      if (!r.ok) throw new Error('upload failed')
      uploaded.push(r.data.entry.filename)
      return r.data.entry.filename
    },
  }
  const content = async (p: string) => { const r = await backend.read(p); return r.ok ? r.data.content : null }
  return { backend, env, uploaded, content }
}

describe('relative path resolution', () => {
  test('resolves against the note folder and refuses to leave the dropped root', () => {
    expect(resolveRelative('a.md', 'img/p.png')).toBe('img/p.png')
    expect(resolveRelative('notes/a.md', '../img/p.png')).toBe('img/p.png')
    expect(resolveRelative('notes/a.md', './p%20q.png?x=1#y')).toBe('notes/p q.png')
    expect(resolveRelative('a.md', '../secret.png')).toBeNull()
    expect(resolveRelative('notes/a.md', '../../secret.png')).toBeNull()
  })
})

describe('importToVault', () => {
  test('one file lands in the destination folder', async () => {
    const { env, content } = setup()
    const r = await importToVault([src('a.md', '# A')], env, { destFolder: 'inbox' })
    expect(r.imported).toEqual([{ from: 'a.md', to: 'inbox/a.md' }])
    expect(await content('inbox/a.md')).toBe('# A')
  })

  test('a folder tree keeps its structure; only notes are imported, the rest is reported', async () => {
    const { env, content } = setup()
    const r = await importToVault(
      [src('proj/a.md', 'A'), src('proj/deep/b.md', 'B'), src('proj/page.html', '<p>x</p>'), src('proj/data.csv', '1,2'), src('proj/pic.png', 'x')],
      env,
      { destFolder: '' },
    )
    expect(r.imported.map((i) => i.to).sort()).toEqual(['proj/a.md', 'proj/deep/b.md', 'proj/page.html'])
    expect(r.notNotes.sort()).toEqual(['proj/data.csv', 'proj/pic.png'])
    expect(await content('proj/deep/b.md')).toBe('B')
    expect(r.failed).toEqual([])
  })

  test('collisions: keep-both numbers, replace overwrites, skip leaves it; per-file asking is one question at a time', async () => {
    for (const [policy, expectTo, expectBody] of [['keep-both', 'a-2.md', 'NEW'], ['replace', 'a.md', 'NEW'], ['skip', null, 'OLD']] as const) {
      const { backend, env, content } = setup()
      await backend.create('a.md', 'OLD')
      const r = await importToVault([src('a.md', 'NEW')], env, { destFolder: '', onCollision: policy })
      expect((r.imported[0]?.to ?? null) as string | null, policy).toBe(expectTo as string | null)
      expect(await content('a.md'), policy).toBe(policy === 'keep-both' ? 'OLD' : expectBody)
      if (policy === 'keep-both') expect(await content('a-2.md')).toBe('NEW')
    }
    const { backend, env } = setup()
    await backend.create('a.md', 'OLD1')
    await backend.create('b.md', 'OLD2')
    let open = 0
    let maxOpen = 0
    const asked: string[] = []
    await importToVault([src('a.md', 'N1'), src('b.md', 'N2')], env, {
      destFolder: '',
      onCollision: async (p) => { open++; maxOpen = Math.max(maxOpen, open); asked.push(p); await new Promise((r) => setTimeout(r, 5)); open--; return 'skip' },
    })
    expect(asked.sort()).toEqual(['a.md', 'b.md'])
    expect(maxOpen).toBe(1)
  })

  test('relative images are uploaded and rewritten to media://; missing ones stay and are reported; code fences are left alone', async () => {
    const { env, content, uploaded } = setup({ 'img/p.png': png, 'shared.png': { ...png, name: 'shared.png' } })
    const note = ['# T', '![one](img/p.png)', '![two](img/p.png "title")', '![gone](nope.png)', '![web](https://x.test/a.png)', '![up](../outside.png)', '```', '![code](img/p.png)', '```', '![sib](<shared.png>)'].join('\n')
    const r = await importToVault([src('n.md', note)], env, { destFolder: '' })
    const out = (await content('n.md'))!
    const media = out.match(/media:\/\/[^)\s"]+/g)!
    expect(media).toHaveLength(3)
    expect(media[0]).toBe(media[1]) // the same image is uploaded once
    expect(uploaded).toHaveLength(2) // p.png and shared.png
    expect(r.mediaUploaded).toBe(2)
    expect(out).toContain('![gone](nope.png)')
    expect(out).toContain('![web](https://x.test/a.png)')
    expect(out).toContain('![code](img/p.png)') // inside a fence
    expect(out).toContain('"title")')
    expect(r.missingImages.map((m) => m.target).sort()).toEqual(['../outside.png', 'nope.png'])
  })

  test('html notes are imported as they are (no rewriting)', async () => {
    const { env, content } = setup({ 'p.png': png })
    await importToVault([src('p.html', '<img src="p.png">')], env, { destFolder: '' })
    expect(await content('p.html')).toBe('<img src="p.png">')
  })

  test('an encrypted vault only ever receives what encrypt() returned', async () => {
    const { backend, env } = setup()
    const enc: ImportEnv = { ...env, encrypt: async (c, p) => `ENC[${p}]${Buffer.from(c).toString('base64')}`, decrypt: async (c) => Buffer.from(c.slice(c.indexOf(']') + 1), 'base64').toString() }
    const r = await importToVault([src('s.md', 'top secret')], enc, { destFolder: 'v' })
    const stored = await backend.read('v/s.md')
    expect(stored.ok && stored.data.content).toMatch(/^ENC\[v\/s\.md\]/)
    expect(stored.ok && stored.data.content.includes('top secret')).toBe(false)
    // …and re-running recognises it as already imported even though it is ciphertext on the server
    const again = await importToVault([src('s.md', 'top secret')], enc, { destFolder: 'v' })
    expect(again.alreadyThere).toEqual(['v/s.md'])
    expect(r.failed).toEqual([])
  })

  test('an interrupted import resumes without duplicates, including notes with images', async () => {
    const assets = { 'a.png': png }
    const { backend, env } = setup(assets)
    const sources = [src('one.md', 'one'), src('two.md', '![i](a.png)\n\ntwo'), src('three.md', 'three')]
    const ctl = new AbortController()
    // Cancel after the first note finished.
    const first = await importToVault(sources, env, { destFolder: '', concurrency: 1, signal: ctl.signal, onProgress: (p) => { if (p.done === 1) ctl.abort() } })
    expect(first.cancelled).toBe(true)
    expect(first.imported.length).toBeGreaterThanOrEqual(1)
    expect(first.imported.length).toBeLessThan(3)
    const second = await importToVault(sources, env, { destFolder: '', concurrency: 1 })
    const tree = await backend.tree()
    const names = tree.ok ? tree.data.tree.map((n) => n.name).sort() : []
    expect(names).toEqual(['one.md', 'three.md', 'two.md'])
    expect(second.alreadyThere.length + second.imported.length).toBe(3)
    expect(second.failed).toEqual([])
    // A third run changes nothing.
    const third = await importToVault(sources, env, { destFolder: '', concurrency: 1 })
    expect(third.imported).toEqual([])
    expect(third.alreadyThere.sort()).toEqual(['one.md', 'three.md', 'two.md'])
  })

  test('move removes the source only after a matching read-back', async () => {
    const { backend, env } = setup()
    const removed: string[] = []
    const withRemove: ImportEnv = { ...env, removeSource: async (s) => { removed.push(s.relPath) } }
    const ok = await importToVault([src('m.md', 'moved')], withRemove, { destFolder: '', mode: 'move' })
    expect(removed).toEqual(['m.md'])
    expect(ok.movedSources).toEqual(['m.md'])

    // A backend that stores something different from what was sent must not cost the user their original.
    const lying: ImportEnv = { ...withRemove, backend: Object.assign(Object.create(backend), { read: async () => ({ ok: true, status: 200, data: { content: 'corrupted', mtime: 1 } }) }) }
    removed.length = 0
    const bad = await importToVault([src('n.md', 'precious')], lying, { destFolder: '', mode: 'move' })
    expect(removed).toEqual([])
    expect(bad.failed[0].error).toMatch(/original was kept/)
  })

  test('copy mode never removes anything; oversized notes and read errors fail one file, not the batch', async () => {
    const { env, content } = setup()
    let removed = 0
    const e: ImportEnv = { ...env, removeSource: async () => { removed++ } }
    const bad: ImportSource = { relPath: 'bad.md', read: async () => { throw new Error('disk gone') } }
    const r = await importToVault([src('big.md', 'x'.repeat(100)), bad, src('ok.md', 'fine')], e, { destFolder: '', maxNoteBytes: 50 })
    expect(removed).toBe(0)
    expect(r.failed.map((f) => f.path).sort()).toEqual(['bad.md', 'big.md'])
    expect(r.failed.find((f) => f.path === 'bad.md')!.error).toBe('disk gone')
    expect(await content('ok.md')).toBe('fine')
  })

  test('concurrency is capped', async () => {
    const { env } = setup()
    let open = 0
    let peak = 0
    const slow = (n: string): ImportSource => ({ relPath: n, read: async () => { open++; peak = Math.max(peak, open); await new Promise((r) => setTimeout(r, 10)); open--; return n } })
    await importToVault(Array.from({ length: 12 }, (_, i) => slow(`n${i}.md`)), env, { destFolder: '', concurrency: 3 })
    expect(peak).toBeLessThanOrEqual(3)
    expect(peak).toBeGreaterThan(1)
  })

  test('comparison ignores where images live but not the text', () => {
    expect(normaliseForCompare('a ![x](p.png) b')).toBe(normaliseForCompare('a ![x](media://u.png) b'))
    expect(normaliseForCompare('a ![x](p.png) b')).not.toBe(normaliseForCompare('a ![x](p.png) c'))
  })
})
