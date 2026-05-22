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
  paths: string[]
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
      hydrated: false,
      hydrate: async () => {
        const localPathsAtStart = useRecentsStore.getState().paths
        try {
          const res = await fetch('/api/app-state/recents', { cache: 'no-store' })
          if (!res.ok) {
            set({ hydrated: true })
            return
          }
          const data = await res.json()
          const serverPaths = Array.isArray(data.recents)
            ? data.recents.filter((p: unknown): p is string => typeof p === 'string')
            : []
          const currentPaths = useRecentsStore.getState().paths
          const localChangedDuringHydrate = currentPaths !== localPathsAtStart
          if (serverPaths.length === 0 && currentPaths.length > 0) {
            set({ hydrated: true })
            await persistRecents(currentPaths)
            return
          }
          if (localChangedDuringHydrate) {
            const merged = [
              ...currentPaths,
              ...serverPaths.filter((path: string) => !currentPaths.includes(path)),
            ].slice(0, RECENTS_LIMIT)
            set({ paths: merged, hydrated: true })
            await persistRecents(merged)
            return
          }
          set({ paths: serverPaths.slice(0, RECENTS_LIMIT), hydrated: true })
        } catch {
          set({ hydrated: true })
        }
      },
      touch: (path) =>
        set((state) => {
          const paths = nextTouched(state.paths, path)
          void persistRecents(paths)
          return { paths }
        }),
      remove: (path) =>
        set((state) => {
          const paths = state.paths.filter((p) => p !== path && !p.startsWith(path + '/'))
          void persistRecents(paths)
          return { paths }
        }),
      rename: (oldPath, newPath) =>
        set((state) => {
          const paths = state.paths.map((p) => {
            if (p === oldPath) return newPath
            if (p.startsWith(oldPath + '/')) return newPath + p.slice(oldPath.length)
            return p
          })
          void persistRecents(paths)
          return { paths }
        }),
      clear: () => {
        void persistRecents([])
        set({ paths: [] })
      },
    }),
    {
      name: 'tinker-note:recents',
      partialize: (state) => ({ paths: state.paths }),
    }
  )
)
