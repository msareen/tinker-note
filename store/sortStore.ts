import { create } from 'zustand'

/**
 * How the sidebar orders each folder's children. `manual` is the vault's own
 * saved order (drag-and-drop, pins, new-notes-on-top) and is the default; every
 * other mode is a **local view** — it lives in localStorage on this device only
 * and never touches `.app-state.json`.
 */
export type SortMode = 'manual' | 'name-asc' | 'name-desc' | 'modified-desc' | 'modified-asc'

export const SORT_LABELS: Record<SortMode, string> = {
  'manual': 'Manual (custom order)',
  'name-asc': 'Name (A → Z)',
  'name-desc': 'Name (Z → A)',
  'modified-desc': 'Modified (newest first)',
  'modified-asc': 'Modified (oldest first)',
}

/** Compact form for the sidebar's "sorted view is on" badge, where there's
 *  room for a couple of characters and the full label lives in the tooltip. */
export const SORT_SHORT_LABELS: Record<SortMode, string> = {
  'manual': 'Manual',
  'name-asc': 'A → Z',
  'name-desc': 'Z → A',
  'modified-desc': 'Newest',
  'modified-asc': 'Oldest',
}

export const SORT_MODES = Object.keys(SORT_LABELS) as SortMode[]

const STORAGE_KEY = 'tree-sort-mode'

function isSortMode(value: unknown): value is SortMode {
  return typeof value === 'string' && (SORT_MODES as string[]).includes(value)
}

interface SortStore {
  mode: SortMode
  /** False until the stored preference has been read, so SSR and the first
   *  client render agree on `manual` and React doesn't hydrate-mismatch. */
  hydrated: boolean
  setMode: (mode: SortMode) => void
  hydrate: () => void
}

export const useSortStore = create<SortStore>((set) => ({
  mode: 'manual',
  hydrated: false,
  setMode: (mode) => {
    try {
      localStorage.setItem(STORAGE_KEY, mode)
    } catch {
      // Private mode / blocked storage — the choice just won't survive a reload.
    }
    set({ mode })
  },
  hydrate: () => {
    let stored: string | null = null
    try {
      stored = localStorage.getItem(STORAGE_KEY)
    } catch {
      // ignore
    }
    set({ mode: isSortMode(stored) ? stored : 'manual', hydrated: true })
  },
}))

/** Shown when a drag would reorder items while a sorted view is active. */
export const SORT_LOCK_MESSAGE =
  'Sorted view is on — right-click → Sort → Manual to rearrange by hand.'
