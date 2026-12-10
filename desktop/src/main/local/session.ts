import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Grants } from './grants'
import { LocalFs } from './localFs'
import { isInside } from './pathSafety'
import { Recents } from './recents'
import { labelRoots, WorkspaceFs, type WorkspaceRoot } from './workspaceFs'

export interface LocalWorkspaceFolder {
  label: string
  path: string
}

export interface LocalState {
  /** Null when no local location is open. */
  workspace: {
    /** `folder`: one folder; `workspace`: several folders; `file`: a single file. */
    kind: 'folder' | 'file' | 'workspace'
    name: string
    /** The (first) folder; for a single file, its folder. */
    root: string
    file?: string
    id: string
    /** The folders of the workspace, in order (one entry for `folder`, none for `file`). */
    folders?: LocalWorkspaceFolder[]
  } | null
}

/** Per-folder saved order/pins live in userData, keyed by a hash of the real path. */
class FolderState {
  private data: Record<string, string[]>
  constructor(private file: string) {
    try {
      this.data = JSON.parse(fs.readFileSync(file, 'utf8')).ordering ?? {}
    } catch {
      this.data = {}
    }
  }
  ordering() {
    return this.data
  }
  setOrdering(o: Record<string, string[]>) {
    this.data = o
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(this.file, JSON.stringify({ ordering: o }))
  }
}

export interface SessionDeps {
  userData: string
  trash: (p: string) => Promise<void>
}

const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16)

/** The open local location (a folder, a workspace of folders, or a single file) and the grants that go with it. */
export class LocalSession {
  private grants = new Grants()
  private fsRef: WorkspaceFs | null = null
  private current: LocalState['workspace'] = null
  readonly recents: Recents

  constructor(private deps: SessionDeps) {
    this.recents = new Recents(path.join(deps.userData, 'recents.json'))
  }

  get fs(): WorkspaceFs | null {
    return this.fsRef
  }

  get info(): LocalState {
    return { workspace: this.current }
  }

  /** Whether `p` may be read (media requests): inside the open location's grants. */
  allows(p: string): boolean {
    return this.grants.allows(p)
  }

  get root(): string | null {
    return this.current?.root ?? null
  }

  /** Real paths of the open folders (empty for a single file or nothing open). */
  get folderPaths(): string[] {
    return this.current?.folders?.map((f) => f.path) ?? []
  }

  /** Checked absolute path of a tree path, or null (outside the location, or nothing open). */
  absolutePath(rel: string): string | null {
    const r = this.fsRef?.absolute(rel)
    return r?.ok ? r.data : null
  }

  private stateFor(real: string): FolderState {
    return new FolderState(path.join(this.deps.userData, 'workspaces', `${hash(real.toLowerCase())}.json`))
  }

  /** Opens one folder, or several as one workspace. Folders that are missing are skipped; none left throws. */
  openFolders(dirs: string[]): LocalState {
    const grants = new Grants()
    const reals: string[] = []
    for (const d of dirs) {
      let g
      try {
        g = grants.add(d) // throws if missing / UNC
      } catch (e) {
        if (dirs.length === 1) throw e
        continue
      }
      if (g.kind !== 'dir') throw new Error('Not a folder')
      // The same folder twice, or one inside another, would list the same notes twice.
      if (reals.some((r) => isInside(r, g.real) || isInside(g.real, r))) continue
      reals.push(g.real)
    }
    if (reals.length === 0) throw new Error('None of the folders exist')
    const labels = labelRoots(reals)
    const roots: WorkspaceRoot[] = reals.map((real, i) => ({
      label: labels[i],
      real,
      fs: new LocalFs({ root: real }, { grants, trash: this.deps.trash, state: this.stateFor(real) }),
    }))
    this.grants = grants
    this.fsRef = new WorkspaceFs(roots)
    const folders = roots.map((r) => ({ label: r.label, path: r.real }))
    const multi = roots.length > 1
    // One folder keeps the id it always had, so its caches and open-note memory carry over.
    const id = multi ? hash(reals.map((r) => r.toLowerCase()).join('\n')) : hash(reals[0].toLowerCase())
    this.current = {
      kind: multi ? 'workspace' : 'folder',
      name: multi ? `${labels[0]} + ${labels.length - 1} more` : labels[0],
      root: reals[0],
      id,
      folders,
    }
    if (multi) this.recents.touchWorkspace(reals)
    else this.recents.touch('folder', reals[0])
    return this.info
  }

  openFolder(dir: string): LocalState {
    return this.openFolders([dir])
  }

  /** Adds a folder to the open workspace (or starts one from the open folder). */
  addFolder(dir: string): LocalState {
    return this.openFolders([...this.folderPaths, dir])
  }

  /** Removes a folder from the workspace; the last one can't be removed (close the location instead). */
  removeFolder(real: string): LocalState {
    const rest = this.folderPaths.filter((p) => p !== real)
    if (rest.length === 0 || rest.length === this.folderPaths.length) return this.info
    return this.openFolders(rest)
  }

  /** Single-file mode: only that file is granted, not its folder. */
  openFile(file: string): LocalState {
    const grants = new Grants()
    const g = grants.add(file)
    if (g.kind !== 'file') throw new Error('Not a file')
    const real = g.real
    const dir = path.dirname(real)
    const name = path.basename(real)
    this.grants = grants
    this.fsRef = new WorkspaceFs([{ label: name, real: dir, fs: new LocalFs({ root: dir, onlyFile: name }, { grants, trash: this.deps.trash, state: this.stateFor(real) }) }])
    this.current = { kind: 'file', name, root: dir, file: name, id: hash(real.toLowerCase()) }
    this.recents.touch('file', real)
    return this.info
  }

  close(): LocalState {
    this.grants = new Grants()
    this.fsRef = null
    this.current = null
    return this.info
  }
}
