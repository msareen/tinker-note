'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowUpDown, Check, Loader2, Save, Sparkles } from 'lucide-react'
import type { FileTreeNode, FileContent } from '@/types'
import { useToast } from '@/store/toastStore'
import { useEditorStore, type SelectedItem } from '@/store/editorStore'
import { useBlogStore } from '@/store/blogStore'
import { useShareStore } from '@/store/shareStore'
import { useSortStore, SORT_LABELS, SORT_MODES } from '@/store/sortStore'
import { sortTree, orderingFromTree } from '@/lib/treeSort'
import { putDoc, renameDoc } from '@/lib/docCache'
import { isEnvelope } from '@/lib/crypto/envelope'
import { decryptNote, encryptNote, isUnlocked } from '@/lib/crypto/keyring'
import {
  buildFolderSummaryInput,
  buildFolderSummaryUpdateInput,
  buildSummaryFrontmatter,
  dateStamp,
  readFrontmatterField,
  stripFrontmatter,
  transformContent,
  FOLDER_SUMMARY_FILE_CAP,
  FOLDER_SUMMARY_PREFIX,
  FOLDER_SUMMARY_PROMPT,
  FOLDER_SUMMARY_UPDATE_PROMPT,
  type FolderSummaryFile,
} from '@/lib/aiDockShared'
import {
  offlineDeleteFile,
  offlineDeleteFolder,
  offlineRenameFile,
  offlineCopyItems,
} from '@/lib/offlineMutations'

/** Recursively collects `.md` files under a folder, skipping generated summaries. */
function collectFolderFiles(folder: FileTreeNode): FileTreeNode[] {
  const out: FileTreeNode[] = []
  const walk = (n: FileTreeNode) => {
    if (n.type === 'file') {
      if (n.path.endsWith('.md') && !n.name.startsWith(FOLDER_SUMMARY_PREFIX)) out.push(n)
    } else if (n.children) {
      for (const c of n.children) walk(c)
    }
  }
  if (folder.children) for (const c of folder.children) walk(c)
  return out
}

/** Drops any item that is itself a descendant of another folder in the same batch. */
function dedupeNestedSelections(items: SelectedItem[]): SelectedItem[] {
  return items.filter((item) =>
    !items.some(
      (other) =>
        other.path !== item.path &&
        other.type === 'folder' &&
        item.path.startsWith(other.path + '/'),
    ),
  )
}

interface Props {
  node: FileTreeNode | null
  x: number
  y: number
  onClose: () => void
  onRefresh: (silent?: boolean) => void
  onNewFile?: (parentPath: string) => void
  onNewFolder?: (parentPath: string) => void
  isPinned?: boolean
  onTogglePin?: () => void
  onExpandAll?: () => void
  onCollapseAll?: () => void
  /** Opens straight into the sort picker — used by the sidebar's sorted-view badge. */
  initialSortView?: boolean
}

export default function ContextMenu({ node, x, y, onClose, onRefresh, onNewFile, onNewFolder, isPinned, onTogglePin, onExpandAll, onCollapseAll, initialSortView }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const toast = useToast()
  const {
    activeTabPath, openTabs, closeTab, renameTab, selectedItems, setSelectedItems, openFile, setSidebarOpen,
    clipboard, setClipboard, clearClipboard, startMove,
  } = useEditorStore()
  const [busy, setBusy] = useState(false)
  // The sort picker replaces the menu body rather than nesting as a submenu —
  // hover submenus are fiddly on touch, where this menu is opened by long-press.
  const [sortView, setSortView] = useState(initialSortView ?? false)
  const sortMode = useSortStore((s) => s.mode)
  const setSortMode = useSortStore((s) => s.setMode)
  const [savingOrder, setSavingOrder] = useState(false)
  const busyRef = useRef(false)
  // Also holds the menu open while an order is being committed, so a stray
  // click can't close it mid-write.
  busyRef.current = busy || savingOrder
  const { publishedPaths, setPublished, setUnpublished } = useBlogStore()
  const { sharedPaths, setShared, setUnshared } = useShareStore()
  const isPublished = node?.type === 'file' && publishedPaths.has(node.path)
  const isShared = node?.type === 'file' && sharedPaths.has(node.path)

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (busyRef.current) return
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose()
      }
    }
    const handleKey = (e: KeyboardEvent) => {
      if (busyRef.current) return
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
  }, [onClose])

  const handleDownload = async () => {
    if (!node || node.type !== 'file') return
    try {
      const res = await fetch(`/api/files?path=${encodeURIComponent(node.path)}`)
      if (!res.ok) throw new Error('Failed to fetch file content')
      const data: FileContent = await res.json()
      const content = isEnvelope(data.content) ? await decryptNote(data.content, node.path) : data.content

      const blob = new Blob([content], { type: 'text/markdown' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = node.name
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Download failed')
    }
    onClose()
  }

  const handleRename = async () => {
    if (!node) return
    const newName = prompt('New name:', node.name.replace(/\.md$/, ''))
    if (!newName || newName === node.name.replace(/\.md$/, '')) {
      onClose()
      return
    }
    const parentDir = node.path.includes('/') ? node.path.split('/').slice(0, -1).join('/') : ''
    const newPath = parentDir
      ? `${parentDir}/${newName}${node.type === 'file' ? '.md' : ''}`
      : `${newName}${node.type === 'file' ? '.md' : ''}`

    try {
      await offlineRenameFile(node.path, newPath)
      if (activeTabPath) {
        if (activeTabPath === node.path) {
          renameTab(node.path, newPath)
        } else if (node.type === 'folder' && activeTabPath.startsWith(node.path + '/')) {
          renameTab(activeTabPath, newPath + activeTabPath.slice(node.path.length))
        }
      }
      if (isPublished) {
        setUnpublished(node.path)
        setPublished(newPath)
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Rename failed')
    }
    onRefresh(true)
    onClose()
  }

  const handlePublish = async () => {
    if (!node || node.type !== 'file') return
    const res = await fetch('/api/blog/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: node.path }),
    })
    if (res.ok) {
      setPublished(node.path)
      toast.info('Published to blog')
    } else {
      toast.error('Failed to publish')
    }
    onClose()
  }

  const handleUnpublish = async () => {
    if (!node || node.type !== 'file') return
    const res = await fetch('/api/blog/unpublish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: node.path }),
    })
    if (res.ok) {
      setUnpublished(node.path)
      toast.info('Removed from blog')
    } else {
      toast.error('Failed to remove from blog')
    }
    onClose()
  }

  const handleShareLink = async () => {
    if (!node || node.type !== 'file') return
    const res = await fetch('/api/share', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: node.path, title: node.name.replace(/\.md$/, '') }),
    })
    if (res.ok) {
      const { token } = await res.json() as { token: string }
      setShared(node.path)
      const url = `${window.location.origin}/share/${token}`
      await navigator.clipboard.writeText(url)
      toast.info('Share link copied to clipboard')
    } else {
      toast.error('Failed to create share link')
    }
    onClose()
  }

  const handleUnshare = async () => {
    if (!node || node.type !== 'file') return
    const res = await fetch(`/api/share?path=${encodeURIComponent(node.path)}`, { method: 'DELETE' })
    if (res.ok) {
      setUnshared(node.path)
      toast.info('Share link revoked')
    } else {
      toast.error('Failed to revoke share link')
    }
    onClose()
  }

  const handleSummarizeFolder = async () => {
    if (!node || node.type !== 'folder') return
    const files = collectFolderFiles(node)
      .sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0))
      .slice(0, FOLDER_SUMMARY_FILE_CAP)
    if (files.length === 0) {
      toast.info('No notes in this folder to summarize.')
      onClose()
      return
    }
    // Exactly one canonical summary per folder — newest wins; any others are stale.
    const summaries = (node.children ?? [])
      .filter((c) => c.type === 'file' && c.name.startsWith(FOLDER_SUMMARY_PREFIX))
      .sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0))
    const existing = summaries[0]
    const extras = summaries.slice(1)
    setBusy(true)
    try {
      const fetched = await Promise.all(
        files.map(async (f): Promise<FolderSummaryFile | null> => {
          const r = await fetch(`/api/files?path=${encodeURIComponent(f.path)}`, {
            cache: 'no-store',
          })
          if (!r.ok) return null
          const d = (await r.json()) as FileContent
          const raw = d.content ?? ''
          const content = isEnvelope(raw) ? await decryptNote(raw, f.path) : raw
          return { path: f.path, content, mtime: f.mtime }
        }),
      )
      const notes = fetched.filter((x): x is FolderSummaryFile => x !== null)

      // When updating, pull the prior summary body (to revise) and its created date.
      let priorBody = ''
      let createdIso: string | undefined
      if (existing) {
        const r = await fetch(`/api/files?path=${encodeURIComponent(existing.path)}`, {
          cache: 'no-store',
        })
        if (r.ok) {
          const rawContent = ((await r.json()) as FileContent).content ?? ''
          const raw = isEnvelope(rawContent) ? await decryptNote(rawContent, existing.path) : rawContent
          priorBody = stripFrontmatter(raw).trim()
          createdIso =
            readFrontmatterField(raw, 'created') ?? readFrontmatterField(raw, 'generated')
        }
      }

      const input = existing
        ? buildFolderSummaryUpdateInput(notes, priorBody)
        : buildFolderSummaryInput(notes)
      const result = await transformContent(
        input,
        existing ? FOLDER_SUMMARY_UPDATE_PROMPT : FOLDER_SUMMARY_PROMPT,
      )

      const now = new Date()
      const nowIso = now.toISOString()
      const fullBody =
        buildSummaryFrontmatter({
          folder: node.path,
          name: node.name,
          created: createdIso ?? nowIso,
          updated: nowIso,
          files: notes.length,
        }) +
        result +
        '\n'
      const targetName = `${FOLDER_SUMMARY_PREFIX}${dateStamp(now)}.md`
      const targetPath = `${node.path}/${targetName}`

      // Move the existing summary to today's filename before overwriting its content.
      if (existing && existing.path !== targetPath) {
        await offlineRenameFile(existing.path, targetPath)
        if (openTabs.some((t) => t.path === existing.path)) renameTab(existing.path, targetPath)
        await renameDoc(existing.path, targetPath)
      }

      // Upsert the fresh summary content (PUT preserves our frontmatter as-is
      // for a plaintext vault; an encrypted vault's frontmatter lives inside
      // the encrypted body instead, same as any other note).
      const body = isUnlocked() ? await encryptNote(fullBody, targetPath) : fullBody
      const res = await fetch('/api/files', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: targetPath, content: body }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`)
      }

      // Collapse any stale duplicate summaries into the single canonical file.
      for (const ex of extras) {
        try {
          await offlineDeleteFile(ex.path)
          if (openTabs.some((t) => t.path === ex.path)) closeTab(ex.path)
        } catch {
          /* best-effort cleanup */
        }
      }

      // Pin the summary to the top of the folder via the persisted order map,
      // preserving the relative order of the other entries.
      const summaryNames = new Set(summaries.map((s) => s.name))
      const order = [
        targetName,
        ...(node.children ?? [])
          .filter((c) => !summaryNames.has(c.name))
          .map((c) => c.name),
      ]
      await fetch('/api/order', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath: node.path, order }),
      })

      onRefresh(true)
      const nowSec = Math.floor(Date.now() / 1000)
      openFile(targetPath, fullBody, nowSec)
      await putDoc({
        path: targetPath,
        content: fullBody,
        serverMtime: nowSec,
        localMtime: nowSec,
        isDirty: false,
        editStartServerMtime: undefined,
      })
      if (window.innerWidth < 1024) setSidebarOpen(false)
      toast.info(
        existing ? `Summary updated for ${node.name}` : `Summary created in ${node.name}`,
      )
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Folder summary failed')
    } finally {
      setBusy(false)
      onClose()
    }
  }

  const resolveBatch = (): SelectedItem[] => {
    if (!node) return []
    const isNodeSelected = selectedItems.some((i) => i.path === node.path)
    return isNodeSelected ? selectedItems : [{ path: node.path, type: node.type }]
  }

  // Enter tap-to-drop move mode (single item — primary path on touch, where
  // long-press opens this menu rather than starting a drag).
  const handleMove = () => {
    if (!node) return
    startMove({ path: node.path, type: node.type })
    onClose()
  }

  const handleCut = () => {
    const items = resolveBatch()
    if (!items.length) return
    setClipboard({ items, mode: 'cut' })
    onClose()
  }

  const handleCopy = () => {
    const items = resolveBatch()
    if (!items.length) return
    setClipboard({ items, mode: 'copy' })
    onClose()
  }

  const pasteAsMove = async (items: SelectedItem[], dest: string) => {
    for (const item of dedupeNestedSelections(items)) {
      if (dest === item.path || (item.type === 'folder' && dest.startsWith(item.path + '/'))) {
        toast.error(`Cannot move "${item.path}" into itself`)
        continue
      }
      const name = item.path.includes('/') ? item.path.split('/').pop()! : item.path
      const newPath = dest ? `${dest}/${name}` : name
      if (newPath === item.path) continue
      try {
        await offlineRenameFile(item.path, newPath)
        if (activeTabPath === item.path) {
          renameTab(item.path, newPath)
        } else if (item.type === 'folder' && activeTabPath?.startsWith(item.path + '/')) {
          renameTab(activeTabPath, newPath + activeTabPath.slice(item.path.length))
        }
      } catch (e) {
        toast.error(`Failed to move ${item.path}: ${e instanceof Error ? e.message : 'Unknown error'}`)
      }
    }
  }

  const pasteAsCopy = async (items: SelectedItem[], dest: string) => {
    const copyItems = dedupeNestedSelections(items).filter((item) => {
      if (item.type === 'folder' && (dest === item.path || dest.startsWith(item.path + '/'))) {
        toast.error(`Cannot copy "${item.path}" into itself`)
        return false
      }
      return true
    })
    if (!copyItems.length) return
    try {
      const result = await offlineCopyItems(copyItems, dest)
      result.failed?.forEach((f) => toast.error(`Failed to copy ${f.path}: ${f.error}`))
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Copy requires an internet connection')
    }
  }

  const handlePaste = async () => {
    if (!clipboard) return
    const dest = node === null ? '' : node.path
    if (clipboard.mode === 'cut') {
      await pasteAsMove(clipboard.items, dest)
    } else {
      await pasteAsCopy(clipboard.items, dest)
    }
    clearClipboard()
    setSelectedItems([])
    onRefresh(true)
    onClose()
  }

  const handleDelete = async () => {
    if (!node) return

    const isNodeSelected = selectedItems.some(i => i.path === node.path)
    const itemsToDelete = isNodeSelected ? selectedItems : [{ path: node.path, type: node.type }]
    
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
        closeTab(activeTabPath!)
      }
      openTabs.forEach(tab => {
        if (tab.path === item.path || (isFolder && tab.path.startsWith(item.path + '/'))) {
          closeTab(tab.path)
        }
      })
    }

    setSelectedItems([])
    onRefresh(true)
    onClose()
  }

  const [pos, setPos] = useState<{ top: number; left: number } | null>(null)

  useLayoutEffect(() => {
    if (!ref.current) return
    const rect = ref.current.getBoundingClientRect()
    const gutter = 8
    const maxTop = window.innerHeight - rect.height - gutter
    const maxLeft = window.innerWidth - rect.width - gutter
    // If the menu would clip at the bottom, flip it so its bottom edge sits at y
    const flippedTop = y - rect.height
    const top = y > maxTop
      ? Math.max(gutter, flippedTop >= gutter ? flippedTop : maxTop)
      : y
    const left = Math.max(gutter, Math.min(x, maxLeft))
    setPos({ top, left })
  }, [x, y, node, sortView])

  const menuStyle: React.CSSProperties = {
    position: 'fixed',
    top: pos?.top ?? y,
    left: pos?.left ?? x,
    visibility: pos ? 'visible' : 'hidden',
    zIndex: 1000,
  }


  // Writes what the sorted view currently shows into the vault's own saved
  // order, then drops back to Manual — the sort becomes the real order, shared
  // with every device, and hand-reordering works again. Only offered while a
  // sorted view is active; in Manual there is nothing to commit.
  const handleSaveOrder = async () => {
    setSavingOrder(true)
    try {
      // Read the tree fresh rather than trusting a prop: this menu is rendered
      // from several places, and committing a stale order would be destructive.
      const res = await fetch('/api/files?invalidate=1', { cache: 'no-store' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      const folders = orderingFromTree(sortTree(data.tree ?? [], sortMode))
      if (folders.length === 0) {
        toast.info('Nothing to save — the vault is empty.')
        onClose()
        return
      }
      const put = await fetch('/api/order', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folders }),
      })
      if (!put.ok) {
        const err = await put.json().catch(() => ({}))
        throw new Error(typeof err.error === 'string' ? err.error : `HTTP ${put.status}`)
      }
      setSortMode('manual')
      onRefresh(true)
      toast.info(`Saved as the vault's order — back to Manual.`, 'bottom-left')
      onClose()
    } catch (e) {
      toast.error(
        `Couldn't save the order: ${e instanceof Error ? e.message : 'Unknown error'}`,
        'bottom-left',
      )
    } finally {
      setSavingOrder(false)
    }
  }

  const sortSection = (
    <>
      <hr className="border-[var(--border)] my-1" />
      <button
        className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)] flex items-center gap-2"
        onClick={(e) => { e.stopPropagation(); setSortView(true) }}
      >
        <ArrowUpDown size={14} className="text-[var(--icon-muted)]" />
        <span className="flex-1">Sort</span>
        <span className="text-xs text-[var(--icon-muted)]">
          {sortMode === 'manual' ? 'Manual' : SORT_LABELS[sortMode].split(' (')[0]}
        </span>
      </button>
    </>
  )

  return (
    <div
      ref={ref}
      style={menuStyle}
      className="bg-[var(--bg)] border border-[var(--border)] rounded-lg shadow-lg p-1 min-w-[170px] text-sm"
    >
      {sortView ? (
        <>
          <button
            className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)] flex items-center gap-2 text-[var(--icon-muted)]"
            onClick={(e) => { e.stopPropagation(); setSortView(false) }}
          >
            <ArrowLeft size={14} />
            Sort files
          </button>
          <hr className="border-[var(--border)] my-1" />
          {SORT_MODES.map((mode) => (
            <button
              key={mode}
              className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)] flex items-center gap-2"
              onClick={(e) => { e.stopPropagation(); setSortMode(mode); onClose() }}
            >
              <span className="w-4 shrink-0 text-[var(--accent)]">
                {sortMode === mode && <Check size={14} />}
              </span>
              <span className="flex-1 whitespace-nowrap">{SORT_LABELS[mode]}</span>
            </button>
          ))}
          <p className="px-3 py-1.5 text-xs text-[var(--icon-muted)] max-w-[240px]">
            A view on this device only. Drag-to-reorder needs Manual.
          </p>
          {sortMode !== 'manual' && (
            <>
              <hr className="border-[var(--border)] my-1" />
              <button
                className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)] flex items-center gap-2 disabled:opacity-60"
                disabled={savingOrder}
                onClick={(e) => { e.stopPropagation(); handleSaveOrder() }}
              >
                <span className="w-4 shrink-0 text-[var(--accent)]">
                  {savingOrder ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                </span>
                <span className="flex-1 whitespace-nowrap">
                  {savingOrder ? 'Saving…' : 'Save this order'}
                </span>
              </button>
              <p className="px-3 pb-1.5 text-xs text-[var(--icon-muted)] max-w-[240px]">
                Writes it to the vault for every device and switches back to Manual.
              </p>
            </>
          )}
        </>
      ) : busy ? (
        <div className="flex items-center gap-2 px-3 py-2 text-[var(--fg)]">
          <Loader2 size={14} className="animate-spin" />
          <span>Summarizing…</span>
        </div>
      ) : node === null ? (
        <>
          <button
            className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
            onClick={(e) => { e.stopPropagation(); onNewFile?.(''); onClose() }}
          >
            New Note
          </button>
          <button
            className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
            onClick={(e) => { e.stopPropagation(); onNewFolder?.(''); onClose() }}
          >
            New Folder
          </button>
          {clipboard && (
            <>
              <hr className="border-[var(--border)] my-1" />
              <button
                className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
                onClick={(e) => { e.stopPropagation(); handlePaste() }}
              >
                Paste{clipboard.items.length > 1 ? ` ${clipboard.items.length} items` : ''}
              </button>
            </>
          )}
          {(onExpandAll || onCollapseAll) && (
            <>
              <hr className="border-[var(--border)] my-1" />
              {onExpandAll && (
                <button
                  className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
                  onClick={(e) => { e.stopPropagation(); onExpandAll(); onClose() }}
                >
                  Expand All
                </button>
              )}
              {onCollapseAll && (
                <button
                  className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
                  onClick={(e) => { e.stopPropagation(); onCollapseAll(); onClose() }}
                >
                  Collapse All
                </button>
              )}
            </>
          )}
          {sortSection}
        </>
      ) : (
        <>
          {node.type === 'folder' && (
            <>
              <button
                className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
                onClick={(e) => { e.stopPropagation(); onNewFile?.(node.path); onClose() }}
              >
                New note here
              </button>
              <button
                className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
                onClick={(e) => { e.stopPropagation(); onNewFolder?.(node.path); onClose() }}
              >
                New folder here
              </button>
              {clipboard && (
                <button
                  className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
                  onClick={(e) => { e.stopPropagation(); handlePaste() }}
                >
                  Paste{clipboard.items.length > 1 ? ` ${clipboard.items.length} items` : ''}
                </button>
              )}
              <hr className="border-[var(--border)] my-1" />
              <button
                className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)] flex items-center gap-2"
                onClick={(e) => { e.stopPropagation(); handleSummarizeFolder() }}
              >
                <Sparkles size={14} className="text-[var(--accent)]" />
                Summarize
              </button>
              <hr className="border-[var(--border)] my-1" />
            </>
          )}
          {onTogglePin && (
            <button
              className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
              onClick={(e) => { e.stopPropagation(); onTogglePin(); onClose() }}
            >
              {isPinned ? 'Unpin' : 'Pin to top'}
            </button>
          )}
          {node.type === 'file' && (
            <>
              <button
                className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
                onClick={(e) => { e.stopPropagation(); handleDownload() }}
              >
                Download
              </button>
              <hr className="border-[var(--border)] my-1" />
              <button
                className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
                onClick={(e) => { e.stopPropagation(); handleShareLink() }}
              >
                Share link
              </button>
              {isShared && (
                <button
                  className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
                  onClick={(e) => { e.stopPropagation(); handleUnshare() }}
                >
                  Unshare
                </button>
              )}
              <button
                className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
                onClick={(e) => { e.stopPropagation(); isPublished ? handleUnpublish() : handlePublish() }}
              >
                {isPublished ? 'Unpublish' : 'Publish'}
              </button>
              <hr className="border-[var(--border)] my-1" />
            </>
          )}
          {/* Move… is a touch-only affordance — desktop uses drag-and-drop, so
              it's hidden at the lg breakpoint (where the app is in desktop layout). */}
          <button
            className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)] lg:hidden"
            onClick={(e) => { e.stopPropagation(); handleMove() }}
          >
            Move…
          </button>
          <button
            className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
            onClick={(e) => { e.stopPropagation(); handleCut() }}
          >
            Cut
          </button>
          <button
            className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
            onClick={(e) => { e.stopPropagation(); handleCopy() }}
          >
            Copy
          </button>
          <hr className="border-[var(--border)] my-1" />
          <button
            className="w-full text-left px-3 py-1.5 rounded-md hover:bg-[var(--tab-hover)]"
            onClick={(e) => { e.stopPropagation(); handleRename() }}
          >
            Rename
          </button>
          <button
            className="w-full text-left px-3 py-1.5 rounded-md text-danger hover:bg-danger/10"
            onClick={(e) => { e.stopPropagation(); handleDelete() }}
          >
            Delete
          </button>
          {sortSection}
        </>
      )}
    </div>
  )
}
