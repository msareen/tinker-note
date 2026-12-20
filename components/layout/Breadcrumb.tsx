'use client'

import { useState, useCallback, useRef, useEffect, useMemo } from 'react'
import { useCapabilities } from '@/lib/backend/context'
import { Globe, Link2 } from 'lucide-react'
import { useEditorStore } from '@/store/editorStore'
import { useBlogStore } from '@/store/blogStore'
import { useShareStore } from '@/store/shareStore'
import NoteMenu from './NoteMenu'
import { offlineDeleteFile, offlineRenameFile } from '@/lib/backend/sync/offlineMutations'
import { parseContent } from '@/lib/editorMarkdown'
import { useToastStore } from '@/store/toastStore'
import type { ViewMode } from '@/types'
import { isHtmlPath, noteExtension, stripNoteExtension } from '@/lib/fileTypes'
import { readFrontmatter } from '@/connected-lib/src/todo'
import { shareableContent } from '@/lib/shareContent'
import { Presence } from '@/lib/presence'
import { useVaultStore } from '@/store/vaultStore'
import { NOTE_COMMAND_EVENT, type NoteCommand } from '@/lib/print/noteCommands'

interface Props {
  onTreeRefresh: (silent?: boolean) => void
}

export default function Breadcrumb({ onTreeRefresh }: Props) {
  const { activeTabPath, openTabs, closeTab, viewMode, setViewMode, htmlMode, setHtmlMode, renameTab } = useEditorStore()
  const caps = useCapabilities()
  const { publishedPaths, setPublished, setUnpublished } = useBlogStore()
  const { sharedPaths, setShared, setUnshared } = useShareStore()
  const [menuOpen, setMenuOpen] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [editValue, setEditValue] = useState('')
  const [shareUrl, setShareUrl] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const activeTab = activeTabPath ? openTabs.find((t) => t.path === activeTabPath) : undefined
  const parts = activeTabPath ? activeTabPath.split('/') : []
  const filename = parts.length ? stripNoteExtension(parts[parts.length - 1]) : ''
  const folderPath = parts.slice(0, -1).join(' / ')
  // A todo's file name is a random id (its title must not reach the server in plaintext), so the
  // header shows the title from its frontmatter, and the name is not offered for renaming.
  const todoTitle = useMemo(() => {
    const content = activeTab?.content
    if (!content || !content.startsWith('---')) return null
    const { data } = readFrontmatter(content)
    return data.type === 'todo' && typeof data.title === 'string' && data.title.trim() ? data.title.trim() : null
  }, [activeTab?.content])

  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.select()
    }
  }, [isEditing])

  const startEditing = useCallback(() => {
    setEditValue(filename)
    setIsEditing(true)
  }, [filename])

  const commitRename = useCallback(async () => {
    if (!activeTabPath || !isEditing) return
    setIsEditing(false)
    // The input shows the name without its extension and we append the note's own
    // extension ourselves, so a typed suffix must not be doubled (`a.md.md`).
    const ext = noteExtension(activeTabPath) || '.md'
    const typed = editValue.trim()
    const trimmed = typed.toLowerCase().endsWith(ext.toLowerCase()) ? typed.slice(0, typed.length - ext.length) : typed
    if (!trimmed || trimmed === filename) return
    const folder = parts.slice(0, -1).join('/')
    const newPath = (folder ? folder + '/' : '') + trimmed + ext
    try {
      await offlineRenameFile(activeTabPath, newPath)
      renameTab(activeTabPath, newPath)
      onTreeRefresh(true)
    } catch (err) {
      // Server-side rename rejected (e.g. 409: a note with that name exists);
      // the UI stays on the old path, and the user is told why.
      const reason = err instanceof Error ? err.message : 'Rename failed'
      useToastStore.getState().add('error', `Could not rename: ${reason}`)
    }
  }, [activeTabPath, isEditing, editValue, filename, parts, renameTab, onTreeRefresh])

  const handleCopy = useCallback(() => {
    if (activeTab?.content) {
      navigator.clipboard.writeText(activeTab.content)
    }
  }, [activeTab])

  // Print / Export to PDF (lib/print/): from the editor's text, so unsaved edits are included.
  // Markdown notes only. The print code loads on first use.
  const exporting = useRef(false)
  const runExport = useCallback(async (command: NoteCommand) => {
    const path = useEditorStore.getState().activeTabPath
    if (!path || isHtmlPath(path) || exporting.current) return
    const content = useEditorStore.getState().openTabs.find((t) => t.path === path)?.content ?? ''
    const toast = useToastStore.getState().add
    exporting.current = true
    try {
      const { printNote, exportNotePdf } = await import('@/lib/print/exportNote')
      if (command === 'print') {
        await printNote(path, content)
        return
      }
      // An end-to-end vault never sends the note's plaintext to the server: its PDF is made here.
      const vault = useVaultStore.getState().vault
      const zeroKnowledge = !!vault && vault.access !== 'server-managed'
      const outcome = await exportNotePdf(path, content, {
        useServer: caps.pdfExport && !zeroKnowledge,
        onPrintDialog: () => toast('info', 'Choose "Save as PDF" as the printer to save the PDF.'),
      })
      if (outcome === 'downloaded') toast('info', 'PDF downloaded')
      else if (outcome === 'saved') toast('info', 'PDF saved')
    } catch (err) {
      toast('error', `Could not ${command === 'print' ? 'print' : 'export'} the note: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      exporting.current = false
    }
  }, [caps.pdfExport])

  useEffect(() => {
    const onCommand = (e: Event) => void runExport((e as CustomEvent<NoteCommand>).detail)
    window.addEventListener(NOTE_COMMAND_EVENT, onCommand)
    return () => window.removeEventListener(NOTE_COMMAND_EVENT, onCommand)
  }, [runExport])

  const handleDownload = useCallback(() => {
    if (activeTab?.content && activeTabPath) {
      const parts = activeTabPath.split('/')
      const name = parts[parts.length - 1]
      const blob = new Blob([activeTab.content], { type: 'text/markdown' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = name
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    }
  }, [activeTab, activeTabPath])

  const handlePublish = useCallback(async () => {
    if (!activeTabPath) return
    if (!window.confirm(
      'Publish this note?\n\nThis creates a public copy that is NOT end-to-end encrypted — ' +
      'it is readable by the server and by anyone with the link, even if your vault is encrypted.',
    )) {
      return
    }
    // .blog.json is the sole source of publish state (see lib/blog.ts) — the
    // server never parses note content, so both the title and the plaintext
    // body have to come from here, where they're already decrypted in memory
    // (the editor buffer is always plaintext, regardless of vault mode).
    const { data } = parseContent(activeTab?.content ?? '')
    const title = typeof data.title === 'string' ? data.title : undefined
    const res = await fetch('/api/blog/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: activeTabPath, title, content: activeTab?.content ?? '' }),
    })
    if (res.ok) setPublished(activeTabPath)
  }, [activeTabPath, activeTab, setPublished])

  const handleUnpublish = useCallback(async () => {
    if (!activeTabPath) return
    const res = await fetch('/api/blog/unpublish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: activeTabPath }),
    })
    if (res.ok) setUnpublished(activeTabPath)
  }, [activeTabPath, setUnpublished])

  const handleShare = useCallback(async () => {
    if (!activeTabPath) return
    if (!window.confirm(
      'Create a share link?\n\nAnyone with the link can read this note — the copy behind it is ' +
      'NOT end-to-end encrypted, even if your vault is.',
    )) {
      return
    }
    const res = await fetch('/api/share', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: activeTabPath, ...shareableContent(activeTabPath, activeTab?.content ?? '') }),
    })
    if (res.ok) {
      const { token } = await res.json() as { token: string }
      setShared(activeTabPath)
      setShareUrl(`${window.location.origin}/share/${token}`)
    }
  }, [activeTabPath, activeTab, setShared])

  const handleUnshare = useCallback(async () => {
    if (!activeTabPath) return
    const res = await fetch(`/api/share?path=${encodeURIComponent(activeTabPath)}`, { method: 'DELETE' })
    if (res.ok) setUnshared(activeTabPath)
  }, [activeTabPath, setUnshared])

  const handleDelete = useCallback(async () => {
    if (!activeTabPath) return
    try {
      await offlineDeleteFile(activeTabPath)
    } catch {
      // ignore — closeTab + refresh still proceed for UX consistency
    }
    closeTab(activeTabPath)
    onTreeRefresh(true)
  }, [activeTabPath, filename, closeTab, onTreeRefresh])

  if (!activeTabPath) return null

  return (
    <div className="relative flex items-start justify-between px-6 pt-4 pb-2 border-b border-[var(--border)] shrink-0 select-none">
      <Presence value={shareUrl}>{(shareUrl) => (
        <div className="anim-backdrop fixed inset-0 z-[400] flex items-center justify-center bg-black/60 backdrop-blur-[2px]" onClick={() => setShareUrl(null)}>
          <div
            className="anim-pop bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-xl shadow-2xl w-full max-w-sm mx-4 p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="font-semibold text-sm mb-1">Share link</h2>
            <p className="text-xs text-[var(--icon-muted)] mb-3">Anyone with this link can read the note. It will not appear on the blog.</p>
            <div className="flex gap-2">
              <input
                readOnly
                className="flex-1 text-xs bg-[var(--bg)] border border-[var(--border)] rounded-sm px-2 py-1.5 outline-hidden truncate"
                value={shareUrl}
                onFocus={(e) => e.target.select()}
              />
              <button
                className="text-xs px-3 py-1.5 rounded-sm bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90"
                onClick={() => { navigator.clipboard.writeText(shareUrl); setShareUrl(null) }}
              >
                Copy
              </button>
            </div>
          </div>
        </div>
      )}</Presence>
      <div className="flex-1 min-w-0 mr-2">
        {isEditing ? (
          <input
            ref={inputRef}
            className="text-xl font-semibold bg-transparent border-b border-[var(--accent)] outline-hidden w-full"
            value={editValue}
            onChange={(e) => setEditValue(e.target.value)}
            onBlur={commitRename}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename()
              if (e.key === 'Escape') setIsEditing(false)
              if (e.key === 'Tab' && !e.shiftKey) {
                e.preventDefault()
                commitRename()
                const target = document.querySelector<HTMLElement>('.ProseMirror, .cm-content')
                target?.focus()
              }
            }}
          />
        ) : (
          <h1
            className={`text-xl font-semibold truncate flex items-center gap-1.5 ${todoTitle ? '' : 'cursor-pointer hover:text-[var(--accent)] transition-colors'}`}
            title={todoTitle ? 'A todo: change its title on the Todo board' : 'Click to rename'}
            onClick={todoTitle ? undefined : startEditing}
            data-testid="note-title"
          >
            <span className="truncate">{todoTitle ?? filename}</span>
            {publishedPaths.has(activeTabPath) && (
              <span className="text-[var(--accent)] shrink-0" title="Published to blog"><Globe size={14} /></span>
            )}
            {sharedPaths.has(activeTabPath) && (
              <span className="text-[var(--accent)] shrink-0" title="Shared via link"><Link2 size={14} /></span>
            )}
          </h1>
        )}
        {folderPath && (
          <p className="text-xs text-muted mt-0.5 truncate">{todoTitle ? `Todo · ${folderPath}` : folderPath}</p>
        )}
      </div>
      <div className="relative shrink-0 mt-1">
        <button
          className="p-1 rounded-md hover:bg-[var(--tab-hover)] text-muted hover:text-[var(--fg)] text-lg leading-none"
          onClick={() => setMenuOpen((o) => !o)}
          title="Note actions"
        >
          ⋯
        </button>
        <Presence show={menuOpen}>
          <NoteMenu
            path={activeTabPath ?? undefined}
            onClose={() => setMenuOpen(false)}
            onCopy={handleCopy}
            onDownload={handleDownload}
            onPrint={isHtmlPath(activeTabPath) ? undefined : () => void runExport('print')}
            onExportPdf={isHtmlPath(activeTabPath) ? undefined : () => void runExport('export-pdf')}
            onCloseTab={() => closeTab(activeTabPath)}
            onDelete={handleDelete}
            viewMode={viewMode}
            onSetViewMode={(m: ViewMode) => { setViewMode(m); localStorage.setItem('viewMode', m) }}
            htmlMode={isHtmlPath(activeTabPath) ? htmlMode : undefined}
            onSetHtmlMode={setHtmlMode}
            isPublished={publishedPaths.has(activeTabPath)}
            onPublish={caps.publish ? handlePublish : undefined}
            onUnpublish={caps.publish ? handleUnpublish : undefined}
            isShared={sharedPaths.has(activeTabPath)}
            onShare={caps.publish ? handleShare : undefined}
            onUnshare={caps.publish ? handleUnshare : undefined}
          />
        </Presence>
      </div>
    </div>
  )
}
