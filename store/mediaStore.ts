import { create } from 'zustand'
import { backend } from '@/lib/activeBackend'
import { invalidateMediaEntryCache } from '@/lib/crypto/mediaBlobCache'
import type { MediaEntry } from '@/types/api'

interface MediaStore {
  entries: MediaEntry[]
  loading: boolean
  error: string | null
  fetch: () => Promise<void>
  invalidate: () => void
}

export const useMediaStore = create<MediaStore>((set) => ({
  entries: [],
  loading: false,
  error: null,

  fetch: async () => {
    set({ loading: true, error: null })
    // Keeps lib/crypto/mediaBlobCache.ts's own lazy entry-metadata cache in
    // step — otherwise a rename/re-upload could leave it resolving a
    // filename's encryption metadata from before the change.
    invalidateMediaEntryCache()
    try {
      const res = await backend().media.list()
      if (!res.ok) {
        set({ loading: false, error: 'Failed to load media' })
        return
      }
      const { entries } = res.data
      set({ entries, loading: false })
    } catch (err) {
      set({ loading: false, error: err instanceof Error ? err.message : 'Unknown error' })
    }
  },

  invalidate: () => set({ entries: [] }),
}))
