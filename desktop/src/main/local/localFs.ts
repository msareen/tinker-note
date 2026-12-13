import fs from 'node:fs'
import path from 'node:path'
import { isNotePath } from '../../../../lib/fileTypes'
import { Grants } from './grants'
import { splitRelPath } from './pathSafety'

export type LocalErrorCode = 'not-found' | 'exists' | 'conflict' | 'invalid' | 'forbidden' | 'io'
export type LocalResult<T> = { ok: true; data: T } | { ok: false; code: LocalErrorCode; error: string }

export interface TreeNode {
  name: string
  type: 'file' | 'folder'
  path: string
  children?: TreeNode[]
  mtime?: number
  size?: number
}

export interface Workspace {
  /** Real path of the folder (or, for single-file mode, of the file's folder). */
  root: string
  /** Relative path of the one file shown, in single-file mode. */
  onlyFile?: string
}

export interface LocalFsDeps {
  grants: Grants
  /** Moves a file or folder to the OS trash (`shell.trashItem`). */
  trash: (absPath: string) => Promise<void>
  /** Where per-workspace ordering/pins live (never inside the user's folder). */
  state: { ordering(): Record<string, string[]>; setOrdering(o: Record<string, string[]>): void }
}

const ok = <T>(data: T): LocalResult<T> => ({ ok: true, data })
const fail = (code: LocalErrorCode, error: string): LocalResult<never> => ({ ok: false, code, error })

function ioError(e: unknown): LocalResult<never> {
  const err = e as NodeJS.ErrnoException
  if (err.code === 'ENOENT') return fail('not-found', 'Not found')
  if (err.code === 'EEXIST') return fail('exists', 'Already exists')
  if (err.code === 'ENOTEMPTY') return fail('conflict', 'Folder is not empty')
  if (err.code === 'EACCES' || err.code === 'EPERM') return fail('forbidden', 'Permission denied')
  return fail('io', err.message ?? 'I/O error')
}

const seconds = (ms: number) => Math.floor(ms) / 1000

/** The file operations the editor needs, confined to one granted workspace. */
export class LocalFs {
  /** Files already backed up (`.bak`) in this session. */
  private backedUp = new Set<string>()

  constructor(
    readonly workspace: Workspace,
    private deps: LocalFsDeps,
  ) {}

  setOrdering(o: Record<string, string[]>): void {
    this.deps.state.setOrdering(o)
  }

  /** The checked absolute path of a workspace-relative path (`''` is the folder itself). */
  absolute(rel: string): LocalResult<string> {
    return this.resolve(rel, { allowRoot: true })
  }

  /**
   * Writes (create, save, rename target) never land on a hidden segment such as `.git/hooks/pre-commit` or
   * `.ssh/authorized_keys`: a page that can write there can run code later, outside the app. Not applied in
   * single-file mode, where the user opened that exact file themselves (`resolve` already pins it).
   */
  private writable(rel: string): LocalResult<true> {
    if (this.workspace.onlyFile === undefined && rel.split('/').some((s) => s.startsWith('.'))) return fail('forbidden', 'Hidden files and folders cannot be written')
    return ok(true)
  }

  /** Absolute path of a workspace-relative path, or a failure. Checks single-file scope and the grant list on the real path. */
  private resolve(rel: string, opts: { allowRoot?: boolean } = {}): LocalResult<string> {
    const segs = splitRelPath(rel)
    if (!segs) return fail('invalid', 'Invalid path')
    if (segs.length === 0 && !opts.allowRoot) return fail('invalid', 'Invalid path')
    if (this.workspace.onlyFile !== undefined && rel !== this.workspace.onlyFile) return fail('forbidden', 'Only the opened file can be used')
    const abs = path.join(this.workspace.root, ...segs)
    if (!this.deps.grants.allows(abs)) return fail('forbidden', 'Outside the opened location')
    return ok(abs)
  }

  private applyOrder(nodes: TreeNode[], folder: string, ordering: Record<string, string[]>): TreeNode[] {
    const saved = ordering[folder]
    const alpha = (a: TreeNode, b: TreeNode) => (a.type !== b.type ? (a.type === 'folder' ? -1 : 1) : a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    const sorted = [...nodes].sort(alpha)
    if (!saved?.length) return sorted
    const byName = new Map(sorted.map((n) => [n.name, n]))
    const head = saved.map((n) => byName.get(n)).filter((n): n is TreeNode => !!n)
    const known = new Set(head.map((n) => n.name))
    return [...head, ...sorted.filter((n) => !known.has(n.name))]
  }

  private walk(dirAbs: string, dirRel: string, ordering: Record<string, string[]>): TreeNode[] {
    const out: TreeNode[] = []
    for (const e of fs.readdirSync(dirAbs, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue // hidden entries never appear
      if (e.isSymbolicLink()) continue // a link could lead out of the grant; skipped by design
      const rel = dirRel ? `${dirRel}/${e.name}` : e.name
      if (e.isDirectory()) {
        out.push({ name: e.name, type: 'folder', path: rel, children: this.walk(path.join(dirAbs, e.name), rel, ordering) })
      } else if (e.isFile() && isNotePath(e.name)) {
        const st = fs.statSync(path.join(dirAbs, e.name))
        out.push({ name: e.name, type: 'file', path: rel, mtime: seconds(st.mtimeMs), size: st.size })
      }
    }
    return this.applyOrder(out, dirRel, ordering)
  }

  tree(): LocalResult<{ tree: TreeNode[]; cachedAt: number; pinned: string[]; ordering: Record<string, string[]> }> {
    try {
      const ordering = this.deps.state.ordering()
      const pinned = ordering.__pinned__ ?? []
      if (this.workspace.onlyFile !== undefined) {
        const abs = path.join(this.workspace.root, this.workspace.onlyFile)
        const st = fs.statSync(abs)
        const node: TreeNode = { name: this.workspace.onlyFile, type: 'file', path: this.workspace.onlyFile, mtime: seconds(st.mtimeMs), size: st.size }
        return ok({ tree: [node], cachedAt: Date.now(), pinned, ordering })
      }
      return ok({ tree: this.walk(this.workspace.root, '', ordering), cachedAt: Date.now(), pinned, ordering })
    } catch (e) {
      return ioError(e)
    }
  }

  manifest(): LocalResult<{ notes: Record<string, { mtime: number }>; generatedAt: number; vault: null }> {
    const t = this.tree()
    if (!t.ok) return t
    const notes: Record<string, { mtime: number }> = {}
    const visit = (nodes: TreeNode[]) => {
      for (const n of nodes) {
        if (n.type === 'file') notes[n.path] = { mtime: n.mtime ?? 0 }
        else visit(n.children ?? [])
      }
    }
    visit(t.data.tree)
    return ok({ notes, generatedAt: Date.now(), vault: null })
  }

  read(rel: string): LocalResult<{ path: string; content: string; mtime: number }> {
    const abs = this.resolve(rel)
    if (!abs.ok) return abs
    try {
      const st = fs.lstatSync(abs.data)
      if (!st.isFile()) return fail('not-found', 'Not a file')
      return ok({ path: rel, content: fs.readFileSync(abs.data, 'utf8'), mtime: seconds(st.mtimeMs) })
    } catch (e) {
      return ioError(e)
    }
  }

  /** Atomic: write a temp file in the same folder, then rename over the target. The first save of a session keeps a `.bak`. */
  private writeAtomic(abs: string, content: string, mtime?: number): void {
    const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.${process.pid}.${Date.now()}.tmp`)
    try {
      fs.writeFileSync(tmp, content, 'utf8')
      if (mtime !== undefined) fs.utimesSync(tmp, mtime, mtime)
      fs.renameSync(tmp, abs)
    } catch (e) {
      try {
        fs.unlinkSync(tmp)
      } catch {
        /* nothing to clean */
      }
      throw e
    }
  }

  update(rel: string, content: string, mtime?: number): LocalResult<{ ok: true; mtime: number }> {
    const abs = this.resolve(rel)
    if (!abs.ok) return abs
    const w = this.writable(rel)
    if (!w.ok) return w
    try {
      if (!fs.existsSync(abs.data)) return fail('not-found', 'Not found')
      if (!this.backedUp.has(abs.data)) {
        fs.copyFileSync(abs.data, `${abs.data}.bak`)
        this.backedUp.add(abs.data)
      }
      this.writeAtomic(abs.data, content, mtime)
      return ok({ ok: true, mtime: seconds(fs.statSync(abs.data).mtimeMs) })
    } catch (e) {
      return ioError(e)
    }
  }

  create(rel: string, content: string): LocalResult<{ ok: true; path: string; content: string }> {
    const abs = this.resolve(rel)
    if (!abs.ok) return abs
    if (!isNotePath(rel)) return fail('invalid', 'Only Markdown and HTML notes can be created')
    const w = this.writable(rel)
    if (!w.ok) return w
    try {
      if (fs.existsSync(abs.data)) return fail('exists', 'File already exists')
      fs.mkdirSync(path.dirname(abs.data), { recursive: true })
      this.writeAtomic(abs.data, content)
      return ok({ ok: true, path: rel, content })
    } catch (e) {
      return ioError(e)
    }
  }

  rename(oldRel: string, newRel: string): LocalResult<{ ok: true }> {
    const from = this.resolve(oldRel)
    if (!from.ok) return from
    const to = this.resolve(newRel)
    if (!to.ok) return to
    const w = this.writable(newRel)
    if (!w.ok) return w
    // A note can be renamed to another note name, and any file keeps its own extension; what cannot happen is a
    // note becoming `run.bat` / `x.lnk` / `y.js` (or a script losing the "not a note" marker) by renaming.
    const ext = (p: string) => path.extname(p).toLowerCase()
    try {
      if (!fs.existsSync(from.data)) return fail('not-found', 'Not found')
      if (fs.statSync(from.data).isFile() && ext(oldRel) !== ext(newRel) && !isNotePath(newRel)) {
        return fail('invalid', 'A file can only be renamed to a note name or keep its extension')
      }
      const caseOnly = from.data.toLowerCase() === to.data.toLowerCase() && from.data !== to.data
      if (fs.existsSync(to.data) && !caseOnly) return fail('exists', 'File already exists')
      fs.mkdirSync(path.dirname(to.data), { recursive: true })
      fs.renameSync(from.data, to.data)
      return ok({ ok: true })
    } catch (e) {
      return ioError(e)
    }
  }

  async remove(rel: string): Promise<LocalResult<{ ok: true }>> {
    const abs = this.resolve(rel)
    if (!abs.ok) return abs
    try {
      if (!fs.existsSync(abs.data)) return fail('not-found', 'Not found')
      await this.deps.trash(abs.data)
      return ok({ ok: true })
    } catch (e) {
      return ioError(e)
    }
  }

  mkdir(rel: string): LocalResult<{ ok: true }> {
    const abs = this.resolve(rel)
    if (!abs.ok) return abs
    try {
      if (fs.existsSync(abs.data)) return fail('exists', 'Already exists')
      fs.mkdirSync(abs.data, { recursive: true })
      return ok({ ok: true })
    } catch (e) {
      return ioError(e)
    }
  }

  rmdir(rel: string): LocalResult<{ ok: true }> {
    const abs = this.resolve(rel)
    if (!abs.ok) return abs
    try {
      if (!fs.statSync(abs.data).isDirectory()) return fail('invalid', 'Not a folder')
      fs.rmdirSync(abs.data)
      return ok({ ok: true })
    } catch (e) {
      return ioError(e)
    }
  }

  copy(items: { path: string; type: 'file' | 'folder' }[], destFolder: string): LocalResult<{ ok: true; copied: { oldPath: string; newPath: string }[]; failed?: { path: string; error: string }[] }> {
    const dest = this.resolve(destFolder, { allowRoot: true })
    if (!dest.ok) return dest
    const w = this.writable(destFolder)
    if (!w.ok) return w
    const copied: { oldPath: string; newPath: string }[] = []
    const failed: { path: string; error: string }[] = []
    for (const item of items) {
      const src = this.resolve(item.path)
      if (!src.ok) {
        failed.push({ path: item.path, error: src.error })
        continue
      }
      try {
        const name = copyInto(src.data, item.type, dest.data)
        if (name === null) {
          failed.push({ path: item.path, error: 'Cannot copy a folder into itself' })
          continue
        }
        copied.push({ oldPath: item.path, newPath: destFolder ? `${destFolder}/${name}` : name })
      } catch (e) {
        failed.push({ path: item.path, error: (e as Error).message })
      }
    }
    return ok({ ok: true, copied, ...(failed.length ? { failed } : {}) })
  }
}

/**
 * Copies a file or folder into `destDir` under a free name ("name copy", "name copy 2", ...).
 * Returns the name used, or null when a folder would be copied into itself.
 */
export function copyInto(srcAbs: string, type: 'file' | 'folder', destDir: string): string | null {
  const base = path.basename(srcAbs)
  const ext = type === 'file' ? path.extname(base) : ''
  const stem = ext ? base.slice(0, -ext.length) : base
  let name = base
  for (let n = 1; fs.existsSync(path.join(destDir, name)); n++) name = `${stem} copy${n > 1 ? ` ${n}` : ''}${ext}`
  const target = path.join(destDir, name)
  if (type === 'folder' && (path.relative(srcAbs, target) === '' || !path.relative(srcAbs, target).startsWith('..'))) return null
  fs.mkdirSync(destDir, { recursive: true })
  if (type === 'folder') fs.cpSync(srcAbs, target, { recursive: true, dereference: false })
  else fs.copyFileSync(srcAbs, target)
  return name
}

/** Moves across folders that may be on different drives (rename, else copy then delete). */
export function moveAcross(fromAbs: string, toAbs: string): void {
  fs.mkdirSync(path.dirname(toAbs), { recursive: true })
  try {
    fs.renameSync(fromAbs, toAbs)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e
    fs.cpSync(fromAbs, toAbs, { recursive: true, dereference: false, errorOnExist: true, force: false })
    fs.rmSync(fromAbs, { recursive: true, force: true })
  }
}
