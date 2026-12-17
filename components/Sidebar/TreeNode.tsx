'use client'

import { useState, useCallback, useEffect, useRef } from 'react'
import { useDraggable, useDroppable, useDndContext } from '@dnd-kit/core'

export function DropGap({
  parentPath,
  index,
  depth = 0,
  onMoveToGap,
}: {
  parentPath: string
  index: number
  depth?: number
  onMoveToGap?: (parentPath: string, index: number) => void
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `__gap__:${parentPath}:${index}` })
  const { active } = useDndContext()
  const dragging = active != null
  const moveSource = useEditorStore((s) => s.moveSource)
  // A gap is a valid drop slot in move mode unless it sits inside the moving
  // folder's own subtree. In move mode it also accepts a plain tap (as well as a
  // drag) so a precise position can be picked with a fingertip.
  const tappable =
    moveSource != null &&
    parentPath !== moveSource.path &&
    !parentPath.startsWith(moveSource.path + '/')

  // Widen the hit area (and show a clear insertion line) whenever a drag is in
  // flight or a move is in progress, so landing between two rows is easy and the
  // drop position is obvious before releasing.
  const enlarged = dragging || tappable

  return (
    <div
      ref={setNodeRef}
      style={{ paddingLeft: `${depth * 16 + 8}px`, paddingRight: '8px' }}
      className={`relative flex items-center ${
        enlarged ? 'h-3.5' : 'h-1'
      } ${tappable ? 'cursor-pointer' : ''}`}
      onClick={tappable ? () => onMoveToGap?.(parentPath, index) : undefined}
    >
      {isOver ? (
        // Unmistakable "it lands here" indicator: a caret dot + full-width bar
        // marking the exact slot the item will drop into between two rows.
        <div className="flex w-full items-center gap-1">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-accent shadow-[0_0_0_2px_var(--accent)]" />
          <span className="h-[3px] flex-1 rounded-full bg-accent" />
        </div>
      ) : (
        <div
          className={`w-full rounded-full transition-all duration-100 ${
            tappable
              ? 'h-px bg-accent/25 hover:h-1 hover:bg-accent hover:shadow-[0_0_0_1px_var(--accent)]'
              : dragging
                ? // Faint guides on every gap while dragging, so all the valid
                  // insertion slots between rows are visible at a glance.
                  'h-[2px] bg-accent/40'
                : 'opacity-0'
          }`}
        />
      )}
    </div>
  )
}
import { ChevronRight, Folder, FolderOpen, FileText, Pin, Globe, Link2, MoreHorizontal } from 'lucide-react'
import type { FileTreeNode } from '@/types'
import { offlineDeleteFile, offlineDeleteFolder } from '@/lib/backend/sync/offlineMutations'
import { useEditorStore } from '@/store/editorStore'
import { useOpenFile } from '@/hooks/useOpenFile'
import { useToast } from '@/store/toastStore'
import { useBlogStore } from '@/store/blogStore'
import { useShareStore } from '@/store/shareStore'
import ContextMenu from './ContextMenu'
import { isMac } from '@/lib/os'
import { getVisibleTreeOrder } from '@/lib/domTreeOrder'
import { stripNoteExtension } from '@/lib/fileTypes'
import { Presence } from '@/lib/presence'

interface Props {
  node: FileTreeNode
  onRefresh: (silent?: boolean) => void
  onNewFile: (parentPath: string) => void
  onNewFolder: (parentPath: string) => void
  depth?: number
  isPinned?: boolean
  onTogglePin?: (path: string) => void
  isFlashing?: boolean
  flashPath?: string | null
  onMoveInto?: (targetDir: string) => void
  onMoveToGap?: (parentPath: string, index: number) => void
  /** Hides the between-row insertion slots — set while a sorted view is active,
   *  where dropping into a slot can't change anything. */
  hideGaps?: boolean
}

export default function TreeNode({ node, onRefresh, onNewFile, onNewFolder, depth = 0, isPinned, onTogglePin, isFlashing, flashPath, onMoveInto, onMoveToGap, hideGaps }: Props) {
  const { openTabs, activeTabPath, selectedItems, setSelectedItems, toggleSelectedItem, anchorItem, setAnchorItem } = useEditorStore()
  const moveSource = useEditorStore((s) => s.moveSource)
  const expandRequest = useEditorStore((s) => s.expandRequest)
  const collapseRequest = useEditorStore((s) => s.collapseRequest)
  const { openFile: openFileWithCache } = useOpenFile()
  const toast = useToast()
  const [expanded, setExpanded] = useState(() => {
    if (typeof window === 'undefined') return true
    if (expandRequest.paths.includes(node.path)) return true
    return localStorage.getItem(`folder-expanded:${node.path}`) !== 'false'
  })

  useEffect(() => {
    if (node.type !== 'folder') return
    if (expandRequest.paths.includes(node.path) && !expanded) {
      setExpanded(true)
      localStorage.setItem(`folder-expanded:${node.path}`, 'true')
    }
    // Only re-run when a new expansion is requested (nonce changes)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expandRequest.nonce])

  useEffect(() => {
    if (node.type !== 'folder') return
    if (collapseRequest.paths.includes(node.path) && expanded) {
      setExpanded(false)
      localStorage.setItem(`folder-expanded:${node.path}`, 'false')
    }
    // Only re-run when a new collapse is requested (nonce changes)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collapseRequest.nonce])
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)

  // Long-press opens the context menu on touch (where there's no right-click and
  // long-press is no longer used to start a drag).
  const longPressTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const touchOrigin = useRef<{ x: number; y: number } | null>(null)
  const longPressActivated = useRef(false)

  // Move mode: the item picked via "Move…" follows a tap-to-drop flow. A folder
  // is a valid drop target unless it's the source itself, the source's current
  // parent (no-op), or a descendant of the source.
  const moving = moveSource != null
  const sourceParent = moveSource
    ? (moveSource.path.includes('/') ? moveSource.path.split('/').slice(0, -1).join('/') : '')
    : ''
  const isMoveSource = moveSource?.path === node.path
  const isDropTarget =
    moving &&
    node.type === 'folder' &&
    !isMoveSource &&
    node.path !== sourceParent &&
    node.path !== moveSource!.path &&
    !node.path.startsWith(moveSource!.path + '/')

  const { publishedPaths } = useBlogStore()
  const { sharedPaths } = useShareStore()
  const isActive = activeTabPath === node.path
  const isSelected = selectedItems.some(i => i.path === node.path)
  const tab = openTabs.find((t) => t.path === node.path)
  const isDirty = tab?.isDirty ?? false
  const isPublishedFile = node.type === 'file' && publishedPaths.has(node.path)
  const isSharedFile = node.type === 'file' && sharedPaths.has(node.path)

  // While a move is in progress, only the picked item stays draggable so a touch
  // drag grabs the moving item (not whatever row the finger lands on); every
  // other row becomes a tap-only drop target.
  const { attributes, listeners, setNodeRef: setDragRef, isDragging } = useDraggable({
    id: node.path,
    disabled: moving && !isMoveSource,
  })
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: node.path,
  })

  const setRef = (el: HTMLDivElement | null) => {
    setDragRef(el)
    setDropRef(el)
  }

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    if (!isSelected) {
      setSelectedItems([{ path: node.path, type: node.type }])
    }
    setContextMenu({ x: e.clientX, y: e.clientY })
  }, [node.path, node.type, isSelected, setSelectedItems])

  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    if (moving) return // in move mode a tap = drop, not a long-press menu
    longPressActivated.current = false
    touchOrigin.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
    longPressTimer.current = setTimeout(() => {
      if (touchOrigin.current) {
        if (!isSelected) setSelectedItems([{ path: node.path, type: node.type }])
        setContextMenu({ x: touchOrigin.current.x, y: touchOrigin.current.y })
        touchOrigin.current = null
        longPressActivated.current = true
      }
    }, 500)
  }, [moving, isSelected, node.path, node.type, setSelectedItems])

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (!touchOrigin.current) return
    const dx = Math.abs(e.touches[0].clientX - touchOrigin.current.x)
    const dy = Math.abs(e.touches[0].clientY - touchOrigin.current.y)
    if (dx > 10 || dy > 10) {
      clearTimeout(longPressTimer.current)
      touchOrigin.current = null
    }
  }, [])

  const handleTouchEnd = useCallback((e: React.TouchEvent) => {
    clearTimeout(longPressTimer.current)
    if (longPressActivated.current) {
      e.preventDefault()
      // Keep the flag briefly so the trailing synthetic click is suppressed.
      setTimeout(() => { longPressActivated.current = false }, 100)
    }
    touchOrigin.current = null
  }, [])

  // dnd-kit's `listeners` carry their own onTouchStart (the move-mode TouchSensor). Both must run:
  // spread after them, ours alone would disable touch dragging, and spread before, theirs replaced
  // the long-press and no context menu opened on a phone. So this one handler calls both.
  const dragTouchStart = (listeners as { onTouchStart?: (e: React.TouchEvent) => void } | undefined)?.onTouchStart
  const touchHandlers = {
    onTouchStart: (e: React.TouchEvent) => { handleTouchStart(e); dragTouchStart?.(e) },
    onTouchMove: handleTouchMove,
    onTouchEnd: handleTouchEnd,
  }

  // Opens the context menu from the ⋯ button (desktop hover affordance; on touch
  // the menu is opened via long-press instead).
  const handleMenuButton = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (!isSelected) {
      setSelectedItems([{ path: node.path, type: node.type }])
    }
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setContextMenu({ x: rect.left, y: rect.bottom })
  }, [node.path, node.type, isSelected, setSelectedItems])

  const selectRange = (target: { path: string; type: 'file' | 'folder' }) => {
    if (!anchorItem) {
      setSelectedItems([target])
      setAnchorItem(target)
      return
    }
    const order = getVisibleTreeOrder()
    const anchorIdx = order.findIndex((i) => i.path === anchorItem.path)
    const targetIdx = order.findIndex((i) => i.path === target.path)
    if (anchorIdx === -1 || targetIdx === -1) {
      setSelectedItems([target])
      setAnchorItem(target)
      return
    }
    const [start, end] = anchorIdx <= targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx]
    setSelectedItems(order.slice(start, end + 1))
  }

  const setExpandedState = (next: boolean) => {
    setExpanded(next)
    localStorage.setItem(`folder-expanded:${node.path}`, String(next))
  }

  // Chevron toggles expansion in both normal and move mode, so a folder can be
  // opened to navigate to a nested drop target without dropping into it.
  const handleChevronClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (longPressActivated.current) return
    setExpandedState(!expanded)
  }

  const toggleExpand = (e: React.MouseEvent) => {
    if (longPressActivated.current) return

    // In move mode a tap on a folder drops the moving item into it.
    if (moving) {
      if (isDropTarget) onMoveInto?.(node.path)
      return
    }

    if (e.shiftKey) {
      selectRange({ path: node.path, type: node.type })
      return
    }

    const modifier = isMac() ? e.metaKey : e.ctrlKey
    if (modifier) {
      toggleSelectedItem({ path: node.path, type: node.type })
      setAnchorItem({ path: node.path, type: node.type })
      return
    }

    setExpandedState(!expanded)
    setSelectedItems([{ path: node.path, type: node.type }])
    setAnchorItem({ path: node.path, type: node.type })
  }

  const handleKeyDown = async (e: React.KeyboardEvent) => {
    if (e.key !== 'Delete') return
    e.preventDefault()
    
    const itemsToDelete = isSelected ? selectedItems : [{ path: node.path, type: node.type }]

    for (const item of itemsToDelete) {
      const isFolder = item.type === 'folder'
      try {
        if (isFolder) await offlineDeleteFolder(item.path)
        else await offlineDeleteFile(item.path)
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Unknown error'
        if (msg === 'Folder is not empty') {
          toast.error(`${item.path} Folder is not Empty`)
        } else {
          toast.error(`Failed to delete ${item.path}: ${msg}`)
        }
        continue
      }

      toast.info(`${item.path} deleted successfully`)

      // Cleanup tabs
      if (activeTabPath === item.path || (isFolder && activeTabPath?.startsWith(item.path + '/'))) {
        useEditorStore.getState().closeTab(activeTabPath!)
      }
      openTabs.forEach(tab => {
        if (tab.path === item.path || (isFolder && tab.path.startsWith(item.path + '/'))) {
          useEditorStore.getState().closeTab(tab.path)
        }
      })
    }
    
    setSelectedItems([])
    onRefresh(true)
  }

  const handleFileClick = async (e: React.MouseEvent) => {
    if (longPressActivated.current) return
    // In move mode, files aren't drop targets — ignore the tap so we don't
    // navigate away mid-move.
    if (moving) return

    if (e.shiftKey) {
      selectRange({ path: node.path, type: node.type })
      return
    }

    const modifier = isMac() ? e.metaKey : e.ctrlKey
    if (modifier) {
      toggleSelectedItem({ path: node.path, type: node.type })
      setAnchorItem({ path: node.path, type: node.type })
      return
    }

    await openFileWithCache(node.path)
    if (window.innerWidth < 1024) {
      useEditorStore.getState().setSidebarOpen(false)
    }
  }

  const indent = depth * 16

  // ⋯ menu trigger — desktop-only hover affordance. On touch the menu is opened
  // via long-press, so the button is hidden there.
  const menuButton = (
    <button
      type="button"
      onClick={handleMenuButton}
      onPointerDown={(e) => e.stopPropagation()}
      className="shrink-0 p-0.5 rounded-sm text-[var(--icon-muted)] hover:text-[var(--fg)] hover:bg-[var(--tab-hover)] hidden lg:block lg:opacity-0 lg:group-hover:opacity-100 transition-opacity"
      title="More actions"
      aria-label="More actions"
    >
      <MoreHorizontal size={16} />
    </button>
  )

  const baseClasses = `group flex items-center gap-1.5 px-2 py-1.5 mx-1 cursor-pointer select-none rounded-md ${
    isSelected || isActive ? 'bg-accent/10 ring-1 ring-accent/30' : 'hover:bg-[var(--tab-hover)]'
  } ${isActive ? 'font-medium text-[var(--accent)]' : ''} ${isFlashing ? 'flash-move' : ''}`

  // Move-mode affordances: highlight valid folder drop targets, mark the item
  // being moved, and dim everything that can't receive the drop.
  const moveClasses = moving
    ? isDropTarget
      ? 'ring-2 ring-accent bg-accent/20'
      : isMoveSource
        ? 'ring-1 ring-accent/60 bg-accent/10'
        : 'opacity-40'
    : ''

  if (node.type === 'folder') {
    return (
      <div data-tree-node data-path={node.path} data-type="folder">
        <div
          ref={setRef}
          className={`${baseClasses} ${moveClasses} ${isOver && !isDragging ? '!bg-accent/20 !ring-2 !ring-accent' : ''}`}
          style={{
            paddingLeft: `${indent + 8}px`,
            opacity: isDragging ? 0.4 : 1,
          }}
          onClick={toggleExpand}
          onKeyDown={handleKeyDown}
          onContextMenu={handleContextMenu}
          {...listeners}
          {...touchHandlers}
          {...attributes}
        >
          <span className="text-[var(--icon-muted)] shrink-0" onClick={handleChevronClick}>
            <ChevronRight size={14} className={`transition-transform duration-150 ease-out ${expanded ? 'rotate-90' : ''}`} />
          </span>
          <span className="text-[var(--icon-folder)] shrink-0">
            {expanded ? <FolderOpen size={16} /> : <Folder size={16} />}
          </span>
          <span className="text-base truncate flex-1">{node.name}</span>
          {isPinned && <span className="text-[var(--accent)] shrink-0"><Pin size={12} /></span>}
          {menuButton}
        </div>

        <Presence value={expanded && node.children}>{(children) => (
          <div className="anim-expand">
            {children.flatMap((child, i) => [
              ...(hideGaps
                ? []
                : [
                    <DropGap
                      key={`gap-${node.path}-${i}`}
                      parentPath={node.path}
                      index={i}
                      depth={depth + 1}
                      onMoveToGap={onMoveToGap}
                    />,
                  ]),
              <TreeNode
                key={child.path}
                node={child}
                onRefresh={onRefresh}
                onNewFile={onNewFile}
                onNewFolder={onNewFolder}
                depth={depth + 1}
                onTogglePin={onTogglePin}
                isFlashing={flashPath === child.path}
                flashPath={flashPath}
                onMoveInto={onMoveInto}
                onMoveToGap={onMoveToGap}
                hideGaps={hideGaps}
              />,
            ])}
            {!hideGaps && (
              <DropGap
                key={`gap-${node.path}-end`}
                parentPath={node.path}
                index={children.length}
                depth={depth + 1}
                onMoveToGap={onMoveToGap}
              />
            )}
          </div>
        )}</Presence>

        <Presence value={contextMenu}>{(contextMenu) => (
          <ContextMenu
            node={node}
            x={contextMenu.x}
            y={contextMenu.y}
            onClose={() => setContextMenu(null)}
            onRefresh={onRefresh}
            onNewFile={onNewFile}
            onNewFolder={onNewFolder}
            isPinned={isPinned}
            onTogglePin={onTogglePin ? () => onTogglePin(node.path) : undefined}
          />
        )}</Presence>
      </div>
    )
  }

  return (
    <div
      ref={setRef}
      data-tree-node
      data-path={node.path}
      data-type="file"
      className={`${baseClasses} ${moveClasses} relative`}
      style={{
        paddingLeft: `${indent + 20}px`,
        opacity: isDragging ? 0.4 : 1,
      }}
      onClick={handleFileClick}
      onKeyDown={handleKeyDown}
      onContextMenu={handleContextMenu}
      {...listeners}
      {...touchHandlers}
      {...attributes}
    >
      <span className="text-[var(--icon)] shrink-0">
        <FileText size={16} />
      </span>
      <span className="text-base truncate flex-1">
        {stripNoteExtension(node.name)}
      </span>
      {isPinned && <span className="text-[var(--accent)] shrink-0"><Pin size={12} /></span>}
      {isPublishedFile && <span className="text-[var(--accent)] shrink-0" title="Published to blog"><Globe size={11} /></span>}
      {isSharedFile && <span className="text-[var(--accent)] shrink-0" title="Shared via link"><Link2 size={11} /></span>}
      {isDirty && <span className="text-highlight text-xs shrink-0">●</span>}
      {menuButton}

      {isOver && !isDragging && (
        <span className="pointer-events-none absolute left-2 right-2 -bottom-0.5 h-1 rounded-full bg-accent shadow-[0_0_0_1px_var(--accent)]" />
      )}

      <Presence value={contextMenu}>{(contextMenu) => (
        <ContextMenu
          node={node}
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          onRefresh={onRefresh}
          onNewFile={onNewFile}
          onNewFolder={onNewFolder}
          isPinned={isPinned}
          onTogglePin={onTogglePin ? () => onTogglePin(node.path) : undefined}
        />
      )}</Presence>
    </div>
  )
}
