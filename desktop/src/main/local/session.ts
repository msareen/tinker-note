import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Grants } from './grants'
import { LocalFs, type Workspace } from './localFs'
import { Recents } from './recents'

export interface LocalState {
  /** Null when no local location is open. */
  workspace: { kind: 'folder' | 'file'; name: string; root: string; file?: string; id: string } | null
}

/** Per-workspace saved order/pins live in userData, keyed by a hash of the real path. */
class WorkspaceState {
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

/** The one open local location (a folder, or a single file) and the grants that go with it. */
export class LocalSession {
  private grants = new Grants()
  private fsRef: LocalFs | null = null
  private state: WorkspaceState | null = null
  private current: LocalState['workspace'] = null
  readonly recents: Recents

  constructor(private deps: SessionDeps) {
    this.recents = new Recents(path.join(deps.userData, 'recents.json'))
  }

  get fs(): LocalFs | null {
    return this.fsRef
  }

  get info(): LocalState {
    return { workspace: this.current }
  }

  /** Whether `p` may be read (media requests): inside the open workspace's grants. */
  allows(p: string): boolean {
    return this.grants.allows(p)
  }

  get root(): string | null {
    return this.current?.root ?? null
  }

  private activate(ws: Workspace, grantPath: string, meta: NonNullable<LocalState['workspace']>) {
    this.grants.clear()
    this.grants.add(grantPath)
    this.state = new WorkspaceState(path.join(this.deps.userData, 'workspaces', `${meta.id}.json`))
    this.fsRef = new LocalFs(ws, { grants: this.grants, trash: this.deps.trash, state: this.state })
    this.current = meta
  }

  openFolder(dir: string): LocalState {
    const g = this.grants.add(dir) // throws if missing / UNC
    if (g.kind !== 'dir') throw new Error('Not a folder')
    const real = g.real
    const id = crypto.createHash('sha256').update(real.toLowerCase()).digest('hex').slice(0, 16)
    this.activate({ root: real }, real, { kind: 'folder', name: path.basename(real) || real, root: real, id })
    this.recents.touch('folder', real)
    return this.info
  }

  /** Single-file mode: only that file is granted, not its folder. */
  openFile(file: string): LocalState {
    const probe = new Grants()
    const g = probe.add(file)
    if (g.kind !== 'file') throw new Error('Not a file')
    const real = g.real
    const dir = path.dirname(real)
    const id = crypto.createHash('sha256').update(real.toLowerCase()).digest('hex').slice(0, 16)
    this.activate({ root: dir, onlyFile: path.basename(real) }, real, { kind: 'file', name: path.basename(real), root: dir, file: path.basename(real), id })
    this.recents.touch('file', real)
    return this.info
  }

  close(): LocalState {
    this.grants.clear()
    this.fsRef = null
    this.state = null
    this.current = null
    return this.info
  }
}
