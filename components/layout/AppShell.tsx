'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import dynamic from 'next/dynamic'
import { useEditorStore } from '@/store/editorStore'
import { useEditor } from '@/hooks/useEditor'
import { useFileTree } from '@/hooks/useFileTree'
import FileTree from '@/components/Sidebar/FileTree'
import Breadcrumb from '@/components/layout/Breadcrumb'
import Toolbar from '@/components/Editor/Toolbar'
import SearchModal from '@/components/SearchModal'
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
    openFile,
    closeTab,
    setViewMode,
    setSidebarOpen,
    markDirty,
  } = useEditorStore()
  const { handleChange, saveNow } = useEditor()
  const { tree, refresh: refreshTree } = useFileTree()
  const [showSearch, setShowSearch] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [theme, setTheme] = useState<'dark' | 'light' | 'system'>('system')
  const [fontSize, setFontSize] = useState(16)

  const editorViewRef = useRef<EditorView | null>(null)
  const mobileSidebarRef = useRef<HTMLDivElement>(null)

  // Load settings from localStorage
  useEffect(() => {
    const t = (localStorage.getItem('theme') as 'dark' | 'light' | 'system') ?? 'system'
    const fs = parseInt(localStorage.getItem('fontSize') ?? '16', 10)
    const raw = localStorage.getItem('viewMode')
    const vm = (raw === 'code' ? 'code' : 'view') as ViewMode
    setTheme(t)
    setFontSize(fs)
    setViewMode(vm)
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
      } else if (ctrl && e.key === 'Tab') {
        e.preventDefault()
        if (openTabs.length > 1) {
          const idx = openTabs.findIndex((t) => t.path === activeTabPath)
          const next = openTabs[(idx + 1) % openTabs.length]
          openFile(next.path, next.content)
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

  const activeTab = openTabs.find((t) => t.path === activeTabPath)

  const createNewFile = async (parentPath?: string) => {
    const name = prompt('File name (without .md):')
    if (!name) return
    const filePath = parentPath ? `${parentPath}/${name}.md` : `${name}.md`
    await fetch('/api/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: filePath, content: '' }),
    })
    refreshTree()
    openFile(filePath, '')
  }

  const createNewFolder = async (parentPath?: string) => {
    const name = prompt('Folder name:')
    if (!name) return
    const folderPath = parentPath ? `${parentPath}/${name}` : name
    await fetch('/api/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: folderPath }),
    })
    refreshTree()
  }

  const isDarkMode =
    theme === 'dark' ||
    (theme === 'system' && typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches)

  return (
    <div className="flex flex-col h-screen bg-[var(--bg)] text-[var(--fg)]">
      {/* Header */}
      <header className="flex items-center gap-2 px-3 h-12 border-b border-[var(--border)] bg-[var(--sidebar-bg)] shrink-0 z-10">
        <button
          className="p-1.5 rounded hover:bg-[var(--tab-hover)] lg:hidden"
          onClick={() => setSidebarOpen(!sidebarOpen)}
          title="Toggle sidebar"
        >
          ☰
        </button>
        <span className="font-semibold text-sm mr-auto">MarkNotes</span>
        {activeTab && (
          <button
            className={`p-1.5 rounded text-sm transition-opacity ${
              activeTab.isDirty
                ? 'hover:bg-[var(--tab-hover)] text-blue-400'
                : 'opacity-40 cursor-default'
            }`}
            onClick={() => activeTab.isDirty && saveNow()}
            title="Save (Ctrl+S)"
          >
            💾
          </button>
        )}
        <button
          className="p-1.5 rounded hover:bg-[var(--tab-hover)] text-sm"
          onClick={() => setShowSearch(true)}
          title="Search (Ctrl+P)"
        >
          🔍
        </button>
        <button
          className="p-1.5 rounded hover:bg-[var(--tab-hover)] text-sm"
          onClick={() => createNewFile()}
          title="New file"
        >
          📄+
        </button>
        <button
          className="p-1.5 rounded hover:bg-[var(--tab-hover)] text-sm"
          onClick={() => createNewFolder()}
          title="New folder"
        >
          📁+
        </button>
        <button
          className="p-1.5 rounded hover:bg-[var(--tab-hover)] text-sm"
          onClick={() => setShowSettings(!showSettings)}
          title="Settings"
        >
          ⚙️
        </button>
      </header>

      <div className="flex flex-1 overflow-hidden">
        {/* Sidebar */}
        <aside
          className={`flex flex-col border-r border-[var(--border)] bg-[var(--sidebar-bg)] transition-all duration-200 shrink-0 ${
            sidebarOpen ? 'w-60' : 'w-0 overflow-hidden'
          }`}
        >
          <div className="flex-1 overflow-y-auto py-2">
            <FileTree onNewFile={createNewFile} onNewFolder={createNewFolder} />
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
        </aside>

        {/* Main editor area */}
        <main className="flex flex-col flex-1 overflow-hidden">
          {/* Tabs */}
          {openTabs.length > 0 && (
            <div className="flex items-center border-b border-[var(--border)] bg-[var(--sidebar-bg)] overflow-x-auto shrink-0">
              {openTabs.map((tab) => (
                <div
                  key={tab.path}
                  className={`flex items-center gap-1 px-3 py-1.5 text-sm cursor-pointer border-r border-[var(--border)] whitespace-nowrap shrink-0 ${
                    tab.path === activeTabPath
                      ? 'bg-[var(--tab-active)]'
                      : 'hover:bg-[var(--tab-hover)]'
                  }`}
                  onClick={() => openFile(tab.path, tab.content)}
                >
                  {tab.isDirty && <span className="text-blue-400 text-xs">●</span>}
                  <span>{tab.path.split('/').pop()?.replace(/\.md$/, '')}</span>
                  <button
                    className="ml-1 opacity-50 hover:opacity-100 text-xs"
                    onClick={(e) => {
                      e.stopPropagation()
                      if (!tab.isDirty || confirm('Unsaved changes. Close?')) {
                        closeTab(tab.path)
                      }
                    }}
                  >
                    ✕
                  </button>
                </div>
              ))}

              {/* View mode toggle */}
              <div className="flex items-center gap-1 ml-auto px-2">
                {(['view', 'code'] as ViewMode[]).map((m) => (
                  <button
                    key={m}
                    className={`px-2 py-0.5 text-xs rounded ${
                      viewMode === m
                        ? 'bg-[var(--accent)] text-white'
                        : 'hover:bg-[var(--tab-hover)]'
                    }`}
                    onClick={() => {
                      setViewMode(m)
                      localStorage.setItem('viewMode', m)
                    }}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>
          )}

          <Breadcrumb />

          {/* Editor / Preview */}
          {activeTab ? (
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

            <div className="text-gray-400 text-xs mt-3">
              ORGANIZER_DIR is configured in .env.local
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
