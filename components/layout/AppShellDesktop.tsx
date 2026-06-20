'use client'

import dynamic from 'next/dynamic'
import { useState } from 'react'
import { signOut } from 'next-auth/react'
import { Menu, Save, Search, Settings, Loader2, BookOpen, ImageIcon, HelpCircle, Trash2, Compass, KeyRound } from 'lucide-react'
import FileTree from '@/components/Sidebar/FileTree'
import Breadcrumb from '@/components/layout/Breadcrumb'
import Toolbar from '@/components/Editor/Toolbar'
import SearchModal from '@/components/SearchModal'
import { RevalidationBar } from '@/components/ui/RevalidationBar'
import { ConflictDialog } from '@/components/ui/ConflictDialog'
import { OfflineIndicator } from '@/components/ui/OfflineIndicator'
import { Toaster } from '@/components/ui/Toaster'
import MediaManager from '@/components/media/MediaManager'
import UserManagement from '@/components/admin/UserManagement'
import HelpModal from '@/components/layout/HelpModal'
import RecycleBinModal from '@/components/RecycleBinModal'
import BlogConfigModal from '@/components/blog/BlogConfigModal'
import ApiKeysModal from '@/components/settings/ApiKeysModal'
import { useAppShellCore } from '@/hooks/useAppShellCore'
import { useSidebarResize } from '@/hooks/useSidebarResize'

const EditorPane = dynamic(() => import('@/components/Editor/EditorPane'), { ssr: false })
const WysiwygPane = dynamic(() => import('@/components/Editor/WysiwygPane'), { ssr: false })
const EditorAiDock = dynamic(() => import('@/components/Editor/EditorAiDock'), { ssr: false })
const TreeAiDock = dynamic(() => import('@/components/Editor/TreeAiDock'), { ssr: false })

export default function AppShellDesktop() {
  const {
    openTabs, activeTabPath, viewMode, sidebarOpen, isLoadingFile,
    closeTab, setViewMode, setSidebarOpen,
    session, handleChange, saveNow, toast,
    tree, pinned, treeLoading, treeError, refreshTree, applyReorderLocal, applyMoveLocal, verifyOrSync, runSync,
    showSearch, setShowSearch,
    showSettings, setShowSettings,
    showHelp, setShowHelp,
    showMediaManager, setShowMediaManager,
    showRecycleBin, setShowRecycleBin,
    theme, setTheme,
    fontSize, setFontSize,
    spellCheckEnabled, setSpellCheckEnabled,
    rebuilding, setRebuilding,
    showBlogConfig, setShowBlogConfig,
    userBlogSlug,
    isDragOver, draftContent,
    activeTab, isDraftMode, isDarkMode,
    createNewFile, createNewFolder,
    handleDragOver, handleDragLeave, handleDrop, handlePaste, handleDraftChange,
    editorViewRef,
    fetchBlogStatus,
  } = useAppShellCore(true)

  const { sidebarWidth, handleResizeStart } = useSidebarResize()
  const [showApiKeys, setShowApiKeys] = useState(false)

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
        <a href="/discover" className="p-2 rounded hover:bg-[var(--tab-hover)]" title="Discover">
          <Compass size={18} />
        </a>
        <a
          href={userBlogSlug ? `/blog/${userBlogSlug}` : '/discover'}
          className="p-2 rounded hover:bg-[var(--tab-hover)]"
          title="My Blog"
        >
          <BookOpen size={18} />
        </a>
        <button className="p-2 rounded hover:bg-[var(--tab-hover)]" onClick={() => setShowSearch(true)} title="Search (Ctrl+P)">
          <Search size={18} />
        </button>
        <button className="p-2 rounded hover:bg-[var(--tab-hover)]" onClick={() => setShowSettings(!showSettings)} title="Settings">
          <Settings size={18} />
        </button>
        <button className="p-2 rounded hover:bg-[var(--tab-hover)]" onClick={() => setShowHelp(true)} title="Help & shortcuts">
          <HelpCircle size={18} />
        </button>
      </header>

      <div className="flex flex-1 overflow-hidden relative">
        {/* Desktop sidebar — relative in layout, resizable */}
        <aside
          data-sidebar="true"
          className={`flex flex-col border-r border-[var(--border)] bg-[var(--sidebar-bg)] shrink-0 transition-all duration-200 select-none ${sidebarOpen ? 'flex' : 'hidden'}`}
          style={{ width: `${sidebarWidth}px` }}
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
          {/* Resize handle */}
          <div
            className="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-[var(--accent)] opacity-0 hover:opacity-50 transition-opacity"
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

      <EditorAiDock onTreeRefresh={refreshTree} saveNow={saveNow} />

      {showSearch && <SearchModal tree={tree} onClose={() => setShowSearch(false)} />}
      {showHelp && <HelpModal onClose={() => setShowHelp(false)} />}
      {showRecycleBin && <RecycleBinModal onClose={() => setShowRecycleBin(false)} refreshTree={refreshTree} />}
      {showBlogConfig && <BlogConfigModal onClose={() => setShowBlogConfig(false)} />}
      {showApiKeys && <ApiKeysModal onClose={() => setShowApiKeys(false)} />}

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
                  <div className="flex flex-col gap-1.5">
                    <button
                      onClick={() => { setShowBlogConfig(true); setShowSettings(false) }}
                      className="w-full text-xs py-1.5 px-2 rounded border border-[var(--border)] hover:bg-[var(--tab-hover)] flex items-center justify-between"
                    >
                      <span>Configure Blog</span>
                      <span className="text-[var(--icon-muted)]">→</span>
                    </button>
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

                <div className="mb-3 pt-3 border-t border-[var(--border)]">
                  <label className="block text-[var(--icon-muted)] mb-1">API Keys</label>
                  <button
                    onClick={() => { setShowApiKeys(true); setShowSettings(false) }}
                    className="w-full text-xs py-1.5 px-2 rounded border border-[var(--border)] hover:bg-[var(--tab-hover)] flex items-center justify-between"
                  >
                    <span className="flex items-center gap-1.5">
                      <KeyRound size={12} />
                      Manage API Keys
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
