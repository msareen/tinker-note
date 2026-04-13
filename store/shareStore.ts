import { create } from 'zustand'

interface ShareStore {
  sharedPaths: Set<string>
  isLoaded: boolean
  fetch: () => Promise<void>
  setShared: (path: string) => void
  setUnshared: (path: string) => void
}

export const useShareStore = create<ShareStore>((set) => ({
  sharedPaths: new Set(),
  isLoaded: false,

  fetch: async () => {
    try {
      const res = await fetch('/api/share/status')
      if (!res.ok) return
      const { sharedPaths } = await res.json()
      set({ sharedPaths: new Set(sharedPaths as string[]), isLoaded: true })
    } catch {
      // silently fail — share status is non-critical
    }
  },

  setShared: (path) =>
    set((s) => ({ sharedPaths: new Set([...s.sharedPaths, path]) })),

  setUnshared: (path) =>
    set((s) => {
      const next = new Set(s.sharedPaths)
      next.delete(path)
      return { sharedPaths: next }
    }),
}))
