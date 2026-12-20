/**
 * `NotesBackend`: everything above the network line depends on this, so a
 * second storage (Local mode, Phase 8) is another implementation rather than
 * a fork of every hook.
 *
 * Only the *notes domain* lives here: the tree, notes, folders, the recycle
 * bin, attachments and the manifest. Auth, vault key material, API keys, AI,
 * blog and share only exist when connected to a server and stay on direct
 * server calls.
 *
 * The backend transports opaque text. End-to-end encryption stays where it is:
 * callers encrypt before `create`/`update` and decrypt after `read`.
 */
import type {
  CopyFilesResponse,
  CopyItem,
  CreateFileResponse,
  FileContent,
  FileTreeResponse,
  MediaEntry,
  MediaListResponse,
  MediaUploadResponse,
  PluginDataContentResponse,
  PluginDataListResponse,
  PluginStatesResponse,
  RecycleContentResponse,
} from '@/types/api'
import type { ManifestResponse } from '@/lib/manifest'

/** Codes UI and sync logic branch on, mapped from the server's status + `error`. */
export type BackendErrorCode =
  | 'unauthorized' // 401: no or expired session
  | 'forbidden' // 403: signed in but not an approved member
  | 'not-found' // 404
  | 'exists' // 409: the target already exists
  | 'vault-encrypted' // 409: plaintext refused by an encrypted vault
  | 'stale-vault' // 409: envelope encrypted under a replaced key
  | 'no-vault' // 409: envelope for an account that has no vault
  | 'conflict' // any other 409 (e.g. "Folder is not empty")
  | 'invalid' // 400
  | 'unsupported' // the backend does not provide this operation
  | 'server' // anything else

export interface BackendSuccess<T> {
  ok: true
  status: number
  data: T
}

export interface BackendFailure {
  ok: false
  status: number
  code: BackendErrorCode
  /** The server's `error` string, or `HTTP <status>` when it sent none. */
  error: string
  /** The server's own `error` string; undefined when it sent none (callers then pick their own wording). */
  detail?: string
  /** The parsed response body (may carry extra fields, e.g. counts). */
  body: unknown
}

export type BackendResult<T> = BackendSuccess<T> | BackendFailure

/**
 * The server could not be reached. Extends `TypeError` on purpose: `fetch`
 * rejects with a `TypeError` on a network failure, and existing offline
 * handling tests for exactly that.
 */
export class OfflineError extends TypeError {
  constructor(message = 'Network request failed') {
    super(message)
    this.name = 'OfflineError'
  }
}

export function isOfflineError(err: unknown): boolean {
  return err instanceof TypeError
}

export interface BackendCapabilities {
  /** Where a content search runs: on the server, or locally over decrypted notes. */
  search: 'server' | 'local'
  media: boolean
  publish: boolean
  recycle: boolean
  /** Offline cache + mutation queue + manifest diff. */
  sync: boolean
  /** Accounts and end-to-end encryption (unlock gate, vault security, API keys). */
  vault: boolean
  /** Saved order and pinned items are stored by the backend. */
  ordering: boolean
  /** Per-vault storage for plugins (`.plugin-data/`). */
  pluginData: boolean
  /** The server can turn a note's print document into a PDF (`POST /api/export/pdf`). */
  pdfExport: boolean
}

export interface RecycleListEntry {
  id: string
  fileName: string
  [key: string]: unknown
}

export interface MediaRecord {
  bytes: Uint8Array<ArrayBuffer>
  type: string
}

export interface NotesBackend {
  kind: 'http' | 'local' | 'memory'
  capabilities: BackendCapabilities

  /** The whole tree (+ pinned and ordering). `invalidate` busts the server's cache. */
  tree(opts?: { invalidate?: boolean }): Promise<BackendResult<FileTreeResponse>>
  read(path: string, opts?: { noStore?: boolean }): Promise<BackendResult<FileContent>>
  /** Fails with `exists` when the path is taken. `placeAtTop` puts it first in its folder. */
  create(path: string, content: string, opts?: { placeAtTop?: boolean }): Promise<BackendResult<CreateFileResponse>>
  update(path: string, content: string, opts?: { mtime?: number }): Promise<BackendResult<{ ok: true; mtime: number }>>
  /** Moves to the recycle bin where the backend has one. */
  remove(path: string): Promise<BackendResult<unknown>>
  /** Rename and move. Fails with `exists` rather than overwriting. */
  rename(oldPath: string, newPath: string): Promise<BackendResult<unknown>>
  copy(items: CopyItem[], destFolder: string): Promise<BackendResult<CopyFilesResponse>>
  mkdir(path: string, opts?: { placeAtTop?: boolean }): Promise<BackendResult<unknown>>
  /** Only an empty folder can be removed. */
  rmdir(path: string): Promise<BackendResult<unknown>>
  /** `path → { mtime }` for the whole vault; drives sync and doubles as the health check. */
  manifest(): Promise<BackendResult<ManifestResponse>>

  recycle: {
    list(): Promise<BackendResult<{ entries: RecycleListEntry[] }>>
    read(id: string): Promise<BackendResult<RecycleContentResponse>>
    write(id: string, content: string): Promise<BackendResult<unknown>>
    restore(id: string, conflict: 'rename' | 'fail'): Promise<BackendResult<{ restoredPath?: string }>>
    remove(id: string): Promise<BackendResult<unknown>>
    empty(): Promise<BackendResult<unknown>>
  }

  /**
   * Plugin storage: opaque text per `(plugin, key)`. Like notes, the backend carries what it is given:
   * JSON for a plaintext vault, an envelope for an encrypted one — encryption stays with the caller
   * (`lib/plugins/storage.ts`). Where `capabilities.pluginData` is false every call is `unsupported`.
   */
  pluginData: {
    /** No `plugin` lists every value (no contents). */
    list(plugin?: string, opts?: { noStore?: boolean }): Promise<BackendResult<PluginDataListResponse>>
    read(plugin: string, key: string, opts?: { noStore?: boolean }): Promise<BackendResult<PluginDataContentResponse>>
    /** Keeps `opts.mtime` (seconds) as the value's time when given. */
    write(plugin: string, key: string, content: string, opts?: { mtime?: number }): Promise<BackendResult<{ ok: true; mtime: number }>>
    /** One value, or (no `key`) all of a plugin's data. Removing what isn't there succeeds. */
    remove(plugin: string, key?: string): Promise<BackendResult<unknown>>
  }

  media: {
    list(opts?: { noStore?: boolean }): Promise<BackendResult<MediaListResponse>>
    read(filename: string, opts?: { noStore?: boolean }): Promise<BackendResult<MediaRecord>>
    upload(form: FormData): Promise<BackendResult<MediaUploadResponse>>
    /** Replaces an attachment's bytes (+ `encryption` metadata) in place. */
    replace(form: FormData): Promise<BackendResult<unknown>>
    rename(id: string, newName: string): Promise<BackendResult<unknown>>
    setEncryption(id: string, encryption: NonNullable<MediaEntry['encryption']>): Promise<BackendResult<unknown>>
    remove(filename: string): Promise<BackendResult<unknown>>
    /** URL an `<img>`/`<audio>` element can load directly. */
    url(filename: string): string
  }

  /** Sidebar ordering and pins, kept per vault (`.app-state.json` on the server). */
  order: {
    /** Folder key (`''` is the root's saved key) → child names, plus pinned paths under `__pinned__`. */
    get(): Promise<BackendResult<{ ordering: Record<string, string[]> }>>
    /** Saves one folder's order. */
    set(folderPath: string, order: string[]): Promise<BackendResult<unknown>>
    /** Saves several folders' orders in one read-modify-write. */
    setMany(folders: { folderPath: string; order: string[] }[]): Promise<BackendResult<unknown>>
    pin(path: string, pinned: boolean): Promise<BackendResult<unknown>>
  }

  /** The marketplace's choices (which plugins are on), kept per vault where the backend has one. */
  pluginStates: {
    get(): Promise<BackendResult<PluginStatesResponse>>
    /** `null` forgets the choice, so the plugin's default applies again. */
    set(id: string, state: PluginStatesResponse['states'][string] | null): Promise<BackendResult<PluginStatesResponse>>
  }

  /** Recently opened notes, shared across devices. */
  recents: {
    get(): Promise<BackendResult<{ recents: string[] }>>
    set(recents: string[]): Promise<BackendResult<unknown>>
  }

  /** Local backends only: notifies when files change outside the app. */
  watch?(cb: () => void): () => void
}
