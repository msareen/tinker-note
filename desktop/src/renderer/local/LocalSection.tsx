import { useEffect, useState } from 'react'
import type { LocalStateInfo, RecentInfo } from '../../shared/ipc'

/** Settings → Local: where the open note lives, and how to switch. Shown only in Local mode. */
export default function LocalSection({ state }: { state: LocalStateInfo }) {
  const [recents, setRecents] = useState<RecentInfo[]>([])
  const [server, setServer] = useState('')
  useEffect(() => {
    void window.tinkerDesktop.local.recents().then(setRecents)
    void window.tinkerDesktop.getSettings().then((s) => setServer(s.serverUrl))
  }, [])
  const ws = state.workspace
  const btn = 'w-full text-left px-3 py-2 rounded-md border border-[var(--border)] hover:bg-[var(--tab-hover)]'
  return (
    <div>
      <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1.5">Local files</label>
      <p className="mb-2 text-xs opacity-80" data-testid="local-location">
        {ws ? (ws.kind === 'file' ? `File: ${ws.name}` : ws.kind === 'workspace' ? `Workspace: ${(ws.folders ?? []).map((f) => f.label).join(', ')}` : `Folder: ${ws.name}`) : 'Nothing open'}
      </p>
      <div className="space-y-1.5">
        <button className={btn} onClick={() => void window.tinkerDesktop.local.openFolder()}>Open folder…</button>
        <button className={btn} onClick={() => void window.tinkerDesktop.local.openFile()}>Open file…</button>
        {ws && <button className={btn} onClick={() => void window.tinkerDesktop.local.reveal(ws.file ?? '')}>Show in file manager</button>}
        <button className={btn} data-testid="local-close" onClick={() => void window.tinkerDesktop.local.close()}>{server ? 'Back to your server' : 'Connect to a server…'}</button>
      </div>
      {recents.length > 0 && (
        <div className="mt-3">
          <div className="text-[10px] uppercase tracking-widest text-[var(--muted)] mb-1">Recent</div>
          {recents.map((r, i) => (
            <button key={r.path} className="block w-full truncate text-left text-xs py-1 hover:underline" title={r.path} onClick={() => void window.tinkerDesktop.local.openRecent(i)}>
              {r.kind === 'folder' ? '📁' : r.kind === 'workspace' ? '🗂️' : '📄'} {r.kind === 'workspace' ? (r.folders ?? []).map((f) => f.split(/[\\/]/).pop()).join(' + ') : r.path.split(/[\\/]/).pop()}
            </button>
          ))}
          <button className="mt-1 text-xs underline opacity-70" onClick={() => void window.tinkerDesktop.local.clearRecents().then(() => setRecents([]))}>Clear recent</button>
        </div>
      )}
    </div>
  )
}
