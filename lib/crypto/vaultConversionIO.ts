import type { ConversionIO, PluginValueRef, RecycleItem } from './vaultConversion'
import { backend } from '@/lib/activeBackend'
import type { BackendFailure } from '@/lib/backend/types'
import type { Bytes } from './primitives'
import type { FileTreeNode } from '@/types'
import type {
  FileContent,
  MediaEntry,
  MediaListResponse,
  RecycleContentResponse,
  RecycleContentRequest,
} from '@/types/api'
import { isNotePath } from '@/lib/fileTypes'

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
    if (n.type === 'file' && isNotePath(n.path)) out.push(n.path)
    if (n.children) out.push(...flattenMdPaths(n.children))
  }
  return out
}

function failure(res: BackendFailure, what: string): Error {
  return new Error(`${what} failed (${res.status}${res.detail ? `: ${res.detail}` : ''})`)
}

export function createConversionIO(): ConversionIO {
  return {
    async listNotePaths() {
      const res = await backend().tree({ invalidate: true })
      if (!res.ok) throw failure(res, 'Listing notes')
      return flattenMdPaths(res.data.tree)
    },

    async readNote(path) {
      const res = await backend().read(path, { noStore: true })
      if (res.status === 404) return null
      if (!res.ok) throw failure(res, `Reading ${path}`)
      const { content, mtime }: FileContent = res.data
      return { content, mtime }
    },

    async writeNote(path, content, mtime) {
      const res = await backend().update(path, content, { mtime })
      if (!res.ok) throw failure(res, `Writing ${path}`)
    },

    async listRecycle(): Promise<RecycleItem[]> {
      const res = await backend().recycle.list()
      if (!res.ok) throw failure(res, 'Listing the recycle bin')
      const { entries } = res.data
      return entries.map((e) => ({ id: e.id, fileName: e.fileName }))
    },

    async readRecycle(id) {
      const res = await backend().recycle.read(id)
      if (res.status === 404) return null
      if (!res.ok) throw failure(res, 'Reading a deleted note')
      return res.data.content
    },

    async writeRecycle(id, content) {
      const res = await backend().recycle.write(id, content)
      if (!res.ok) throw failure(res, 'Writing a deleted note')
    },

    async listPluginData(): Promise<PluginValueRef[]> {
      const res = await backend().pluginData.list()
      if (!res.ok) throw failure(res, 'Listing plugin data')
      return res.data.entries.map((e) => ({ plugin: e.plugin, key: e.key }))
    },

    async readPluginData(ref) {
      const res = await backend().pluginData.read(ref.plugin, ref.key, { noStore: true })
      if (res.status === 404) return null
      if (!res.ok) throw failure(res, `Reading ${ref.plugin}/${ref.key}`)
      return { content: res.data.content, mtime: res.data.mtime }
    },

    async writePluginData(ref, content, mtime) {
      const res = await backend().pluginData.write(ref.plugin, ref.key, content, { mtime })
      if (!res.ok) throw failure(res, `Writing ${ref.plugin}/${ref.key}`)
    },

    async listAttachments() {
      const res = await backend().media.list({ noStore: true })
      if (!res.ok) throw failure(res, 'Listing attachments')
      return res.data.entries
    },

    async readAttachment(entry: MediaEntry) {
      const res = await backend().media.read(entry.filename, { noStore: true })
      if (res.status === 404) return null
      if (!res.ok) throw failure(res, `Reading ${entry.name}`)
      return res.data.bytes as Bytes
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
      const res = await backend().media.replace(form)
      if (!res.ok) throw failure(res, `Writing ${entry.name}`)
    },
  }
}
