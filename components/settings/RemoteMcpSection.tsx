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

interface Grant {
  id: string
  clientName: string
  createdAt: string
  lastUsedAt: string | null
}

/**
 * Web apps (claude.ai, ChatGPT, …) can't carry a pasted key: they sign in with
 * OAuth, which the server answers itself (`server/oauth.ts`). So all they need
 * is the URL; the apps already connected show here with a Disconnect button.
 */
function WebConnectors({ url, CopyBlock }: { url: string; CopyBlock: (p: { label: string; value: string }) => React.ReactNode }) {
  const [grants, setGrants] = useState<Grant[]>([])
  const [error, setError] = useState<string | null>(null)

  const load = () =>
    fetch('/api/oauth/grants', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { grants: [] }))
      .then((b: { grants: Grant[] }) => setGrants(b.grants))
      .catch(() => {})

  useEffect(() => {
    void load()
  }, [])

  async function disconnect(id: string) {
    setError(null)
    const res = await fetch(`/api/oauth/grants?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (!res.ok) setError('Could not disconnect that app')
    await load()
  }

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-[var(--border)] p-3">
      <p className="text-xs font-medium">Web apps (claude.ai, ChatGPT)</p>
      <p className="text-[11px] text-[var(--icon-muted)]">
        Add a custom connector in the app&apos;s settings and paste this address. You will be sent here to sign in and
        allow it. No key to copy.
      </p>
      <CopyBlock label="Connector URL" value={url} />
      {error && <p className="text-[11px] text-danger">{error}</p>}
      {grants.length > 0 && (
        <ul className="flex flex-col gap-1">
          {grants.map((g) => (
            <li key={g.id} className="flex items-center justify-between gap-2 text-xs">
              <span className="min-w-0">
                <span className="font-medium break-words">{g.clientName}</span>
                <span className="text-[var(--icon-muted)]">
                  {' '}
                  · connected {new Date(g.createdAt).toLocaleDateString()}
                  {g.lastUsedAt ? ` · used ${new Date(g.lastUsedAt).toLocaleDateString()}` : ''}
                </span>
              </span>
              <button
                onClick={() => disconnect(g.id)}
                className="shrink-0 px-2 py-1 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
              >
                Disconnect
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function RemoteMcpSection({ CopyBlock }: { CopyBlock: (p: { label: string; value: string }) => React.ReactNode }) {
  const [status, setStatus] = useState<Status | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [token, setToken] = useState<string | null>(null)

  // Is the `/mcp` proxy up? Unset MCP_PORT is a 404, a stopped service a 502.
  const [service, setService] = useState<'unknown' | 'up' | 'down'>('unknown')
  useEffect(() => {
    fetch('/mcp/health', { cache: 'no-store' })
      .then((r) => setService(r.ok ? 'up' : 'down'))
      .catch(() => setService('down'))
  }, [])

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
    <div className="flex flex-col gap-2">
      <label className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)]">
        <Globe size={11} /> Remote MCP
      </label>
      <p className="text-xs text-[var(--icon-muted)]">
        Agents connect straight to this server at <code>{url}</code>, so nothing needs installing on your computer. Works
        for hosted agents and phone apps too. The server reads your notes on the agent&apos;s behalf, which is why it
        needs a server-managed (or unencrypted) vault.
      </p>
      {service === 'down' && (
        <div className="p-2 rounded-sm bg-warning/10 border border-warning/30 text-warning text-[11px] flex items-start gap-2">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span>
            <code>/mcp</code> isn&apos;t answering on this server. The host needs the MCP service running
            (<code>bun run pm2:mcp:install</code>) and <code>MCP_PORT</code> set to its port, then a restart of the app.
          </span>
        </div>
      )}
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
      {!zeroKnowledge && status && <WebConnectors url={url} CopyBlock={CopyBlock} />}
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
          <CopyBlock label="Claude Code" value={`claude mcp add --transport http tinkernote ${url} --header "Authorization: Bearer ${token}"`} />
          <CopyBlock
            label="Other agents (Streamable HTTP config)"
            value={JSON.stringify(
              { mcpServers: { tinkernote: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } },
              null,
              2,
            )}
          />
          <CopyBlock
            label="Codex (~/.codex/config.toml)"
            value={`[mcp_servers.tinkernote]\nurl = "${url}"\nhttp_headers = { "Authorization" = "Bearer ${token}" }`}
          />
          <CopyBlock
            label="Or with the CLI (Claude Code, Cursor, Codex, Gemini)"
            value={`npx -y @msareen/tinker-note-cli install --remote ${url} --token ${token}`}
          />
        </>
      )}
    </div>
  )
}
