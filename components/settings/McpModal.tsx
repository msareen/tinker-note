'use client'

import { useEffect, useRef, useState } from 'react'
import { X, Plug, Copy, Check, ShieldCheck, Globe, Terminal } from 'lucide-react'
import { useVaultStore } from '@/store/vaultStore'
import { RemoteMcpSection } from '@/components/settings/RemoteMcpSection'

interface Props {
  onClose: () => void
  onOpenApiKeys: () => void
}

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
          className="flex items-center gap-1 text-xs px-2 py-1 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
        >
          {copied ? <Check size={12} /> : <Copy size={12} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm p-3 text-xs overflow-x-auto whitespace-pre-wrap break-all">
        {value}
      </pre>
    </div>
  )
}

/**
 * Settings → MCP. Two ways in: the local stdio server (`tinkernote mcp`, started
 * by the agent on the user's machine, so an encrypted vault is decrypted locally
 * and the key never reaches this server), and — for server-managed or
 * unencrypted vaults only — the remote endpoint at `<server>/mcp`
 * (`RemoteMcpSection`). The tab opens on Remote unless the vault is zero-knowledge.
 */
export default function McpModal({ onClose, onOpenApiKeys }: Props) {
  const vault = useVaultStore((s) => s.vault)
  const backdropRef = useRef<HTMLDivElement>(null)
  // A zero-knowledge vault can't be served remotely, so it opens on Local; any
  // other account (server-managed or unencrypted) opens on Remote.
  const [tab, setTab] = useState<'remote' | 'local'>(vault && vault.access !== 'server-managed' ? 'local' : 'remote')

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const setup = ['npm install -g @msareen/tinker-note-cli', 'tinkernote auth', 'tinkernote install'].join('\n')
  const manualJson = JSON.stringify({ mcpServers: { tinkernote: { command: 'tinkernote', args: ['mcp'] } } }, null, 2)

  return (
    <div
      ref={backdropRef}
      className="anim-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === backdropRef.current) onClose()
      }}
    >
      <div className="anim-pop bg-[var(--bg)] border border-[var(--border)] rounded-xl shadow-2xl w-full max-w-lg mx-4 p-5 text-sm max-h-[85vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-semibold text-base flex items-center gap-2">
            <Plug size={16} /> MCP
          </h2>
          <button onClick={onClose} className="p-1 rounded-sm hover:bg-[var(--tab-hover)] text-[var(--icon-muted)]">
            <X size={16} />
          </button>
        </div>

        <div className="flex flex-col gap-4">
          <p className="text-xs text-[var(--icon-muted)]">
            Let a coding agent (Claude Code, Claude Desktop, Codex, Cursor, Gemini CLI) read, write and search your notes.
            Run the MCP server on your computer, or — unless your vault is end-to-end encrypted — connect to this server
            directly.
          </p>

          <div role="tablist" className="flex gap-1 p-0.5 rounded-lg border border-[var(--border)] bg-[var(--sidebar-bg)]">
            {(
              [
                ['remote', 'Remote (this server)', Globe],
                ['local', 'Local (stdio)', Terminal],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={`flex-1 flex items-center justify-center gap-1.5 text-xs py-1.5 rounded-md ${
                  tab === id ? 'bg-[var(--bg)] shadow-sm font-medium' : 'text-[var(--icon-muted)] hover:bg-[var(--tab-hover)]'
                }`}
              >
                <Icon size={12} /> {label}
              </button>
            ))}
          </div>

          {tab === 'remote' ? (
            <RemoteMcpSection CopyBlock={CopyBlock} />
          ) : (
            <>
              <p className="text-xs text-[var(--icon-muted)]">
                The MCP server is part of the tinkernote CLI and runs on your computer. The agent starts it when it needs
                it, so there is nothing to keep running. Works with every vault, including end-to-end encrypted ones.
              </p>

              <CopyBlock label="Set up (needs Node 18+)" value={setup} />
              <p className="text-[11px] text-[var(--icon-muted)] -mt-2">
                <code>auth</code> asks for an API key; <code>install</code> finds the agents on this computer, asks which
                to set up, and registers the MCP server and the tinkernote skill with them. Restart the agent afterwards.
              </p>

              <CopyBlock label="Any other MCP client (stdio)" value={manualJson} />

              <div className="flex items-start gap-2 rounded-lg border border-[var(--border)] bg-[var(--tab-hover)] p-2.5 text-[11px] text-[var(--icon-muted)]">
                <ShieldCheck size={13} className="mt-0.5 shrink-0" />
                <p>
                  Your API key stays in the CLI&apos;s config file on your computer and is never copied into an
                  agent&apos;s settings.{' '}
                  {vault && vault.access !== 'server-managed'
                    ? 'Your vault is encrypted: notes are decrypted on your computer, and this server only ever sees ciphertext. The agent itself does see the notes it reads.'
                    : vault
                      ? 'Your vault is server-managed: notes are decrypted on your computer here too, though the server could also unlock them. Treat the key like a password.'
                      : 'Treat the key like a password.'}
                </p>
              </div>

              <button
                onClick={() => {
                  onClose()
                  onOpenApiKeys()
                }}
                className="self-start text-xs py-1.5 px-3 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
              >
                Manage API Keys →
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
