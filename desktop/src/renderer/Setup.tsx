import { useEffect, useState } from 'react'
import { DEFAULT_SERVER_URL, ServerUrlSchema } from '../shared/ipc'

/** The server screen: shown after "Connect to a Server…" (the app itself starts in Local mode). */


export default function Setup() {
  const [url, setUrl] = useState(DEFAULT_SERVER_URL)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The address is a setting (Settings → Desktop): a self-hosted install points it at its own server.
  useEffect(() => {
    void window.tinkerDesktop.getSettings().then((s) => setUrl((cur) => (cur === DEFAULT_SERVER_URL ? s.defaultServerUrl : cur)))
  }, [])

  async function connect(e: React.FormEvent) {
    e.preventDefault()
    const parsed = ServerUrlSchema.safeParse(url)
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Enter a valid server URL')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await window.tinkerDesktop.setSettings({ serverUrl: parsed.data })
      // The main process reloads the window onto the configured server.
    } catch (err) {
      setError(err instanceof Error && /cancelled/i.test(err.message) ? 'Connecting was cancelled.' : 'Could not save the server URL')
      setBusy(false)
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-[var(--fg)] p-6">
      <form onSubmit={connect} className="w-full max-w-md space-y-4" data-testid="desktop-setup">
        <h1 className="text-2xl font-semibold">Tinker Note</h1>
        <p className="text-sm opacity-80">Connect to your Tinker Note server to sync and open your vault.</p>
        <label className="block text-sm">
          Server URL
          <input
            name="server-url"
            autoFocus
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder={DEFAULT_SERVER_URL}
            className="mt-1 w-full rounded-md border border-[var(--border)] bg-transparent px-3 py-2"
          />
        </label>
        {error && <p role="alert" className="text-sm text-red-500">{error}</p>}
        <button type="submit" disabled={busy || !url.trim()} className="rounded-md px-4 py-2 bg-[var(--accent)] text-white disabled:opacity-50">
          Connect
        </button>
        <div className="pt-4 mt-2 border-t border-[var(--border)] space-y-2">
          <p className="text-sm opacity-80">Or edit files on this computer — no account, no server.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" data-testid="open-local-default" onClick={() => void window.tinkerDesktop.local.openDefault()} className="rounded-md px-4 py-2 bg-[var(--accent)] text-white">Back to my local notes</button>
            <button type="button" data-testid="open-local-folder" onClick={() => void window.tinkerDesktop.local.openFolder()} className="rounded-md px-4 py-2 border border-[var(--border)]">Open folder…</button>
            <button type="button" data-testid="open-local-file" onClick={() => void window.tinkerDesktop.local.openFile()} className="rounded-md px-4 py-2 border border-[var(--border)]">Open file…</button>
          </div>
        </div>
      </form>
    </main>
  )
}
