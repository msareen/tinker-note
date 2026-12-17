'use client'

import { lazyClient } from '@/lib/lazyClient'
import { useState, useEffect, useRef } from 'react'
import { useSwapAnimation } from '@/lib/motion'
import { Menu, Save, Search, Settings, Loader2, BookOpen, HelpCircle, Compass, MoreVertical } from 'lucide-react'
import FileTree from '@/components/Sidebar/FileTree'
import Breadcrumb from '@/components/layout/Breadcrumb'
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
import { useMobileBackButton } from '@/hooks/useMobileBackButton'
import { useEditorStore } from '@/store/editorStore'
import { usePageStore } from '@/store/pageStore'
import { useRibbonStore } from '@/store/ribbonStore'
import { startPlugins } from '@/components/plugins/startPlugins'
import { PageContent, usePageView } from '@/components/plugins/PageHost'
import { EXPLORER_VIEW_ID } from '@/components/plugins/explorerPlugin'
import { selectView, usePluginStore } from '@/lib/plugins/registry'
import { useVisibleTree } from '@/components/Sidebar/useVisibleTree'
import MobileNavBar from '@/components/layout/MobileNavBar'

const EditorPane = lazyClient(() => import('@/components/Editor/EditorPane'))
const WysiwygPane = lazyClient(() => import('@/components/Editor/WysiwygPane'))
const HtmlPane = lazyClient(() => import('@/components/Editor/HtmlPane'))
const EditorAiDock = lazyClient(() => import('@/components/Editor/EditorAiDock'))
const TreeAiDock = lazyClient(() => import('@/components/Editor/TreeAiDock'))

export default function AppShellMobile() {
  // Plugins run on phones too (their views reach the home screen through the bottom nav bar).
  startPlugins()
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
    showBlogConfig, setShowBlogConfig,
    userBlogSlug,
    theme, setTheme,
    fontSize, setFontSize,
    spellCheckEnabled, setSpellCheckEnabled,
    isDragOver,
    activeTab, isDarkMode,
    createNewFile, createNewFolder,
    newFolderRequest, confirmNewFolder, cancelNewFolder,
    handleDragOver, handleDragLeave, handleDrop, handlePaste,
    editorViewRef,
  } = useAppShellCore(false)
  // Opening another note, or switching view and code, fades the editor in place (it isn't remounted).
  const editorAreaRef = useRef<HTMLDivElement>(null)
  useSwapAnimation(editorAreaRef, `${activeTab?.path}|${viewMode}|${htmlMode}`)
  const sidebar = usePresence(sidebarOpen)
  const visibleTree = useVisibleTree(tree)
  const page = usePageStore((s) => s.page)
  const closePage = usePageStore((s) => s.close)
  const pageViewShown = usePageView()
  // A plugin's sidebar view picked in the bottom bar replaces the file tree on the home screen.
  const activeSidebarId = useRibbonStore((s) => s.activeView)
  const pluginSidebarView = usePluginStore((s) => {
    if (!activeSidebarId || activeSidebarId === EXPLORER_VIEW_ID) return undefined
    const v = selectView(s, activeSidebarId)
    const item = s.ribbon.find((i) => i.view === activeSidebarId)
    return v?.location === 'sidebar' && item?.mobile ? v : undefined
  })
  const moveSource = useEditorStore((s) => s.moveSource)
  const cancelMove = useEditorStore((s) => s.cancelMove)
  const [showApiKeys, setShowApiKeys] = useState(false)
  const [showMcp, setShowMcp] = useState(false)
  const [showActivity, setShowActivity] = useState(false)
  const [showDevices, setShowDevices] = useState(false)
  const [showVaultSecurity, setShowVaultSecurity] = useState(false)
  const [showMenu, setShowMenu] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!showMenu) return
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setShowMenu(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('touchstart', onDown)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('touchstart', onDown)
    }
  }, [showMenu])

  // Hardware / gesture Back handling. An overlay is anything covering the
  // file-tree explorer (the mobile "home"): a modal, or an open note (which
  // hides the sidebar). While one is showing, Back dismisses the topmost one
  // instead of exiting; from a bare note it returns to the explorer, and only
  // once the explorer itself is showing does Back leave the app.
  const modalsOpen = [showMenu, showSearch, showHelp, showRecycleBin, showBlogConfig, showApiKeys, showMcp, showActivity, showDevices, showVaultSecurity, showSettings]
  const anyModalOpen = modalsOpen.some(Boolean)
  const homePage = sidebarOpen && !!pageViewShown
  const guardActive = anyModalOpen || !sidebarOpen || !!moveSource || homePage
  useMobileBackButton(guardActive, () => {
    // An in-progress move is the most transient state — Back cancels it first.
    if (moveSource) {
      cancelMove()
      return anyModalOpen || !sidebarOpen
    }
    // Dismiss the single topmost overlay, most modal-like first.
    if (showMenu) setShowMenu(false)
    else if (showSearch) setShowSearch(false)
    else if (showHelp) setShowHelp(false)
    else if (showRecycleBin) setShowRecycleBin(false)
    else if (showBlogConfig) setShowBlogConfig(false)
    else if (showApiKeys) setShowApiKeys(false)
    else if (showMcp) setShowMcp(false)
    else if (showActivity) setShowActivity(false)
    else if (showDevices) setShowDevices(false)
    else if (showVaultSecurity) setShowVaultSecurity(false)
    else if (showSettings) { setShowSettings(false); setShowMediaManager(false) }
    else if (!sidebarOpen) { setSidebarOpen(true); return !!pageViewShown } // bare note → back home (Todos, if that's where it was opened)
    else if (homePage && document.querySelector('[data-testid="mobile-page"] :is([role="dialog"], [data-back-closes]):not([inert], [inert] *)')) {
      // A sheet inside the plugin page, or a todo card being edited: Back closes it, as Escape does.
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
      return true
    }
    else if (homePage) { closePage(); return false } // a plugin page on the home screen → back to the notes
    else { setSidebarOpen(true); return false }
    // A modal was dismissed; report whether any other overlay still remains.
    return modalsOpen.filter(Boolean).length > 1 || !sidebarOpen || homePage
  })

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
        <button className="p-2 rounded-md text-[var(--icon)] hover:text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors" onClick={() => setShowSearch(true)} title="Search (Ctrl+P)">
          <Search size={18} />
        </button>
        <div className="relative" ref={menuRef}>
          <button
            className="p-2 rounded-md text-[var(--icon)] hover:text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors"
            onClick={() => setShowMenu((v) => !v)}
            title="More"
          >
            <MoreVertical size={18} />
          </button>
          <Presence show={showMenu}>
            <div className="anim-menu absolute right-0 top-full mt-1 min-w-44 py-1 rounded-md border border-[var(--border)] bg-[var(--sidebar-bg)] shadow-lg z-50">
              <a
                href="/discover"
                className="flex items-center gap-2.5 px-3 py-2 text-sm text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors"
                onClick={() => setShowMenu(false)}
              >
                <Compass size={16} className="text-[var(--icon)]" /> Discover
              </a>
              <a
                href={userBlogSlug ? `/blog/${userBlogSlug}` : '/discover'}
                className="flex items-center gap-2.5 px-3 py-2 text-sm text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors"
                onClick={() => setShowMenu(false)}
              >
                <BookOpen size={16} className="text-[var(--icon)]" /> My Blog
              </a>
              <button
                className="flex w-full items-center gap-2.5 px-3 py-2 text-sm text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors"
                onClick={() => { setShowMenu(false); setShowSettings(true) }}
              >
                <Settings size={16} className="text-[var(--icon)]" /> Settings
              </button>
              <button
                className="flex w-full items-center gap-2.5 px-3 py-2 text-sm text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors"
                onClick={() => { setShowMenu(false); setShowHelp(true) }}
              >
                <HelpCircle size={16} className="text-[var(--icon)]" /> Help &amp; shortcuts
              </button>
            </div>
          </Presence>
        </div>
      </header>

      <div className="flex flex-1 overflow-hidden relative">
        {/* Mobile backdrop */}
        <Presence show={sidebarOpen}>
          <div
            className="anim-backdrop fixed inset-0 z-30 bg-black/50"
            onClick={() => setSidebarOpen(false)}
          />
        </Presence>

        {/* Mobile sidebar — fixed full-width overlay */}
        <aside
          data-sidebar="true"
          className={`flex flex-col border-r border-[var(--border)] bg-[var(--sidebar-bg)] shrink-0 transition-all duration-200 select-none fixed top-12 inset-x-0 bottom-0 z-40 anim-from-left ${sidebar.mounted ? 'flex' : 'hidden'}`}
          {...closingProps(sidebar.closing)}
        >
          {pageViewShown ? (
            <div key={page ?? undefined} className="anim-fade flex flex-col flex-1 min-h-0" data-testid="mobile-page" data-page={page ?? undefined}>
              <PageContent />
            </div>
          ) : pluginSidebarView?.content.kind === 'react' ? (
            <div key={pluginSidebarView.qualifiedId} className="anim-fade flex flex-col flex-1 min-h-0" data-sidebar-view={pluginSidebarView.qualifiedId}>{pluginSidebarView.content.render()}</div>
          ) : (
            <div className="flex-1 overflow-y-auto py-2">
              <FileTree
                tree={visibleTree}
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
          )}
          {/* The sections (Notes, Todos) above, and the +, camera and mic actions at the very bottom,
              on every home screen, so neither moves when you switch sections. */}
          <MobileNavBar />
          <div data-testid="mobile-actions" className="shrink-0 bg-[var(--bg)] pb-[env(safe-area-inset-bottom)]">
            <TreeAiDock tree={tree} refreshTree={refreshTree} />
          </div>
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
            <div ref={editorAreaRef} className="flex flex-1 overflow-hidden">
              {isHtmlPath(activeTab.path) ? (
                htmlMode === 'source' ? (
                  <div className="flex flex-col flex-1 overflow-hidden">
                    <div className="flex-1 overflow-hidden">
                      <EditorPane value={activeTab.content} onChange={handleChange} fontSize={fontSize} darkMode={isDarkMode} spellCheck={false} language="html" />
                    </div>
                  </div>
                ) : (
                  <HtmlPane content={activeTab.content} mode={htmlMode === 'edit' ? 'edit' : 'rendered'} onChange={handleChange} darkMode={isDarkMode} />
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
          ) : (
            <div className="flex-1 flex items-center justify-center text-[var(--icon-muted)] text-sm">
              Open a file from the sidebar
            </div>
          )}
        </main>
      </div>

      {/* Settings covers the whole screen on a phone, and the floating buttons would sit on top of
          its rows (Sign out, Recent changes). Hidden, not unmounted, so a recording keeps going. */}
      <div className={showSettings ? 'hidden' : 'contents'}>
        <EditorAiDock onTreeRefresh={refreshTree} saveNow={saveNow} />
      </div>

      <Presence show={showSearch}><SearchModal tree={tree} onClose={() => setShowSearch(false)} initialMode={searchInitialMode} /></Presence>
      <Presence show={showHelp}><HelpModal onClose={() => setShowHelp(false)} /></Presence>
      <Presence show={showRecycleBin}><RecycleBinModal onClose={() => setShowRecycleBin(false)} refreshTree={refreshTree} /></Presence>
      <Presence show={showBlogConfig}><BlogConfigModal onClose={() => setShowBlogConfig(false)} /></Presence>
      <Presence show={showApiKeys}><ApiKeysModal onClose={() => setShowApiKeys(false)} /></Presence>
      <Presence show={showMcp}><McpModal onClose={() => setShowMcp(false)} onOpenApiKeys={() => setShowApiKeys(true)} /></Presence>
      <Presence show={showActivity}><ActivityModal onClose={() => setShowActivity(false)} /></Presence>

      {/* Mobile settings backdrop */}
      <Presence show={showSettings}>
        <div
          className="anim-backdrop fixed inset-0 z-30 bg-black/50"
          onClick={() => { setShowSettings(false); setShowMediaManager(false) }}
        />
      </Presence>

      {/* Mobile settings pane — full-screen overlay sliding in from the right */}
      <aside
        className={`fixed top-12 right-0 bottom-0 left-0 z-40 flex flex-col bg-[var(--sidebar-bg)] transition-transform duration-[280ms] ease-[cubic-bezier(0.16,1,0.3,1)] ${showSettings ? 'translate-x-0' : 'translate-x-full'}`}
      >
        <div className="flex-1 overflow-y-auto">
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
      <Presence show={showDevices}><DevicesModal onClose={() => setShowDevices(false)} /></Presence>
      <Presence show={showVaultSecurity}><VaultSecurityModal onClose={() => setShowVaultSecurity(false)} /></Presence>
    </div>
  )
}
