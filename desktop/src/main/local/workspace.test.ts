import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Recents } from './recents'
import { LocalSession } from './session'
import { chooseStartFolders } from './startFolder'
import { labelRoots } from './workspaceFs'

let tmp: string
let a: string
let b: string
let outside: string

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tn-ws-')))
  a = path.join(tmp, 'Notes')
  b = path.join(tmp, 'Project')
  outside = path.join(tmp, 'outside')
  for (const d of [a, b, path.join(b, 'docs'), outside]) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(a, 'one.md'), 'one')
  fs.writeFileSync(path.join(b, 'docs', 'two.md'), 'two')
  fs.writeFileSync(path.join(outside, 'secret.md'), 'secret')
})
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

function session() {
  const userData = fs.mkdtempSync(path.join(tmp, 'ud-'))
  return new LocalSession({ userData, trash: async (p) => fs.rmSync(p, { recursive: true, force: true }) })
}

describe('labelRoots', () => {
  test('uses folder names and numbers duplicates', () => {
    expect(labelRoots(['/x/Notes', '/y/notes', '/z/Other', '/w/Notes'])).toEqual(['Notes', 'notes (2)', 'Other', 'Notes (3)'])
  })
})

describe('one folder', () => {
  test('paths stay relative to the folder, exactly as before workspaces', () => {
    const s = session()
    const st = s.openFolders([a])
    expect(st.workspace?.kind).toBe('folder')
    expect(st.workspace?.folders).toEqual([{ label: 'Notes', path: a }])
    const t = s.fs!.tree()
    expect(t.ok && t.data.tree.map((n) => n.path)).toEqual(['one.md'])
    expect(s.fs!.read('one.md')).toMatchObject({ ok: true, data: { content: 'one' } })
    expect(s.absolutePath('one.md')).toBe(path.join(a, 'one.md'))
  })
})

describe('a workspace of two folders', () => {
  test('the tree has one top-level entry per folder, and paths start with its label', () => {
    const s = session()
    const st = s.openFolders([a, b])
    expect(st.workspace?.kind).toBe('workspace')
    expect(st.workspace?.name).toBe('Notes + 1 more')
    const t = s.fs!.tree()
    if (!t.ok) throw new Error(t.error)
    expect(t.data.tree.map((n) => [n.path, n.type])).toEqual([['Notes', 'folder'], ['Project', 'folder']])
    expect(t.data.tree[1].children?.[0].children?.[0].path).toBe('Project/docs/two.md')
    expect(s.fs!.manifest()).toMatchObject({ ok: true, data: { notes: { 'Notes/one.md': {}, 'Project/docs/two.md': {} } } })
  })

  test('reads, writes and creates are routed to the right folder', () => {
    const s = session()
    s.openFolders([a, b])
    expect(s.fs!.read('Project/docs/two.md')).toMatchObject({ ok: true, data: { path: 'Project/docs/two.md', content: 'two' } })
    expect(s.fs!.create('Project/new.md', 'hi')).toMatchObject({ ok: true, data: { path: 'Project/new.md' } })
    expect(fs.readFileSync(path.join(b, 'new.md'), 'utf8')).toBe('hi')
    expect(s.fs!.update('Project/new.md', 'hello').ok).toBe(true)
    expect(fs.readFileSync(path.join(b, 'new.md'), 'utf8')).toBe('hello')
    expect(s.absolutePath('Project/new.md')).toBe(path.join(b, 'new.md'))
    expect(s.absolutePath('Project')).toBe(b)
  })

  test('a path outside every folder, or with no folder label, is refused', () => {
    const s = session()
    s.openFolders([a, b])
    expect(s.fs!.read('one.md').ok).toBe(false) // top level: must name a folder
    expect(s.fs!.read('Elsewhere/one.md').ok).toBe(false)
    expect(s.fs!.read('Notes/../outside/secret.md').ok).toBe(false)
    expect(s.absolutePath('Notes/../outside/secret.md')).toBeNull()
  })

  test('the workspace folders themselves cannot be renamed or deleted from the tree', async () => {
    const s = session()
    s.openFolders([a, b])
    expect(s.fs!.rename('Project', 'Notes/Project').ok).toBe(false)
    expect((await s.fs!.remove('Project')).ok).toBe(false)
    expect(s.fs!.rmdir('Notes').ok).toBe(false)
    expect(fs.existsSync(b)).toBe(true)
  })

  test('moving a note between folders moves the file on disk', () => {
    const s = session()
    s.openFolders([a, b])
    fs.writeFileSync(path.join(a, 'move-me.md'), 'm')
    expect(s.fs!.rename('Notes/move-me.md', 'Project/docs/move-me.md').ok).toBe(true)
    expect(fs.existsSync(path.join(a, 'move-me.md'))).toBe(false)
    expect(fs.readFileSync(path.join(b, 'docs', 'move-me.md'), 'utf8')).toBe('m')
  })

  test('copying across folders keeps both and reports tree paths', () => {
    const s = session()
    s.openFolders([a, b])
    const r = s.fs!.copy([{ path: 'Notes/one.md', type: 'file' }], 'Project')
    expect(r).toMatchObject({ ok: true, data: { copied: [{ oldPath: 'Notes/one.md', newPath: 'Project/one.md' }] } })
    expect(fs.readFileSync(path.join(a, 'one.md'), 'utf8')).toBe('one')
  })

  test('order and pins are kept per folder and come back prefixed', () => {
    const s = session()
    s.openFolders([a, b])
    const o = s.fs!.ordering()
    s.fs!.setOrdering({ ...o, 'Project/docs': ['two.md'], __pinned__: ['Project/docs/two.md'] })
    // The same folder opened on its own sees its own order and pin, unprefixed.
    const solo = session()
    const sameUserData = (s as unknown as { deps: { userData: string } }).deps.userData
    ;(solo as unknown as { deps: { userData: string } }).deps.userData = sameUserData
    solo.openFolders([b])
    const t = solo.fs!.tree()
    expect(t.ok && t.data.pinned).toEqual(['docs/two.md'])
    expect(t.ok && t.data.ordering.docs).toEqual(['two.md'])
  })

  test('a folder inside another, or the same folder twice, is not added again', () => {
    const s = session()
    const st = s.openFolders([a, b, path.join(b, 'docs'), a])
    expect(st.workspace?.folders?.map((f) => f.label)).toEqual(['Notes', 'Project'])
  })

  test('adding and removing folders; the last one stays', () => {
    const s = session()
    s.openFolder(a)
    expect(s.addFolder(b).workspace?.kind).toBe('workspace')
    expect(s.removeFolder(a).workspace).toMatchObject({ kind: 'folder', root: b })
    expect(s.removeFolder(b).workspace?.root).toBe(b)
  })

  test('the workspace is remembered as one recent entry', () => {
    const s = session()
    s.openFolders([a, b])
    s.openFolders([a, b])
    const ws = s.recents.list().filter((r) => r.kind === 'workspace')
    expect(ws).toHaveLength(1)
    expect(ws[0].folders).toEqual([a, b])
  })
})

describe('start-up', () => {
  test('reopens the last workspace with the folders that still exist', () => {
    const isDir = (p: string) => p !== '/gone'
    expect(chooseStartFolders([{ kind: 'workspace', path: '/x', folders: ['/x', '/gone', '/y'], openedAt: 2 }, { kind: 'folder', path: '/z', openedAt: 1 }], '/default', isDir)).toEqual(['/x', '/y'])
    expect(chooseStartFolders([{ kind: 'workspace', path: '/gone', folders: ['/gone'], openedAt: 2 }], '/default', isDir)).toEqual(['/default'])
    expect(chooseStartFolders([{ kind: 'file', path: '/f.md', openedAt: 2 }], '/default', isDir)).toEqual(['/default'])
  })

  test('recents written by older versions (folders and files only) still load', () => {
    const file = path.join(tmp, 'old-recents.json')
    fs.writeFileSync(file, JSON.stringify([{ kind: 'folder', path: a, openedAt: 1 }, { kind: 'workspace', path: a, openedAt: 2 }]))
    // A malformed workspace entry (no folders) is dropped, the folder kept.
    expect(new Recents(file).list()).toEqual([{ kind: 'folder', path: a, openedAt: 1 }])
  })
})
