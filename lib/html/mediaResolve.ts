/**
 * Lets an HTML note show the vault's attachments inside a frame whose CSP only
 * allows `data:` and `blob:` images. References are found in the source
 * (`media://name.png`, `/api/media?path=name.png`), fetched through the active
 * backend (decrypted when the vault is encrypted) and turned into `blob:` URLs.
 * Plaintext only ever lives in those blobs, never in IndexedDB.
 */
import { backend } from '@/lib/activeBackend'
import { decryptAttachmentDownload, isUnlocked } from '@/lib/crypto/keyring'
import { mediaFilenameFromUrl, mediaUrl } from '@/lib/backend/mediaUrl'

const MEDIA_REF = /(?:media:\/\/|\/api\/media\?path=)[^\s"'()<>,]+/g

/** Vault attachment references in the source, as written. */
export function findMediaRefs(source: string): string[] {
  return [...new Set(source.match(MEDIA_REF) ?? [])]
}

export function filenameOfRef(ref: string): string | null {
  if (ref.startsWith('media://')) {
    try {
      return decodeURIComponent(ref.slice('media://'.length))
    } catch {
      return null
    }
  }
  return mediaFilenameFromUrl(ref)
}

export interface MediaResolution {
  /** Synchronous lookup for `buildRenderCopy`. */
  resolve: (url: string) => string | null
  /** Revokes every blob URL created for this render. */
  dispose: () => void
}

export async function resolveMediaForRender(source: string): Promise<MediaResolution> {
  const map = new Map<string, string>()
  const created: string[] = []
  const entriesRes = await backend().media.list({ noStore: true }).catch(() => null)
  const entries = new Map((entriesRes && entriesRes.ok ? entriesRes.data.entries : []).map((e) => [e.filename, e]))

  await Promise.all(
    findMediaRefs(source).map(async (ref) => {
      const filename = filenameOfRef(ref)
      if (!filename) return
      try {
        const res = await backend().media.read(filename, { noStore: true })
        if (!res.ok) return
        const entry = entries.get(filename)
        let bytes = res.data.bytes
        if (entry?.encryption) {
          if (!isUnlocked()) return
          bytes = (await decryptAttachmentDownload(bytes, entry.encryption, entry.id)) as typeof bytes
        }
        const type = entry?.type || res.data.type || 'application/octet-stream'
        const url = URL.createObjectURL(new Blob([bytes], { type }))
        created.push(url)
        map.set(ref, url)
        map.set(mediaUrl(filename), url)
        map.set(`media://${filename}`, url)
      } catch {
        // An unreadable attachment simply doesn't show.
      }
    }),
  )

  return {
    resolve: (url) => map.get(url) ?? null,
    dispose: () => created.forEach((u) => URL.revokeObjectURL(u)),
  }
}
