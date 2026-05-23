'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import dynamic from 'next/dynamic'
import { useSession, signOut } from 'next-auth/react'
import { Menu, Save, Search, Settings, Loader2, BookOpen, ImageIcon, HelpCircle, Trash2 } from 'lucide-react'
import { useEditorStore } from '@/store/editorStore'
import { useEditor } from '@/hooks/useEditor'
import { useFileTree } from '@/hooks/useFileTree'
import FileTree from '@/components/Sidebar/FileTree'
import Breadcrumb from '@/components/layout/Breadcrumb'
import Toolbar from '@/components/Editor/Toolbar'
import SearchModal from '@/components/SearchModal'
import { RevalidationBar } from '@/components/ui/RevalidationBar'
import { ConflictDialog } from '@/components/ui/ConflictDialog'
import { OfflineIndicator } from '@/components/ui/OfflineIndicator'
import { Toaster } from '@/components/ui/Toaster'
import { useToast } from '@/store/toastStore'
import { useBlogStore } from '@/store/blogStore'
import { useShareStore } from '@/store/shareStore'
import { useMediaStore } from '@/store/mediaStore'
import { useRecentsStore } from '@/store/recentsStore'
import { useMediaUpload } from '@/hooks/useMediaUpload'
import { useSyncLoop } from '@/hooks/useSyncLoop'
import { putDoc } from '@/lib/docCache'
import {
  offlineCreateFile,
  offlineCreateFolder,
} from '@/lib/offlineMutations'
import { insertAtCursor } from '@/lib/editorUtils'
import MediaManager from '@/components/media/MediaManager'
import UserManagement from '@/components/admin/UserManagement'
import HelpModal from '@/components/layout/HelpModal'
import RecycleBinModal from '@/components/RecycleBinModal'
import matter from 'gray-matter'
import slugify from 'slugify'
import type { EditorView } from '@codemirror/view'
import type { ViewMode } from '@/types'

const EditorPane = dynamic(() => import('@/components/Editor/EditorPane'), { ssr: false })
const WysiwygPane = dynamic(() => import('@/components/Editor/WysiwygPane'), { ssr: false })
const EditorAiDock = dynamic(() => import('@/components/Editor/EditorAiDock'), { ssr: false })
const TreeAiDock = dynamic(() => import('@/components/Editor/TreeAiDock'), { ssr: false })

function getFilenameFromContent(content: string): string {
  const firstLine = content.split('\n').find(l => l.trim()) ?? ''
  const cleanLine = firstLine.replace(/^#+\s*/, '').trim()
  if (!cleanLine) return 'untitled'
  
  const words = cleanLine.split(/\s+/).filter(Boolean).slice(0, 5).join(' ')
  const slug = slugify(words, { lower: true, strict: true }).substring(0, 40)
  return slug || 'untitled'
}

export default function AppShell() {
  const {
    openTabs,
    activeTabPath,
    viewMode,
    sidebarOpen,
    isLoadingFile,
    openFile,
    closeTab,
    setViewMode,
    setSidebarOpen,
    markDirty,
  } = useEditorStore()
  const { data: session } = useSession()
  const { handleChange, saveNow } = useEditor()
  const toast = useToast()
  const {
    tree,
    pinned,
    loading: treeLoading,
    error: treeError,
    refresh: refreshTree,
    applyReorderLocal,
    applyMoveLocal,
    verifyOrSync,
  } = useFileTree()
  const refreshTreeSilent = useCallback(() => { refreshTree(true) }, [refreshTree])
  const { runSync } = useSyncLoop(refreshTreeSilent)
  const [showSearch, setShowSearch] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [showMediaManager, setShowMediaManager] = useState(false)
  const [showRecycleBin, setShowRecycleBin] = useState(false)
  const [theme, setTheme] = useState<'dark' | 'light' | 'system' | 'sepia' | 'high-contrast' | 'obsidian'>('system')
  const [fontSize, setFontSize] = useState(16)
  const [spellCheckEnabled, setSpellCheckEnabled] = useState(true)
  const [rebuilding, setRebuilding] = useState(false)
  const [sidebarWidth, setSidebarWidth] = useState(240)

  const invalidateMediaStore = useMediaStore((s) => s.invalidate)
  const { uploadFiles } = useMediaUpload()
  const hydrateRecents = useRecentsStore((s) => s.hydrate)

  const editorViewRef = useRef<EditorView | null>(null)
  const isResizing = useRef(false)
  const resizeStartX = useRef(0)
  const resizeStartWidth = useRef(240)
  const [isLg, setIsLg] = useState(false)
  const [draftContent, setDraftContent] = useState('')
  const createDraftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [isDragOver, setIsDragOver] = useState(false)

  // Track desktop breakpoint for conditional sidebar width
  useEffect(() => {
    const check = () => setIsLg(window.innerWidth >= 1024)
    check()
    window.addEventListener('resize', check)
    return () => window.removeEventListener('resize', check)
  }, [])

  // Initialize blog published-paths store
  const fetchBlogStatus = useBlogStore((s) => s.fetch)
  useEffect(() => { fetchBlogStatus() }, [fetchBlogStatus])

  // Initialize share store
  const fetchShareStatus = useShareStore((s) => s.fetch)
  useEffect(() => { fetchShareStatus() }, [fetchShareStatus])

  // Initialize synced recents, falling back to the local persisted cache.
  useEffect(() => { void hydrateRecents() }, [hydrateRecents])

  // Surface errors from the Web Share Target POST handler
  // (server redirects to /editor?shareError=<code> when the share fails).
  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const code = params.get('shareError')
    if (!code) return
    const messages: Record<string, string> = {
      'no-voice': 'No voice detected in shared audio.',
      'no-file': 'Nothing was shared.',
      'unsupported-type': 'Only audio and images can be shared into Tinker Note.',
      'ai-not-configured': 'Voice transcription is not configured on the server.',
      'bad-form': 'Could not read the shared payload.',
      'server-error': 'Failed to save the shared file.',
    }
    toast.error(messages[code] ?? 'Share failed')
    params.delete('shareError')
    const qs = params.toString()
    window.history.replaceState(
      {},
      '',
      window.location.pathname + (qs ? `?${qs}` : ''),
    )
  }, [toast])

  // Load settings from localStorage
  useEffect(() => {
    const t = (localStorage.getItem('theme') as 'dark' | 'light' | 'system' | 'sepia' | 'high-contrast' | 'obsidian') ?? 'system'
    const fs = parseInt(localStorage.getItem('fontSize') ?? '16', 10)
    const raw = localStorage.getItem('viewMode')
    const vm = (raw === 'code' ? 'code' : 'view') as ViewMode
    const sw = parseInt(localStorage.getItem('sidebarWidth') ?? '240', 10)
    const sc = localStorage.getItem('spellCheckEnabled') !== 'false'
    setTheme(t)
    setFontSize(fs)
    setViewMode(vm)
    setSidebarWidth(sw)
    setSpellCheckEnabled(sc)
  }, [setViewMode])

  // Apply theme
  useEffect(() => {
    const root = document.documentElement
    root.classList.remove('dark', 'sepia', 'high-contrast', 'obsidian')
    if (theme === 'dark') {
      root.classList.add('dark')
    } else if (theme === 'sepia') {
      root.classList.add('sepia')
    } else if (theme === 'high-contrast') {
      root.classList.add('high-contrast')
    } else if (theme === 'obsidian') {
      root.classList.add('obsidian')
    } else if (theme === 'system') {
      if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
        root.classList.add('dark')
      }
    }
    localStorage.setItem('theme', theme)
  }, [theme])

  // Global keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey
      if (ctrl && e.key === 's') {
        e.preventDefault()
        saveNow()
      } else if (ctrl && e.key === 'p') {
        e.preventDefault()
        setShowSearch(true)
      } else if (ctrl && e.key === '\\') {
        e.preventDefault()
        setSidebarOpen(!sidebarOpen)
      } else if (ctrl && e.key === 'w') {
        e.preventDefault()
        if (activeTabPath) {
          const tab = openTabs.find((t) => t.path === activeTabPath)
          if (!tab?.isDirty || confirm('Unsaved changes. Close anyway?')) {
            closeTab(activeTabPath)
          }
        }
      } else if (e.key === 'Escape') {
        setShowSearch(false)
        setShowSettings(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [saveNow, sidebarOpen, setSidebarOpen, activeTabPath, openTabs, closeTab, openFile])

  // Warn before unload if dirty
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (openTabs.some((t) => t.isDirty)) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [openTabs])

  const isDraftMode = isLg && openTabs.length === 0 && !activeTabPath

  // Reset draft content whenever we enter draft mode (cold start or after tab close)
  useEffect(() => {
    if (isDraftMode) setDraftContent('')
  }, [isDraftMode])

  // Sidebar resize handlers (desktop only)
  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    isResizing.current = true
    resizeStartX.current = e.clientX
    resizeStartWidth.current = sidebarWidth

    const handleMouseMove = (ev: MouseEvent) => {
      if (!isResizing.current) return
      const delta = ev.clientX - resizeStartX.current
      const newWidth = Math.min(480, Math.max(160, resizeStartWidth.current + delta))
      setSidebarWidth(newWidth)
    }

    const handleMouseUp = () => {
      if (!isResizing.current) return
      isResizing.current = false
      setSidebarWidth((w) => {
        localStorage.setItem('sidebarWidth', String(w))
        return w
      })
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handleMouseUp)
    }

    window.addEventListener('mousemove', handleMouseMove)
    window.addEventListener('mouseup', handleMouseUp)
  }, [sidebarWidth])

  const activeTab = openTabs.find((t) => t.path === activeTabPath)

  const createNewFile = async (parentPath?: string) => {
    let name = 'new-note'
    let attempt = 0
    let filePath = parentPath ? `${parentPath}/${name}.md` : `${name}.md`
    
    let createdContent = ''
    while (true) {
      try {
        const result = await offlineCreateFile(filePath, '')
        createdContent = result.content
        break
      } catch (e) {
        const msg = e instanceof Error ? e.message : ''
        if (attempt < 100 && msg.toLowerCase().includes('already exists')) {
          attempt++
          name = `new-note-${attempt}`
          filePath = parentPath ? `${parentPath}/${name}.md` : `${name}.md`
          continue
        }
        toast.error(msg || 'Failed to create file')
        return
      }
    }
    refreshTree(true)
    if (parentPath) {
      const parts = parentPath.split('/')
      const ancestors = parts.map((_, i) => parts.slice(0, i + 1).join('/'))
      useEditorStore.getState().requestExpandPaths(ancestors)
    }
    const nowSec = Math.floor(Date.now() / 1000)
    openFile(filePath, createdContent, nowSec)
    if (!isLg) setSidebarOpen(false)
    await putDoc({
      path: filePath,
      content: createdContent,
      serverMtime: nowSec,
      localMtime: nowSec,
      isDirty: false,
      editStartServerMtime: undefined,
    })
  }

  const createNewFolder = async (parentPath?: string) => {
    const name = prompt('Folder name:')
    if (!name) return
    const folderPath = parentPath ? `${parentPath}/${name}` : name
    try {
      await offlineCreateFolder(folderPath)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to create folder')
      return
    }
    refreshTree(true)
    if (parentPath) {
      const parts = parentPath.split('/')
      const ancestors = parts.map((_, i) => parts.slice(0, i + 1).join('/'))
      useEditorStore.getState().requestExpandPaths(ancestors)
    }
    useEditorStore.getState().setSelectedItems([{ path: folderPath, type: 'folder' }])
  }

  const createFromDraft = useCallback(async (content: string) => {
    if (!content.trim()) return
    const base = getFilenameFromContent(content)
    let filePath = `${base}.md`
    let attempt = 1
    while (true) {
      const res = await fetch('/api/files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: filePath, content }),
      })
      const data = await res.json()
      if (res.ok) {
        refreshTree(true)
        const now = Math.floor(Date.now() / 1000)
        openFile(filePath, data.content ?? '', now)
        if (!isLg) setSidebarOpen(false)
        await putDoc({ path: filePath, content: data.content ?? '', serverMtime: now, localMtime: now, isDirty: false, editStartServerMtime: undefined })
        return
      }
      if (attempt < 5 && typeof data.error === 'string' && data.error.includes('already exists')) {
        attempt++
        filePath = `${base}-${attempt}.md`
      } else {
        toast.error(data.error ?? 'Failed to create note')
        return
      }
    }
  }, [openFile, refreshTree, setSidebarOpen, toast])

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes('Files')) return
    e.preventDefault()
    setIsDragOver(true)
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (e.currentTarget === e.target) setIsDragOver(false)
  }, [])

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragOver(false)
    const allFiles = Array.from(e.dataTransfer.files)
    const mdFiles = allFiles.filter(f => /\.(md|txt)$/i.test(f.name))
    const mediaFiles = allFiles.filter(f =>
      f.type.startsWith('image/') || f.type.startsWith('audio/') || f.type.startsWith('video/') ||
      /\.(heic|heif)$/i.test(f.name)
    )

    if (!mdFiles.length && !mediaFiles.length) {
      toast.error('Only .md, .txt, image, audio, or video files are supported')
      return
    }

    // Handle .md/.txt imports (existing behaviour)
    for (const file of mdFiles) {
      const content = await file.text()
      const base = getFilenameFromContent(file.name)
      let filePath = `${base}.md`
      let attempt = 1
      while (true) {
        const res = await fetch('/api/files', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: filePath, content }),
        })
        const data = await res.json()
        if (res.ok) {
          const now = Math.floor(Date.now() / 1000)
          openFile(filePath, data.content ?? '', now)
          await putDoc({ path: filePath, content: data.content ?? '', serverMtime: now, localMtime: now, isDirty: false, editStartServerMtime: undefined })
          if (!isLg) setSidebarOpen(false)
          break
        }
        if (attempt < 10 && typeof data.error === 'string' && data.error.includes('already exists')) {
          attempt++
          filePath = `${base}-${attempt}.md`
        } else {
          toast.error(data.error ?? `Failed to import ${file.name}`)
          break
        }
      }
    }

    // Handle media uploads
    if (mediaFiles.length) {
      await uploadFiles(mediaFiles, (_entry, mdRef) => {
        const activeTab = openTabs.find(t => t.path === activeTabPath)
        if (viewMode === 'code' && editorViewRef.current) {
          insertAtCursor(editorViewRef.current, mdRef)
        } else if (activeTab) {
          handleChange(activeTab.content + '\n\n' + mdRef)
        }
      })
      invalidateMediaStore()
    }

    if (mdFiles.length) {
      refreshTree(true)
      setSidebarOpen(false)
    }
  }, [openFile, refreshTree, setSidebarOpen, toast, uploadFiles, openTabs, activeTabPath, viewMode, handleChange, invalidateMediaStore])

  const handlePaste = useCallback(async (e: React.ClipboardEvent) => {
    // View mode is handled inside WysiwygPane via TipTap editorProps.handlePaste
    // so the image lands at the cursor instead of appended to the document.
    if (viewMode !== 'code' || !editorViewRef.current) return
    const items = e.clipboardData?.items
    if (!items) return
    const mediaFiles: File[] = []
    for (const item of Array.from(items)) {
      if (item.kind !== 'file') continue
      const file = item.getAsFile()
      if (!file) continue
      if (
        file.type.startsWith('image/') ||
        file.type.startsWith('audio/') ||
        file.type.startsWith('video/') ||
        /\.(heic|heif)$/i.test(file.name)
      ) {
        mediaFiles.push(file)
      }
    }
    if (!mediaFiles.length) return
    e.preventDefault()
    e.stopPropagation()

    await uploadFiles(mediaFiles, (_entry, mdRef) => {
      if (editorViewRef.current) insertAtCursor(editorViewRef.current, mdRef)
    })
    invalidateMediaStore()
  }, [uploadFiles, viewMode, invalidateMediaStore])

  const handleDraftChange = useCallback((content: string) => {
    setDraftContent(content)
    if (createDraftTimerRef.current) clearTimeout(createDraftTimerRef.current)
    if (!content.trim()) return
    createDraftTimerRef.current = setTimeout(() => createFromDraft(content), 2000)
  }, [createFromDraft])

  const isDarkMode =
    theme === 'dark' ||
    theme === 'high-contrast' ||
    theme === 'obsidian' ||
    (theme === 'system' && typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches)

  return (
    <div className="flex flex-col h-dvh overflow-hidden bg-[var(--bg)] text-[var(--fg)]">
      <RevalidationBar />
      <ConflictDialog />
      <Toaster />
      {/* Header */}
      <header className="flex items-center gap-2 px-3 h-12 border-b border-[var(--border)] bg-[var(--sidebar-bg)] shrink-0 z-50">
        <button
          className="p-1.5 rounded hover:bg-[var(--tab-hover)]"
          onClick={() => setSidebarOpen(!sidebarOpen)}
          title="Toggle sidebar (Ctrl+\)"
        >
          <Menu size={18} />
        </button>
        <span className="font-semibold text-sm mr-auto">Tinker Note</span>
        <OfflineIndicator onSyncNow={runSync} />
        {activeTab && (
          <button
            className={`p-2 rounded transition-opacity ${
              activeTab.isDirty
                ? 'hover:bg-[var(--tab-hover)] text-blue-400'
                : 'opacity-40 cursor-default'
            }`}
            onClick={() => activeTab.isDirty && saveNow()}
            title="Save (Ctrl+S)"
          >
            <Save size={18} />
          </button>
        )}
        <a
          href="/blog"
          className="p-2 rounded hover:bg-[var(--tab-hover)]"
          title="View blog"
        >
          <BookOpen size={18} />
        </a>
        <button
          className="p-2 rounded hover:bg-[var(--tab-hover)]"
          onClick={() => setShowSearch(true)}
          title="Search (Ctrl+P)"
        >
          <Search size={18} />
        </button>
        <button
          className="p-2 rounded hover:bg-[var(--tab-hover)]"
          onClick={() => setShowSettings(!showSettings)}
          title="Settings"
        >
          <Settings size={18} />
        </button>
        <button
          className="p-2 rounded hover:bg-[var(--tab-hover)]"
          onClick={() => setShowHelp(true)}
          title="Help & shortcuts"
        >
          <HelpCircle size={18} />
        </button>
      </header>

      <div className="flex flex-1 overflow-hidden relative">
        {/* Mobile backdrop */}
        {sidebarOpen && (
          <div
            className="fixed inset-0 z-30 bg-black/50 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        {/* Sidebar */}
        <aside
          data-sidebar="true"
          className={`
            flex flex-col border-r border-[var(--border)] bg-[var(--sidebar-bg)] shrink-0 transition-all duration-200 select-none
            fixed top-12 inset-x-0 bottom-0 z-40 lg:relative lg:top-auto lg:inset-auto lg:z-auto
            ${sidebarOpen ? 'flex' : 'hidden'}
          `}
          style={isLg ? { width: `${sidebarWidth}px` } : undefined}
        >
          <div className="flex-1 overflow-y-auto py-2">
            <FileTree
                tree={tree}
                pinned={pinned}
                loading={treeLoading}
                error={treeError}
                refresh={refreshTree}
                applyReorderLocal={applyReorderLocal}
                applyMoveLocal={applyMoveLocal}
                verifyOrSync={verifyOrSync}
                onNewFile={createNewFile}
                onNewFolder={createNewFolder}
              />
          </div>
          <TreeAiDock tree={tree} refreshTree={refreshTree} />
          {/* Resize handle (desktop only) */}
          <div
            className="hidden lg:block absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-[var(--accent)] opacity-0 hover:opacity-50 transition-opacity"
            onMouseDown={handleResizeStart}
          />
        </aside>

        {/* Main editor area */}
        <main
          className="flex flex-col flex-1 overflow-hidden relative"
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onPasteCapture={handlePaste}
        >
          {isDragOver && (
            <div className="absolute inset-0 z-50 flex items-center justify-center border-2 border-dashed border-[var(--accent)] bg-[var(--bg)]/80 pointer-events-none">
              <span className="text-[var(--accent)] text-sm font-medium">Drop files to import (.md/.txt) or upload media</span>
            </div>
          )}
          <Breadcrumb onTreeRefresh={refreshTree} />

          {/* Editor / Preview */}
          {isLoadingFile ? (
            <div className="flex-1 flex items-center justify-center text-[var(--icon-muted)]">
              <Loader2 size={24} className="animate-spin" />
            </div>
          ) : activeTab ? (
            <div className="flex flex-1 overflow-hidden">
              {viewMode === 'code' ? (
                <div className="flex flex-col flex-1 overflow-hidden">
                  <Toolbar editorView={editorViewRef.current} />
                  <div className="flex-1 overflow-hidden">
                    <EditorPane
                      value={activeTab.content}
                      onChange={handleChange}
                      onViewReady={(v) => { editorViewRef.current = v }}
                      fontSize={fontSize}
                      darkMode={isDarkMode}
                      spellCheck={spellCheckEnabled}
                    />
                  </div>
                </div>
              ) : (
                <div className="flex flex-col flex-1 overflow-hidden">
                  <WysiwygPane
                    path={activeTab.path}
                    content={activeTab.content}
                    onChange={handleChange}
                    fontSize={fontSize}
                    spellCheck={spellCheckEnabled}
                  />
                </div>
              )}
            </div>
          ) : isDraftMode ? (
            <div className="flex flex-col flex-1 overflow-hidden">
              {viewMode === 'code' ? (
                <div className="flex flex-col flex-1 overflow-hidden">
                  <Toolbar editorView={editorViewRef.current} />
                  <div className="flex-1 overflow-hidden">
                    <EditorPane
                      value={draftContent}
                      onChange={handleDraftChange}
                      onViewReady={(v) => { editorViewRef.current = v }}
                      fontSize={fontSize}
                      darkMode={isDarkMode}
                      placeholder="Start writing…"
                      spellCheck={spellCheckEnabled}
                    />
                  </div>
                </div>
              ) : (
                <div className="flex flex-col flex-1 overflow-hidden">
                  <WysiwygPane
                    path=""
                    content={draftContent}
                    onChange={handleDraftChange}
                    fontSize={fontSize}
                    placeholder="Start writing…"
                    spellCheck={spellCheckEnabled}
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center text-[var(--icon-muted)] text-sm">
              Open a file from the sidebar
            </div>
          )}
        </main>
      </div>

      <EditorAiDock />

      {/* Search modal */}
      {showSearch && (
        <SearchModal tree={tree} onClose={() => setShowSearch(false)} />
      )}

      {/* Help modal */}
      {showHelp && <HelpModal onClose={() => setShowHelp(false)} />}

      {/* Recycle bin modal */}
      {showRecycleBin && (
        <RecycleBinModal onClose={() => setShowRecycleBin(false)} refreshTree={refreshTree} />
      )}

      {/* Settings panel */}
      {showSettings && (
        <div className="fixed inset-0 z-50 flex items-start justify-end pt-14 pr-4" onClick={() => { setShowSettings(false); setShowMediaManager(false) }}>
          <div
            className="bg-[var(--bg)] border border-[var(--border)] rounded-lg shadow-xl text-sm flex flex-col"
            style={{ width: showMediaManager ? '22rem' : '16rem', ...(showMediaManager ? { height: '80vh' } : { maxHeight: '80vh' }) }}
            onClick={(e) => e.stopPropagation()}
          >
            {showMediaManager ? (
              <MediaManager onBack={() => setShowMediaManager(false)} />
            ) : (
              <div className="p-4">
                <h3 className="font-semibold mb-3">Settings</h3>

                <div className="mb-3">
                  <label className="block text-[var(--icon-muted)] mb-1">Theme</label>
                  <select
                    value={theme}
                    onChange={(e) => setTheme(e.target.value as typeof theme)}
                    className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded px-2 py-1"
                  >
                    <option value="system">System</option>
                    <option value="light">Light</option>
                    <option value="dark">Dark</option>
                    <option value="obsidian">Obsidian</option>
                    <option value="sepia">Sepia</option>
                    <option value="high-contrast">High Contrast</option>
                  </select>
                </div>

                <div className="mb-3">
                  <label className="block text-[var(--icon-muted)] mb-1">Font size</label>
                  <select
                    value={fontSize}
                    onChange={(e) => {
                      const v = parseInt(e.target.value, 10)
                      setFontSize(v)
                      localStorage.setItem('fontSize', String(v))
                    }}
                    className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded px-2 py-1"
                  >
                    {[12, 14, 16, 18].map((s) => (
                      <option key={s} value={s}>{s}px</option>
                    ))}
                  </select>
                </div>

                <div className="mb-3">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={spellCheckEnabled}
                      onChange={(e) => {
                        const v = e.target.checked
                        setSpellCheckEnabled(v)
                        localStorage.setItem('spellCheckEnabled', String(v))
                      }}
                    />
                    <span>Spell check</span>
                  </label>
                </div>

                <div className="mb-3 pt-3 border-t border-[var(--border)]">
                  <label className="block text-[var(--icon-muted)] mb-1">Blog</label>
                  <button
                    onClick={async () => {
                      setRebuilding(true)
                      try {
                        const res = await fetch('/api/blog/rebuild', { method: 'POST' })
                        if (res.ok) {
                          await fetchBlogStatus()
                          toast.info('Blog rebuilt')
                        } else {
                          toast.error('Rebuild failed')
                        }
                      } finally {
                        setRebuilding(false)
                      }
                    }}
                    disabled={rebuilding}
                    className="w-full text-xs py-1.5 px-2 rounded border border-[var(--border)] hover:bg-[var(--tab-hover)] disabled:opacity-50"
                  >
                    {rebuilding ? 'Rebuilding…' : 'Rebuild Blog'}
                  </button>
                </div>

                <div className="mb-3 pt-3 border-t border-[var(--border)]">
                  <label className="block text-[var(--icon-muted)] mb-1">Media</label>
                  <button
                    onClick={() => setShowMediaManager(true)}
                    className="w-full text-xs py-1.5 px-2 rounded border border-[var(--border)] hover:bg-[var(--tab-hover)] flex items-center justify-between"
                  >
                    <span className="flex items-center gap-1.5">
                      <ImageIcon size={12} />
                      Manage Media
                    </span>
                    <span className="text-[var(--icon-muted)]">→</span>
                  </button>
                </div>

                <div className="mb-3 pt-3 border-t border-[var(--border)]">
                  <label className="block text-[var(--icon-muted)] mb-1">Recycle Bin</label>
                  <button
                    onClick={() => { setShowRecycleBin(true); setShowSettings(false) }}
                    className="w-full text-xs py-1.5 px-2 rounded border border-[var(--border)] hover:bg-[var(--tab-hover)] flex items-center justify-between"
                  >
                    <span className="flex items-center gap-1.5">
                      <Trash2 size={12} />
                      Open Recycle Bin
                    </span>
                    <span className="text-[var(--icon-muted)]">→</span>
                  </button>
                </div>

                <UserManagement />

                {session?.user?.email && (
                  <div className="mb-3 pt-3 border-t border-[var(--border)]">
                    <div className="text-[var(--icon-muted)] text-xs mb-2 truncate" title={session.user.email}>
                      {session.user.email}
                    </div>
                    <button
                      onClick={() => signOut({ callbackUrl: '/login' })}
                      className="w-full text-xs py-1.5 px-2 rounded hover:bg-red-500/20 text-red-400 border border-red-500/30"
                    >
                      Sign out
                    </button>
                  </div>
                )}

                <div className="pt-3 border-t border-[var(--border)] text-xs text-gray-500 text-center">
                  tinker-note<br />v{process.env.NEXT_PUBLIC_APP_VERSION}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
