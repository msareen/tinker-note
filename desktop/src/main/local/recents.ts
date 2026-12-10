import fs from 'node:fs'
import path from 'node:path'

export interface RecentItem {
  kind: 'folder' | 'file'
  path: string
  openedAt: number
}

const MAX = 12

/** Most-recently-opened files/folders, kept in `userData` (never in the user's folders). */
export class Recents {
  private items: RecentItem[]
  constructor(private file: string) {
    this.items = this.read()
  }
  private read(): RecentItem[] {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as RecentItem[]
      return raw.filter((r) => (r.kind === 'folder' || r.kind === 'file') && typeof r.path === 'string' && typeof r.openedAt === 'number').slice(0, MAX)
    } catch {
      return []
    }
  }
  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    fs.writeFileSync(this.file, JSON.stringify(this.items))
  }
  list(): RecentItem[] {
    return [...this.items]
  }
  touch(kind: 'folder' | 'file', p: string, now = Date.now()) {
    this.items = [{ kind, path: p, openedAt: now }, ...this.items.filter((r) => !(r.kind === kind && r.path === p))].slice(0, MAX)
    this.save()
  }
  clear() {
    this.items = []
    this.save()
  }
}
