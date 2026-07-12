'use client'

import { useEffect, useRef } from 'react'
import { RefreshCw, FilePlus, FolderPlus, FolderTree } from 'lucide-react'
import type { FileTreeNode } from '@/types'
import { getChildrenAtPath } from '@/lib/treeOrdering'
import { useExplorerStore } from '@/store/explorerStore'
import { useColumnResize } from '@/hooks/useColumnResize'
import ColumnRow from './ColumnRow'

interface Props {
  tree: FileTreeNode[]
  pinned: string[]
  refresh: (silent?: boolean) => void
  onNewFile: (parentPath?: string) => void
  onNewFolder: (parentPath?: string) => void
}

export default function ColumnExplorer({ tree, pinned, refresh, onNewFile, onNewFolder }: Props) {
  const { columnPath, activeChildByFolder, collapse } = useExplorerStore()
  const { getColumnWidth, handleResizeStart } = useColumnResize()
  const lastColumnRef = useRef<HTMLDivElement>(null)
  const pinnedSet = new Set(pinned)

  const columns: { folderPath: string; nodes: FileTreeNode[] }[] = [
    { folderPath: '', nodes: getChildrenAtPath(tree, '') ?? [] },
  ]
  for (const folderPath of columnPath) {
    const nodes = getChildrenAtPath(tree, folderPath)
    if (nodes === null) break
    columns.push({ folderPath, nodes })
  }

  useEffect(() => {
    lastColumnRef.current?.scrollIntoView({ inline: 'end', behavior: 'smooth' })
  }, [columns.length])

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border)]">
        <span className="text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)]">Files</span>
        <div className="flex items-center gap-1.5">
          <button
            className="p-1 rounded hover:bg-[var(--tab-hover)] text-[var(--accent)]"
            onClick={collapse}
            title="Collapse folder view"
          >
            <FolderTree size={13} />
          </button>
          <button
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--border)] hover:bg-[var(--tab-hover)] text-[var(--icon)] hover:text-[var(--fg)] text-xs"
            onClick={() => refresh()}
            title="Refresh file tree"
          >
            <RefreshCw size={13} />
            Refresh
          </button>
        </div>
      </div>
      <div className="border-b border-[var(--border)]">
        <button
          className="flex items-center gap-2 w-full px-3 py-1.5 text-sm font-semibold text-[var(--icon)] hover:bg-[var(--tab-hover)] hover:text-[var(--fg)]"
          onClick={() => onNewFile()}
        >
          <FilePlus size={14} />
          New File
        </button>
        <button
          className="flex items-center gap-2 w-full px-3 py-1.5 text-sm font-semibold text-[var(--icon)] hover:bg-[var(--tab-hover)] hover:text-[var(--fg)]"
          onClick={() => onNewFolder()}
        >
          <FolderPlus size={14} />
          New Folder
        </button>
      </div>
      <div className="flex flex-1 overflow-x-auto overflow-y-hidden">
        {columns.map((column, i) => {
          const activeChild = activeChildByFolder[column.folderPath]
          return (
            <div
              key={column.folderPath || '__root__'}
              ref={i === columns.length - 1 ? lastColumnRef : undefined}
              className="relative flex flex-col shrink-0 border-r border-[var(--border)]"
              style={{ width: `${getColumnWidth(i)}px` }}
            >
              <div className="flex-1 overflow-y-auto py-1">
                {column.nodes.map((node) => (
                  <ColumnRow
                    key={node.path}
                    node={node}
                    columnNodes={column.nodes}
                    columnDepth={i}
                    isActive={activeChild === node.path}
                    isPinned={pinnedSet.has(node.path)}
                    onRefresh={refresh}
                    onNewFile={onNewFile}
                    onNewFolder={onNewFolder}
                  />
                ))}
              </div>
              <div
                className="absolute -right-1.5 top-0 bottom-0 w-3 cursor-col-resize z-20 group"
                onMouseDown={handleResizeStart(i)}
              >
                <div className="mx-auto w-0.5 h-full bg-[var(--accent)] opacity-0 group-hover:opacity-50 transition-opacity" />
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
