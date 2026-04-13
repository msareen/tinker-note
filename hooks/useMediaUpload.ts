import { useCallback } from 'react'
import { useToast } from '@/store/toastStore'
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
        formData.append('file', file)

        try {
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
