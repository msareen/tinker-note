import { create } from 'zustand'

interface ExplorerStore {
  expanded: boolean
  /** Chain of drilled-into folder paths; columns rendered = columnPath.length + 1 (the root column). */
  columnPath: string[]
  /** folderKey('' | path) -> path of the child currently highlighted in that column. */
  activeChildByFolder: Record<string, string>
  toggleExpanded: () => void
  collapse: () => void
  /** Opens (or replaces) the column after `columnDepth` with `folderPath`'s children. */
  drillInto: (folderPath: string, columnDepth: number) => void
  /** Selects a leaf (file) in a column without opening a new column. */
  selectLeaf: (itemPath: string, columnDepth: number) => void
}

function loadExpanded(): boolean {
  if (typeof window === 'undefined') return false
  return localStorage.getItem('explorerExpanded') === 'true'
}

export const useExplorerStore = create<ExplorerStore>((set, get) => ({
  expanded: loadExpanded(),
  columnPath: [],
  activeChildByFolder: {},

  toggleExpanded: () => {
    const next = !get().expanded
    if (typeof window !== 'undefined') localStorage.setItem('explorerExpanded', String(next))
    set({ expanded: next })
  },

  collapse: () => {
    if (typeof window !== 'undefined') localStorage.setItem('explorerExpanded', 'false')
    set({ expanded: false })
  },

  drillInto: (folderPath, columnDepth) => {
    set((state) => {
      const columnKey = columnDepth === 0 ? '' : state.columnPath[columnDepth - 1]
      return {
        columnPath: [...state.columnPath.slice(0, columnDepth), folderPath],
        activeChildByFolder: { ...state.activeChildByFolder, [columnKey]: folderPath },
      }
    })
  },

  selectLeaf: (itemPath, columnDepth) => {
    set((state) => {
      const columnKey = columnDepth === 0 ? '' : state.columnPath[columnDepth - 1]
      return {
        columnPath: state.columnPath.slice(0, columnDepth),
        activeChildByFolder: { ...state.activeChildByFolder, [columnKey]: itemPath },
      }
    })
  },
}))
