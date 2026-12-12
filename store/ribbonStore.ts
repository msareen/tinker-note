import { create } from 'zustand'

/**
 * Ribbon state that belongs to this device: which sidebar view is showing, and the
 * user's saved icon order. (The order moves into the vault in a later phase so every
 * device shows the same ribbon; the localStorage copy stays as the first-paint cache.)
 */
interface RibbonStore {
  /** Qualified id of the sidebar view shown; null until the user picks one. */
  activeView: string | null
  /** Saved ribbon order, qualified ids (see `lib/plugins/ribbonOrder.ts`). */
  order: string[]
  setActiveView: (id: string) => void
  setOrder: (order: string[]) => void
}

const VIEW_KEY = 'ribbon-active-view'
const ORDER_KEY = 'ribbon-order'

function read<T>(key: string, fallback: T, valid: (v: unknown) => v is T): T {
  if (typeof window === 'undefined') return fallback
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return fallback
    const value = JSON.parse(raw)
    return valid(value) ? value : fallback
  } catch {
    return fallback
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* storage full or blocked: the in-memory value still works for this session */
  }
}

const isString = (v: unknown): v is string => typeof v === 'string'
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(isString)

export const useRibbonStore = create<RibbonStore>((set) => ({
  activeView: read<string | null>(VIEW_KEY, null, (v): v is string | null => v === null || isString(v)),
  order: read<string[]>(ORDER_KEY, [], isStringArray),
  setActiveView: (activeView) => {
    write(VIEW_KEY, activeView)
    set({ activeView })
  },
  setOrder: (order) => {
    write(ORDER_KEY, order)
    set({ order })
  },
}))
