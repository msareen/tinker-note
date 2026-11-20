import { useCallback } from 'react'
import { useToast } from '@/store/toastStore'
import { encryptAttachmentUpload, isUnlocked } from '@/lib/crypto/keyring'
import type { Bytes } from '@/lib/crypto/primitives'
import type { MediaEntry, MediaUploadResponse } from '@/types/api'

const MEDIA_MIME_PREFIXES = ['image/', 'audio/', 'video/']
const HEIC_EXTENSION_RE = /\.(heic|heif)$/i

/** Build the markdown reference string to insert into a note for a given media entry. */
export function buildMarkdownRef(entry: MediaEntry): string {
  if (entry.type.startsWith('image/')) {
    return `![${entry.name}](media://${entry.filename})`
  }
  // Audio and video: link format — the markdown pipeline converts these to <audio>/<video> on render
  return `[${entry.name}](media://${entry.filename})`
}

export function useMediaUpload() {
  const toast = useToast()

  const uploadFiles = useCallback(
    async (
      files: File[],
      onSuccess?: (entry: MediaEntry, markdownRef: string) => void
    ): Promise<MediaEntry[]> => {
      const mediaFiles = files.filter((f) =>
        MEDIA_MIME_PREFIXES.some((prefix) => f.type.startsWith(prefix)) ||
        HEIC_EXTENSION_RE.test(f.name)
      )

      const uploaded: MediaEntry[] = []

      for (const file of mediaFiles) {
        const formData = new FormData()

        try {
          // Encrypt client-side whenever the vault is unlocked — a plaintext
          // vault (or the pre-vault, pre-Phase-1 case) uploads the file
          // unchanged, same opt-in-per-user pattern as note content.
          if (isUnlocked()) {
            const plaintext = new Uint8Array(await file.arrayBuffer()) as Bytes
            const mediaId = crypto.randomUUID()
            const { ciphertext, meta } = await encryptAttachmentUpload(plaintext, mediaId)
            // The server never inspects file bytes for its MIME/HEIC checks
            // (see app/api/media/upload/route.ts) — only the declared type
            // and filename, which we deliberately keep as the ORIGINAL
            // file's, not "application/octet-stream", so those checks (and
            // the stored MediaEntry.type used for display) still reflect
            // what the attachment actually is once decrypted.
            formData.append('file', new Blob([ciphertext], { type: file.type }), file.name)
            formData.append('mediaId', mediaId)
            formData.append('encWrappedKey', meta.wrappedKey)
            formData.append('encNoncePrefix', meta.noncePrefix)
            formData.append('encChunkSize', String(meta.chunkSize))
            formData.append('encPlaintextSize', String(meta.plaintextSize))
            formData.append('encGen', String(meta.gen))
          } else {
            formData.append('file', file)
          }

          const res = await fetch('/api/media/upload', { method: 'POST', body: formData })
          const data = (await res.json()) as MediaUploadResponse | { error: string }

          if (!res.ok || !('entry' in data)) {
            toast.error(`Failed to upload ${file.name}: ${'error' in data ? data.error : 'Unknown error'}`)
            continue
          }

          const { entry } = data
          const mdRef = buildMarkdownRef(entry)
          uploaded.push(entry)
          onSuccess?.(entry, mdRef)
        } catch (err) {
          toast.error(`Failed to upload ${file.name}: ${err instanceof Error ? err.message : 'Network error'}`)
        }
      }

      return uploaded
    },
    [toast]
  )

  return { uploadFiles }
}
