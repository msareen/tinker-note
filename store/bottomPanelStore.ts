import { create } from 'zustand'

/**
 * The shared panel under the editor: whether it is open, how tall, and which plugin view it shows.
 * Every `location: 'bottom'` view gets the same chrome (resize handle, view switcher); the terminal
 * is the first. Height is remembered per device.
 */
interface BottomPanelStore {
  open: boolean
  height: number
  /** Qualified id of the view shown; null = the first registered bottom view. */
  activeView: string | null
  setOpen: (open: boolean) => void
  setHeight: (height: number) => void
  /** Opens the panel on `viewId`. */
  show: (viewId: string) => void
  /** Closes the panel if it is showing `viewId`, otherwise shows it. */
  toggle: (viewId: string) => void
}

export const MIN_PANEL_HEIGHT = 120
const DEFAULT_HEIGHT = 260
const HEIGHT_KEY = 'bottom-panel-height'
// The terminal kept its own height before it became a plugin; honour what users already set.
const LEGACY_HEIGHT_KEY = 'terminal-panel-height'

function loadHeight(): number {
  if (typeof window === 'undefined') return DEFAULT_HEIGHT
  const saved = Number(localStorage.getItem(HEIGHT_KEY) ?? localStorage.getItem(LEGACY_HEIGHT_KEY))
  return Number.isFinite(saved) && saved >= MIN_PANEL_HEIGHT ? saved : DEFAULT_HEIGHT
}

export const useBottomPanelStore = create<BottomPanelStore>((set, get) => ({
  open: false,
  height: loadHeight(),
  activeView: null,
  setOpen: (open) => set({ open }),
  setHeight: (height) => {
    const h = Math.max(MIN_PANEL_HEIGHT, Math.round(height))
    try {
      localStorage.setItem(HEIGHT_KEY, String(h))
    } catch {
      /* storage blocked: the height still applies for this session */
    }
    set({ height: h })
  },
  show: (viewId) => set({ activeView: viewId, open: true }),
  toggle: (viewId) => {
    const { open, activeView } = get()
    if (open && activeView === viewId) set({ open: false })
    else set({ activeView: viewId, open: true })
  },
}))
