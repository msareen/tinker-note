import { useEffect, useState } from 'react'
import { DEFAULT_SERVER_URL, NotesDirSchema, ServerUrlSchema, type DesktopSettings } from '../shared/ipc'

/** Settings → Desktop: the options that also exist as command-line flags (see desktop/README.md). */
export default function DesktopSection() {
  const [saved, setSaved] = useState<DesktopSettings | null>(null)
  const [server, setServer] = useState('')
  const [dir, setDir] = useState('')
  const [trusted, setTrusted] = useState(false)
  const [version, setVersion] = useState('')
  const [checking, setChecking] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    void window.tinkerDesktop.getSettings().then((s) => {
      setSaved(s)
      setServer(s.defaultServerUrl)
      setDir(s.notesDir)
      setTrusted(s.terminalTrusted)
    })
    void window.tinkerDesktop.getAppInfo().then((i) => setVersion(i.version))
  }, [])

  async function save() {
    const s = ServerUrlSchema.safeParse(server)
    if (!s.success) return setMsg({ ok: false, text: s.error.issues[0]?.message ?? 'Invalid server URL' })
    const d = NotesDirSchema.safeParse(dir)
    if (!d.success) return setMsg({ ok: false, text: d.error.issues[0]?.message ?? 'Invalid folder' })
    try {
      const next = await window.tinkerDesktop.setSettings({ defaultServerUrl: s.data, notesDir: d.data })
      setSaved(next)
      setServer(next.defaultServerUrl)
      setMsg({ ok: true, text: 'Saved. The notes folder applies the next time the app starts.' })
    } catch {
      setMsg({ ok: false, text: 'Could not save the settings' })
    }
  }

  const input = 'mt-1 w-full rounded-md border border-[var(--border)] bg-transparent px-3 py-2 text-sm'
  return (
    <div data-testid="desktop-settings">
      <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-1.5">Desktop</label>
      <label className="block text-xs">
        Default server
        <input name="default-server" className={input} value={server} onChange={(e) => setServer(e.target.value)} placeholder={DEFAULT_SERVER_URL} />
      </label>
      <p className="mt-1 text-[11px] opacity-70">What “Connect to a server” offers first. Point it at your own server for a self-hosted setup. Flag: <code>--server &lt;url&gt;</code> connects right away.</p>
      <label className="block text-xs mt-3">
        Default notes folder
        <span className="mt-1 flex gap-2">
          <input name="notes-dir" className={`${input} !mt-0 flex-1`} value={dir} onChange={(e) => setDir(e.target.value)} placeholder="Documents/Tinker Notes" />
          <button
            type="button"
            className="shrink-0 rounded-md px-3 py-2 border border-[var(--border)] text-sm hover:bg-[var(--tab-hover)]"
            onClick={() => void window.tinkerDesktop.pickNotesFolder(dir).then((picked) => { if (picked) setDir(picked) })}
            data-testid="notes-dir-browse"
          >
            Browse…
          </button>
        </span>
      </label>
      <p className="mt-1 text-[11px] opacity-70">Opened when you start the app with nothing else to open. Flag: <code>--notes-dir &lt;folder&gt;</code>. <code>--local</code> starts in local mode even when a server is configured.</p>
      <div className="mt-2 flex items-center gap-2">
        <button className="rounded-md px-3 py-1.5 bg-[var(--accent)] text-white text-sm disabled:opacity-50" disabled={!saved} onClick={() => void save()} data-testid="desktop-settings-save">Save</button>
        <button className="rounded-md px-3 py-1.5 border border-[var(--border)] text-sm" onClick={() => { setServer(DEFAULT_SERVER_URL); setDir('') }}>Reset to defaults</button>
      </div>
      <div className="mt-4" data-testid="updates">
        <span className="block text-xs">Updates</span>
        <p className="mt-1 text-[11px] opacity-70">Tinker Note {version}. Checked a few seconds after start; nothing downloads or restarts unless you say so.</p>
        <button
          className="mt-2 rounded-md px-3 py-1.5 border border-[var(--border)] text-sm disabled:opacity-50"
          disabled={checking}
          onClick={() => { setChecking(true); void window.tinkerDesktop.runUpdateCheck().finally(() => setChecking(false)) }}
          data-testid="check-for-updates"
        >
          {checking ? 'Checking…' : 'Check for updates'}
        </button>
      </div>
      <div className="mt-4" data-testid="terminal-trust">
        <span className="block text-xs">Terminal while connected to a server</span>
        {trusted ? (
          <p className="mt-1 text-[11px] opacity-70">
            Terminals open without asking. {' '}
            <button className="underline" data-testid="terminal-trust-revoke" onClick={() => void window.tinkerDesktop.setSettings({ terminalTrusted: false }).then((s) => setTrusted(s.terminalTrusted))}>Ask me again</button>
          </p>
        ) : (
          <p className="mt-1 text-[11px] opacity-70">You are asked before a terminal opens. Tick “Always allow” in that prompt to stop being asked.</p>
        )}
      </div>
      {msg && <p role="status" className={`mt-1 text-xs ${msg.ok ? 'opacity-80' : 'text-red-500'}`}>{msg.text}</p>}
    </div>
  )
}
