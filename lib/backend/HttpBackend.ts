/**
 * `NotesBackend` over the REST API. This is the only module allowed to call
 * `/api/files`, `/api/folders`, `/api/recycle`, `/api/media`, `/api/order`, `/api/plugin-data`, `/api/app-state/plugins` or
 * `/api/app-state/recents`
 * (enforced by `lib/backend/boundary.test.ts`).
 *
 * Failures are returned, not thrown, so callers branch on `code`. A network
 * failure throws {@link OfflineError} (a `TypeError`, like `fetch` itself).
 */
import type { ManifestResponse } from '@/lib/manifest'
import type { CopyFilesResponse, FileContent, FileTreeResponse } from '@/types/api'
import { mediaUrl } from './mediaUrl'
import {
  OfflineError,
  type BackendCapabilities,
  type BackendErrorCode,
  type BackendResult,
  type NotesBackend,
} from './types'

export function classifyFailure(status: number, error: string): BackendErrorCode {
  if (status === 401) return 'unauthorized'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not-found'
  if (status === 400) return 'invalid'
  if (status === 409) {
    if (error === 'vault-encrypted' || error === 'stale-vault' || error === 'no-vault') return error
    if (/exists/i.test(error)) return 'exists'
    return 'conflict'
  }
  return 'server'
}

async function parseJson(res: Response): Promise<unknown> {
  return res.json().catch(() => null)
}

async function toResult<T>(res: Response, read: (res: Response) => Promise<T>): Promise<BackendResult<T>> {
  if (res.ok) return { ok: true, status: res.status, data: await read(res) }
  const body = await parseJson(res)
  const message = (body as { error?: unknown } | null)?.error
  const detail = typeof message === 'string' ? message : undefined
  const error = detail ?? `HTTP ${res.status}`
  return { ok: false, status: res.status, code: classifyFailure(res.status, error), error, detail, body }
}

async function send(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init)
  } catch (err) {
    if (err instanceof TypeError) throw new OfflineError(err.message)
    throw err
  }
}

function json<T = unknown>(url: string, init?: RequestInit): Promise<BackendResult<T>> {
  return send(url, init).then((res) => toResult(res, (r) => parseJson(r) as Promise<T>))
}

function jsonBody(method: string, payload: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }
}

const enc = encodeURIComponent
const NO_STORE: RequestInit = { cache: 'no-store' }

export const httpCapabilities: BackendCapabilities = {
  search: 'local', // an encrypted vault is searched in the browser; plaintext search stays a server route
  media: true,
  publish: true,
  recycle: true,
  sync: true,
  vault: true,
  ordering: true,
  pluginData: true,
  pdfExport: true,
}

export function createHttpBackend(): NotesBackend {
  return {
    kind: 'http',
    capabilities: httpCapabilities,

    tree: (opts) => json<FileTreeResponse>(opts?.invalidate ? '/api/files?invalidate=1' : '/api/files', NO_STORE),
    read: (path, opts) => json<FileContent>(`/api/files?path=${enc(path)}`, opts?.noStore ? NO_STORE : undefined),
    create: (path, content, opts) =>
      json('/api/files', jsonBody('POST', opts?.placeAtTop === undefined ? { path, content } : { path, content, placeAtTop: opts.placeAtTop })),
    update: (path, content, opts) => json('/api/files', jsonBody('PUT', { path, content, mtime: opts?.mtime })),
    remove: (path) => json(`/api/files?path=${enc(path)}`, { method: 'DELETE' }),
    rename: (oldPath, newPath) => json('/api/files/rename', jsonBody('POST', { oldPath, newPath })),
    copy: (items, destFolder) => json<CopyFilesResponse>('/api/files/copy', jsonBody('POST', { items, destFolder })),
    mkdir: (path, opts) =>
      json('/api/folders', jsonBody('POST', opts?.placeAtTop === undefined ? { path } : { path, placeAtTop: opts.placeAtTop })),
    rmdir: (path) => json(`/api/folders?path=${enc(path)}`, { method: 'DELETE' }),
    manifest: () => json<ManifestResponse>('/api/manifest'),

    recycle: {
      list: () => json('/api/recycle', NO_STORE),
      read: (id) => json(`/api/recycle?id=${enc(id)}`, NO_STORE),
      write: (id, content) => json('/api/recycle', jsonBody('PUT', { id, content })),
      restore: (id, conflict) => json('/api/recycle/restore', jsonBody('POST', { id, conflict })),
      remove: (id) => json(`/api/recycle?id=${enc(id)}`, { method: 'DELETE' }),
      empty: () => json('/api/recycle?all=1', { method: 'DELETE' }),
    },

    order: {
      get: () => json('/api/order', NO_STORE),
      set: (folderPath, order) => json('/api/order', jsonBody('PUT', { folderPath, order })),
      setMany: (folders) => json('/api/order', jsonBody('PUT', { folders })),
      pin: (path, pinned) => json('/api/order/pin', jsonBody('PUT', { path, pinned })),
    },

    pluginStates: {
      get: () => json('/api/app-state/plugins', NO_STORE),
      set: (id, state) => json('/api/app-state/plugins', jsonBody('PUT', { id, state })),
    },

    recents: {
      get: () => json('/api/app-state/recents', NO_STORE),
      set: (recents) => json('/api/app-state/recents', jsonBody('PUT', { recents })),
    },

    pluginData: {
      list: (plugin, opts) => json(plugin ? `/api/plugin-data?plugin=${enc(plugin)}` : '/api/plugin-data', opts?.noStore ? NO_STORE : undefined),
      read: (plugin, key, opts) => json(`/api/plugin-data?plugin=${enc(plugin)}&key=${enc(key)}`, opts?.noStore ? NO_STORE : undefined),
      write: (plugin, key, content, opts) => json('/api/plugin-data', jsonBody('PUT', { plugin, key, content, mtime: opts?.mtime })),
      remove: (plugin, key) => json(`/api/plugin-data?plugin=${enc(plugin)}${key === undefined ? '' : `&key=${enc(key)}`}`, { method: 'DELETE' }),
    },

    media: {
      list: (opts) => json('/api/media/list', opts?.noStore ? NO_STORE : undefined),
      read: async (filename, opts) => {
        const res = await send(mediaUrl(filename), opts?.noStore ? NO_STORE : undefined)
        return toResult(res, async (r) => ({
          bytes: new Uint8Array(await r.arrayBuffer()) as Uint8Array<ArrayBuffer>,
          type: r.headers.get('content-type') ?? '',
        }))
      },
      upload: (form) => json('/api/media/upload', { method: 'POST', body: form }),
      replace: (form) => json('/api/media', { method: 'PUT', body: form }),
      rename: (id, newName) => json('/api/media', jsonBody('PATCH', { id, newName })),
      setEncryption: (id, encryption) => json('/api/media', jsonBody('PATCH', { id, encryption })),
      remove: (filename) => json(mediaUrl(filename), { method: 'DELETE' }),
      url: mediaUrl,
    },
  }
}
