import type { ConversionIO, RecycleItem } from './vaultConversion'
import type { Bytes } from './primitives'
import type { FileTreeNode } from '@/types'
import type {
  FileContent,
  MediaEntry,
  MediaListResponse,
  RecycleContentResponse,
  RecycleContentRequest,
} from '@/types/api'

/**
 * The real {@link ConversionIO}: plain `fetch` against the app's own routes.
 * Deliberately separate from `vaultConversion.ts` so the conversion logic can
 * be tested without a server.
 *
 * Every request uses `cache: 'no-store'` — a conversion reads each file's
 * *current* bytes, and a stale HTTP-cache hit would convert the wrong form.
 */

function flattenMdPaths(nodes: FileTreeNode[]): string[] {
  const out: string[] = []
  for (const n of nodes) {
    if (n.type === 'file' && n.path.endsWith('.md')) out.push(n.path)
    if (n.children) out.push(...flattenMdPaths(n.children))
  }
  return out
}

async function failure(res: Response, what: string): Promise<Error> {
  const body = (await res.json().catch(() => ({}))) as { error?: string }
  return new Error(`${what} failed (${res.status}${body.error ? `: ${body.error}` : ''})`)
}

export function createConversionIO(): ConversionIO {
  return {
    async listNotePaths() {
      const res = await fetch('/api/files?invalidate=1', { cache: 'no-store' })
      if (!res.ok) throw await failure(res, 'Listing notes')
      const { tree } = (await res.json()) as { tree: FileTreeNode[] }
      return flattenMdPaths(tree)
    },

    async readNote(path) {
      const res = await fetch(`/api/files?path=${encodeURIComponent(path)}`, { cache: 'no-store' })
      if (res.status === 404) return null
      if (!res.ok) throw await failure(res, `Reading ${path}`)
      const { content, mtime }: FileContent = await res.json()
      return { content, mtime }
    },

    async writeNote(path, content, mtime) {
      const res = await fetch('/api/files', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, content, mtime }),
      })
      if (!res.ok) throw await failure(res, `Writing ${path}`)
    },

    async listRecycle(): Promise<RecycleItem[]> {
      const res = await fetch('/api/recycle', { cache: 'no-store' })
      if (!res.ok) throw await failure(res, 'Listing the recycle bin')
      const { entries } = (await res.json()) as { entries: { id: string; fileName: string }[] }
      return entries.map((e) => ({ id: e.id, fileName: e.fileName }))
    },

    async readRecycle(id) {
      const res = await fetch(`/api/recycle?id=${encodeURIComponent(id)}`, { cache: 'no-store' })
      if (res.status === 404) return null
      if (!res.ok) throw await failure(res, 'Reading a deleted note')
      return ((await res.json()) as RecycleContentResponse).content
    },

    async writeRecycle(id, content) {
      const res = await fetch('/api/recycle', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, content } satisfies RecycleContentRequest),
      })
      if (!res.ok) throw await failure(res, 'Writing a deleted note')
    },

    async listAttachments() {
      const res = await fetch('/api/media/list', { cache: 'no-store' })
      if (!res.ok) throw await failure(res, 'Listing attachments')
      return ((await res.json()) as MediaListResponse).entries
    },

    async readAttachment(entry: MediaEntry) {
      const res = await fetch(`/api/media?path=${encodeURIComponent(entry.filename)}`, { cache: 'no-store' })
      if (res.status === 404) return null
      if (!res.ok) throw await failure(res, `Reading ${entry.name}`)
      return new Uint8Array(await res.arrayBuffer()) as Bytes
    },

    async writeAttachment(entry, bytes, encryption) {
      const form = new FormData()
      form.set('id', entry.id)
      // The declared type is kept as the original's, same as the upload path:
      // the server's stored `MediaEntry.type` is what's used for display.
      form.set('file', new Blob([bytes], { type: entry.type }), entry.name)
      if (encryption) {
        form.set('encWrappedKey', encryption.wrappedKey)
        form.set('encNoncePrefix', encryption.noncePrefix)
        form.set('encChunkSize', String(encryption.chunkSize))
        form.set('encPlaintextSize', String(encryption.plaintextSize))
        form.set('encGen', String(encryption.gen))
      }
      const res = await fetch('/api/media', { method: 'PUT', body: form })
      if (!res.ok) throw await failure(res, `Writing ${entry.name}`)
    },
  }
}
