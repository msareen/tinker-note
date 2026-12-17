import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, FileText, Folder, FolderOpen, FolderPlus, FolderSearch, Layers, X } from 'lucide-react'
import type { LocalWorkspaceInfo, RecentInfo } from '../../shared/ipc'
import { closingProps, usePresence } from '@/lib/presence'

const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p
const samePath = (a: string, b: string) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase()
const sameFolders = (a: string[], b: string[]) => a.length === b.length && a.every((p, i) => samePath(p, b[i]))
const recentName = (r: RecentInfo) => (r.kind === 'workspace' ? (r.folders ?? []).map(baseName).join(' + ') : baseName(r.path))

/**
 * The file explorer's heading in Local mode: which folder (or file) is open, and a menu to
 * open another one. Every switch goes through the main process, which navigates the window,
 * so an unsaved-changes guard can still stop it.
 */
export default function WorkspaceSwitcher({ workspace }: { workspace: LocalWorkspaceInfo }) {
  const [open, setOpen] = useState(false)
  const [recents, setRecents] = useState<RecentInfo[]>([])
  const [platform, setPlatform] = useState<string>('')
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.tinkerDesktop.getAppInfo().then((i) => setPlatform(i.platform))
  }, [])

  useEffect(() => {
    if (!open) return
    void window.tinkerDesktop.local.recents().then(setRecents)
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (!menu.current?.contains(t) && !button.current?.contains(t)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey) }
  }, [open])

  // The sidebar scrolls and clips, so the menu is portalled and placed under the button.
  useLayoutEffect(() => {
    if (!open || !button.current) return
    const r = button.current.getBoundingClientRect()
    setPos({ left: r.left, top: r.bottom + 4 })
  }, [open])

  // Kept a moment after closing so it can fade out.
  const presence = usePresence(open)

  const run = (fn: () => Promise<unknown>) => { setOpen(false); void fn() }
  const current = workspace.kind === 'file' && workspace.file ? `${workspace.root}/${workspace.file}` : workspace.root
  const folders = workspace.folders ?? []
  const multi = workspace.kind === 'workspace'
  const isCurrent = (r: RecentInfo) =>
    r.kind === 'workspace'
      ? multi && sameFolders(r.folders ?? [], folders.map((f) => f.path))
      : !multi && (samePath(r.path, current) || samePath(r.path, workspace.root))
  const others = recents.map((r, i) => ({ ...r, index: i })).filter((r) => !isCurrent(r))
  const revealLabel = platform === 'darwin' ? 'Reveal in Finder' : platform === 'win32' ? 'Show in File Explorer' : 'Show in file manager'
  const Icon = workspace.kind === 'file' ? FileText : multi ? Layers : Folder
  const item = 'flex items-center gap-2 w-full px-3 py-1.5 text-left text-sm hover:bg-[var(--tab-hover)]'

  return (
    <>
      <button
        ref={button}
        type="button"
        data-testid="workspace-switcher"
        aria-haspopup="menu"
        aria-expanded={open}
        title={`${current}\nClick to open another folder or file`}
        onClick={() => setOpen((o) => !o)}
        className="flex items-center gap-2 w-full min-w-0 px-2 py-1 rounded-md text-sm font-semibold text-[var(--fg)] hover:bg-[var(--tab-hover)]"
      >
        <Icon size={15} className="shrink-0 text-[var(--accent)]" />
        <span className="truncate" data-testid="workspace-name">{workspace.name}</span>
        <ChevronDown size={14} className="shrink-0 ml-auto opacity-60" />
      </button>
      {presence.mounted && pos && createPortal(
        <div
          ref={menu}
          {...closingProps(presence.closing)}
          role="menu"
          data-testid="workspace-menu"
          className="anim-menu fixed z-[200] w-72 py-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] text-[var(--fg)] shadow-xl"
          style={{ left: pos.left, top: pos.top }}
        >
          <div className="px-3 pt-1.5 pb-2 border-b border-[var(--border)]">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Icon size={14} className="shrink-0 text-[var(--accent)]" />
              <span className="truncate">{workspace.name}</span>
            </div>
            {!multi && <div className="mt-0.5 text-[11px] text-[var(--muted)] truncate" title={current}>{current}</div>}
          </div>
          {multi && (
            <div className="py-1 border-b border-[var(--border)]" data-testid="workspace-folders">
              <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)]">Folders in this workspace</div>
              {folders.map((f) => (
                <div key={f.path} className="group flex items-center gap-2 px-3 py-1 text-sm" title={f.path}>
                  <Folder size={14} className="shrink-0 text-[var(--icon)]" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{f.label}</span>
                    <span className="block truncate text-[11px] text-[var(--muted)]">{f.path}</span>
                  </span>
                  <button
                    type="button"
                    title="Remove from workspace (the folder stays on disk)"
                    aria-label={`Remove ${f.label} from workspace`}
                    data-testid="workspace-remove-folder"
                    className="p-1 rounded-sm opacity-50 group-hover:opacity-100 hover:bg-[var(--tab-hover)]"
                    onClick={() => run(() => window.tinkerDesktop.local.removeFolder(f.label))}
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <button role="menuitem" data-testid="workspace-open-folder" className={item} onClick={() => run(() => window.tinkerDesktop.local.openFolder())}>
            <FolderOpen size={14} className="shrink-0 text-[var(--icon)]" /> Open Folder…
          </button>
          <button role="menuitem" className={item} onClick={() => run(() => window.tinkerDesktop.local.openFile())}>
            <FileText size={14} className="shrink-0 text-[var(--icon)]" /> Open File…
          </button>
          {workspace.kind !== 'file' && (
            <button role="menuitem" data-testid="workspace-add-folder" className={item} onClick={() => run(() => window.tinkerDesktop.local.addFolder())}>
              <FolderPlus size={14} className="shrink-0 text-[var(--icon)]" /> Add Folder to Workspace…
            </button>
          )}
          {!multi && (
            <button role="menuitem" className={item} onClick={() => run(() => window.tinkerDesktop.local.reveal(workspace.file ?? ''))}>
              <FolderSearch size={14} className="shrink-0 text-[var(--icon)]" /> {revealLabel}
            </button>
          )}
          {others.length > 0 && (
            <div className="mt-1 pt-1 border-t border-[var(--border)]" data-testid="workspace-recents">
              <div className="px-3 py-1 text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)]">Recent</div>
              {others.slice(0, 8).map((r) => {
                const RIcon = r.kind === 'folder' ? Folder : r.kind === 'workspace' ? Layers : FileText
                const where = r.kind === 'workspace' ? (r.folders ?? []).join('\n') : r.path
                return (
                  <button key={`${r.kind}:${where}`} role="menuitem" className={item} title={where} onClick={() => run(() => window.tinkerDesktop.local.openRecent(r.index))}>
                    <RIcon size={14} className="shrink-0 text-[var(--icon)]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{recentName(r)}</span>
                      <span className="block truncate text-[11px] text-[var(--muted)]">{r.kind === 'workspace' ? `Workspace · ${(r.folders ?? []).length} folders` : r.path}</span>
                    </span>
                  </button>
                )
              })}
              <button role="menuitem" className={`${item} text-xs text-[var(--muted)]`} onClick={() => run(async () => { await window.tinkerDesktop.local.clearRecents(); setRecents([]) })}>
                <X size={13} className="shrink-0" /> Clear recent
              </button>
            </div>
          )}
          {others.length === 0 && (
            <div className="mt-1 pt-1.5 pb-1 px-3 border-t border-[var(--border)] text-[11px] text-[var(--muted)]">
              Folders and files you open will be listed here.
            </div>
          )}
        </div>,
        document.body,
      )}
    </>
  )
}
