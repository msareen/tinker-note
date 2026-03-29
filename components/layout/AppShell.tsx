'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import dynamic from 'next/dynamic'
import { useSession, signOut } from 'next-auth/react'
import { Menu, Save, Search, Settings, Loader2 } from 'lucide-react'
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
import { useSyncLoop } from '@/hooks/useSyncLoop'
import { putDoc } from '@/lib/docCache'
import type { EditorView } from '@codemirror/view'
import type { ViewMode } from '@/types'

const EditorPane = dynamic(() => import('@/components/Editor/EditorPane'), { ssr: false })
const WysiwygPane = dynamic(() => import('@/components/Editor/WysiwygPane'), { ssr: false })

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
  const { tree, loading: treeLoading, error: treeError, refresh: refreshTree } = useFileTree()
  useSyncLoop(refreshTree)
  const [showSearch, setShowSearch] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [theme, setTheme] = useState<'dark' | 'light' | 'system'>('system')
  const [fontSize, setFontSize] = useState(16)
  const [sidebarWidth, setSidebarWidth] = useState(240)

  const editorViewRef = useRef<EditorView | null>(null)
  const isResizing = useRef(false)
  const resizeStartX = useRef(0)
  const resizeStartWidth = useRef(240)
  const [isLg, setIsLg] = useState(false)

  // Track desktop breakpoint for conditional sidebar width
  useEffect(() => {
    const check = () => setIsLg(window.innerWidth >= 1024)
    check()
    window.addEventListener('resize', check)
    return () => window.removeEventListener('resize', check)
  }, [])

  // Load settings from localStorage
  useEffect(() => {
    const t = (localStorage.getItem('theme') as 'dark' | 'light' | 'system') ?? 'system'
    const fs = parseInt(localStorage.getItem('fontSize') ?? '16', 10)
    const raw = localStorage.getItem('viewMode')
    const vm = (raw === 'code' ? 'code' : 'view') as ViewMode
    const sw = parseInt(localStorage.getItem('sidebarWidth') ?? '240', 10)
    setTheme(t)
    setFontSize(fs)
    setViewMode(vm)
    setSidebarWidth(sw)
  }, [setViewMode])

  // Apply theme
  useEffect(() => {
    const root = document.documentElement
    if (theme === 'dark') {
      root.classList.add('dark')
    } else if (theme === 'light') {
      root.classList.remove('dark')
    } else {
      if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
        root.classList.add('dark')
      } else {
        root.classList.remove('dark')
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
    const name = prompt('File name (without .md):')
    if (!name) return
    const filePath = parentPath ? `${parentPath}/${name}.md` : `${name}.md`
    const res = await fetch('/api/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: filePath, content: '' }),
    })
    const data = await res.json()
    if (!res.ok) {
      alert(data.error ?? 'Failed to create file')
      return
    }
    refreshTree()
    const now = Math.floor(Date.now() / 1000)
    openFile(filePath, data.content ?? '', now)
    await putDoc({
      path: filePath,
      content: data.content ?? '',
      serverMtime: now,
      localMtime: now,
      isDirty: false,
      editStartServerMtime: undefined,
    })
  }

  const createNewFolder = async (parentPath?: string) => {
    const name = prompt('Folder name:')
    if (!name) return
    const folderPath = parentPath ? `${parentPath}/${name}` : name
    const res = await fetch('/api/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: folderPath }),
    })
    if (!res.ok) {
      const data = await res.json()
      alert(data.error ?? 'Failed to create folder')
      return
    }
    refreshTree()
  }

  const isDarkMode =
    theme === 'dark' ||
    (theme === 'system' && typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches)

  return (
    <div className="flex flex-col h-dvh overflow-hidden bg-[var(--bg)] text-[var(--fg)]">
      <RevalidationBar />
      <ConflictDialog />
      {/* Header */}
      <header className="flex items-center gap-2 px-3 h-12 border-b border-[var(--border)] bg-[var(--sidebar-bg)] shrink-0 z-50">
        <button
          className="p-1.5 rounded hover:bg-[var(--tab-hover)]"
          onClick={() => setSidebarOpen(!sidebarOpen)}
          title="Toggle sidebar (Ctrl+\)"
        >
          <Menu size={18} />
        </button>
        <span className="font-semibold text-sm mr-auto">Not(e)</span>
        <OfflineIndicator />
        {activeTab && (
          <div className="flex items-center gap-1">
            {(['view', 'code'] as ViewMode[]).map((m) => (
              <button
                key={m}
                className={`px-2.5 py-1 text-sm rounded ${
                  viewMode === m ? 'bg-[var(--accent)] text-white' : 'hover:bg-[var(--tab-hover)]'
                }`}
                onClick={() => { setViewMode(m); localStorage.setItem('viewMode', m) }}
              >
                {m}
              </button>
            ))}
          </div>
        )}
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
          className={`
            flex flex-col border-r border-[var(--border)] bg-[var(--sidebar-bg)] shrink-0 transition-all duration-200
            fixed top-12 inset-x-0 bottom-0 z-40 lg:relative lg:top-auto lg:inset-auto lg:z-auto
            ${sidebarOpen ? 'flex' : 'hidden lg:flex'}
          `}
          style={isLg ? { width: `${sidebarWidth}px` } : undefined}
        >
          <div className="flex-1 overflow-y-auto py-2">
            <FileTree
                tree={tree}
                loading={treeLoading}
                error={treeError}
                refresh={refreshTree}
                onNewFile={createNewFile}
                onNewFolder={createNewFolder}
              />
          </div>
          <div className="flex gap-1 p-2 border-t border-[var(--border)]">
            <button
              className="flex-1 text-xs py-1 px-2 rounded hover:bg-[var(--tab-hover)] border border-[var(--border)]"
              onClick={() => createNewFile()}
            >
              + File
            </button>
            <button
              className="flex-1 text-xs py-1 px-2 rounded hover:bg-[var(--tab-hover)] border border-[var(--border)]"
              onClick={() => createNewFolder()}
            >
              + Folder
            </button>
          </div>

          {/* Resize handle (desktop only) */}
          <div
            className="hidden lg:block absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-[var(--accent)] opacity-0 hover:opacity-50 transition-opacity"
            onMouseDown={handleResizeStart}
          />
        </aside>

        {/* Main editor area */}
        <main className="flex flex-col flex-1 overflow-hidden">
          <Breadcrumb onTreeRefresh={refreshTree} />

          {/* Editor / Preview */}
          {isLoadingFile ? (
            <div className="flex-1 flex items-center justify-center text-gray-400">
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
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center text-gray-400 text-sm">
              Open a file from the sidebar
            </div>
          )}
        </main>
      </div>

      {/* Search modal */}
      {showSearch && (
        <SearchModal tree={tree} onClose={() => setShowSearch(false)} />
      )}

      {/* Settings panel */}
      {showSettings && (
        <div className="fixed inset-0 z-50 flex items-start justify-end pt-14 pr-4" onClick={() => setShowSettings(false)}>
          <div
            className="bg-[var(--bg)] border border-[var(--border)] rounded-lg shadow-xl p-4 w-64 text-sm"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-semibold mb-3">Settings</h3>

            <div className="mb-3">
              <label className="block text-gray-400 mb-1">Theme</label>
              <select
                value={theme}
                onChange={(e) => setTheme(e.target.value as typeof theme)}
                className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded px-2 py-1"
              >
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </div>

            <div className="mb-3">
              <label className="block text-gray-400 mb-1">Font size</label>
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

            {session?.user?.email && (
              <div className="mb-3 pt-3 border-t border-[var(--border)]">
                <div className="text-gray-400 text-xs mb-2 truncate" title={session.user.email}>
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
              powered by not(e)-viewer<br />v{process.env.NEXT_PUBLIC_APP_VERSION}
            </div>

          </div>
        </div>
      )}
    </div>
  )
}
