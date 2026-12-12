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
  /** Closes every column deeper than `depth` (0 = back to the top level). */
  goToDepth: (depth: number) => void
  /** Closes the newest column. */
  goBack: () => void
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

  goToDepth: (depth) => {
    set((state) => {
      const keep = Math.max(0, Math.min(depth, state.columnPath.length))
      if (keep === state.columnPath.length) return state
      // The last open column no longer has a folder open beside it, so drop that folder's highlight.
      const columnKey = keep === 0 ? '' : state.columnPath[keep - 1]
      const { [columnKey]: _closed, ...activeChildByFolder } = state.activeChildByFolder
      return { columnPath: state.columnPath.slice(0, keep), activeChildByFolder }
    })
  },

  goBack: () => get().goToDepth(get().columnPath.length - 1),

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
