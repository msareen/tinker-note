import { create } from 'zustand'
import type { Tab, ViewMode } from '@/types'

interface EditorStore {
  openTabs: Tab[]
  activeTabPath: string | null
  viewMode: ViewMode
  sidebarOpen: boolean
  isLoadingFile: boolean

  openFile: (path: string, content: string) => void
  closeTab: (path: string) => void
  markDirty: (path: string, content: string) => void
  markSaved: (path: string) => void
  setViewMode: (mode: ViewMode) => void
  setSidebarOpen: (open: boolean) => void
  renameTab: (oldPath: string, newPath: string) => void
  setLoadingFile: (loading: boolean) => void
}

export const useEditorStore = create<EditorStore>((set, get) => ({
  openTabs: [],
  activeTabPath: null,
  viewMode: 'view',
  sidebarOpen: true,
  isLoadingFile: false,

  openFile: (path, content) => {
    set({ openTabs: [{ path, isDirty: false, content }], activeTabPath: path, isLoadingFile: false })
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

  markSaved: (path) => {
    set((state) => ({
      openTabs: state.openTabs.map((t) =>
        t.path === path ? { ...t, isDirty: false } : t
      ),
    }))
  },

  setViewMode: (mode) => set({ viewMode: mode }),
  setSidebarOpen: (open) => set({ sidebarOpen: open }),
  setLoadingFile: (loading) => set({ isLoadingFile: loading }),
  renameTab: (oldPath, newPath) => {
    set((state) => ({
      openTabs: state.openTabs.map((t) =>
        t.path === oldPath ? { ...t, path: newPath } : t
      ),
      activeTabPath: state.activeTabPath === oldPath ? newPath : state.activeTabPath,
    }))
  },
}))
