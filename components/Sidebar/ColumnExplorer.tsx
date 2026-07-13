'use client'

import { useEffect, useRef, useState } from 'react'
import { RefreshCw, FilePlus, FolderPlus, FolderTree } from 'lucide-react'
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  useDroppable,
  pointerWithin,
  closestCenter,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import type { FileTreeNode } from '@/types'
import { getChildrenAtPath } from '@/lib/treeOrdering'
import { moveItemsIntoFolder } from '@/lib/treeMove'
import { useExplorerStore } from '@/store/explorerStore'
import { useEditorStore } from '@/store/editorStore'
import { useColumnResize } from '@/hooks/useColumnResize'
import ColumnRow from './ColumnRow'

const COL_PREFIX = '__col__:'

interface Props {
  tree: FileTreeNode[]
  pinned: string[]
  refresh: (silent?: boolean) => void
  applyMoveLocal: (oldPath: string, newPath: string, targetOrder: string[]) => void
  verifyOrSync: () => Promise<void>
  onNewFile: (parentPath?: string) => void
  onNewFolder: (parentPath?: string) => void
}

// Prefer a folder-row drop target over the column background it sits inside, so
// dropping on a folder moves *into that folder* rather than the parent column.
const collisionDetection: CollisionDetection = (args) => {
  const hits = pointerWithin(args)
  const rowHit = hits.find((h) => !String(h.id).startsWith(COL_PREFIX))
  if (rowHit) return [rowHit]
  if (hits.length > 0) return hits
  // Near-miss: snap to the closest column so a drop always lands somewhere.
  return closestCenter(args)
}

function ColumnBody({
  folderPath,
  children,
}: {
  folderPath: string
  children: React.ReactNode
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `${COL_PREFIX}${folderPath}` })
  return (
    <div
      ref={setNodeRef}
      className={`flex-1 overflow-y-auto py-1 transition-colors ${isOver ? 'bg-accent/5 ring-1 ring-inset ring-accent/40' : ''}`}
    >
      {children}
    </div>
  )
}

export default function ColumnExplorer({
  tree, pinned, refresh, applyMoveLocal, verifyOrSync, onNewFile, onNewFolder,
}: Props) {
  const { columnPath, activeChildByFolder, collapse } = useExplorerStore()
  const { getColumnWidth, handleResizeStart } = useColumnResize()
  const renameTab = useEditorStore((s) => s.renameTab)
  const selectedItems = useEditorStore((s) => s.selectedItems)
  const lastColumnRef = useRef<HTMLDivElement>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const pinnedSet = new Set(pinned)

  const mouseSensor = useSensor(MouseSensor, { activationConstraint: { distance: 5 } })
  const touchSensor = useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 10 } })
  const sensors = useSensors(mouseSensor, touchSensor)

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

  const handleDragStart = ({ active }: DragStartEvent) => setActiveId(active.id as string)

  const handleDragEnd = async ({ active, over }: DragEndEvent) => {
    setActiveId(null)
    if (!over) return
    const src = active.id as string
    const overId = String(over.id)
    const targetDir = overId.startsWith(COL_PREFIX) ? overId.slice(COL_PREFIX.length) : overId

    // Move the whole multi-selection when the dragged row is part of it.
    const selectedPaths = selectedItems.map((i) => i.path)
    const movingPaths =
      selectedPaths.includes(src) && selectedItems.length > 1 ? selectedPaths : [src]

    const { moved } = await moveItemsIntoFolder({
      tree,
      movingPaths,
      targetDir,
      applyMoveLocal,
      renameTab,
    })
    if (moved.length > 0) verifyOrSync()
  }

  const activeLabel = activeId ? activeId.split('/').pop()?.replace(/\.md$/, '') : null
  const multiCount =
    activeId && selectedItems.length > 1 && selectedItems.some((i) => i.path === activeId)
      ? selectedItems.length
      : 0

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
      <DndContext
        sensors={sensors}
        collisionDetection={collisionDetection}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
      >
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
                <ColumnBody folderPath={column.folderPath}>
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
                </ColumnBody>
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
        <DragOverlay>
          {activeLabel ? (
            <span className="inline-flex items-center gap-1.5 px-2 py-1 bg-[var(--bg)] border border-[var(--border)] rounded text-sm shadow-lg opacity-90">
              {activeLabel}
              {multiCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-accent text-white text-xs leading-none">
                  {multiCount}
                </span>
              )}
            </span>
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  )
}
