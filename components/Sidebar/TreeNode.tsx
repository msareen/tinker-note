'use client'

import { useState, useCallback, useRef, useEffect } from 'react'
import { CSS } from '@dnd-kit/utilities'
import { useDraggable, useDroppable } from '@dnd-kit/core'

export function DropGap({
  parentPath,
  index,
  depth = 0,
}: {
  parentPath: string
  index: number
  depth?: number
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `__gap__:${parentPath}:${index}` })
  return (
    <div
      ref={setNodeRef}
      style={{ paddingLeft: `${depth * 16 + 8}px` }}
      className="relative h-1 flex items-center"
    >
      <div
        className={`w-full h-0.5 rounded-full transition-all duration-100 ${isOver ? 'bg-accent opacity-100' : 'opacity-0'}`}
      />
    </div>
  )
}
import { ChevronRight, ChevronDown, Folder, FolderOpen, FileText, Pin, Globe, Link2 } from 'lucide-react'
import type { FileTreeNode } from '@/types'
import { offlineDeleteFile, offlineDeleteFolder } from '@/lib/offlineMutations'
import { useEditorStore } from '@/store/editorStore'
import { useOpenFile } from '@/hooks/useOpenFile'
import { useToast } from '@/store/toastStore'
import { useBlogStore } from '@/store/blogStore'
import { useShareStore } from '@/store/shareStore'
import ContextMenu from './ContextMenu'
import { isMac } from '@/lib/os'
import { getVisibleTreeOrder } from '@/lib/domTreeOrder'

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
}

export default function TreeNode({ node, onRefresh, onNewFile, onNewFolder, depth = 0, isPinned, onTogglePin, isFlashing, flashPath }: Props) {
  const { openTabs, activeTabPath, selectedItems, setSelectedItems, toggleSelectedItem, anchorItem, setAnchorItem } = useEditorStore()
  const expandRequest = useEditorStore((s) => s.expandRequest)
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
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)

  // Long-press for mobile context menu
  const longPressTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const touchOrigin = useRef<{ x: number; y: number } | null>(null)
  const longPressActivated = useRef(false)

  const { publishedPaths } = useBlogStore()
  const { sharedPaths } = useShareStore()
  const isActive = activeTabPath === node.path
  const isSelected = selectedItems.some(i => i.path === node.path)
  const tab = openTabs.find((t) => t.path === node.path)
  const isDirty = tab?.isDirty ?? false
  const isPublishedFile = node.type === 'file' && publishedPaths.has(node.path)
  const isSharedFile = node.type === 'file' && sharedPaths.has(node.path)

  const { attributes, listeners, setNodeRef: setDragRef, transform, isDragging } = useDraggable({
    id: node.path,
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
    longPressActivated.current = false
    touchOrigin.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }
    longPressTimer.current = setTimeout(() => {
      if (touchOrigin.current) {
        setContextMenu({ x: touchOrigin.current.x, y: touchOrigin.current.y })
        touchOrigin.current = null
        longPressActivated.current = true
      }
    }, 600)
  }, [])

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
      // We don't reset longPressActivated here immediately because the click event
      // might still fire on some browsers, so we want the click handler to see it.
      setTimeout(() => {
        longPressActivated.current = false
      }, 100)
    }
    touchOrigin.current = null
  }, [])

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

  const toggleExpand = (e: React.MouseEvent) => {
    if (longPressActivated.current) return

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

    const next = !expanded
    setExpanded(next)
    localStorage.setItem(`folder-expanded:${node.path}`, String(next))
    setSelectedItems([{ path: node.path, type: node.type }])
    setAnchorItem({ path: node.path, type: node.type })
  }

  const handleKeyDown = async (e: React.KeyboardEvent) => {
    if (e.key !== 'Delete') return
    e.preventDefault()
    
    const itemsToDelete = isSelected ? selectedItems : [{ path: node.path, type: node.type }]
    const label = itemsToDelete.length > 1 
      ? `${itemsToDelete.length} items` 
      : node.type === 'file' ? `file "${node.name}"` : `folder "${node.name}"`
    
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

  // Merge dnd-kit listeners with our touch handlers
  const mergedListeners = {
    ...listeners,
    onTouchStart: (e: React.TouchEvent<Element>) => {
      listeners?.onTouchStart?.(e as React.TouchEvent<Element> & React.TouchEvent)
      handleTouchStart(e as React.TouchEvent<Element> & React.TouchEvent)
    },
    onTouchMove: (e: React.TouchEvent<Element>) => {
      listeners?.onTouchMove?.(e as React.TouchEvent<Element> & React.TouchEvent)
      handleTouchMove(e as React.TouchEvent<Element> & React.TouchEvent)
    },
    onTouchEnd: (e: React.TouchEvent<Element>) => {
      listeners?.onTouchEnd?.(e as React.TouchEvent<Element> & React.TouchEvent)
      handleTouchEnd(e as React.TouchEvent<Element> & React.TouchEvent)
    },
  }

  const baseClasses = `flex items-center gap-1.5 px-2 py-1.5 mx-1 cursor-pointer select-none rounded-md ${
    isSelected || isActive ? 'bg-accent/10 ring-1 ring-accent/30' : 'hover:bg-[var(--tab-hover)]'
  } ${isActive ? 'font-medium text-[var(--accent)]' : ''} ${isFlashing ? 'flash-move' : ''}`

  if (node.type === 'folder') {
    return (
      <div data-tree-node data-path={node.path} data-type="folder">
        <div
          ref={setRef}
          className={`${baseClasses} ${isOver && !isDragging ? 'ring-1 ring-accent bg-accent/10' : ''}`}
          style={{
            paddingLeft: `${indent + 8}px`,
            transform: CSS.Translate.toString(transform),
            opacity: isDragging ? 0.4 : 1,
          }}
          onClick={toggleExpand}
          onKeyDown={handleKeyDown}
          onContextMenu={handleContextMenu}
          {...mergedListeners}
          {...attributes}
        >
          <span className="text-[var(--icon-muted)] shrink-0">
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </span>
          <span className="text-[var(--icon-folder)] shrink-0">
            {expanded ? <FolderOpen size={16} /> : <Folder size={16} />}
          </span>
          <span className="text-base truncate flex-1">{node.name}</span>
          {isPinned && <span className="text-[var(--accent)] shrink-0"><Pin size={12} /></span>}
        </div>

        {expanded && node.children && (
          <div>
            {node.children.flatMap((child, i) => [
              <DropGap
                key={`gap-${node.path}-${i}`}
                parentPath={node.path}
                index={i}
                depth={depth + 1}
              />,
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
              />,
            ])}
            <DropGap
              key={`gap-${node.path}-end`}
              parentPath={node.path}
              index={node.children.length}
              depth={depth + 1}
            />
          </div>
        )}

        {contextMenu && (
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
        )}
      </div>
    )
  }

  return (
    <div
      ref={setRef}
      data-tree-node
      data-path={node.path}
      data-type="file"
      className={`${baseClasses} relative`}
      style={{
        paddingLeft: `${indent + 20}px`,
        transform: CSS.Translate.toString(transform),
        opacity: isDragging ? 0.4 : 1,
      }}
      onClick={handleFileClick}
      onKeyDown={handleKeyDown}
      onContextMenu={handleContextMenu}
      {...mergedListeners}
      {...attributes}
    >
      <span className="text-[var(--icon)] shrink-0">
        <FileText size={16} />
      </span>
      <span className="text-base truncate flex-1">
        {node.name.replace(/\.md$/, '')}
      </span>
      {isPinned && <span className="text-[var(--accent)] shrink-0"><Pin size={12} /></span>}
      {isPublishedFile && <span className="text-[var(--accent)] shrink-0" title="Published to blog"><Globe size={11} /></span>}
      {isSharedFile && <span className="text-[var(--accent)] shrink-0" title="Shared via link"><Link2 size={11} /></span>}
      {isDirty && <span className="text-highlight text-xs shrink-0">●</span>}

      {isOver && !isDragging && (
        <span className="pointer-events-none absolute left-2 right-2 -bottom-px h-0.5 rounded-full bg-accent" />
      )}

      {contextMenu && (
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
      )}
    </div>
  )
}
