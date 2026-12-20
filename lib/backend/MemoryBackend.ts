/**
 * An in-memory `NotesBackend`: fast, needs no server, and is the executable
 * statement of what a backend must do. `lib/backend/contract.test.ts` runs the
 * same operations against this and the real server (through `HttpBackend`) so
 * any future backend (Local mode) can be held to the same suite.
 *
 * Deliberately NOT mimicked: the server's policy of prepending `date`/`source`
 * frontmatter to a note written without any, and its 15 s manifest cache.
 */
import type { FileTreeNode } from '@/types'
import type { CopyFilesResponse, CopyItem, FileTreeResponse, MediaEntry } from '@/types/api'
import type { ManifestResponse } from '@/lib/manifest'
import type { BackendCapabilities, BackendFailure, BackendResult, NotesBackend, RecycleListEntry } from './types'
import { mediaUrl } from './mediaUrl'
import { isNotePath } from '@/lib/fileTypes'

// Same keys the server's `.app-state.json` ordering uses (lib/orderStore.ts is server-only).
const ROOT_ORDER_KEY = 'userRoot'
const PINNED_KEY = '__pinned__'

interface Stored {
  content: string
  mtime: number
}
interface Recycled {
  id: string
  fileName: string
  originalPath: string
  content: string
  deletedAt: number
}

export const memoryCapabilities: BackendCapabilities = {
  search: 'local',
  media: true,
  publish: false,
  recycle: true,
  sync: false,
  vault: false,
  ordering: false,
  pluginData: true,
  pdfExport: false,
}

const ok = <T>(data: T, status = 200): BackendResult<T> => ({ ok: true, status, data })
const fail = (status: number, code: BackendFailure['code'], error: string): BackendFailure => ({
  ok: false,
  status,
  code,
  error,
  detail: error,
  body: { error },
})

function parentOf(path: string): string {
  const i = path.lastIndexOf('/')
  return i === -1 ? '' : path.slice(0, i)
}
function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}
function unsafe(path: string): boolean {
  return path.split('/').some((s) => s === '..') || path.startsWith('/')
}

export class MemoryBackend implements NotesBackend {
  readonly kind = 'memory' as const
  capabilities: BackendCapabilities = memoryCapabilities

  private files = new Map<string, Stored>()
  private folders = new Set<string>()
  private bin = new Map<string, Recycled>()
  private blobs = new Map<string, { entry: MediaEntry; bytes: Uint8Array<ArrayBuffer> }>()
  private pluginValues = new Map<string, { content: string; mtime: number }>()
  private ordering: Record<string, string[]> = {}
  private recentPaths: string[] = []
  private clock: () => number
  private seq = 0

  constructor(opts: { now?: () => number; capabilities?: Partial<BackendCapabilities> } = {}) {
    this.clock = opts.now ?? (() => Math.floor(Date.now() / 1000))
    if (opts.capabilities) this.capabilities = { ...memoryCapabilities, ...opts.capabilities }
  }

  private ensureFolders(path: string): void {
    for (let p = parentOf(path); p; p = parentOf(p)) this.folders.add(p)
  }

  private buildTree(): FileTreeNode[] {
    const nodes = new Map<string, FileTreeNode>()
    const root: FileTreeNode[] = []
    const attach = (node: FileTreeNode) => {
      const parent = parentOf(node.path)
      if (parent) nodes.get(parent)!.children!.push(node)
      else root.push(node)
    }
    const folderPaths = [...this.folders].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))
    for (const path of folderPaths) {
      const node: FileTreeNode = { name: baseName(path), type: 'folder', path, children: [] }
      nodes.set(path, node)
      attach(node)
    }
    for (const [path, f] of [...this.files].sort(([a], [b]) => a.localeCompare(b))) {
      if (!isNotePath(path)) continue
      attach({ name: baseName(path), type: 'file', path, mtime: f.mtime, size: f.content.length })
    }
    const order = (list: FileTreeNode[], key: string) => {
      list.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'folder' ? -1 : 1))
      const saved = this.ordering[key]
      if (saved) {
        // Saved names first in their saved order; anything unknown keeps its alphabetical place after them.
        const rank = (n: FileTreeNode) => { const i = saved.indexOf(n.name); return i === -1 ? Infinity : i }
        list.sort((a, b) => rank(a) - rank(b))
      }
      for (const n of list) if (n.children) order(n.children, n.path)
    }
    order(root, ROOT_ORDER_KEY)
    return root
  }

  async tree(): Promise<BackendResult<FileTreeResponse>> {
    const { [PINNED_KEY]: pinned = [], ...ordering } = this.ordering
    return ok({ tree: this.buildTree(), cachedAt: Date.now(), pinned: [...pinned], ordering: structuredClone(ordering) })
  }

  async read(path: string) {
    const f = this.files.get(path)
    if (!f) return fail(404, 'not-found', `File not found: ${path}`)
    return ok({ path, content: f.content, mtime: f.mtime })
  }

  async create(path: string, content: string) {
    if (!path) return fail(400, 'invalid', 'path required')
    if (unsafe(path)) return fail(500, 'server', 'Path traversal detected')
    if (this.files.has(path)) return fail(409, 'exists', `File already exists: ${path}`)
    this.ensureFolders(path)
    this.files.set(path, { content, mtime: this.clock() })
    return ok({ ok: true as const, path, content })
  }

  async update(path: string, content: string, opts?: { mtime?: number }) {
    if (!path) return fail(400, 'invalid', 'path required')
    if (unsafe(path)) return fail(500, 'server', 'Path traversal detected')
    const mtime = typeof opts?.mtime === 'number' && opts.mtime > 0 ? opts.mtime : this.clock()
    this.ensureFolders(path)
    this.files.set(path, { content, mtime })
    return ok({ ok: true as const, mtime })
  }

  async remove(path: string) {
    const f = this.files.get(path)
    if (!f) return fail(404, 'not-found', `File not found: ${path}`)
    this.files.delete(path)
    const id = `r${++this.seq}`
    this.bin.set(id, { id, fileName: baseName(path), originalPath: path, content: f.content, deletedAt: this.clock() })
    return ok({ ok: true })
  }

  async rename(oldPath: string, newPath: string) {
    if (!oldPath || !newPath) return fail(400, 'invalid', 'oldPath and newPath required')
    if (this.files.has(oldPath)) {
      const caseOnly = oldPath.toLowerCase() === newPath.toLowerCase()
      if (this.files.has(newPath) && !caseOnly) return fail(409, 'exists', 'File already exists')
      const f = this.files.get(oldPath)!
      this.files.delete(oldPath)
      this.ensureFolders(newPath)
      this.files.set(newPath, f)
      return ok({ ok: true })
    }
    if (this.folders.has(oldPath)) {
      if (this.folders.has(newPath) || this.files.has(newPath)) return fail(409, 'exists', 'File already exists')
      if (newPath.startsWith(oldPath + '/')) return fail(400, 'invalid', 'Cannot move a folder into itself')
      const prefix = oldPath + '/'
      for (const folder of [...this.folders]) {
        if (folder === oldPath || folder.startsWith(prefix)) {
          this.folders.delete(folder)
          this.folders.add(newPath + folder.slice(oldPath.length))
        }
      }
      for (const [p, f] of [...this.files]) {
        if (p.startsWith(prefix)) {
          this.files.delete(p)
          this.files.set(newPath + p.slice(oldPath.length), f)
        }
      }
      this.ensureFolders(newPath + '/x')
      return ok({ ok: true })
    }
    return fail(404, 'not-found', `Not found: ${oldPath}`)
  }

  async copy(items: CopyItem[], destFolder: string): Promise<BackendResult<CopyFilesResponse>> {
    if (!Array.isArray(items) || items.length === 0 || typeof destFolder !== 'string') {
      return fail(400, 'invalid', 'items and destFolder required')
    }
    const copied: CopyFilesResponse['copied'] = []
    const failed: NonNullable<CopyFilesResponse['failed']> = []
    const taken = (p: string) => this.files.has(p) || this.folders.has(p)
    const freeName = (name: string, isFile: boolean) => {
      const dot = isFile ? name.lastIndexOf('.') : -1
      const stem = dot > 0 ? name.slice(0, dot) : name
      const ext = dot > 0 ? name.slice(dot) : ''
      const at = (n: string) => (destFolder ? `${destFolder}/${n}` : n)
      if (!taken(at(name))) return at(name)
      let candidate = `${stem} copy${ext}`
      for (let n = 2; taken(at(candidate)); n++) candidate = `${stem} copy ${n}${ext}`
      return at(candidate)
    }
    for (const item of items) {
      if (item.type === 'file') {
        const src = this.files.get(item.path)
        if (!src) {
          failed.push({ path: item.path, error: `File not found: ${item.path}` })
          continue
        }
        const target = freeName(baseName(item.path), true)
        this.ensureFolders(target)
        this.files.set(target, { content: src.content, mtime: this.clock() })
        copied.push({ oldPath: item.path, newPath: target })
      } else {
        if (!this.folders.has(item.path)) {
          failed.push({ path: item.path, error: `Folder not found: ${item.path}` })
          continue
        }
        if (destFolder === item.path || destFolder.startsWith(item.path + '/')) {
          failed.push({ path: item.path, error: 'Cannot copy a folder into itself or a descendant' })
          continue
        }
        const target = freeName(baseName(item.path), false)
        const prefix = item.path + '/'
        this.folders.add(target)
        this.ensureFolders(target + '/x')
        for (const folder of [...this.folders]) if (folder.startsWith(prefix)) this.folders.add(target + folder.slice(item.path.length))
        for (const [p, f] of [...this.files]) if (p.startsWith(prefix)) this.files.set(target + p.slice(item.path.length), { ...f })
        copied.push({ oldPath: item.path, newPath: target })
      }
    }
    return ok({ ok: true as const, copied, ...(failed.length ? { failed } : {}) })
  }

  async mkdir(path: string) {
    if (!path) return fail(400, 'invalid', 'path required')
    if (unsafe(path)) return fail(500, 'server', 'Path traversal detected')
    this.folders.add(path)
    this.ensureFolders(path)
    return ok({ ok: true })
  }

  async rmdir(path: string) {
    if (!this.folders.has(path)) return fail(404, 'not-found', `Folder not found: ${path}`)
    const prefix = path + '/'
    const hasChildren = [...this.files.keys(), ...this.folders].some((p) => p.startsWith(prefix))
    if (hasChildren) return fail(409, 'conflict', 'Folder is not empty')
    this.folders.delete(path)
    return ok({ ok: true })
  }

  async manifest(): Promise<BackendResult<ManifestResponse>> {
    const notes: Record<string, { mtime: number }> = {}
    for (const [p, f] of this.files) if (isNotePath(p)) notes[p] = { mtime: f.mtime }
    return ok({ notes, generatedAt: Date.now(), vault: null })
  }

  order: NotesBackend['order'] = {
    get: async () => ok({ ordering: structuredClone(this.ordering) }),
    set: async (folderPath, order) => {
      this.ordering[folderPath === '' ? ROOT_ORDER_KEY : folderPath] = [...order]
      return ok({ ok: true })
    },
    setMany: async (folders) => {
      if (folders.length === 0) return fail(400, 'invalid', 'no folders to order')
      for (const { folderPath, order } of folders) this.ordering[folderPath === '' ? ROOT_ORDER_KEY : folderPath] = [...order]
      return ok({ ok: true })
    },
    pin: async (path, pinned) => {
      const rest = (this.ordering[PINNED_KEY] ?? []).filter((p) => p !== path)
      this.ordering[PINNED_KEY] = pinned ? [...rest, path] : rest
      return ok({ ok: true, pinned: this.ordering[PINNED_KEY] })
    },
  }

  private pluginChoices: Record<string, 'enabled' | 'disabled' | 'removed'> = {}
  pluginStates: NotesBackend['pluginStates'] = {
    get: async () => ok({ states: { ...this.pluginChoices } }),
    set: async (id, state) => {
      if (state === null) delete this.pluginChoices[id]
      else this.pluginChoices[id] = state
      return ok({ states: { ...this.pluginChoices } })
    },
  }

  recents: NotesBackend['recents'] = {
    get: async () => ok({ recents: [...this.recentPaths] }),
    set: async (recents) => {
      this.recentPaths = [...recents]
      return ok({ ok: true })
    },
  }

  recycle: NotesBackend['recycle'] = {
    list: async () => ok({ entries: [...this.bin.values()].map(({ content: _c, ...rest }) => rest as RecycleListEntry) }),
    read: async (id) => {
      const r = this.bin.get(id)
      return r ? ok({ content: r.content } as import('@/types/api').RecycleContentResponse) : fail(404, 'not-found', `Recycle entry not found: ${id}`)
    },
    write: async (id, content) => {
      const r = this.bin.get(id)
      if (!r) return fail(404, 'not-found', `Recycle entry not found: ${id}`)
      r.content = content
      return ok({ ok: true })
    },
    restore: async (id, conflict) => {
      const r = this.bin.get(id)
      if (!r) return fail(404, 'not-found', `Recycle entry not found: ${id}`)
      let target = r.originalPath
      if (this.files.has(target)) {
        if (conflict === 'fail') return fail(409, 'exists', 'File already exists')
        const stem = target.replace(/\.md$/, '')
        for (let n = 1; this.files.has(target); n++) target = `${stem} (restored ${n}).md`
      }
      this.ensureFolders(target)
      this.files.set(target, { content: r.content, mtime: this.clock() })
      this.bin.delete(id)
      return ok({ ok: true, restoredPath: target } as { restoredPath?: string })
    },
    remove: async (id) => {
      if (!this.bin.delete(id)) return fail(404, 'not-found', `Recycle entry not found: ${id}`)
      return ok({ ok: true })
    },
    empty: async () => {
      this.bin.clear()
      return ok({ ok: true })
    },
  }

  pluginData: NotesBackend['pluginData'] = {
    list: async (plugin) => {
      const entries = [...this.pluginValues]
        .map(([id, v]) => {
          const slash = id.indexOf('/')
          return { plugin: id.slice(0, slash), key: id.slice(slash + 1), mtime: v.mtime, size: v.content.length }
        })
        .filter((e) => !plugin || e.plugin === plugin)
        .sort((a, b) => (a.plugin === b.plugin ? a.key.localeCompare(b.key) : a.plugin.localeCompare(b.plugin)))
      return ok({ entries })
    },
    read: async (plugin, key) => {
      const v = this.pluginValues.get(`${plugin}/${key}`)
      return v ? ok({ plugin, key, content: v.content, mtime: v.mtime }) : fail(404, 'not-found', `No stored value ${plugin}/${key}`)
    },
    write: async (plugin, key, content, opts) => {
      if (!/^[a-z][a-z0-9-]{1,39}$/.test(plugin) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(key)) {
        return fail(400, 'invalid', 'Invalid plugin or key name')
      }
      const mtime = opts?.mtime ?? this.clock()
      this.pluginValues.set(`${plugin}/${key}`, { content, mtime })
      return ok({ ok: true as const, mtime })
    },
    remove: async (plugin, key) => {
      if (key === undefined) {
        for (const id of [...this.pluginValues.keys()]) if (id.startsWith(`${plugin}/`)) this.pluginValues.delete(id)
      } else {
        this.pluginValues.delete(`${plugin}/${key}`)
      }
      return ok({ ok: true })
    },
  }

  media: NotesBackend['media'] = {
    list: async () => ok({ entries: [...this.blobs.values()].map((b) => b.entry) }),
    read: async (filename) => {
      const b = this.blobs.get(filename)
      return b ? ok({ bytes: b.bytes, type: b.entry.type }) : fail(404, 'not-found', 'Media entry not found')
    },
    upload: async (form) => {
      const file = form.get('file')
      if (!(file instanceof Blob)) return fail(400, 'invalid', 'Failed to parse form data')
      const id = (form.get('id') as string | null) ?? `m${++this.seq}`
      const name = file instanceof File ? file.name : 'file'
      const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')) : ''
      const filename = `${id}${ext}`
      const bytes = new Uint8Array(await file.arrayBuffer()) as Uint8Array<ArrayBuffer>
      const entry: MediaEntry = { id, name, filename, type: file.type, size: bytes.length, uploadedAt: new Date(this.clock() * 1000).toISOString() }
      this.blobs.set(filename, { entry, bytes })
      return ok({ ok: true as const, entry })
    },
    replace: async (form) => {
      const id = form.get('id')
      const file = form.get('file')
      const found = [...this.blobs.values()].find((b) => b.entry.id === id)
      if (!found || !(file instanceof Blob)) return fail(404, 'not-found', 'Media entry not found')
      found.bytes = new Uint8Array(await file.arrayBuffer()) as Uint8Array<ArrayBuffer>
      found.entry.size = found.bytes.length
      return ok({ ok: true })
    },
    rename: async (id, newName) => {
      const found = [...this.blobs.values()].find((b) => b.entry.id === id)
      if (!found) return fail(404, 'not-found', 'Media entry not found')
      found.entry.name = newName
      return ok({ ok: true })
    },
    setEncryption: async (id, encryption) => {
      const found = [...this.blobs.values()].find((b) => b.entry.id === id)
      if (!found) return fail(404, 'not-found', 'Media entry not found')
      found.entry.encryption = encryption
      return ok({ ok: true })
    },
    remove: async (filename) => (this.blobs.delete(filename) ? ok({ ok: true }) : fail(404, 'not-found', 'Media entry not found')),
    url: mediaUrl,
  }
}
