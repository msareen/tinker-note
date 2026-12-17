'use client'

import { createContext, useContext } from 'react'
import { lazyClient } from '@/lib/lazyClient'
import FileTree from '@/components/Sidebar/FileTree'
import ColumnExplorer from '@/components/Sidebar/ColumnExplorer'
import { useExplorerStore } from '@/store/explorerStore'
import { useVisibleTree } from './useVisibleTree'
import type { FileTreeNode } from '@/types'

const TreeAiDock = lazyClient(() => import('@/components/Editor/TreeAiDock'))

/**
 * What the file explorer needs from the app shell. The explorer is a plugin view, and a view's
 * `render()` takes no arguments, so the shell hands these over through this context instead.
 */
export interface ExplorerViewProps {
  tree: FileTreeNode[]
  pinned: string[]
  loading: boolean
  error: string | null
  refresh: (silent?: boolean) => Promise<void>
  applyReorderLocal: (folderPath: string, order: string[]) => void
  applyMoveLocal: (oldPath: string, newPath: string, targetOrder: string[]) => void
  verifyOrSync: () => Promise<void>
  onNewFile: (parentPath?: string) => void
  onNewFolder: (parentPath?: string) => void
}

const EMPTY: FileTreeNode[] = []

const ExplorerContext = createContext<ExplorerViewProps | null>(null)
export const ExplorerViewProvider = ExplorerContext.Provider

/** The sidebar's file tree (or column view) with its AI dock: exactly what the sidebar always held. */
export default function ExplorerView() {
  const p = useContext(ExplorerContext)
  const explorerExpanded = useExplorerStore((s) => s.expanded)
  const tree = useVisibleTree(p?.tree ?? EMPTY)
  if (!p) return null
  return (
    <>
      <div className="flex-1 overflow-y-auto py-2">
        {explorerExpanded ? (
          <ColumnExplorer
            tree={tree}
            pinned={p.pinned}
            refresh={p.refresh}
            applyReorderLocal={p.applyReorderLocal}
            applyMoveLocal={p.applyMoveLocal}
            verifyOrSync={p.verifyOrSync}
            onNewFile={p.onNewFile}
            onNewFolder={p.onNewFolder}
          />
        ) : (
          <FileTree
            tree={tree}
            pinned={p.pinned}
            loading={p.loading}
            error={p.error}
            refresh={p.refresh}
            applyReorderLocal={p.applyReorderLocal}
            applyMoveLocal={p.applyMoveLocal}
            verifyOrSync={p.verifyOrSync}
            onNewFile={p.onNewFile}
            onNewFolder={p.onNewFolder}
            showColumnToggle
          />
        )}
      </div>
      <TreeAiDock tree={p.tree} refreshTree={p.refresh} />
    </>
  )
}
