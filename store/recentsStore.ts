import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export const RECENTS_LIMIT = 5

function nextTouched(paths: string[], path: string): string[] {
  return [path, ...paths.filter((p) => p !== path)].slice(0, RECENTS_LIMIT)
}

let recentsPersistQueue = Promise.resolve()

async function persistRecents(paths: string[]): Promise<void> {
  recentsPersistQueue = recentsPersistQueue.catch(() => undefined).then(async () => {
    await fetch('/api/app-state/recents', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ recents: paths }),
    })
  })
  try {
    await recentsPersistQueue
  } catch {
    // Keep local persisted recents as the offline fallback.
  }
}

interface RecentsStore {
  paths: string[]       // live order, persisted to server on every touch
  displayPaths: string[] // frozen snapshot shown in sidebar; updates only on hydrate
  hydrated: boolean
  hydrate: () => Promise<void>
  touch: (path: string) => void
  remove: (path: string) => void
  rename: (oldPath: string, newPath: string) => void
  clear: () => void
}

export const useRecentsStore = create<RecentsStore>()(
  persist(
    (set) => ({
      paths: [],
      displayPaths: [],
      hydrated: false,
      hydrate: async () => {
        try {
          const res = await fetch('/api/app-state/recents', { cache: 'no-store' })
          if (!res.ok) {
            const current = useRecentsStore.getState().paths
            set({ displayPaths: current.slice(0, RECENTS_LIMIT), hydrated: true })
            return
          }
          const data = await res.json()
          const serverPaths: string[] = Array.isArray(data.recents)
            ? data.recents.filter((p: unknown): p is string => typeof p === 'string')
            : []
          const current = useRecentsStore.getState().paths
          if (serverPaths.length === 0 && current.length > 0) {
            set({ displayPaths: current.slice(0, RECENTS_LIMIT), hydrated: true })
            await persistRecents(current)
            return
          }
          const resolved = serverPaths.slice(0, RECENTS_LIMIT)
          set({ paths: resolved, displayPaths: resolved, hydrated: true })
        } catch {
          const current = useRecentsStore.getState().paths
          set({ displayPaths: current.slice(0, RECENTS_LIMIT), hydrated: true })
        }
      },
      touch: (path) =>
        set((state) => {
          const paths = nextTouched(state.paths, path)
          void persistRecents(paths)
          // displayPaths intentionally not updated — sidebar stays frozen until next hydrate
          return { paths }
        }),
      remove: (path) =>
        set((state) => {
          const paths = state.paths.filter((p) => p !== path && !p.startsWith(path + '/'))
          const displayPaths = state.displayPaths.filter((p) => p !== path && !p.startsWith(path + '/'))
          void persistRecents(paths)
          return { paths, displayPaths }
        }),
      rename: (oldPath, newPath) =>
        set((state) => {
          const remap = (p: string) => {
            if (p === oldPath) return newPath
            if (p.startsWith(oldPath + '/')) return newPath + p.slice(oldPath.length)
            return p
          }
          const paths = state.paths.map(remap)
          const displayPaths = state.displayPaths.map(remap)
          void persistRecents(paths)
          return { paths, displayPaths }
        }),
      clear: () => {
        void persistRecents([])
        set({ paths: [], displayPaths: [] })
      },
    }),
    {
      name: 'tinker-note:recents',
      partialize: (state) => ({ paths: state.paths }),
    }
  )
)
