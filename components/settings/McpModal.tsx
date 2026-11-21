'use client'

import { useEffect, useRef, useState } from 'react'
import { X, Plug, Copy, Check, AlertTriangle } from 'lucide-react'
import { useVaultStore } from '@/store/vaultStore'

interface Props {
  onClose: () => void
  onOpenApiKeys: () => void
}

/** Placeholder shown in snippets — the real key is only displayed once, at creation. */
const TOKEN_PLACEHOLDER = 'tnk_YOUR_API_KEY'

function CopyBlock({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false)

  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard unavailable — the text is selectable */
    }
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <label className="text-[var(--icon-muted)] text-xs">{label}</label>
        <button
          onClick={copy}
          className="flex items-center gap-1 text-xs px-2 py-1 rounded border border-[var(--border)] hover:bg-[var(--tab-hover)]"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="bg-[var(--sidebar-bg)] border border-[var(--border)] rounded p-3 text-xs overflow-x-auto whitespace-pre-wrap break-all">
        {value}
      </pre>
    </div>
  )
}

export default function McpModal({ onClose, onOpenApiKeys }: Props) {
  const vault = useVaultStore((s) => s.vault)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const backdropRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      // The operator's configured public URL wins; otherwise assume the MCP
      // server is mapped to /mcp on the hostname this page was served from.
      const fallback = `${window.location.origin}/mcp`
      try {
        const res = await fetch('/api/mcp-config', { cache: 'no-store' })
        // A proxy error page or an older server without this route isn't JSON.
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
        if (!cancelled) setUrl(data.url || fallback)
      } catch (e) {
        if (!cancelled) {
          setUrl(fallback)
          setError(
            `Couldn't load the configured MCP URL (${e instanceof Error ? e.message : 'unknown error'}) — showing the default ${fallback}.`
          )
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const claudeCode = `claude mcp add --transport http tinkernote ${url} --header "Authorization: Bearer ${TOKEN_PLACEHOLDER}"`
  const genericJson = JSON.stringify(
    {
      mcpServers: {
        tinkernote: {
          type: 'http',
          url,
          headers: { Authorization: `Bearer ${TOKEN_PLACEHOLDER}` },
        },
      },
    },
    null,
    2
  )

  return (
    <div
      ref={backdropRef}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === backdropRef.current) onClose()
      }}
    >
      <div className="bg-[var(--bg)] border border-[var(--border)] rounded-xl shadow-2xl w-full max-w-lg mx-4 p-5 text-sm max-h-[85vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-semibold text-base flex items-center gap-2">
            <Plug size={16} /> MCP Server
          </h2>
          <button onClick={onClose} className="p-1 rounded hover:bg-[var(--tab-hover)] text-[var(--icon-muted)]">
            <X size={16} />
          </button>
        </div>

        <div className="flex flex-col gap-4">
          <p className="text-xs text-[var(--icon-muted)]">
            Connect an MCP client that supports remote HTTP servers with custom headers (Claude Code, Cursor, …) to
            read, write and search your notes. It authenticates with one of your API keys, sent as a bearer token on
            every request.
          </p>

          {error && <p className="text-danger text-xs border border-danger/30 rounded px-2 py-1.5">{error}</p>}

          {url && <CopyBlock label="Endpoint" value={url} />}
          {url && <CopyBlock label="Claude Code" value={claudeCode} />}
          {url && <CopyBlock label="Other clients (JSON config)" value={genericJson} />}

          <div className="flex items-start gap-2 rounded-lg border border-[var(--border)] bg-[var(--tab-hover)] p-2.5 text-[11px] text-[var(--icon-muted)]">
            <AlertTriangle size={13} className="mt-0.5 shrink-0" />
            <p>
              Replace <code>{TOKEN_PLACEHOLDER}</code> with an API key. A key is shown only once, when it is created, so
              make a new one if you no longer have it.{' '}
              {vault
                ? 'Your vault is encrypted: the MCP server decrypts notes in memory on your behalf using the key, so the endpoint must be HTTPS and the key kept secret.'
                : 'Use an HTTPS endpoint, and treat the key like a password.'}
            </p>
          </div>

          <button
            onClick={() => {
              onClose()
              onOpenApiKeys()
            }}
            className="self-start text-xs py-1.5 px-3 rounded border border-[var(--border)] hover:bg-[var(--tab-hover)]"
          >
            Manage API Keys →
          </button>
        </div>
      </div>
    </div>
  )
}
