import { create } from 'zustand'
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
    try {
      const res = await fetch('/api/media/list')
      if (!res.ok) {
        set({ loading: false, error: 'Failed to load media' })
        return
      }
      const { entries } = await res.json()
      set({ entries, loading: false })
    } catch (err) {
      set({ loading: false, error: err instanceof Error ? err.message : 'Unknown error' })
    }
  },

  invalidate: () => set({ entries: [] }),
}))
