'use client'

/**
 * Settings → Connect coding agents → "Remote MCP". For accounts whose vault is
 * server-managed (or not encrypted): an agent that can't run the CLI locally
 * connects to `<server>/mcp` instead, which runs `tinkernote mcp --http` next
 * to the app. Off by default; the remote key is minted here, in the browser
 * session, and only works while the toggle is on.
 */

import { useEffect, useState } from 'react'
import { AlertTriangle, Globe, Loader2 } from 'lucide-react'

interface Status {
  enabled: boolean
  allowed: boolean
  reason?: 'zero-knowledge' | 'disabled'
}

export function RemoteMcpSection({ CopyBlock }: { CopyBlock: (p: { label: string; value: string }) => React.ReactNode }) {
  const [status, setStatus] = useState<Status | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [token, setToken] = useState<string | null>(null)

  useEffect(() => {
    fetch('/api/app-state/remote-mcp', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((s: Status | null) => setStatus(s))
      .catch(() => setStatus(null))
      .finally(() => setLoaded(true))
  }, [])

  // Always rendered, so the option is discoverable: disabled (with the reason) for an
  // end-to-end vault, or while the status can't be read; enabled for a server-managed
  // vault and for an account with encryption turned off.
  const zeroKnowledge = status?.reason === 'zero-knowledge'
  const unavailable = loaded && !status

  async function toggle(enabled: boolean) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/app-state/remote-mcp', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? 'Failed')
      setStatus(body as Status)
      if (!enabled) setToken(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed')
    } finally {
      setBusy(false)
    }
  }

  async function mintKey() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: 'Remote MCP', scope: 'remote-mcp' }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error ?? 'Failed')
      setToken(body.token as string)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed')
    } finally {
      setBusy(false)
    }
  }

  const url = `${window.location.origin}/mcp`
  return (
    <div className="pt-3 border-t border-[var(--border)] flex flex-col gap-2">
      <label className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)]">
        <Globe size={11} /> Remote MCP
      </label>
      <p className="text-[11px] text-[var(--icon-muted)]">
        For agents that can&apos;t run the CLI on your computer (a hosted agent, a phone app): they connect to this server
        at <code>{url}</code> instead. The server then reads your notes on the agent&apos;s behalf.
      </p>
      <label className={`flex items-center gap-2 text-xs ${!status || zeroKnowledge ? 'opacity-50' : ''}`}>
        <input
          type="checkbox"
          checked={!zeroKnowledge && (status?.enabled ?? false)}
          disabled={busy || !status || zeroKnowledge}
          onChange={(e) => toggle(e.target.checked)}
        />
        Allow remote MCP for my account
      </label>
      {zeroKnowledge && (
        <p className="text-[11px] text-warning">
          Not available with end-to-end encryption: this server can&apos;t read your vault, so it can&apos;t serve notes
          to a remote agent. Use the local MCP server above, or switch the vault to server-managed (or turn encryption
          off) in Vault Security to enable this.
        </p>
      )}
      {unavailable && (
        <p className="text-[11px] text-[var(--icon-muted)]">Couldn&apos;t check remote MCP status. Reload and try again.</p>
      )}
      {error && (
        <div className="p-2 rounded-sm bg-danger/10 border border-danger/30 text-danger text-xs flex items-start gap-2">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {status?.allowed && !token && (
        <button
          onClick={mintKey}
          disabled={busy}
          className="self-start flex items-center gap-1.5 text-xs py-1.5 px-3 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)] disabled:opacity-50"
        >
          {busy && <Loader2 size={12} className="animate-spin" />} Create a remote MCP key
        </button>
      )}
      {token && (
        <>
          <p className="text-[11px] text-warning">Shown once. It works only for remote MCP, and only while this is on.</p>
          <CopyBlock
            label="Agent config (Streamable HTTP)"
            value={JSON.stringify(
              { mcpServers: { tinkernote: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } },
              null,
              2,
            )}
          />
        </>
      )}
    </div>
  )
}
