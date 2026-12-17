'use client'

import { lazyClient } from '@/lib/lazyClient'
import { useRef, useState } from 'react'
import { Menu, Save, Search, Settings, Loader2, BookOpen, HelpCircle, Compass } from 'lucide-react'
import { ExplorerViewProvider } from '@/components/Sidebar/ExplorerView'
import SidebarViewHost from '@/components/plugins/SidebarViewHost'
import BottomPanelHost from '@/components/plugins/BottomPanelHost'
import { useCommandShortcuts } from '@/components/plugins/useCommandShortcuts'
import PageHost from '@/components/plugins/PageHost'
import { startPlugins } from '@/components/plugins/startPlugins'
import { useExplorerStore } from '@/store/explorerStore'
import Breadcrumb from '@/components/layout/Breadcrumb'
import ActivityRibbon from '@/components/layout/ActivityRibbon'
import { usePageSidebarSwitch } from '@/store/pageSidebarSwitch'
import Toolbar from '@/components/Editor/Toolbar'
import SearchModal from '@/components/SearchModal'
import { RevalidationBar } from '@/components/ui/RevalidationBar'
import { ConflictDialog } from '@/components/ui/ConflictDialog'
import { NewFolderDialog } from '@/components/ui/NewFolderDialog'
import { OfflineIndicator } from '@/components/ui/OfflineIndicator'
import { Toaster } from '@/components/ui/Toaster'
import HelpModal from '@/components/layout/HelpModal'
import RecycleBinModal from '@/components/RecycleBinModal'
import BlogConfigModal from '@/components/blog/BlogConfigModal'
import ApiKeysModal from '@/components/settings/ApiKeysModal'
import McpModal from '@/components/settings/McpModal'
import ActivityModal from '@/components/settings/ActivityModal'
import DevicesModal from '@/components/settings/DevicesModal'
import VaultSecurityModal from '@/components/settings/VaultSecurityModal'
import SettingsPaneContent from '@/components/settings/SettingsPaneContent'
import { useAppShellCore } from '@/hooks/useAppShellCore'
import { Presence, usePresence, closingProps } from '@/lib/presence'
import { isHtmlPath } from '@/lib/fileTypes'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import { useSwapAnimation } from '@/lib/motion'

const EditorPane = lazyClient(() => import('@/components/Editor/EditorPane'))
const WysiwygPane = lazyClient(() => import('@/components/Editor/WysiwygPane'))
const HtmlPane = lazyClient(() => import('@/components/Editor/HtmlPane'))
const EditorAiDock = lazyClient(() => import('@/components/Editor/EditorAiDock'))

export default function AppShellDesktop() {
  // Registers the built-in plugins (idempotent). Runs after the host and backend are set.
  startPlugins()
  useCommandShortcuts()
  // Todos (or any page) and the sidebar are one switch here: never both showing.
  usePageSidebarSwitch()
  const {
    openTabs, activeTabPath, viewMode, htmlMode, sidebarOpen, isLoadingFile,
    closeTab, setViewMode, setSidebarOpen,
    handleChange, saveNow,
    tree, pinned, treeLoading, treeError, refreshTree, applyReorderLocal, applyMoveLocal, verifyOrSync, runSync,
    showSearch, setShowSearch, searchInitialMode,
    showSettings, setShowSettings,
    showHelp, setShowHelp,
    showMediaManager, setShowMediaManager,
    showRecycleBin, setShowRecycleBin,
    theme, setTheme,
    fontSize, setFontSize,
    spellCheckEnabled, setSpellCheckEnabled,
    showBlogConfig, setShowBlogConfig,
    userBlogSlug,
    isDragOver, draftContent,
    activeTab, isDraftMode, isDarkMode,
    createNewFile, createNewFolder,
    newFolderRequest, confirmNewFolder, cancelNewFolder,
    handleDragOver, handleDragLeave, handleDrop, handlePaste, handleDraftChange,
    editorViewRef,
  } = useAppShellCore(true)

  const [showApiKeys, setShowApiKeys] = useState(false)
  const [showMcp, setShowMcp] = useState(false)
  const [showActivity, setShowActivity] = useState(false)
  const [showDevices, setShowDevices] = useState(false)
  const [showVaultSecurity, setShowVaultSecurity] = useState(false)
  const explorerExpanded = useExplorerStore((s) => s.expanded)
  const { sidebarWidth, handleResizeStart } = useSidebarResize(explorerExpanded ? 'folder' : 'tree')
  // Opening another note, or switching view and code, fades the editor in place (it isn't remounted).
  const editorAreaRef = useRef<HTMLDivElement>(null)
  const draftAreaRef = useRef<HTMLDivElement>(null)
  useSwapAnimation(editorAreaRef, `${activeTab?.path}|${viewMode}|${htmlMode}`)
  useSwapAnimation(draftAreaRef, viewMode)
  // The sidebar slides out before it is hidden.
  const sidebar = usePresence(sidebarOpen)

  return (
    <div className="flex flex-col h-dvh overflow-hidden bg-[var(--bg)] text-[var(--fg)]">
      <RevalidationBar />
      <ConflictDialog />
      <Presence show={!!newFolderRequest}><NewFolderDialog onConfirm={confirmNewFolder} onCancel={cancelNewFolder} /></Presence>
      <Toaster />

      {/* Header */}
      <header className="flex items-center gap-2 px-3 h-12 border-b border-[var(--border)] bg-[var(--sidebar-bg)] shrink-0 z-50">
        <button
          className="p-1.5 rounded-md text-[var(--icon)] hover:text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors"
          onClick={() => setSidebarOpen(!sidebarOpen)}
          title="Toggle sidebar (Ctrl+\)"
        >
          <Menu size={18} />
        </button>
        <span className="font-semibold text-sm tracking-tight mr-auto">Tinker Note</span>
        <OfflineIndicator onSyncNow={runSync} />
        {activeTab && (
          <button
            className={`relative p-2 rounded-md transition-opacity ${
              activeTab.isDirty
                ? 'hover:bg-[var(--tab-hover)] text-highlight'
                : 'opacity-40 cursor-default'
            }`}
            onClick={() => activeTab.isDirty && saveNow()}
            title="Save (Ctrl+S)"
          >
            <Save size={18} />
            {activeTab.isDirty && (
              <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-highlight" />
            )}
          </button>
        )}
        <a href="/discover" className="p-2 rounded-md text-[var(--icon)] hover:text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors" title="Discover">
          <Compass size={18} />
        </a>
        <a
          href={userBlogSlug ? `/blog/${userBlogSlug}` : '/discover'}
          className="p-2 rounded-md text-[var(--icon)] hover:text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors"
          title="My Blog"
        >
          <BookOpen size={18} />
        </a>
        <button className="p-2 rounded-md text-[var(--icon)] hover:text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors" onClick={() => setShowSearch(true)} title="Search (Ctrl+P)">
          <Search size={18} />
        </button>
        <button className="p-2 rounded-md text-[var(--icon)] hover:text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors" onClick={() => setShowSettings(!showSettings)} title="Settings">
          <Settings size={18} />
        </button>
        <button className="p-2 rounded-md text-[var(--icon)] hover:text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors" onClick={() => setShowHelp(true)} title="Help & shortcuts">
          <HelpCircle size={18} />
        </button>
      </header>

      <div className="flex flex-1 overflow-hidden relative">
        <ActivityRibbon />
        {/* Desktop sidebar — relative in layout, resizable */}
        <aside
          data-sidebar="true"
          className={`relative flex flex-col border-r border-[var(--border)] bg-[var(--sidebar-bg)] shrink-0 transition-colors duration-200 select-none anim-from-left ${sidebar.mounted ? 'flex' : 'hidden'}`}
          style={{ width: `${sidebarWidth}px` }}
          {...closingProps(sidebar.closing)}
        >
          {/* The sidebar shows whichever plugin view is active (the file explorer by default). */}
          <ExplorerViewProvider
            value={{
              tree, pinned, loading: treeLoading, error: treeError, refresh: refreshTree,
              applyReorderLocal, applyMoveLocal, verifyOrSync,
              onNewFile: createNewFile, onNewFolder: createNewFolder,
            }}
          >
            <SidebarViewHost />
          </ExplorerViewProvider>
          {/* Resize handle — wide invisible hit area, thin visible line on hover */}
          <div
            className="absolute -right-1.5 top-0 bottom-0 w-3 cursor-col-resize z-10 group"
            onMouseDown={handleResizeStart}
          >
            <div className="mx-auto w-0.5 h-full bg-[var(--accent)] opacity-0 group-hover:opacity-50 transition-opacity" />
          </div>
        </aside>

        {/* Main editor area, with the shared bottom panel (plugin views such as the terminal) under it */}
        <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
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
          <PageHost />
          <Breadcrumb onTreeRefresh={refreshTree} />

          {isLoadingFile ? (
            <div className="flex-1 flex items-center justify-center text-[var(--icon-muted)]">
              <Loader2 size={24} className="animate-spin" />
            </div>
          ) : activeTab ? (
            <div ref={editorAreaRef} className="flex flex-1 overflow-hidden">
              {isHtmlPath(activeTab.path) ? (
                htmlMode === 'source' ? (
                  <div className="flex flex-col flex-1 overflow-hidden">
                    <div className="flex-1 overflow-hidden">
                      <EditorPane
                        value={activeTab.content}
                        onChange={handleChange}
                        fontSize={fontSize}
                        darkMode={isDarkMode}
                        spellCheck={false}
                        language="html"
                      />
                    </div>
                  </div>
                ) : (
                  <HtmlPane
                    content={activeTab.content}
                    mode={htmlMode === 'edit' ? 'edit' : 'rendered'}
                    onChange={handleChange}
                    darkMode={isDarkMode}
                  />
                )
              ) : viewMode === 'code' ? (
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
            <div ref={draftAreaRef} className="flex flex-col flex-1 overflow-hidden">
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
            <div className="anim-fade flex-1 flex items-center justify-center text-[var(--icon-muted)] text-sm">
              Open a file from the sidebar
            </div>
          )}
        </main>
        <BottomPanelHost />
        </div>

        {/* Right settings pane — slides in from the right within the flex layout */}
        <aside
          className={`flex flex-col border-l border-[var(--border)] bg-[var(--sidebar-bg)] shrink-0 transition-[width] duration-[260ms] ease-[cubic-bezier(0.16,1,0.3,1)] overflow-hidden`}
          style={{ width: showSettings ? '18rem' : '0' }}
        >
          <div className="w-72 flex-1 overflow-y-auto">
            <SettingsPaneContent
              theme={theme}
              setTheme={setTheme}
              fontSize={fontSize}
              setFontSize={setFontSize}
              spellCheckEnabled={spellCheckEnabled}
              setSpellCheckEnabled={setSpellCheckEnabled}
              showMediaManager={showMediaManager}
              setShowMediaManager={setShowMediaManager}
              onClose={() => { setShowSettings(false); setShowMediaManager(false) }}
              onOpenBlogConfig={() => setShowBlogConfig(true)}
              onOpenRecycleBin={() => setShowRecycleBin(true)}
              onOpenApiKeys={() => setShowApiKeys(true)}
              onOpenMcp={() => setShowMcp(true)}
              onOpenActivity={() => setShowActivity(true)}
              onOpenDevices={() => setShowDevices(true)}
              onOpenVaultSecurity={() => setShowVaultSecurity(true)}
            />
          </div>
        </aside>
      </div>

      <EditorAiDock onTreeRefresh={refreshTree} saveNow={saveNow} />

      <Presence show={showSearch}><SearchModal tree={tree} onClose={() => setShowSearch(false)} initialMode={searchInitialMode} /></Presence>
      <Presence show={showHelp}><HelpModal onClose={() => setShowHelp(false)} /></Presence>
      <Presence show={showRecycleBin}><RecycleBinModal onClose={() => setShowRecycleBin(false)} refreshTree={refreshTree} /></Presence>
      <Presence show={showBlogConfig}><BlogConfigModal onClose={() => setShowBlogConfig(false)} /></Presence>
      <Presence show={showApiKeys}><ApiKeysModal onClose={() => setShowApiKeys(false)} /></Presence>
      <Presence show={showMcp}><McpModal onClose={() => setShowMcp(false)} onOpenApiKeys={() => setShowApiKeys(true)} /></Presence>
      <Presence show={showActivity}><ActivityModal onClose={() => setShowActivity(false)} /></Presence>
      <Presence show={showDevices}><DevicesModal onClose={() => setShowDevices(false)} /></Presence>
      <Presence show={showVaultSecurity}><VaultSecurityModal onClose={() => setShowVaultSecurity(false)} /></Presence>
    </div>
  )
}
