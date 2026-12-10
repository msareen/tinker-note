import fs from 'node:fs'
import path from 'node:path'

export interface RecentItem {
  /** `workspace`: several folders opened together; `path` is the first of `folders`. */
  kind: 'folder' | 'file' | 'workspace'
  path: string
  openedAt: number
  folders?: string[]
}

const MAX = 12

const sameItem = (a: RecentItem, b: RecentItem) =>
  a.kind === b.kind && (a.kind === 'workspace' ? (a.folders ?? []).join('\n') === (b.folders ?? []).join('\n') : a.path === b.path)

/** Most-recently-opened files, folders and workspaces, kept in `userData` (never in the user's folders). */
export class Recents {
  private items: RecentItem[]
  constructor(private file: string) {
    this.items = this.read()
  }
  private read(): RecentItem[] {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as RecentItem[]
      return raw
        .filter((r) => (r.kind === 'folder' || r.kind === 'file' || (r.kind === 'workspace' && Array.isArray(r.folders) && r.folders.length > 1 && r.folders.every((f) => typeof f === 'string'))) && typeof r.path === 'string' && typeof r.openedAt === 'number')
        .slice(0, MAX)
    } catch {
      return []
    }
  }
  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(this.file, JSON.stringify(this.items))
  }
  private push(item: RecentItem) {
    this.items = [item, ...this.items.filter((r) => !sameItem(r, item))].slice(0, MAX)
    this.save()
  }
  list(): RecentItem[] {
    return [...this.items]
  }
  touch(kind: 'folder' | 'file', p: string, now = Date.now()) {
    this.push({ kind, path: p, openedAt: now })
  }
  touchWorkspace(folders: string[], now = Date.now()) {
    this.push({ kind: 'workspace', path: folders[0], folders: [...folders], openedAt: now })
  }
  clear() {
    this.items = []
    this.save()
  }
}
