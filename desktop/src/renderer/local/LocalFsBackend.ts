import type { BackendCapabilities, BackendErrorCode, BackendResult, NotesBackend } from '@/lib/backend/types'
import type { FileContent } from '@/types'
import type { LocalCall, LocalCallResult } from '../../shared/ipc'

const STATUS: Record<string, number> = { 'not-found': 404, exists: 409, conflict: 409, invalid: 400, forbidden: 400, io: 500, 'no-workspace': 404 }
const CODE: Record<string, BackendErrorCode> = { 'not-found': 'not-found', exists: 'exists', conflict: 'conflict', invalid: 'invalid', forbidden: 'invalid', io: 'server', 'no-workspace': 'not-found' }

function toResult<T>(r: LocalCallResult): BackendResult<T> {
  if (r.ok) return { ok: true, status: 200, data: r.data as T }
  return { ok: false, status: STATUS[r.code] ?? 500, code: CODE[r.code] ?? 'server', error: r.error, detail: r.error, body: { error: r.error } }
}

const unsupported = (what: string): BackendResult<never> => ({ ok: false, status: 501, code: 'unsupported', error: `${what} is not available for local files`, body: { error: 'unsupported' } })

/**
 * `NotesBackend` over the main process's file service. Paths are relative to
 * the opened folder (or are the single opened file). The renderer never sees
 * an absolute path, and the main process checks every call against its grants.
 */
export class LocalFsBackend implements NotesBackend {
  readonly kind = 'local' as const
  readonly capabilities: BackendCapabilities = { search: 'local', media: false, publish: false, recycle: false, sync: false, vault: false, ordering: true, pluginData: false, pdfExport: false }

  constructor(private workspaceId: string) {}

  private call<T>(c: LocalCall): Promise<BackendResult<T>> {
    return window.tinkerDesktop.local.call(c).then((r) => toResult<T>(r))
  }

  tree = () => this.call<import('@/types/api').FileTreeResponse>({ op: 'tree' })
  read = (path: string) => this.call<FileContent>({ op: 'read', path })
  create = (path: string, content: string) => this.call<import('@/types/api').CreateFileResponse>({ op: 'create', path, content })
  update = (path: string, content: string, opts?: { mtime?: number }) => this.call<{ ok: true; mtime: number }>({ op: 'update', path, content, mtime: opts?.mtime })
  remove = (path: string) => this.call({ op: 'remove', path })
  rename = (oldPath: string, newPath: string) => this.call({ op: 'rename', oldPath, newPath })
  copy = (items: { path: string; type: 'file' | 'folder' }[], destFolder: string) => this.call<import('@/types/api').CopyFilesResponse>({ op: 'copy', items, destFolder })
  mkdir = (path: string) => this.call({ op: 'mkdir', path })
  rmdir = (path: string) => this.call({ op: 'rmdir', path })
  manifest = () => this.call<import('@/lib/manifest').ManifestResponse>({ op: 'manifest' })

  recycle = {
    list: async () => unsupported('The recycle bin'),
    read: async () => unsupported('The recycle bin'),
    write: async () => unsupported('The recycle bin'),
    restore: async () => unsupported('The recycle bin'),
    remove: async () => unsupported('The recycle bin'),
    empty: async () => unsupported('The recycle bin'),
  } as NotesBackend['recycle']

  /** Plugins store nothing in a plain folder (no vault to put it in); a plugin that needs it requires `pluginData`. */
  pluginData = {
    list: async () => unsupported('Plugin storage'),
    read: async () => unsupported('Plugin storage'),
    write: async () => unsupported('Plugin storage'),
    remove: async () => unsupported('Plugin storage'),
  } as NotesBackend['pluginData']

  media = {
    list: async () => ({ ok: true as const, status: 200, data: { entries: [] } }),
    read: async () => unsupported('Attachments'),
    upload: async () => unsupported('Uploading attachments'),
    replace: async () => unsupported('Attachments'),
    rename: async () => unsupported('Attachments'),
    setEncryption: async () => unsupported('Encryption'),
    remove: async () => unsupported('Attachments'),
    url: (filename: string) => `/${encodeURI(filename)}`,
  } as NotesBackend['media']

  order = {
    get: () => this.call<{ ordering: Record<string, string[]> }>({ op: 'orderGet' }),
    set: (folderPath: string, order: string[]) => this.call({ op: 'orderSet', folders: [{ folderPath, order }] }),
    setMany: (folders: { folderPath: string; order: string[] }[]) => this.call({ op: 'orderSet', folders }),
    pin: (path: string, pinned: boolean) => this.call({ op: 'pin', path, pinned }),
  }

  /** Which plugins are on is per-location and per-device here (no vault to keep it in): localStorage, keyed by the location. */
  pluginStates = {
    get: async () => {
      try {
        return { ok: true as const, status: 200, data: { states: JSON.parse(localStorage.getItem(`local-plugin-states:${this.workspaceId}`) ?? '{}') as Record<string, 'enabled' | 'disabled' | 'removed'> } }
      } catch {
        return { ok: true as const, status: 200, data: { states: {} } }
      }
    },
    set: async (id: string, state: 'enabled' | 'disabled' | 'removed' | null) => {
      const current = (await this.pluginStates.get()).data.states
      if (state === null) delete current[id]
      else current[id] = state
      localStorage.setItem(`local-plugin-states:${this.workspaceId}`, JSON.stringify(current))
      return { ok: true as const, status: 200, data: { states: current } }
    },
  }

  /** Recent notes are per-location and per-device: kept in localStorage, keyed by the location. */
  recents = {
    get: async () => {
      try {
        return { ok: true as const, status: 200, data: { recents: JSON.parse(localStorage.getItem(`local-recents:${this.workspaceId}`) ?? '[]') as string[] } }
      } catch {
        return { ok: true as const, status: 200, data: { recents: [] as string[] } }
      }
    },
    set: async (recents: string[]) => {
      localStorage.setItem(`local-recents:${this.workspaceId}`, JSON.stringify(recents.slice(0, 50)))
      return { ok: true as const, status: 200, data: {} }
    },
  }

  watch(cb: () => void): () => void {
    return window.tinkerDesktop.local.onChanged(() => cb())
  }
}
