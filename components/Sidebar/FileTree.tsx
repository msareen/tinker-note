'use client'

import { useCallback, useState, useEffect } from 'react'
import { RefreshCw, FilePlus, FolderPlus, Clock, FolderTree } from 'lucide-react'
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
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import type { FileTreeNode } from '@/types'
import { useEditorStore } from '@/store/editorStore'
import TreeNode, { DropGap } from './TreeNode'
import ContextMenu from './ContextMenu'
import { offlineRenameFile } from '@/lib/offlineMutations'
import { moveItemsIntoFolder } from '@/lib/treeMove'
import { useRecentsStore } from '@/store/recentsStore'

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
  if (specific.length > 0) return specific
  if (within.length > 0) return within
  const closest = closestCenter(args).filter((c) => c.id !== '__root__')
  return closest.length > 0 ? closest : closestCenter(args)
}

function RootDroppable({ children }: { children: React.ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: '__root__' })
  return (
    <div
      ref={setNodeRef}
      className={`flex flex-col gap-0.5 px-1 py-1 flex-1 overflow-y-auto ${isOver ? 'bg-accent/5' : ''}`}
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
  const { renameTab, requestExpandPaths } = useEditorStore()
  const selectedItems = useEditorStore((s) => s.selectedItems)
  const toggleExplorerExpanded = useExplorerStore((s) => s.toggleExpanded)
  const expandRequestNonce = useEditorStore((s) => s.expandRequest.nonce)
  const clearExpandRequest = useEditorStore((s) => s.clearExpandRequest)
  const recentPaths = useRecentsStore((s) => s.displayPaths)
  const recentsHydrated = useRecentsStore((s) => s.hydrated)
  const hydrateRecents = useRecentsStore((s) => s.hydrate)

  // After a `requestExpandPaths(...)` propagates to existing TreeNodes (which
  // consume it in their own `useEffect` on the same render), clear the paths so
  // a TreeNode that mounts later (e.g., pin/unpin remount, or a future
  // structural change after auto-refresh) doesn't have its initial state
  // forced open by stale paths.
  useEffect(() => {
    if (expandRequestNonce === 0) return
    const id = setTimeout(clearExpandRequest, 0)
    return () => clearTimeout(id)
  }, [expandRequestNonce, clearExpandRequest])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [flashPath, setFlashPath] = useState<string | null>(null)
  const [rootMenu, setRootMenu] = useState<{ x: number; y: number } | null>(null)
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

  // Long-press starts a drag on touch (the context menu moved to a ⋯ button, so
  // the two gestures no longer collide). A short delay lets a swipe scroll the
  // list instead of dragging; a generous tolerance forgives finger tremor.
  const mouseSensor = useSensor(MouseSensor, { activationConstraint: { distance: 5 } })
  const touchSensor = useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 10 } })
  const sensors = useSensors(mouseSensor, touchSensor)

  const handleNewFile = useCallback((parentPath: string) => {
    onNewFile(parentPath)
  }, [onNewFile])

  const handleNewFolder = useCallback((parentPath: string) => {
    onNewFolder(parentPath)
  }, [onNewFolder])

  const handleDragStart = ({ active }: DragStartEvent) => {
    setActiveId(active.id as string)
  }

  const ancestorPaths = (path: string): string[] => {
    if (!path.includes('/')) return []
    const parts = path.split('/').slice(0, -1)
    return parts.map((_, i) => parts.slice(0, i + 1).join('/'))
  }

  const handleDragEnd = async ({ active, over }: DragEndEvent) => {
    setActiveId(null)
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
      const srcParent = src.includes('/') ? src.split('/').slice(0, -1).join('/') : ''
      const filename = src.split('/').pop()!

      if (src === overId) return
      if (gap.parentPath === src || gap.parentPath.startsWith(src + '/')) return

      if (srcParent === gap.parentPath) {
        const newOrder = computeNewOrder(getSiblings(tree, gap.parentPath), src, gap.index)
        applyReorderLocal(gap.parentPath, newOrder)
        await fetch('/api/order', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ folderPath: gap.parentPath, order: newOrder }),
        })
        verifyOrSync()
        return
      }

      const newPath = gap.parentPath ? `${gap.parentPath}/${filename}` : filename
      const targetNames = getSiblings(tree, gap.parentPath).map((n) => n.name)
      const insertIdx = Math.max(0, Math.min(gap.index, targetNames.length))
      targetNames.splice(insertIdx, 0, filename)
      applyMoveLocal(src, newPath, targetNames)
      try {
        await offlineRenameFile(src, newPath)
      } catch { /* surface via tree refresh */ }
      await fetch('/api/order', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath: gap.parentPath, order: targetNames }),
      })
      renameTab(src, newPath)
      setFlashPath(newPath)
      setTimeout(() => setFlashPath(null), 800)
      requestExpandPaths(ancestorPaths(newPath))
      verifyOrSync()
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
  }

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

  const activeLabel = activeId ? activeId.split('/').pop()?.replace(/\.md$/, '') : null
  const allNodes = flattenTree(tree)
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
      <DndContext sensors={sensors} collisionDetection={treeCollision} onDragStart={handleDragStart} onDragEnd={handleDragEnd}>
        <RootDroppable>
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
                />
              ))}
              <hr className="border-[var(--border)] mx-2 my-1" />
            </>
          )}
          {recentNodes.length > 0 && (
            <>
              <div className="px-2 pt-1 pb-0.5 flex items-center gap-1">
                <Clock size={11} className="text-[var(--icon-muted)] opacity-70" />
                <span className="text-xs font-semibold uppercase tracking-wider text-[var(--icon-muted)] opacity-70">Recent</span>
              </div>
              {recentNodes.map((node) => (
                <TreeNode
                  key={`recent:${node.path}`}
                  node={node}
                  onRefresh={refresh}
                  onNewFile={handleNewFile}
                  onNewFolder={handleNewFolder}
                  depth={0}
                  isPinned={false}
                  onTogglePin={togglePin}
                />
              ))}
              <hr className="border-[var(--border)] mx-2 my-1" />
            </>
          )}
          {tree.flatMap((node, i) => [
            <DropGap key={`gap-root-${i}`} parentPath="" index={i} />,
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
            />,
          ])}
          <DropGap key="gap-root-end" parentPath="" index={tree.length} />
        </RootDroppable>
        <DragOverlay>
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
        />
      )}
    </div>
  )
}
