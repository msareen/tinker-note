import fs from 'node:fs'
import path from 'node:path'
import { copyInto, moveAcross, type LocalFs, type LocalResult, type TreeNode } from './localFs'

export interface WorkspaceRoot {
  /** The folder's name as shown in the tree; unique within the workspace. */
  label: string
  /** Real path of the folder. */
  real: string
  fs: LocalFs
}

type Ordering = Record<string, string[]>
const PINNED = '__pinned__'

const ok = <T>(data: T): LocalResult<T> => ({ ok: true, data })
const fail = (code: 'invalid' | 'forbidden' | 'not-found' | 'exists', error: string): LocalResult<never> => ({ ok: false, code, error })

/** Names for the tree: each folder's own name, with " (2)", " (3)" … when two folders share one. */
export function labelRoots(reals: string[]): string[] {
  const seen = new Map<string, number>()
  return reals.map((r) => {
    const base = path.basename(r) || r.replace(/[\\/:]+/g, '') || 'Folder'
    const key = base.toLowerCase()
    const n = (seen.get(key) ?? 0) + 1
    seen.set(key, n)
    return n === 1 ? base : `${base} (${n})`
  })
}

/**
 * The file service for an open Local location: one folder (or one file), or a workspace of several
 * folders. With one root every call goes straight to that folder's `LocalFs`, and paths are relative
 * to it exactly as before. With several, the tree's top level is the folders themselves and every
 * path starts with a folder's label (`Notes/ideas.md`); calls are routed by that first segment.
 * A folder itself can't be renamed, moved or deleted from here: it is removed from the workspace instead.
 */
export class WorkspaceFs {
  constructor(readonly roots: WorkspaceRoot[]) {
    if (roots.length === 0) throw new Error('A workspace needs at least one folder')
  }

  get multi(): boolean {
    return this.roots.length > 1
  }

  private route(rel: string): LocalResult<{ root: WorkspaceRoot; rel: string }> {
    if (!this.multi) return ok({ root: this.roots[0], rel })
    const [first, ...rest] = rel.split('/')
    const root = this.roots.find((r) => r.label === first)
    if (!root) return fail('invalid', 'In a workspace with several folders, notes go inside one of the folders')
    return ok({ root, rel: rest.join('/') })
  }

  private prefix(root: WorkspaceRoot, rel: string): string {
    if (!this.multi) return rel
    return rel ? `${root.label}/${rel}` : root.label
  }

  private notTheRoot(r: { rel: string }): LocalResult<never> | null {
    return this.multi && r.rel === '' ? fail('forbidden', 'A workspace folder can only be removed from the workspace, not renamed or deleted here') : null
  }

  /** The checked absolute path of a tree path (`''` = the first folder). */
  absolute(rel: string): LocalResult<string> {
    if (this.multi && rel === '') return ok(this.roots[0].real)
    const r = this.route(rel)
    if (!r.ok) return r
    return r.data.root.fs.absolute(r.data.rel)
  }

  // ── ordering and pins (each folder keeps its own, so a folder shared by two workspaces keeps its order) ──

  ordering(): Ordering {
    if (!this.multi) {
      const t = this.roots[0].fs.tree()
      return t.ok ? t.data.ordering : {}
    }
    const out: Ordering = { '': this.roots.map((r) => r.label) }
    const pinned: string[] = []
    for (const root of this.roots) {
      const t = root.fs.tree()
      if (!t.ok) continue
      for (const [k, v] of Object.entries(t.data.ordering)) {
        if (k === PINNED) pinned.push(...v.map((p) => this.prefix(root, p)))
        else out[this.prefix(root, k)] = v
      }
    }
    out[PINNED] = pinned
    return out
  }

  setOrdering(o: Ordering): void {
    if (!this.multi) return this.roots[0].fs.setOrdering(o)
    for (const root of this.roots) {
      const own: Ordering = {}
      for (const [k, v] of Object.entries(o)) {
        if (k === PINNED) continue
        if (k === root.label) own[''] = v
        else if (k.startsWith(`${root.label}/`)) own[k.slice(root.label.length + 1)] = v
      }
      own[PINNED] = (o[PINNED] ?? []).filter((p) => p.startsWith(`${root.label}/`)).map((p) => p.slice(root.label.length + 1))
      root.fs.setOrdering(own)
    }
  }

  // ── NotesBackend operations ──

  tree(): LocalResult<{ tree: TreeNode[]; cachedAt: number; pinned: string[]; ordering: Ordering }> {
    if (!this.multi) return this.roots[0].fs.tree()
    const reprefix = (root: WorkspaceRoot, nodes: TreeNode[]): TreeNode[] =>
      nodes.map((n) => ({ ...n, path: this.prefix(root, n.path), ...(n.children ? { children: reprefix(root, n.children) } : {}) }))
    const tree: TreeNode[] = []
    for (const root of this.roots) {
      const t = root.fs.tree()
      // A folder that went away (unplugged drive) shows empty rather than failing the whole tree.
      tree.push({ name: root.label, type: 'folder', path: root.label, children: t.ok ? reprefix(root, t.data.tree) : [] })
    }
    const ordering = this.ordering()
    return ok({ tree, cachedAt: Date.now(), pinned: ordering[PINNED] ?? [], ordering })
  }

  manifest(): LocalResult<{ notes: Record<string, { mtime: number }>; generatedAt: number; vault: null }> {
    if (!this.multi) return this.roots[0].fs.manifest()
    const notes: Record<string, { mtime: number }> = {}
    for (const root of this.roots) {
      const m = root.fs.manifest()
      if (m.ok) for (const [p, v] of Object.entries(m.data.notes)) notes[this.prefix(root, p)] = v
    }
    return ok({ notes, generatedAt: Date.now(), vault: null })
  }

  read(rel: string) {
    const r = this.route(rel)
    if (!r.ok) return r
    const res = r.data.root.fs.read(r.data.rel)
    return res.ok ? ok({ ...res.data, path: rel }) : res
  }

  update(rel: string, content: string, mtime?: number) {
    const r = this.route(rel)
    if (!r.ok) return r
    return r.data.root.fs.update(r.data.rel, content, mtime)
  }

  create(rel: string, content: string) {
    const r = this.route(rel)
    if (!r.ok) return r
    const res = r.data.root.fs.create(r.data.rel, content)
    return res.ok ? ok({ ...res.data, path: rel }) : res
  }

  async remove(rel: string) {
    const r = this.route(rel)
    if (!r.ok) return r
    return this.notTheRoot(r.data) ?? r.data.root.fs.remove(r.data.rel)
  }

  mkdir(rel: string) {
    const r = this.route(rel)
    if (!r.ok) return r
    if (this.multi && r.data.rel === '') return fail('exists', 'Already exists')
    return r.data.root.fs.mkdir(r.data.rel)
  }

  rmdir(rel: string) {
    const r = this.route(rel)
    if (!r.ok) return r
    return this.notTheRoot(r.data) ?? r.data.root.fs.rmdir(r.data.rel)
  }

  rename(oldRel: string, newRel: string): LocalResult<{ ok: true }> {
    const a = this.route(oldRel)
    if (!a.ok) return a
    const b = this.route(newRel)
    if (!b.ok) return b
    const guard = this.notTheRoot(a.data) ?? this.notTheRoot(b.data)
    if (guard) return guard
    if (a.data.root === b.data.root) return a.data.root.fs.rename(a.data.rel, b.data.rel)
    // Between two folders of the workspace (maybe on different drives).
    const from = a.data.root.fs.absolute(a.data.rel)
    if (!from.ok) return from
    const to = b.data.root.fs.absolute(b.data.rel)
    if (!to.ok) return to
    try {
      if (!fs.existsSync(from.data)) return fail('not-found', 'Not found')
      if (fs.existsSync(to.data)) return fail('exists', 'File already exists')
      moveAcross(from.data, to.data)
      return ok({ ok: true as const })
    } catch (e) {
      return { ok: false, code: 'io', error: (e as Error).message }
    }
  }

  copy(items: { path: string; type: 'file' | 'folder' }[], destFolder: string) {
    if (!this.multi) return this.roots[0].fs.copy(items, destFolder)
    const d = this.route(destFolder)
    if (!d.ok) return d
    const dest = d.data.root.fs.absolute(d.data.rel)
    if (!dest.ok) return dest
    const copied: { oldPath: string; newPath: string }[] = []
    const failed: { path: string; error: string }[] = []
    for (const item of items) {
      const s = this.route(item.path)
      const src = s.ok ? s.data.root.fs.absolute(s.data.rel) : s
      if (!src.ok || (s.ok && s.data.rel === '')) {
        failed.push({ path: item.path, error: src.ok ? 'A workspace folder cannot be copied' : src.error })
        continue
      }
      try {
        const name = copyInto(src.data, item.type, dest.data)
        if (name === null) failed.push({ path: item.path, error: 'Cannot copy a folder into itself' })
        else copied.push({ oldPath: item.path, newPath: `${destFolder}/${name}` })
      } catch (e) {
        failed.push({ path: item.path, error: (e as Error).message })
      }
    }
    return ok({ ok: true as const, copied, ...(failed.length ? { failed } : {}) })
  }
}
