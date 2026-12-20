'use client'

import { useState, useEffect, useLayoutEffect, useCallback, useRef } from 'react'
import { flushSync } from 'react-dom'
import { withViewTransition } from '@/lib/motion'
import { backend } from '@/lib/activeBackend'
import { useEditorStore } from '@/store/editorStore'
import { useEditor } from '@/hooks/useEditor'
import { useFileTree } from '@/hooks/useFileTree'
import { useOpenFile } from '@/hooks/useOpenFile'
import { setNoteOpener } from '@/components/plugins/notesHost'
import { usePageStore } from '@/store/pageStore'
import { useToast } from '@/store/toastStore'
import { useBlogStore } from '@/store/blogStore'
import { useShareStore } from '@/store/shareStore'
import { onVaultChange } from '@/lib/vaultEvents'
import { useMediaStore } from '@/store/mediaStore'
import { useRecentsStore } from '@/store/recentsStore'
import { useMediaUpload } from '@/hooks/useMediaUpload'
import { useSyncLoop } from '@/hooks/useSyncLoop'
import { putDoc } from '@/lib/docCache'
import { offlineCreateFile, offlineCreateFolder } from '@/lib/backend/sync/offlineMutations'
import { insertAtCursor } from '@/lib/editorUtils'
import { getFilenameFromContent } from '@/lib/appShellUtils'
import { encryptNote, isUnlocked } from '@/lib/crypto/keyring'
import { collectDropped, entriesOf } from '@/lib/dropEntries'
import { importToVault } from '@/lib/importToVault'
import { liveImportEnv, summariseImport } from '@/lib/importToVaultEnv'
import type { EditorView } from '@codemirror/view'
import type { ViewMode } from '@/types'
import { defaultNewParent, inDefaultFolder } from '@/src/host'
import { runNoteCommand } from '@/lib/print/noteCommands'

export function useAppShellCore(isLg: boolean) {
  const {
    openTabs,
    activeTabPath,
    viewMode,
    htmlMode,
    sidebarOpen,
    isLoadingFile,
    openFile,
    closeTab,
    setViewMode,
    setSidebarOpen,
    markDirty,
  } = useEditorStore()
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
  const { handleChange, saveNow } = useEditor(refreshTree)
  const refreshTreeSilent = useCallback(() => { refreshTree(true) }, [refreshTree])
  const { runSync } = useSyncLoop(refreshTreeSilent)

  const [showSearch, setShowSearch] = useState(false)
  const [searchInitialMode, setSearchInitialMode] = useState<'filename' | 'content'>('filename')
  const [showSettings, setShowSettings] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [showMediaManager, setShowMediaManager] = useState(false)
  const [showRecycleBin, setShowRecycleBin] = useState(false)
  const [showBlogConfig, setShowBlogConfig] = useState(false)
  // Start from the stored theme: the apply below is a layout effect, so it runs before the first paint
  // and would otherwise replace the class index.html's init script set with the 'system' default.
  const [theme, setThemeState] = useState<'dark' | 'light' | 'system' | 'sepia' | 'high-contrast' | 'obsidian'>(() => {
    try {
      return (localStorage.getItem('theme') as 'dark' | 'light' | 'system' | 'sepia' | 'high-contrast' | 'obsidian' | null) ?? 'system'
    } catch {
      return 'system'
    }
  })
  // Persist at the change site (not in the apply effect) so the initial
  // 'system' state can never clobber a stored theme during mount.
  const setTheme = useCallback((t: typeof theme) => {
    // Cross-fade to the new theme: the layout effect below applies it inside flushSync, so the
    // View Transition captures the new look in its callback.
    withViewTransition(() => flushSync(() => setThemeState(t)))
    try { localStorage.setItem('theme', t) } catch {}
  }, [])
  const [fontSize, setFontSize] = useState(16)
  const [spellCheckEnabled, setSpellCheckEnabled] = useState(true)
  const [isDragOver, setIsDragOver] = useState(false)
  const [draftContent, setDraftContent] = useState('')
  const [newFolderRequest, setNewFolderRequest] = useState<{ parentPath?: string } | null>(null)
  const [userBlogSlug, setUserBlogSlug] = useState<string | null>(null)

  const invalidateMediaStore = useMediaStore((s) => s.invalidate)
  const { uploadFiles } = useMediaUpload()
  const hydrateRecents = useRecentsStore((s) => s.hydrate)
  const fetchBlogStatus = useBlogStore((s) => s.fetch)
  const fetchShareStatus = useShareStore((s) => s.fetch)

  const editorViewRef = useRef<EditorView | null>(null)
  const createDraftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Initialize blog published-paths store
  // Publishing needs a server; a backend without it (Local mode) makes no blog/share calls at all.
  useEffect(() => { if (backend().capabilities.publish) fetchBlogStatus() }, [fetchBlogStatus])

  // Fetch current user's blog slug for header link
  useEffect(() => {
    if (!backend().capabilities.publish) return
    fetch('/api/blog/config')
      .then((r) => r.ok ? r.json() : null)
      .then((data) => { if (data?.blogName) setUserBlogSlug(data.blogName) })
      .catch(() => {})
  }, [])

  // Initialize share store
  useEffect(() => { if (backend().capabilities.publish) fetchShareStatus() }, [fetchShareStatus])
  // The server moves a link with its note and ends it with a deleted note: re-read after the tree changes.
  useEffect(() => {
    if (!backend().capabilities.publish) return
    return onVaultChange((c) => {
      if (c.source === 'tree') void fetchShareStatus()
    })
  }, [fetchShareStatus])

  // Initialize synced recents
  useEffect(() => { void hydrateRecents() }, [hydrateRecents])

  // How a plugin's `ctx.notes.open(path)` opens a note: like a click in the file tree (on a phone,
  // the note then takes the screen).
  const { openFile: openFileWithCache } = useOpenFile()
  useEffect(
    () =>
      setNoteOpener(async (path) => {
        const page = usePageStore.getState().page
        // On a phone, leave the home screen first. Opening the note closes the page, and with the
        // home screen still up that moment looks like "nothing open" to the Back guard
        // (hooks/useMobileBackButton.ts), which would drop its history entry; the late Back that
        // drop causes then took the user straight home again.
        if (!isLg) useEditorStore.getState().setSidebarOpen(false)
        await openFileWithCache(path)
        // On a phone the page lives on the home screen, under the note: keep it so Back returns to it.
        if (!isLg && page) usePageStore.getState().open(page)
      }),
    [openFileWithCache, isLg],
  )

  // Surface errors from the Web Share Target POST handler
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
    const sc = localStorage.getItem('spellCheckEnabled') !== 'false'
    setThemeState(t)
    setFontSize(fs)
    setViewMode(vm)
    setSpellCheckEnabled(sc)
  }, [setViewMode])

  // Apply theme (a layout effect, so it runs inside setTheme's flushSync and the theme cross-fade sees it)
  useLayoutEffect(() => {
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
    // Keep browser chrome (status bar / title bar) in sync with the active
    // in-app theme, which may differ from the OS color scheme.
    const chromeColor = getComputedStyle(root).getPropertyValue('--sidebar-bg').trim()
    if (chromeColor) {
      document.querySelectorAll('meta[name="theme-color"]').forEach((m) => {
        m.setAttribute('content', chromeColor)
      })
    }
  }, [theme])

  // Global keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey
      if (ctrl && e.key === 's') {
        e.preventDefault()
        saveNow()
      } else if (ctrl && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setSearchInitialMode('content')
        setShowSearch(true)
      } else if (ctrl && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'p') {
        // Print the open note (Ctrl+P stays Search). The note header does it: it has the note.
        e.preventDefault()
        runNoteCommand('print')
      } else if (ctrl && e.key === 'p') {
        e.preventDefault()
        setSearchInitialMode('filename')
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
  }, [saveNow, sidebarOpen, setSidebarOpen, activeTabPath, openTabs, closeTab])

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

  // Reset draft content when entering draft mode
  useEffect(() => {
    if (isDraftMode) setDraftContent('')
  }, [isDraftMode])

  const activeTab = openTabs.find((t) => t.path === activeTabPath)

  const isDarkMode =
    theme === 'dark' ||
    theme === 'high-contrast' ||
    theme === 'obsidian' ||
    (theme === 'system' && typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches)

  const createNewFile = async (requestedParent?: string) => {
    // With no folder chosen the note goes to the host's default (a desktop workspace's first folder).
    const parentPath = requestedParent || defaultNewParent() || undefined
    let name = 'new-note'
    let attempt = 0
    let filePath = parentPath ? `${parentPath}/${name}.md` : `${name}.md`

    let createdContent = ''
    while (true) {
      try {
        const result = await offlineCreateFile(filePath, '', true)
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

  const createNewFolder = (parentPath?: string) => {
    setNewFolderRequest({ parentPath })
  }

  const cancelNewFolder = () => setNewFolderRequest(null)

  const confirmNewFolder = async (name: string) => {
    const parentPath = newFolderRequest?.parentPath || defaultNewParent() || undefined
    const folderPath = parentPath ? `${parentPath}/${name}` : name
    try {
      await offlineCreateFolder(folderPath, true)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to create folder')
      return
    }
    setNewFolderRequest(null)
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
    let filePath = inDefaultFolder(`${base}.md`)
    let attempt = 1
    while (true) {
      // Per attempt, not hoisted: a collision retry is a genuinely different
      // path and must get its own envelope id (lib/crypto/recordIds.ts is
      // keyed by path), not the one minted for the path that was taken.
      const body = isUnlocked() ? await encryptNote(content, filePath) : content
      const res = await backend().create(filePath, body, { placeAtTop: true })
      if (res.ok) {
        refreshTree(true)
        const now = Math.floor(Date.now() / 1000)
        // The server never rewrites an envelope, so for an encrypted vault
        // the plaintext already in hand is exactly what's now stored — no
        // need to decrypt data.content back (see offlineCreateFile in
        // lib/backend/sync/offlineMutations.ts for the full reasoning).
        const savedContent = isUnlocked() ? content : (res.data.content ?? '')
        openFile(filePath, savedContent, now)
        if (!isLg) setSidebarOpen(false)
        await putDoc({ path: filePath, content: savedContent, serverMtime: now, localMtime: now, isDirty: false, editStartServerMtime: undefined })
        return
      }
      if (attempt < 5 && res.error.includes('already exists')) {
        attempt++
        filePath = inDefaultFolder(`${base}-${attempt}.md`)
      } else {
        toast.error(res.detail ?? 'Failed to create note')
        return
      }
    }
  }, [openFile, refreshTree, setSidebarOpen, toast, isLg])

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
    // A dropped folder (or several notes with images beside them) goes through the import pipeline: structure kept,
    // relative images uploaded and relinked, existing notes never overwritten silently, a summary at the end.
    // Entries must be read synchronously, before the first await.
    const entries = entriesOf(e.dataTransfer)
    if (entries.some((en) => en.isDirectory)) {
      try {
        const dropped = await collectDropped(entries)
        const result = await importToVault(dropped.sources, liveImportEnv(dropped), { destFolder: defaultNewParent(), onCollision: 'keep-both' })
        refreshTree(true)
        invalidateMediaStore()
        const msg = summariseImport(result)
        if (result.failed.length) toast.error(`${msg}: ${result.failed[0].path}: ${result.failed[0].error}`)
        else toast.info(msg)
      } catch (err) {
        toast.error(`Import failed: ${err instanceof Error ? err.message : 'unknown error'}`)
      }
      return
    }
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

    for (const file of mdFiles) {
      const content = await file.text()
      const base = getFilenameFromContent(file.name)
      let filePath = inDefaultFolder(`${base}.md`)
      let attempt = 1
      while (true) {
        const body = isUnlocked() ? await encryptNote(content, filePath) : content
        const res = await backend().create(filePath, body, { placeAtTop: true })
        if (res.ok) {
          const now = Math.floor(Date.now() / 1000)
          const savedContent = isUnlocked() ? content : (res.data.content ?? '')
          openFile(filePath, savedContent, now)
          await putDoc({ path: filePath, content: savedContent, serverMtime: now, localMtime: now, isDirty: false, editStartServerMtime: undefined })
          if (!isLg) setSidebarOpen(false)
          break
        }
        if (attempt < 10 && res.error.includes('already exists')) {
          attempt++
          filePath = inDefaultFolder(`${base}-${attempt}.md`)
        } else {
          toast.error(res.detail ?? `Failed to import ${file.name}`)
          break
        }
      }
    }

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
      if (!isLg) setSidebarOpen(false)
    }
  }, [openFile, refreshTree, setSidebarOpen, toast, uploadFiles, openTabs, activeTabPath, viewMode, handleChange, invalidateMediaStore, isLg])

  const handlePaste = useCallback(async (e: React.ClipboardEvent) => {
    // View mode is handled inside WysiwygPane via TipTap editorProps.handlePaste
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

  return {
    // editor store
    openTabs,
    activeTabPath,
    viewMode,
    htmlMode,
    sidebarOpen,
    isLoadingFile,
    openFile,
    closeTab,
    setViewMode,
    setSidebarOpen,
    markDirty,
    // editor hooks
    handleChange,
    saveNow,
    // toast
    toast,
    // file tree
    tree,
    pinned,
    treeLoading,
    treeError,
    refreshTree,
    applyReorderLocal,
    applyMoveLocal,
    verifyOrSync,
    runSync,
    // modal state
    showSearch,
    setShowSearch,
    searchInitialMode,
    showSettings,
    setShowSettings,
    showHelp,
    setShowHelp,
    showMediaManager,
    setShowMediaManager,
    showRecycleBin,
    setShowRecycleBin,
    showBlogConfig,
    setShowBlogConfig,
    newFolderRequest,
    confirmNewFolder,
    cancelNewFolder,
    // blog
    userBlogSlug,
    // settings
    theme,
    setTheme,
    fontSize,
    setFontSize,
    spellCheckEnabled,
    setSpellCheckEnabled,
    // drag state
    isDragOver,
    // draft
    draftContent,
    // derived
    activeTab,
    isDraftMode,
    isDarkMode,
    // handlers
    createNewFile,
    createNewFolder,
    createFromDraft,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handlePaste,
    handleDraftChange,
    // refs
    editorViewRef,
    // media
    invalidateMediaStore,
    uploadFiles,
    // blog
    fetchBlogStatus,
  }
}
