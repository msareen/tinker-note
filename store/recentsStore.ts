import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export const RECENTS_LIMIT = 5

interface RecentsStore {
  paths: string[]
  touch: (path: string) => void
  remove: (path: string) => void
  rename: (oldPath: string, newPath: string) => void
  clear: () => void
}

export const useRecentsStore = create<RecentsStore>()(
  persist(
    (set) => ({
      paths: [],
      touch: (path) =>
        set((state) => ({
          paths: [path, ...state.paths.filter((p) => p !== path)].slice(0, RECENTS_LIMIT),
        })),
      remove: (path) =>
        set((state) => ({ paths: state.paths.filter((p) => p !== path) })),
      rename: (oldPath, newPath) =>
        set((state) => ({
          paths: state.paths.map((p) => (p === oldPath ? newPath : p)),
        })),
      clear: () => set({ paths: [] }),
    }),
    { name: 'tinker-note:recents' }
  )
)
