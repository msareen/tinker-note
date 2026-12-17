'use client'

import ExplorerHeader from '@/components/Sidebar/ExplorerHeader'
import ExplorerBreadcrumbs from '@/components/Sidebar/ExplorerBreadcrumbs'
import { useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw, FilePlus, FolderPlus, FolderTree } from 'lucide-react'
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  useDroppable,
  useDndContext,
  pointerWithin,
  closestCenter,
  MeasuringStrategy,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import type { FileTreeNode } from '@/types'
import { getChildrenAtPath } from '@/lib/treeOrdering'
import { moveItemsIntoFolder } from '@/lib/treeMove'
import { offlineRenameFile } from '@/lib/backend/sync/offlineMutations'
import { snapCenterToCursor } from '@/lib/dndModifiers'
import { useExplorerStore } from '@/store/explorerStore'
import { useSortStore, SORT_LOCK_MESSAGE } from '@/store/sortStore'
import { useToast } from '@/store/toastStore'
import { sortTree } from '@/lib/treeSort'
import { useEditorStore } from '@/store/editorStore'
import { useColumnResize } from '@/hooks/useColumnResize'
import ColumnRow from './ColumnRow'
import ContextMenu from './ContextMenu'
import SortBadge from './SortBadge'
import { backend } from '@/lib/activeBackend'
import { stripNoteExtension } from '@/lib/fileTypes'
import { Presence } from '@/lib/presence'

const COL_PREFIX = '__col__:'
const GAP_PREFIX = '__gap__:'

function decodeGapId(id: string): { parentPath: string; index: number } | null {
  if (!id.startsWith(GAP_PREFIX)) return null
  const rest = id.slice(GAP_PREFIX.length)
  const lastColon = rest.lastIndexOf(':')
  if (lastColon === -1) return null
  const index = parseInt(rest.slice(lastColon + 1), 10)
  return isNaN(index) ? null : { parentPath: rest.slice(0, lastColon), index }
}

function computeNewOrder(
  siblings: FileTreeNode[],
  draggedPath: string,
  insertIndex: number,
): string[] {
  const names = siblings.map((n) => n.name)
  const draggedName = draggedPath.split('/').pop()!
  const filtered = names.filter((n) => n !== draggedName)
  const origIdx = names.indexOf(draggedName)
  const adj = Math.max(
    0,
    Math.min(origIdx < insertIndex ? insertIndex - 1 : insertIndex, filtered.length),
  )
  filtered.splice(adj, 0, draggedName)
  return filtered
}

// An insertion slot between two rows in a column. Shows a clear caret + bar on
// hover so the exact drop position is obvious before releasing, mirroring the
// tree view's drop gaps.
function ColumnDropGap({ parentPath, index }: { parentPath: string; index: number }) {
  const { setNodeRef, isOver } = useDroppable({ id: `${GAP_PREFIX}${parentPath}:${index}` })
  const { active } = useDndContext()
  const dragging = active != null
  return (
    <div
      ref={setNodeRef}
      className={`relative mx-1 flex items-center ${dragging ? 'h-3.5' : 'h-0.5'}`}
    >
      {isOver ? (
        <div className="flex w-full items-center gap-1 px-1">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-accent shadow-[0_0_0_2px_var(--accent)]" />
          <span className="h-[3px] flex-1 rounded-full bg-accent" />
        </div>
      ) : (
        <div
          className={`w-full rounded-full transition-all duration-100 ${
            dragging ? 'h-[2px] bg-accent/40' : 'opacity-0'
          }`}
        />
      )}
    </div>
  )
}

interface Props {
  tree: FileTreeNode[]
  pinned: string[]
  refresh: (silent?: boolean) => void
  applyReorderLocal: (folderPath: string, order: string[]) => void
  applyMoveLocal: (oldPath: string, newPath: string, targetOrder: string[]) => void
  verifyOrSync: () => Promise<void>
  onNewFile: (parentPath?: string) => void
  onNewFolder: (parentPath?: string) => void
}

// Landing priority: an insertion gap (reorder / drop-between) wins over a folder
// row (drop-into), which in turn wins over the column background it sits inside.
const collisionDetection: CollisionDetection = (args) => {
  const hits = pointerWithin(args)
  const gapHit = hits.find((h) => String(h.id).startsWith(GAP_PREFIX))
  if (gapHit) return [gapHit]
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
  tree, pinned, refresh, applyReorderLocal, applyMoveLocal, verifyOrSync, onNewFile, onNewFolder,
}: Props) {
  const { columnPath, activeChildByFolder, collapse, goToDepth, goBack } = useExplorerStore()
  const { getColumnWidth, handleResizeStart } = useColumnResize()
  const renameTab = useEditorStore((s) => s.renameTab)
  const selectedItems = useEditorStore((s) => s.selectedItems)
  const toast = useToast()
  const sortMode = useSortStore((s) => s.mode)
  const hydrateSort = useSortStore((s) => s.hydrate)
  // Same local lens as the tree view — display only, never written back.
  const sorted = sortMode !== 'manual'
  const viewTree = useMemo(() => sortTree(tree, sortMode), [tree, sortMode])
  const lastColumnRef = useRef<HTMLDivElement>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [sortMenu, setSortMenu] = useState<{ x: number; y: number } | null>(null)
  const pinnedSet = new Set(pinned)

  const mouseSensor = useSensor(MouseSensor, { activationConstraint: { distance: 5 } })
  const touchSensor = useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 10 } })
  const sensors = useSensors(mouseSensor, touchSensor)

  const columns: { folderPath: string; nodes: FileTreeNode[] }[] = [
    { folderPath: '', nodes: getChildrenAtPath(viewTree, '') ?? [] },
  ]
  for (const folderPath of columnPath) {
    const nodes = getChildrenAtPath(viewTree, folderPath)
    if (nodes === null) break
    columns.push({ folderPath, nodes })
  }

  useEffect(() => { hydrateSort() }, [hydrateSort])

  // Bring the newest column into view by scrolling the column strip only (scrollIntoView
  // would scroll every ancestor too). Show its end when it fits, otherwise its start: a column
  // wider than the sidebar must not open scrolled past its icons and names.
  useEffect(() => {
    const col = lastColumnRef.current
    const strip = col?.parentElement
    if (!col || !strip) return
    const target = Math.max(0, Math.min(col.offsetLeft, col.offsetLeft + col.offsetWidth - strip.clientWidth))
    strip.scrollTo({ left: target, behavior: 'smooth' })
  }, [columns.length])

  const handleDragStart = ({ active }: DragStartEvent) => setActiveId(active.id as string)

  // Drop `src` at position `index` within `parentPath` (`''` = root): a reorder
  // when it's already in that folder, otherwise a move into that slot. Mirrors
  // the tree view's gap-drop behaviour.
  const moveToGap = async (src: string, parentPath: string, index: number) => {
    if (sorted) {
      toast.info(SORT_LOCK_MESSAGE, 'bottom-left')
      return
    }
    const srcParent = src.includes('/') ? src.split('/').slice(0, -1).join('/') : ''
    const filename = src.split('/').pop()!

    // Can't drop a folder into its own subtree.
    if (parentPath === src || parentPath.startsWith(src + '/')) return

    if (srcParent === parentPath) {
      const siblings = getChildrenAtPath(tree, parentPath) ?? []
      const newOrder = computeNewOrder(siblings, src, index)
      applyReorderLocal(parentPath, newOrder)
      await backend().order.set(parentPath, newOrder)
      verifyOrSync()
      return
    }

    const newPath = parentPath ? `${parentPath}/${filename}` : filename
    const targetNames = (getChildrenAtPath(tree, parentPath) ?? []).map((n) => n.name)
    const insertIdx = Math.max(0, Math.min(index, targetNames.length))
    targetNames.splice(insertIdx, 0, filename)
    applyMoveLocal(src, newPath, targetNames)
    try {
      await offlineRenameFile(src, newPath)
    } catch { /* surface via tree refresh */ }
    await backend().order.set(parentPath, targetNames)
    renameTab(src, newPath)
    verifyOrSync()
  }

  const handleDragEnd = async ({ active, over }: DragEndEvent) => {
    setActiveId(null)
    if (!over) return
    const src = active.id as string
    const overId = String(over.id)

    // Drop onto an insertion gap → reorder / move into that exact slot.
    const gap = decodeGapId(overId)
    if (gap) {
      await moveToGap(src, gap.parentPath, gap.index)
      return
    }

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

  const activeLabel = activeId ? stripNoteExtension(activeId.split('/').pop() ?? '') : null
  const multiCount =
    activeId && selectedItems.length > 1 && selectedItems.some((i) => i.path === activeId)
      ? selectedItems.length
      : 0

  return (
    <div className="flex flex-col h-full">
      <ExplorerHeader />
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border)]">
        <span className="text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)]">Files</span>
        <div className="flex items-center gap-1.5">
          <button
            className="p-1 rounded-sm hover:bg-[var(--tab-hover)] text-[var(--accent)]"
            onClick={collapse}
            title="Collapse folder view"
          >
            <FolderTree size={13} />
          </button>
          <SortBadge onOpen={(rect) => setSortMenu({ x: rect.left, y: rect.bottom + 4 })} />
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
      <ExplorerBreadcrumbs folders={columns.slice(1).map((c) => c.folderPath)} onGoTo={goToDepth} onBack={goBack} />
      <div className="border-b border-[var(--border)]">
        <button
          className="flex items-center gap-2 w-full px-3 py-1.5 text-sm font-semibold text-[var(--icon)] hover:bg-[var(--tab-hover)] hover:text-[var(--fg)]"
          onClick={() => onNewFile()}
        >
          <FilePlus size={14} />
          New Note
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
        // Gaps expand when a drag starts, shifting rows down; re-measure
        // droppable rects during the drag or hit-testing uses stale positions.
        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
      >
        <div className="relative flex flex-1 overflow-x-auto overflow-y-hidden">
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
                  {column.nodes.flatMap((node, idx) => [
                    ...(sorted
                      ? []
                      : [
                          <ColumnDropGap
                            key={`gap-${column.folderPath}-${idx}`}
                            parentPath={column.folderPath}
                            index={idx}
                          />,
                        ]),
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
                    />,
                  ])}
                  {!sorted && (
                    <ColumnDropGap
                      key={`gap-${column.folderPath}-end`}
                      parentPath={column.folderPath}
                      index={column.nodes.length}
                    />
                  )}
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
        <DragOverlay modifiers={[snapCenterToCursor]}>
          {activeLabel ? (
            <span className="inline-flex items-center gap-1.5 px-2 py-1 bg-[var(--bg)] border border-[var(--border)] rounded-sm text-sm shadow-lg opacity-90">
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
      <Presence value={sortMenu}>{(sortMenu) => (
        <ContextMenu
          node={null}
          x={sortMenu.x}
          y={sortMenu.y}
          onClose={() => setSortMenu(null)}
          onRefresh={refresh}
          onNewFile={(p) => onNewFile(p || undefined)}
          onNewFolder={(p) => onNewFolder(p || undefined)}
          initialSortView
        />
      )}</Presence>
    </div>
  )
}
