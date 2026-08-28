'use client'

import { useCallback, useState, useEffect, useMemo } from 'react'
import { RefreshCw, FilePlus, FolderPlus, Clock, FolderTree, ChevronRight, ChevronDown } from 'lucide-react'
import { useExplorerStore } from '@/store/explorerStore'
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
  MeasuringStrategy,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import type { FileTreeNode } from '@/types'
import { useEditorStore } from '@/store/editorStore'
import TreeNode, { DropGap } from './TreeNode'
import ContextMenu from './ContextMenu'
import SortBadge from './SortBadge'
import { offlineRenameFile } from '@/lib/offlineMutations'
import { moveItemsIntoFolder } from '@/lib/treeMove'
import { snapCenterToCursor } from '@/lib/dndModifiers'
import { useRecentsStore } from '@/store/recentsStore'
import { useSortStore, SORT_LOCK_MESSAGE } from '@/store/sortStore'
import { sortTree } from '@/lib/treeSort'
import { useToast } from '@/store/toastStore'
import { X } from 'lucide-react'

function decodeGapId(id: string): { parentPath: string; index: number } | null {
  if (!id.startsWith('__gap__:')) return null
  const rest = id.slice('__gap__:'.length)
  const lastColon = rest.lastIndexOf(':')
  if (lastColon === -1) return null
  const index = parseInt(rest.slice(lastColon + 1), 10)
  return isNaN(index) ? null : { parentPath: rest.slice(0, lastColon), index }
}

function getSiblings(tree: FileTreeNode[], parentPath: string): FileTreeNode[] {
  if (parentPath === '') return tree
  function walk(nodes: FileTreeNode[]): FileTreeNode[] | null {
    for (const node of nodes) {
      if (node.type === 'folder' && node.path === parentPath) return node.children ?? []
      if (node.children) {
        const found = walk(node.children)
        if (found) return found
      }
    }
    return null
  }
  return walk(tree) ?? []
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

interface Props {
  tree: FileTreeNode[]
  pinned: string[]
  loading: boolean
  error: string | null
  refresh: (silent?: boolean) => void
  applyReorderLocal: (folderPath: string, order: string[]) => void
  applyMoveLocal: (oldPath: string, newPath: string, targetOrder: string[]) => void
  verifyOrSync: () => Promise<void>
  onNewFile: (parentPath?: string) => void
  onNewFolder: (parentPath?: string) => void
  showColumnToggle?: boolean
}

function flattenTree(nodes: FileTreeNode[]): FileTreeNode[] {
  return nodes.flatMap((n) => [n, ...(n.children ? flattenTree(n.children) : [])])
}

// Landing a drop is much easier when specific targets (folder rows, reorder
// gaps) win over the full-height root container, and when a near-miss still
// snaps to the closest target rather than doing nothing.
const treeCollision: CollisionDetection = (args) => {
  const within = pointerWithin(args)
  const specific = within.filter((c) => c.id !== '__root__')
  if (specific.length > 0) {
    // Prefer an insertion gap whenever the pointer is over both a gap and a row.
    // Otherwise dropping *between* two folders gets hijacked by the folder's
    // large "drop-into" target, which is the main reason reordering felt hard.
    const gaps = specific.filter(
      (c) => typeof c.id === 'string' && c.id.startsWith('__gap__:'),
    )
    return gaps.length > 0 ? gaps : specific
  }
  if (within.length > 0) return within
  const closest = closestCenter(args).filter((c) => c.id !== '__root__')
  return closest.length > 0 ? closest : closestCenter(args)
}

function RootDroppable({
  children,
  moving,
  onEmptyTap,
}: {
  children: React.ReactNode
  moving?: boolean
  onEmptyTap?: () => void
}) {
  const { setNodeRef, isOver } = useDroppable({ id: '__root__' })
  return (
    <div
      ref={setNodeRef}
      onClick={(e) => {
        // In move mode, a tap on empty space (not on a tree row) drops at root.
        if (moving && !(e.target as HTMLElement).closest('[data-tree-node]')) onEmptyTap?.()
      }}
      className={`flex flex-col gap-0.5 px-1 py-1 flex-1 overflow-y-auto ${isOver ? 'bg-accent/5' : ''} ${moving ? 'ring-1 ring-inset ring-accent/30 rounded-md' : ''}`}
    >
      {children}
    </div>
  )
}

export default function FileTree({
  tree,
  pinned,
  loading,
  error,
  refresh,
  applyReorderLocal,
  applyMoveLocal,
  verifyOrSync,
  onNewFile,
  onNewFolder,
  showColumnToggle,
}: Props) {
  const { renameTab, requestExpandPaths, requestCollapsePaths } = useEditorStore()
  const selectedItems = useEditorStore((s) => s.selectedItems)
  const moveSource = useEditorStore((s) => s.moveSource)
  const cancelMove = useEditorStore((s) => s.cancelMove)
  const toggleExplorerExpanded = useExplorerStore((s) => s.toggleExpanded)
  const expandRequestNonce = useEditorStore((s) => s.expandRequest.nonce)
  const clearExpandRequest = useEditorStore((s) => s.clearExpandRequest)
  const collapseRequestNonce = useEditorStore((s) => s.collapseRequest.nonce)
  const clearCollapseRequest = useEditorStore((s) => s.clearCollapseRequest)
  const toast = useToast()
  const sortMode = useSortStore((s) => s.mode)
  const hydrateSort = useSortStore((s) => s.hydrate)
  // A sorted view is a local lens on the vault's own order: it never writes
  // back, so hand-reordering is unavailable until it's switched off.
  const sorted = sortMode !== 'manual'
  const viewTree = useMemo(() => sortTree(tree, sortMode), [tree, sortMode])
  const recentPaths = useRecentsStore((s) => s.displayPaths)
  const recentsHydrated = useRecentsStore((s) => s.hydrated)
  const hydrateRecents = useRecentsStore((s) => s.hydrate)

  // After a `requestExpandPaths(...)` propagates to existing TreeNodes (which
  // consume it in their own `useEffect` on the same render), clear the paths so
  // a TreeNode that mounts later (e.g., pin/unpin remount, or a future
  // structural change after auto-refresh) doesn't have its initial state
  // forced open by stale paths.
  useEffect(() => { hydrateSort() }, [hydrateSort])

  useEffect(() => {
    if (expandRequestNonce === 0) return
    const id = setTimeout(clearExpandRequest, 0)
    return () => clearTimeout(id)
  }, [expandRequestNonce, clearExpandRequest])

  // Same one-shot-then-clear pattern as expandRequest, so a later-mounting
  // TreeNode doesn't get force-collapsed by a stale request.
  useEffect(() => {
    if (collapseRequestNonce === 0) return
    const id = setTimeout(clearCollapseRequest, 0)
    return () => clearTimeout(id)
  }, [collapseRequestNonce, clearCollapseRequest])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [flashPath, setFlashPath] = useState<string | null>(null)
  const [rootMenu, setRootMenu] = useState<{ x: number; y: number; sortView?: boolean } | null>(null)
  const [recentCollapsed, setRecentCollapsed] = useState(false)

  // Persist the Recent section collapse state (localStorage-only, like folder expand state).
  useEffect(() => {
    try {
      setRecentCollapsed(localStorage.getItem('recent-collapsed') === '1')
    } catch { /* ignore */ }
  }, [])
  const toggleRecentCollapsed = useCallback(() => {
    setRecentCollapsed((prev) => {
      const next = !prev
      try { localStorage.setItem('recent-collapsed', next ? '1' : '0') } catch { /* ignore */ }
      return next
    })
  }, [])
  const pinnedPaths = pinned

  // One-shot migration: lift any localStorage 'pinned-paths' into server app state,
  // then clear the localStorage key so we don't re-run.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const stored = localStorage.getItem('pinned-paths')
        if (!stored) return
        const legacy: string[] = JSON.parse(stored)
        if (!Array.isArray(legacy) || legacy.length === 0) {
          localStorage.removeItem('pinned-paths')
          return
        }
        for (const p of legacy) {
          if (typeof p !== 'string' || !p) continue
          if (cancelled) return
          await fetch('/api/order/pin', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: p, pinned: true }),
          })
        }
        localStorage.removeItem('pinned-paths')
        if (!cancelled) refresh(true)
      } catch {
        // ignore — leave the legacy key for retry next mount
      }
    })()
    return () => { cancelled = true }
  }, [refresh])

  const togglePin = useCallback(async (path: string) => {
    const isPinned = pinnedPaths.includes(path)
    await fetch('/api/order/pin', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, pinned: !isPinned }),
    })
    refresh(true)
  }, [pinnedPaths, refresh])

  // Desktop always drags with the mouse. On touch, a plain drag is off (long-press
  // opens the context menu instead) — but once "Move…" puts a row into move mode,
  // that row can be dragged to any position, including the gap between two items.
  //
  // The sensor list must keep a constant length (dnd-kit uses it as a useEffect
  // dependency array), so the touch sensor is always registered; we just make it
  // impossible to activate outside move mode by giving it an unreachable delay.
  // In move mode a short press-delay keeps a quick tap (drop-into-folder /
  // tap-a-gap) distinct from a drag.
  const mouseSensor = useSensor(MouseSensor, { activationConstraint: { distance: 5 } })
  const touchConstraint = useMemo(
    () => (moveSource ? { delay: 140, tolerance: 8 } : { delay: 10_000_000, tolerance: 0 }),
    [moveSource],
  )
  const touchSensor = useSensor(TouchSensor, { activationConstraint: touchConstraint })
  const sensors = useSensors(mouseSensor, touchSensor)

  const handleNewFile = useCallback((parentPath: string) => {
    onNewFile(parentPath)
  }, [onNewFile])

  const handleNewFolder = useCallback((parentPath: string) => {
    onNewFolder(parentPath)
  }, [onNewFolder])

  const handleExpandAll = useCallback(() => {
    const folderPaths = flattenTree(tree)
      .filter((n) => n.type === 'folder')
      .map((n) => n.path)
    requestExpandPaths(folderPaths)
  }, [tree, requestExpandPaths])

  const handleCollapseAll = useCallback(() => {
    const folderPaths = flattenTree(tree)
      .filter((n) => n.type === 'folder')
      .map((n) => n.path)
    requestCollapsePaths(folderPaths)
  }, [tree, requestCollapsePaths])

  const handleDragStart = ({ active }: DragStartEvent) => {
    setActiveId(active.id as string)
  }

  const ancestorPaths = (path: string): string[] => {
    if (!path.includes('/')) return []
    const parts = path.split('/').slice(0, -1)
    return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
  }

  // Drop `src` at position `index` within `parentPath` (`''` = root): a reorder
  // when it's already in that folder, otherwise a move into that slot. Shared by
  // drag-and-drop (desktop) and the tap-to-drop gap targets (mobile move mode).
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
      const newOrder = computeNewOrder(getSiblings(tree, parentPath), src, index)
      applyReorderLocal(parentPath, newOrder)
      await fetch('/api/order', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath: parentPath, order: newOrder }),
      })
      verifyOrSync()
      return
    }

    const newPath = parentPath ? `${parentPath}/${filename}` : filename
    const targetNames = getSiblings(tree, parentPath).map((n) => n.name)
    const insertIdx = Math.max(0, Math.min(index, targetNames.length))
    targetNames.splice(insertIdx, 0, filename)
    applyMoveLocal(src, newPath, targetNames)
    try {
      await offlineRenameFile(src, newPath)
    } catch { /* surface via tree refresh */ }
    await fetch('/api/order', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folderPath: parentPath, order: targetNames }),
    })
    renameTab(src, newPath)
    setFlashPath(newPath)
    setTimeout(() => setFlashPath(null), 800)
    requestExpandPaths(ancestorPaths(newPath))
    verifyOrSync()
  }

  // Tap a gap in move mode → drop the moving item at that exact position.
  const performGapDrop = (parentPath: string, index: number) => {
    const src = useEditorStore.getState().moveSource
    if (!src) return
    cancelMove()
    void moveToGap(src.path, parentPath, index)
  }

  const handleDragEnd = async ({ active, over }: DragEndEvent) => {
    setActiveId(null)
    // A touch drag can only happen while in move mode; once it lands (or misses)
    // the move is over, so dismiss the move banner and re-disable the touch sensor.
    const finishMove = () => {
      if (useEditorStore.getState().moveSource) cancelMove()
    }
    try {
      if (!over) return
      const src = active.id as string
      const overId = over.id as string

      const overNodeEarly = flattenTree(tree).find((n) => n.path === overId)
      let gap = decodeGapId(overId)
      if (!gap && overNodeEarly?.type === 'file') {
        const parentPath = overId.includes('/') ? overId.split('/').slice(0, -1).join('/') : ''
        const fileIndex = getSiblings(tree, parentPath).findIndex((n) => n.path === overId)
        if (fileIndex !== -1) gap = { parentPath, index: fileIndex + 1 }
      }
      if (gap) {
        if (src === overId) return
        await moveToGap(src, gap.parentPath, gap.index)
        return
      }

      const targetDir = overId === '__root__' ? '' : overId
      const overNode = flattenTree(tree).find((n) => n.path === overId)
      if (overId !== '__root__' && overNode?.type !== 'folder') return

      // If the dragged row is part of the current multi-selection, move the whole
      // selection; otherwise just the single dragged item.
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
      if (moved.length === 0) return
      const last = moved[moved.length - 1].newPath
      setFlashPath(last)
      setTimeout(() => setFlashPath(null), 800)
      requestExpandPaths(ancestorPaths(last))
      verifyOrSync()
    } finally {
      finishMove()
    }
  }

  // Tap-to-drop move (mobile "Move…" flow). `targetDir === ''` moves to the
  // vault root. Reuses the same move helper as drag-and-drop.
  const performMove = useCallback(async (targetDir: string) => {
    const src = useEditorStore.getState().moveSource
    if (!src) return
    cancelMove()

    const srcParent = src.path.includes('/') ? src.path.split('/').slice(0, -1).join('/') : ''
    if (srcParent === targetDir) {
      toast.info('Already there')
      return
    }
    if (src.type === 'folder' && (targetDir === src.path || targetDir.startsWith(src.path + '/'))) {
      toast.error("Can't move a folder into itself")
      return
    }

    const { moved } = await moveItemsIntoFolder({
      tree,
      movingPaths: [src.path],
      targetDir,
      applyMoveLocal,
      renameTab,
    })
    if (moved.length === 0) return
    const last = moved[moved.length - 1].newPath
    setFlashPath(last)
    setTimeout(() => setFlashPath(null), 800)
    requestExpandPaths(ancestorPaths(last))
    verifyOrSync()
  }, [tree, applyMoveLocal, renameTab, requestExpandPaths, verifyOrSync, cancelMove, toast])

  if (loading) {
    return <div className="p-3 text-sm text-[var(--icon-muted)]">Loading…</div>
  }

  if (error) {
    return (
      <div className="p-3 text-sm text-danger">
        <p>Error: {error}</p>
        <button className="mt-1 underline" onClick={() => refresh()}>Retry</button>
      </div>
    )
  }

  if (tree.length === 0) {
    return (
      <div
        className="flex flex-col h-full"
        onContextMenu={(e) => {
          e.preventDefault()
          setRootMenu({ x: e.clientX, y: e.clientY })
        }}
      >
        <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border)]">
          <span className="text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)]">Files</span>
          <div className="flex items-center gap-1.5">
            {showColumnToggle && (
              <button
                className="p-1 rounded-md hover:bg-[var(--tab-hover)] text-[var(--icon-muted)] hover:text-[var(--fg)] transition-colors"
                onClick={toggleExplorerExpanded}
                title="Folder view"
              >
                <FolderTree size={13} />
              </button>
            )}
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
        <div className="flex-1 p-3 text-sm text-[var(--icon-muted)]">No notes yet.</div>
        {rootMenu && (
          <ContextMenu
            node={null}
            x={rootMenu.x}
            y={rootMenu.y}
            onClose={() => setRootMenu(null)}
            onRefresh={refresh}
            onNewFile={(p) => onNewFile(p || undefined)}
            onNewFolder={(p) => onNewFolder(p || undefined)}
          />
        )}
      </div>
    )
  }

  // The picker is always reachable from the header; the badge itself reports
  // whether a sorted view is on (see SortBadge).
  const sortBadge = (
    <SortBadge onOpen={(rect) => setRootMenu({ x: rect.left, y: rect.bottom + 4, sortView: true })} />
  )

  const activeLabel = activeId ? activeId.split('/').pop()?.replace(/\.md$/, '') : null
  const allNodes = flattenTree(viewTree)
  const pinnedNodes = pinnedPaths
    .map((path) => allNodes.find((n) => n.path === path))
    .filter((n): n is FileTreeNode => !!n)
  const pinnedSet = new Set(pinnedPaths)
  const nodeByPath = new Map(allNodes.map((n) => [n.path, n]))
  const recentNodes = recentsHydrated
    ? recentPaths
        .filter((p) => !pinnedSet.has(p))
        .map((p) => nodeByPath.get(p))
        .filter((n): n is FileTreeNode => !!n && n.type === 'file')
    : []

  return (
    <div
      className="flex flex-col h-full"
      onContextMenu={(e) => {
        // Only open root menu when clicking on the empty tree area (not on a node)
        if ((e.target as HTMLElement).closest('[data-tree-node]')) return
        e.preventDefault()
        setRootMenu({ x: e.clientX, y: e.clientY })
      }}
    >
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border)]">
        <span className="text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)]">Files</span>
        <div className="flex items-center gap-1.5">
          {showColumnToggle && (
            <button
              className="p-1 rounded-md hover:bg-[var(--tab-hover)] text-[var(--icon-muted)] hover:text-[var(--fg)] transition-colors"
              onClick={toggleExplorerExpanded}
              title="Folder view"
            >
              <FolderTree size={13} />
            </button>
          )}
          {sortBadge}
          <button
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-[var(--border)] hover:bg-[var(--tab-hover)] text-[var(--icon)] hover:text-[var(--fg)] text-xs"
            onClick={() => { refresh(); void hydrateRecents() }}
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
      {moveSource && (
        <div className="sticky top-0 z-20 flex flex-col gap-1.5 px-3 py-2 bg-accent/10 border-b border-accent/30 text-sm">
          <div className="flex items-center gap-2">
            <span className="flex-1 truncate">
              Moving <span className="font-medium">{moveSource.path.split('/').pop()?.replace(/\.md$/, '')}</span>
            </span>
            <button
              className="shrink-0 flex items-center gap-1 px-2 py-0.5 rounded-md border border-accent/40 text-[var(--accent)] hover:bg-accent/10 text-xs font-medium"
              onClick={() => cancelMove()}
            >
              <X size={13} />
              Cancel
            </button>
          </div>
          <div className="flex items-center gap-2 text-xs text-[var(--icon-muted)]">
            <span className="flex-1">Drag it, tap a folder, or tap a line to drop.</span>
            <button
              className="shrink-0 px-2 py-0.5 rounded-md border border-accent/40 text-[var(--accent)] hover:bg-accent/10 font-medium"
              onClick={() => performMove('')}
            >
              To top level
            </button>
          </div>
        </div>
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={treeCollision}
        // Gaps expand when a drag starts, shifting rows down; re-measure
        // droppable rects during the drag or hit-testing uses stale positions.
        measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
      >
        <RootDroppable moving={!!moveSource} onEmptyTap={() => performMove('')}>
          {pinnedNodes.length > 0 && (
            <>
              <div className="px-2 pt-1 pb-0.5">
                <span className="text-xs font-semibold uppercase tracking-wider text-[var(--accent)] opacity-70">Pinned</span>
              </div>
              {pinnedNodes.map((node) => (
                <TreeNode
                  key={`pinned:${node.path}`}
                  node={node}
                  onRefresh={refresh}
                  onNewFile={handleNewFile}
                  onNewFolder={handleNewFolder}
                  depth={0}
                  isPinned
                  onTogglePin={togglePin}
                  onMoveInto={performMove}
                />
              ))}
              <hr className="border-[var(--border)] mx-2 my-1" />
            </>
          )}
          {recentNodes.length > 0 && (
            <>
              <button
                type="button"
                onClick={toggleRecentCollapsed}
                className="w-full px-2 pt-1 pb-0.5 flex items-center gap-1 hover:opacity-100"
                aria-expanded={!recentCollapsed}
                title={recentCollapsed ? 'Expand Recent' : 'Collapse Recent'}
              >
                {recentCollapsed
                  ? <ChevronRight size={11} className="text-[var(--icon-muted)] opacity-70" />
                  : <ChevronDown size={11} className="text-[var(--icon-muted)] opacity-70" />}
                <Clock size={11} className="text-[var(--icon-muted)] opacity-70" />
                <span className="text-xs font-semibold uppercase tracking-wider text-[var(--icon-muted)] opacity-70">Recent</span>
              </button>
              {!recentCollapsed && recentNodes.map((node) => (
                <TreeNode
                  key={`recent:${node.path}`}
                  node={node}
                  onRefresh={refresh}
                  onNewFile={handleNewFile}
                  onNewFolder={handleNewFolder}
                  depth={0}
                  isPinned={false}
                  onTogglePin={togglePin}
                  onMoveInto={performMove}
                />
              ))}
              <hr className="border-[var(--border)] mx-2 my-1" />
            </>
          )}
          {viewTree.flatMap((node, i) => [
            ...(sorted
              ? []
              : [<DropGap key={`gap-root-${i}`} parentPath="" index={i} onMoveToGap={performGapDrop} />]),
            <TreeNode
              key={node.path}
              node={node}
              onRefresh={refresh}
              onNewFile={handleNewFile}
              onNewFolder={handleNewFolder}
              onTogglePin={togglePin}
              isPinned={pinnedPaths.includes(node.path)}
              isFlashing={flashPath === node.path}
              flashPath={flashPath}
              onMoveInto={performMove}
              onMoveToGap={performGapDrop}
              hideGaps={sorted}
            />,
          ])}
          {!sorted && (
            <DropGap key="gap-root-end" parentPath="" index={viewTree.length} onMoveToGap={performGapDrop} />
          )}
        </RootDroppable>
        <DragOverlay modifiers={[snapCenterToCursor]}>
          {activeLabel ? (
            <span className="inline-flex items-center gap-1.5 px-2 py-1 bg-[var(--bg)] border border-[var(--border)] rounded text-sm shadow-lg opacity-90">
              {activeLabel}
              {activeId && selectedItems.length > 1 && selectedItems.some((i) => i.path === activeId) && (
                <span className="px-1.5 py-0.5 rounded-full bg-accent text-white text-xs leading-none">
                  {selectedItems.length}
                </span>
              )}
            </span>
          ) : null}
        </DragOverlay>
      </DndContext>
      {rootMenu && (
        <ContextMenu
          node={null}
          x={rootMenu.x}
          y={rootMenu.y}
          onClose={() => setRootMenu(null)}
          onRefresh={refresh}
          onNewFile={(p) => onNewFile(p || undefined)}
          onNewFolder={(p) => onNewFolder(p || undefined)}
          onExpandAll={handleExpandAll}
          onCollapseAll={handleCollapseAll}
          initialSortView={rootMenu.sortView}
        />
      )}
    </div>
  )
}
