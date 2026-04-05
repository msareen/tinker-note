import { create } from 'zustand'

interface BlogStore {
  publishedPaths: Set<string>
  isLoaded: boolean
  fetch: () => Promise<void>
  setPublished: (path: string) => void
  setUnpublished: (path: string) => void
}

export const useBlogStore = create<BlogStore>((set) => ({
  publishedPaths: new Set(),
  isLoaded: false,

  fetch: async () => {
    try {
      const res = await fetch('/api/blog/status')
      if (!res.ok) return
      const { publishedPaths } = await res.json()
      set({ publishedPaths: new Set(publishedPaths as string[]), isLoaded: true })
    } catch {
      // silently fail — blog status is non-critical
    }
  },

  setPublished: (path) =>
    set((s) => ({ publishedPaths: new Set([...s.publishedPaths, path]) })),

  setUnpublished: (path) =>
    set((s) => {
      const next = new Set(s.publishedPaths)
      next.delete(path)
      return { publishedPaths: next }
    }),
}))
