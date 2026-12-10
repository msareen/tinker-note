import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Grants } from './grants'
import { LocalFs } from './localFs'
import { isInside, isReservedName, isUncPath, splitRelPath } from './pathSafety'

let tmp: string
let ws: string
let outside: string
const trashed: string[] = []

function makeFs(opts: { onlyFile?: string } = {}) {
  const grants = new Grants()
  grants.add(ws)
  let ordering: Record<string, string[]> = {}
  return new LocalFs({ root: fs.realpathSync(ws), ...opts }, { grants, trash: async (p) => { trashed.push(p); fs.rmSync(p, { recursive: true, force: true }) }, state: { ordering: () => ordering, setOrdering: (o) => { ordering = o } } })
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-local-'))
  ws = path.join(tmp, 'notes')
  outside = path.join(tmp, 'outside')
  fs.mkdirSync(path.join(ws, 'sub'), { recursive: true })
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(ws, 'a.md'), '---\ntitle: A\n---\n\nhello\r\nworld\n')
  fs.writeFileSync(path.join(ws, 'page.html'), '<p>x</p>')
  fs.writeFileSync(path.join(ws, 'sub', 'b.md'), 'b')
  fs.writeFileSync(path.join(ws, 'notes.txt'), 'not a note')
  fs.writeFileSync(path.join(ws, '.hidden.md'), 'hidden')
  fs.mkdirSync(path.join(ws, '.git'))
  fs.writeFileSync(path.join(outside, 'secret.md'), 'TOP SECRET')
  try {
    fs.symlinkSync(outside, path.join(ws, 'escape'), 'junction')
  } catch {
    /* symlinks unavailable: those tests are skipped below */
  }
})
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('relative path validation', () => {
  test('accepts ordinary nested paths and the root', () => {
    expect(splitRelPath('a.md')).toEqual(['a.md'])
    expect(splitRelPath('sub/dir/b.md')).toEqual(['sub', 'dir', 'b.md'])
    expect(splitRelPath('')).toEqual([])
    expect(splitRelPath('Ünï cödé/日本語.md')).not.toBeNull()
  })
  test('rejects traversal, absolute, drive, UNC, backslash, ADS, control chars and trailing dots', () => {
    for (const p of ['../x.md', 'a/../../x.md', '/etc/passwd', 'C:/Windows/win.ini', 'c:x.md', '\\\\server\\share\\x.md', '//server/share/x.md', 'a\\b.md', 'a.md:stream', 'a\0b.md', 'a/./b.md', 'a//b.md', 'name.', 'name ', 'a/..', '*.md', 'a|b.md', 'x?.md']) {
      expect(splitRelPath(p, 'win32'), p).toBeNull()
    }
  })
  test('rejects Windows reserved device names in any segment, with or without an extension', () => {
    for (const p of ['CON', 'con.md', 'a/NUL', 'a/prn.txt', 'COM1', 'lpt9.md', 'AUX.html']) expect(splitRelPath(p, 'win32'), p).toBeNull()
    expect(isReservedName('console.md')).toBe(false)
    expect(splitRelPath('console.md', 'win32')).not.toBeNull()
  })
  test('on macOS and Linux the Windows-only rules do not apply, the universal ones still do', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      for (const p of ['Meeting: notes.md', 'What?.md', 'a|b.md', 'con.md', 'name.', 'C:x.md', 'say "hi".md']) expect(splitRelPath(p, platform), `${platform} ${p}`).not.toBeNull()
      for (const p of ['../x.md', '/etc/passwd', 'a\\b.md', 'a\0b.md', 'a//b.md', 'a/..', 'a/./b.md']) expect(splitRelPath(p, platform), `${platform} ${p}`).toBeNull()
    }
  })
  test('containment is case-insensitive on Windows and exact on POSIX; UNC is flagged', () => {
    expect(isInside('C:\\Notes', 'c:\\notes\\sub\\a.md', 'win32')).toBe(true)
    expect(isInside('C:\\Notes', 'C:\\Notes2\\a.md', 'win32')).toBe(false)
    expect(isInside('/home/u/Notes', '/home/u/notes/a.md', 'linux')).toBe(false)
    expect(isInside('/home/u/Notes', '/home/u/Notes/a.md', 'linux')).toBe(true)
    expect(isInside('/home/u/Notes', '/home/u/Notes/../x', 'linux')).toBe(false)
    // macOS volumes are case-insensitive by default
    expect(isInside('/Users/u/Notes', '/users/u/notes/a.md', 'darwin')).toBe(true)
    expect(isInside('/Users/u/Notes', '/Users/u/Notes2/a.md', 'darwin')).toBe(false)
    expect(isInside('/Users/u/Notes', '/Users/u/Notes/../x', 'darwin')).toBe(false)
    expect(isUncPath('\\\\srv\\share')).toBe(true)
    expect(isUncPath('//srv/share')).toBe(true)
    expect(isUncPath('C:\\x')).toBe(false)
  })
})

describe('grants', () => {
  test('a granted folder allows itself and its children, including ones that do not exist yet', () => {
    const g = new Grants()
    g.add(ws)
    expect(g.allows(path.join(ws, 'a.md'))).toBe(true)
    expect(g.allows(path.join(ws, 'new', 'deep', 'n.md'))).toBe(true)
    expect(g.allows(path.join(outside, 'secret.md'))).toBe(false)
    expect(g.allows(path.join(ws, '..', 'outside', 'secret.md'))).toBe(false)
  })
  test('a granted file allows only that file', () => {
    const g = new Grants()
    g.add(path.join(ws, 'a.md'))
    expect(g.allows(path.join(ws, 'a.md'))).toBe(true)
    expect(g.allows(path.join(ws, 'sub', 'b.md'))).toBe(false)
    expect(g.allows(path.join(ws, 'a.md.bak'))).toBe(false)
  })
  test('nothing is allowed before anything is granted; UNC paths are refused outright', () => {
    expect(new Grants().allows(path.join(ws, 'a.md'))).toBe(false)
    expect(() => new Grants().add('\\\\server\\share')).toThrow()
    expect(new Grants().allows('\\\\server\\share\\x.md')).toBe(false)
  })
  test('a junction/symlink inside a granted folder cannot be used to reach outside it', () => {
    if (!fs.existsSync(path.join(ws, 'escape'))) return
    const l = makeFs()
    expect(l.read('escape/secret.md')).toMatchObject({ ok: false, code: 'forbidden' })
    expect(l.update('escape/secret.md', 'pwned')).toMatchObject({ ok: false })
    expect(l.create('escape/new.md', 'x')).toMatchObject({ ok: false, code: 'forbidden' })
    expect(fs.readFileSync(path.join(outside, 'secret.md'), 'utf8')).toBe('TOP SECRET')
    expect(fs.existsSync(path.join(outside, 'new.md'))).toBe(false)
  })
})

describe('LocalFs', () => {
  test('tree: notes and folders only, hidden and non-note files excluded, links skipped, same node shape as the API', () => {
    const t = makeFs().tree()
    expect(t.ok).toBe(true)
    if (!t.ok) return
    const names = t.data.tree.map((n) => n.name)
    expect(names).toEqual(['sub', 'a.md', 'page.html'])
    expect(names).not.toContain('notes.txt')
    expect(names).not.toContain('.hidden.md')
    expect(names).not.toContain('escape')
    const a = t.data.tree.find((n) => n.name === 'a.md')!
    expect(a).toMatchObject({ type: 'file', path: 'a.md' })
    expect(typeof a.mtime).toBe('number')
    expect(a.size).toBe(fs.statSync(path.join(ws, 'a.md')).size)
    expect(t.data.tree[0].children?.[0]).toMatchObject({ path: 'sub/b.md' })
  })

  test('read returns bytes as written: frontmatter and CRLF preserved', () => {
    const r = makeFs().read('a.md')
    expect(r).toMatchObject({ ok: true })
    if (r.ok) expect(r.data.content).toBe('---\ntitle: A\n---\n\nhello\r\nworld\n')
  })

  test('create refuses to overwrite, makes parent folders, and rejects non-note names', () => {
    const l = makeFs()
    expect(l.create('c.md', '# c')).toMatchObject({ ok: true })
    expect(l.create('c.md', 'again')).toMatchObject({ ok: false, code: 'exists' })
    expect(l.create('deep/er/d.md', 'd')).toMatchObject({ ok: true })
    expect(fs.readFileSync(path.join(ws, 'deep', 'er', 'd.md'), 'utf8')).toBe('d')
    expect(l.create('x.exe', 'no')).toMatchObject({ ok: false, code: 'invalid' })
    expect(l.create('../evil.md', 'no')).toMatchObject({ ok: false, code: 'invalid' })
  })

  test('update is atomic, leaves no temp file, keeps one .bak per session, and can stamp mtime', () => {
    const l = makeFs()
    fs.writeFileSync(path.join(ws, 'u.md'), 'v1')
    expect(l.update('u.md', 'v2', 1_600_000_000)).toMatchObject({ ok: true })
    expect(fs.readFileSync(path.join(ws, 'u.md'), 'utf8')).toBe('v2')
    expect(fs.readFileSync(path.join(ws, 'u.md.bak'), 'utf8')).toBe('v1')
    expect(Math.floor(fs.statSync(path.join(ws, 'u.md')).mtimeMs / 1000)).toBe(1_600_000_000)
    l.update('u.md', 'v3')
    expect(fs.readFileSync(path.join(ws, 'u.md.bak'), 'utf8')).toBe('v1')
    expect(fs.readdirSync(ws).some((f) => f.endsWith('.tmp'))).toBe(false)
    expect(l.update('missing.md', 'x')).toMatchObject({ ok: false, code: 'not-found' })
  })

  test('rename refuses to overwrite, allows case-only renames, and moves across folders', () => {
    const l = makeFs()
    fs.writeFileSync(path.join(ws, 'r1.md'), '1')
    fs.writeFileSync(path.join(ws, 'r2.md'), '2')
    expect(l.rename('r1.md', 'r2.md')).toMatchObject({ ok: false, code: 'exists' })
    expect(l.rename('r1.md', 'sub/r1.md')).toMatchObject({ ok: true })
    expect(fs.existsSync(path.join(ws, 'sub', 'r1.md'))).toBe(true)
    expect(l.rename('r2.md', 'R2.md')).toMatchObject({ ok: true })
    expect(fs.readdirSync(ws)).toContain('R2.md')
    expect(l.rename('nope.md', 'x.md')).toMatchObject({ ok: false, code: 'not-found' })
  })

  test('remove goes to the trash, never unlinks directly', async () => {
    const l = makeFs()
    fs.writeFileSync(path.join(ws, 't.md'), 't')
    expect(await l.remove('t.md')).toMatchObject({ ok: true })
    expect(trashed.some((p) => p.endsWith('t.md'))).toBe(true)
    expect(await l.remove('t.md')).toMatchObject({ ok: false, code: 'not-found' })
  })

  test('mkdir/rmdir: only empty folders can be removed', () => {
    const l = makeFs()
    expect(l.mkdir('folder1')).toMatchObject({ ok: true })
    expect(l.mkdir('folder1')).toMatchObject({ ok: false, code: 'exists' })
    fs.writeFileSync(path.join(ws, 'folder1', 'x.md'), 'x')
    expect(l.rmdir('folder1')).toMatchObject({ ok: false, code: 'conflict' })
    fs.unlinkSync(path.join(ws, 'folder1', 'x.md'))
    expect(l.rmdir('folder1')).toMatchObject({ ok: true })
  })

  test('copy resolves name collisions and refuses a folder into itself', () => {
    const l = makeFs()
    const r = l.copy([{ path: 'a.md', type: 'file' }], '')
    expect(r).toMatchObject({ ok: true })
    if (r.ok) expect(r.data.copied[0].newPath).toBe('a copy.md')
    const r2 = l.copy([{ path: 'a.md', type: 'file' }], '')
    if (r2.ok) expect(r2.data.copied[0].newPath).toBe('a copy 2.md')
    const self = l.copy([{ path: 'sub', type: 'folder' }], 'sub')
    expect(self).toMatchObject({ ok: true })
    if (self.ok) expect(self.data.failed?.[0].error).toMatch(/itself/)
  })

  test('single-file mode exposes exactly that file and nothing else', () => {
    const l = makeFs({ onlyFile: 'a.md' })
    const t = l.tree()
    expect(t.ok && t.data.tree.map((n) => n.path)).toEqual(['a.md'])
    expect(l.read('a.md')).toMatchObject({ ok: true })
    expect(l.read('sub/b.md')).toMatchObject({ ok: false, code: 'forbidden' })
    expect(l.create('new.md', 'x')).toMatchObject({ ok: false, code: 'forbidden' })
    expect(l.update('page.html', 'x')).toMatchObject({ ok: false, code: 'forbidden' })
  })

  test('saved ordering and pins are applied to the tree', () => {
    const grants = new Grants()
    grants.add(ws)
    const l = new LocalFs({ root: fs.realpathSync(ws) }, { grants, trash: async () => {}, state: { ordering: () => ({ '': ['page.html', 'a.md'], __pinned__: ['a.md'] }), setOrdering() {} } })
    const t = l.tree()
    expect(t.ok && t.data.tree.map((n) => n.name).slice(0, 2)).toEqual(['page.html', 'a.md'])
    expect(t.ok && t.data.pinned).toEqual(['a.md'])
  })
})

import { extractOpenPaths } from './openArgs'
import { Recents } from './recents'
import { LocalSession } from './session'

describe('opening from the OS', () => {
  test('argv: only existing notes and folders are opened; flags, the exe and the app dir are skipped', () => {
    const exe = 'C:\\Program Files\\Tinker Note\\Tinker Note.exe'
    expect(extractOpenPaths([exe, path.join(ws, 'a.md')], tmp, { packaged: true })).toEqual([path.join(ws, 'a.md')])
    expect(extractOpenPaths([exe, '--inspect', '--flag=1', path.join(ws, 'notes.txt'), path.join(ws, 'missing.md'), path.join(ws, 'page.html'), ws], tmp, { packaged: true })).toEqual([path.join(ws, 'notes.txt'), path.join(ws, 'page.html'), ws])
    expect(extractOpenPaths([exe, path.join(ws, 'a.exe')], tmp, { packaged: true })).toEqual([])
    // unpackaged: electron.exe, then the app directory, then the file
    expect(extractOpenPaths(['electron.exe', ws, path.join(ws, 'a.md')], tmp, { packaged: false, appPath: ws })).toEqual([path.join(ws, 'a.md')])
    // relative paths resolve against the second instance's cwd
    expect(extractOpenPaths([exe, 'a.md'], ws, { packaged: true })).toEqual([path.join(ws, 'a.md')])
  })
  test('markdown variants and html are accepted; other extensions are not', () => {
    const f = (n: string) => { const p = path.join(ws, n); fs.writeFileSync(p, 'x'); return p }
    for (const n of ['v.markdown', 'v.mdown', 'v.htm', 'V.MD']) expect(extractOpenPaths(['x', f(n)], ws, { packaged: true }), n).toHaveLength(1)
    for (const n of ['v.docx', 'v.png', 'v']) expect(extractOpenPaths(['x', f(n)], ws, { packaged: true }), n).toHaveLength(0)
  })
})

describe('recents and sessions', () => {
  test('recents are most-recent-first, de-duplicated, capped, clearable and survive a corrupt file', () => {
    const file = path.join(tmp, 'recents.json')
    const r = new Recents(file)
    for (let i = 0; i < 20; i++) r.touch('file', `/p/${i}.md`, i)
    r.touch('file', '/p/5.md', 100)
    const list = r.list()
    expect(list).toHaveLength(12)
    expect(list[0].path).toBe('/p/5.md')
    expect(list.filter((x) => x.path === '/p/5.md')).toHaveLength(1)
    expect(new Recents(file).list()).toHaveLength(12)
    r.clear()
    expect(new Recents(file).list()).toEqual([])
    fs.writeFileSync(file, '{oops')
    expect(new Recents(file).list()).toEqual([])
  })

  test('a session grants only what was opened, re-grants on switch, and drops grants on close', () => {
    const s = new LocalSession({ userData: path.join(tmp, 'ud'), trash: async () => {} })
    expect(s.info.workspace).toBeNull()
    s.openFile(path.join(ws, 'a.md'))
    expect(s.info.workspace).toMatchObject({ kind: 'file', file: 'a.md' })
    expect(s.allows(path.join(ws, 'a.md'))).toBe(true)
    expect(s.allows(path.join(ws, 'sub', 'b.md'))).toBe(false)
    s.openFolder(ws)
    expect(s.allows(path.join(ws, 'sub', 'b.md'))).toBe(true)
    expect(s.allows(path.join(outside, 'secret.md'))).toBe(false)
    const id = s.info.workspace!.id
    s.close()
    expect(s.info.workspace).toBeNull()
    expect(s.fs).toBeNull()
    expect(s.allows(path.join(ws, 'a.md'))).toBe(false)
    s.openFolder(ws)
    expect(s.info.workspace!.id).toBe(id) // same folder → same id → same caches and saved order
    expect(() => s.openFolder(path.join(tmp, 'does-not-exist'))).toThrow()
    expect(() => s.openFolder(path.join(ws, 'a.md'))).toThrow()
  })
})
