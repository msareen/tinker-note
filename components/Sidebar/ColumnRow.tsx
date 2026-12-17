'use client'

import { useState, useCallback } from 'react'
import { useDraggable, useDroppable } from '@dnd-kit/core'
import { ChevronRight, Folder, FileText, Pin, Globe, Link2, MoreHorizontal } from 'lucide-react'
import type { FileTreeNode } from '@/types'
import { useEditorStore } from '@/store/editorStore'
import { useExplorerStore } from '@/store/explorerStore'
import { useOpenFile } from '@/hooks/useOpenFile'
import { useBlogStore } from '@/store/blogStore'
import { useShareStore } from '@/store/shareStore'
import ContextMenu from './ContextMenu'
import { isMac } from '@/lib/os'
import { stripNoteExtension } from '@/lib/fileTypes'
import { Presence } from '@/lib/presence'

interface Props {
  node: FileTreeNode
  columnNodes: FileTreeNode[]
  columnDepth: number
  isActive: boolean
  isPinned?: boolean
  onTogglePin?: (path: string) => void
  onRefresh: (silent?: boolean) => void
  onNewFile: (parentPath: string) => void
  onNewFolder: (parentPath: string) => void
}

export default function ColumnRow({
  node, columnNodes, columnDepth, isActive, isPinned, onTogglePin, onRefresh, onNewFile, onNewFolder,
}: Props) {
  const { openTabs, activeTabPath, selectedItems, setSelectedItems, toggleSelectedItem, anchorItem, setAnchorItem } = useEditorStore()
  const { drillInto, selectLeaf } = useExplorerStore()
  const { openFile: openFileWithCache } = useOpenFile()
  const { publishedPaths } = useBlogStore()
  const { sharedPaths } = useShareStore()
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null)

  const { attributes, listeners, setNodeRef: setDragRef, isDragging } = useDraggable({
    id: node.path,
  })
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: node.path,
    disabled: node.type !== 'folder',
  })
  const setRef = (el: HTMLDivElement | null) => {
    setDragRef(el)
    setDropRef(el)
  }

  const isTabActive = activeTabPath === node.path
  const isSelected = selectedItems.some((i) => i.path === node.path)
  const tab = openTabs.find((t) => t.path === node.path)
  const isDirty = tab?.isDirty ?? false
  const isPublishedFile = node.type === 'file' && publishedPaths.has(node.path)
  const isSharedFile = node.type === 'file' && sharedPaths.has(node.path)

  const selectRange = useCallback((target: FileTreeNode) => {
    if (!anchorItem) {
      setSelectedItems([{ path: target.path, type: target.type }])
      setAnchorItem({ path: target.path, type: target.type })
      return
    }
    const anchorIdx = columnNodes.findIndex((n) => n.path === anchorItem.path)
    const targetIdx = columnNodes.findIndex((n) => n.path === target.path)
    if (anchorIdx === -1 || targetIdx === -1) {
      setSelectedItems([{ path: target.path, type: target.type }])
      setAnchorItem({ path: target.path, type: target.type })
      return
    }
    const [start, end] = anchorIdx <= targetIdx ? [anchorIdx, targetIdx] : [targetIdx, anchorIdx]
    setSelectedItems(columnNodes.slice(start, end + 1).map((n) => ({ path: n.path, type: n.type })))
  }, [anchorItem, columnNodes, setSelectedItems, setAnchorItem])

  const handleClick = useCallback(async (e: React.MouseEvent) => {
    if (e.shiftKey) {
      selectRange(node)
      return
    }
    const modifier = isMac() ? e.metaKey : e.ctrlKey
    if (modifier) {
      toggleSelectedItem({ path: node.path, type: node.type })
      setAnchorItem({ path: node.path, type: node.type })
      return
    }
    if (node.type === 'folder') {
      drillInto(node.path, columnDepth)
      setSelectedItems([{ path: node.path, type: node.type }])
      setAnchorItem({ path: node.path, type: node.type })
    } else {
      selectLeaf(node.path, columnDepth)
      await openFileWithCache(node.path)
    }
  }, [node, columnDepth, drillInto, selectLeaf, openFileWithCache, selectRange, toggleSelectedItem, setSelectedItems, setAnchorItem])

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    if (!isSelected) setSelectedItems([{ path: node.path, type: node.type }])
    setContextMenu({ x: e.clientX, y: e.clientY })
  }, [node.path, node.type, isSelected, setSelectedItems])

  const handleMenuButton = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (!isSelected) setSelectedItems([{ path: node.path, type: node.type }])
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setContextMenu({ x: rect.left, y: rect.bottom })
  }, [node.path, node.type, isSelected, setSelectedItems])

  const rowClasses = `group flex items-center gap-1.5 px-2 py-1.5 mx-1 cursor-pointer select-none rounded-md ${
    isOver && !isDragging
      ? 'ring-2 ring-accent bg-accent/20'
      : isSelected || isTabActive || isActive
        ? 'bg-accent/10 ring-1 ring-accent/30'
        : 'hover:bg-[var(--tab-hover)]'
  } ${isTabActive ? 'font-medium text-[var(--accent)]' : ''}`

  return (
    <div
      ref={setRef}
      data-tree-node
      data-path={node.path}
      data-type={node.type}
      className={rowClasses}
      style={{ opacity: isDragging ? 0.4 : 1 }}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      {...listeners}
      {...attributes}
    >
      <span className={node.type === 'folder' ? 'text-[var(--icon-folder)] shrink-0' : 'text-[var(--icon)] shrink-0'}>
        {node.type === 'folder' ? <Folder size={16} /> : <FileText size={16} />}
      </span>
      <span className="text-base truncate flex-1">
        {node.type === 'file' ? stripNoteExtension(node.name) : node.name}
      </span>
      {isPinned && <span className="text-[var(--accent)] shrink-0"><Pin size={12} /></span>}
      {isPublishedFile && <span className="text-[var(--accent)] shrink-0" title="Published to blog"><Globe size={11} /></span>}
      {isSharedFile && <span className="text-[var(--accent)] shrink-0" title="Shared via link"><Link2 size={11} /></span>}
      {isDirty && <span className="text-highlight text-xs shrink-0">●</span>}
      <button
        type="button"
        onClick={handleMenuButton}
        onPointerDown={(e) => e.stopPropagation()}
        className="shrink-0 p-0.5 rounded-sm text-[var(--icon-muted)] hover:text-[var(--fg)] hover:bg-[var(--tab-hover)] lg:opacity-0 lg:group-hover:opacity-100 transition-opacity"
        title="More actions"
        aria-label="More actions"
      >
        <MoreHorizontal size={16} />
      </button>
      {node.type === 'folder' && <ChevronRight size={14} className="text-[var(--icon-muted)] shrink-0" />}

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
