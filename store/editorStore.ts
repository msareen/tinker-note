import { create } from 'zustand'
import type { HtmlMode, Tab, ViewMode } from '@/types'
import { useRecentsStore } from './recentsStore'
import { usePageStore } from './pageStore'

export interface ConflictState {
  path: string
  serverContent: string
  serverMtime: number
  localContent: string
}

export interface SelectedItem {
  path: string
  type: 'file' | 'folder'
}

export interface ClipboardState {
  items: SelectedItem[]
  mode: 'copy' | 'cut'
}

interface EditorStore {
  openTabs: Tab[]
  activeTabPath: string | null
  viewMode: ViewMode
  /** The mode for HTML notes; remembered separately from `viewMode` (`viewMode-html`). */
  htmlMode: HtmlMode
  sidebarOpen: boolean
  isLoadingFile: boolean
  isRevalidating: boolean
  conflict: ConflictState | null
  selectedItems: SelectedItem[]
  anchorItem: SelectedItem | null
  clipboard: ClipboardState | null
  moveSource: SelectedItem | null
  expandRequest: { paths: string[]; nonce: number }
  collapseRequest: { paths: string[]; nonce: number }

  openFile: (path: string, content: string, serverMtime?: number, isDirty?: boolean) => void
  closeTab: (path: string) => void
  markDirty: (path: string, content: string) => void
  markSaved: (path: string, serverMtime: number) => void
  updateTabContent: (path: string, content: string, serverMtime: number) => void
  setViewMode: (mode: ViewMode) => void
  setHtmlMode: (mode: HtmlMode) => void
  setSidebarOpen: (open: boolean) => void
  renameTab: (oldPath: string, newPath: string) => void
  setLoadingFile: (loading: boolean) => void
  setRevalidating: (v: boolean) => void
  setConflict: (c: ConflictState | null) => void
  setSelectedItems: (items: SelectedItem[]) => void
  toggleSelectedItem: (item: SelectedItem) => void
  setAnchorItem: (item: SelectedItem | null) => void
  setClipboard: (c: ClipboardState | null) => void
  clearClipboard: () => void
  startMove: (item: SelectedItem) => void
  cancelMove: () => void
  requestExpandPaths: (paths: string[]) => void
  clearExpandRequest: () => void
  requestCollapsePaths: (paths: string[]) => void
  clearCollapseRequest: () => void
}

function readStoredHtmlMode(): HtmlMode {
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem('viewMode-html') : null
    if (v === 'rendered' || v === 'edit' || v === 'source') return v
  } catch {
    /* no storage */
  }
  return 'rendered'
}

export const useEditorStore = create<EditorStore>((set, get) => ({
  openTabs: [],
  activeTabPath: null,
  viewMode: 'view',
  htmlMode: readStoredHtmlMode(),
  sidebarOpen: true,
  isLoadingFile: false,
  isRevalidating: false,
  conflict: null,
  selectedItems: [],
  anchorItem: null,
  clipboard: null,
  moveSource: null,
  expandRequest: { paths: [], nonce: 0 },
  collapseRequest: { paths: [], nonce: 0 },

  openFile: (path, content, serverMtime, isDirty = false) => {
    set({
      openTabs: [{ path, isDirty, content, serverMtime }],
      activeTabPath: path,
      isLoadingFile: false,
      selectedItems: [{ path, type: 'file' }],
      anchorItem: { path, type: 'file' }
    })
    useRecentsStore.getState().touch(path)
    // Opening a note leaves any full page (the marketplace) and shows the note.
    usePageStore.getState().close()
  },

  closeTab: (path) => {
    const { openTabs, activeTabPath } = get()
    const remaining = openTabs.filter((t) => t.path !== path)
    let nextActive = activeTabPath
    if (activeTabPath === path) {
      const idx = openTabs.findIndex((t) => t.path === path)
      nextActive = remaining[Math.min(idx, remaining.length - 1)]?.path ?? null
    }
    set({ openTabs: remaining, activeTabPath: nextActive })
  },

  markDirty: (path, content) => {
    set((state) => ({
      openTabs: state.openTabs.map((t) =>
        t.path === path ? { ...t, isDirty: true, content } : t
      ),
    }))
  },

  markSaved: (path, serverMtime) => {
    set((state) => ({
      openTabs: state.openTabs.map((t) =>
        t.path === path ? { ...t, isDirty: false, serverMtime } : t
      ),
    }))
  },

  updateTabContent: (path, content, serverMtime) => {
    set((state) => ({
      openTabs: state.openTabs.map((t) =>
        t.path === path ? { ...t, content, serverMtime, isDirty: false } : t
      ),
    }))
  },

  setViewMode: (mode) => set({ viewMode: mode }),
  setHtmlMode: (mode) => {
    set({ htmlMode: mode })
    try {
      localStorage.setItem('viewMode-html', mode)
    } catch {
      /* private mode: the choice just isn't remembered */
    }
  },
  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  setLoadingFile: (loading) => set({ isLoadingFile: loading }),
  setRevalidating: (v) => set({ isRevalidating: v }),
  setConflict: (c) => set({ conflict: c }),

  setSelectedItems: (items) => set({ selectedItems: items }),
  setAnchorItem: (item) => set({ anchorItem: item }),
  setClipboard: (c) => set({ clipboard: c }),
  clearClipboard: () => set({ clipboard: null }),
  startMove: (item) => set({ moveSource: item, selectedItems: [item] }),
  cancelMove: () => set({ moveSource: null }),
  toggleSelectedItem: (item) => {
    const { selectedItems } = get()
    const isSelected = selectedItems.some(i => i.path === item.path)
    const next = isSelected
      ? selectedItems.filter((i) => i.path !== item.path)
      : [...selectedItems, item]
    set({ selectedItems: next })
  },

  renameTab: (oldPath, newPath) => {
    set((state) => ({
      openTabs: state.openTabs.map((t) =>
        t.path === oldPath ? { ...t, path: newPath } : t
      ),
      activeTabPath: state.activeTabPath === oldPath ? newPath : state.activeTabPath,
      selectedItems: state.selectedItems.map(item =>
        item.path === oldPath ? { ...item, path: newPath } : item
      )
    }))
    useRecentsStore.getState().rename(oldPath, newPath)
  },

  requestExpandPaths: (paths) => {
    set((state) => ({
      expandRequest: { paths, nonce: state.expandRequest.nonce + 1 },
    }))
  },

  clearExpandRequest: () => {
    set((state) => {
      if (state.expandRequest.paths.length === 0) return state
      return { expandRequest: { paths: [], nonce: state.expandRequest.nonce } }
    })
  },

  requestCollapsePaths: (paths) => {
    set((state) => ({
      collapseRequest: { paths, nonce: state.collapseRequest.nonce + 1 },
    }))
  },

  clearCollapseRequest: () => {
    set((state) => {
      if (state.collapseRequest.paths.length === 0) return state
      return { collapseRequest: { paths: [], nonce: state.collapseRequest.nonce } }
    })
  },
}))
