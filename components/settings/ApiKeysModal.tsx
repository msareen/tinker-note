'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { X, KeyRound, Copy, Check, AlertTriangle, Loader2, Trash2 } from 'lucide-react'
import { useVaultStore } from '@/store/vaultStore'
import { generateX25519KeyPair, toBase64Url } from '@/lib/crypto/primitives'
import { trustThisDeviceWithPassword } from '@/lib/crypto/keyring'
import { updateVaultWithRetry } from '@/lib/crypto/vaultFile'
import { repackTinkerTokenWithX25519 } from '@/lib/apiKeyTokenClient'
import { PasswordField } from '@/components/vault/UnlockGate'
import type { VaultDeviceWrap } from '@/types/api'

interface Props {
  onClose: () => void
}

interface KeyMeta {
  id: string
  label: string
  createdAt: string
  expiresAt: string | null
  lastUsedAt: string | null
  revoked: boolean
}

interface CreatedKey {
  id: string
  label: string
  privateKey: string
  token: string
  expiresAt: string | null
}

const EXPIRY_OPTIONS: { label: string; days: number | null }[] = [
  { label: '30 days', days: 30 },
  { label: '90 days', days: 90 },
  { label: '1 year', days: 365 },
  { label: 'Never', days: null },
]

function fmtDate(iso: string | null): string {
  if (!iso) return 'never'
  try {
    return new Date(iso).toLocaleDateString()
  } catch {
    return iso
  }
}

export default function ApiKeysModal({ onClose }: Props) {
  const vault = useVaultStore((s) => s.vault)
  const [keys, setKeys] = useState<KeyMeta[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [label, setLabel] = useState('')
  const [expiryIdx, setExpiryIdx] = useState(1) // default 90 days
  const [vaultPassword, setVaultPassword] = useState('')
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState<CreatedKey | null>(null)
  const [copied, setCopied] = useState(false)
  const backdropRef = useRef<HTMLDivElement>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch('/api/keys', { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to load keys')
      setKeys(data.keys ?? [])
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load keys')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  async function handleGenerate() {
    if (!label.trim()) {
      setError('Label is required')
      return
    }
    if (vault && !vaultPassword) {
      setError('Vault Password is required to link this key to your vault')
      return
    }
    setCreating(true)
    setError('')
    let createdId: string | null = null
    try {
      const res = await fetch('/api/keys', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: label.trim(), expiresInDays: EXPIRY_OPTIONS[expiryIdx].days }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to generate key')
      createdId = data.id

      if (vault) {
        // The X25519 wrap-to-VK step happens entirely client-side — the
        // server never has VK to wrap with. This is exactly the same
        // ECDH+HKDF+AES-GCM machinery "trust this device" uses; an API key
        // is just another entry in the same wraps.devices map
        // (kind: 'api-key'), per the design's "an API key is a device"
        // decision. Re-deriving VK from the password here — rather than
        // reusing an already-unlocked session — is deliberate: minting new
        // vault access is one of the operations AGENTS.md's design notes
        // call out as needing to re-prove the password, and
        // trustThisDeviceWithPassword enforces that structurally.
        const deviceKeyPair = generateX25519KeyPair()
        const wrap = await trustThisDeviceWithPassword(vaultPassword, vault, deviceKeyPair.publicKey)
        const deviceWrap: VaultDeviceWrap = {
          alg: 'X25519-HKDF-A256GCM',
          pub: toBase64Url(deviceKeyPair.publicKey),
          epk: wrap.epk,
          iv: wrap.iv,
          ct: wrap.ct,
          label: data.label,
          kind: 'api-key',
          keyId: data.id,
          createdAt: data.createdAt,
        }
        await updateVaultWithRetry((current) => {
          if (!current) throw new Error('Vault disappeared while linking the key')
          return {
            ...current,
            wraps: { ...current.wraps, devices: { ...current.wraps.devices, [data.id]: deviceWrap } },
          }
        })
        data.token = repackTinkerTokenWithX25519(data.token, deviceKeyPair.secretKey)
      }

      setCreated(data)
      setLabel('')
      setVaultPassword('')
    } catch (e) {
      // Don't leave an orphaned key that can sign requests but never got a
      // vault wrap — best-effort cleanup, the user sees the real error either way.
      if (createdId) {
        await fetch(`/api/keys?id=${encodeURIComponent(createdId)}`, { method: 'DELETE', cache: 'no-store' }).catch(
          () => {},
        )
      }
      setError(e instanceof Error ? e.message : 'Failed to generate key')
    } finally {
      setCreating(false)
    }
  }

  async function handleRevoke(id: string) {
    if (!confirm('Revoke this key? Any CLI using it will stop working immediately.')) return
    try {
      const res = await fetch(`/api/keys?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        cache: 'no-store',
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to revoke key')
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to revoke key')
    }
  }

  async function copyToken() {
    if (!created) return
    try {
      await navigator.clipboard.writeText(created.token)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* clipboard unavailable — user can select manually */
    }
  }

  function handleBackdrop(e: React.MouseEvent) {
    if (e.target === backdropRef.current) onClose()
  }

  return (
    <div
      ref={backdropRef}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-[2px]"
      onClick={handleBackdrop}
    >
      <div className="bg-[var(--bg)] border border-[var(--border)] rounded-xl shadow-2xl w-full max-w-lg mx-4 p-5 text-sm max-h-[85vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-semibold text-base flex items-center gap-2">
            <KeyRound size={16} /> API Keys
          </h2>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[var(--tab-hover)] text-[var(--icon-muted)]"
          >
            <X size={16} />
          </button>
        </div>

        {created ? (
          // --- One-time secret reveal ---
          <div className="flex flex-col gap-3">
            <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-warning">
              <AlertTriangle size={16} className="mt-0.5 shrink-0" />
              <p>
                Save this now — the key <strong>will not be shown again</strong>. Run{' '}
                <code>tinkernote auth</code> and paste it when prompted.{' '}
                {vault
                  ? 'It encodes the server, account, signing key, and — for this encrypted vault — a key that decrypts your notes. Treat it exactly like your Vault Password.'
                  : 'It encodes the server, account and signing key, so it is the only value you need. Treat it as a password.'}
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[var(--icon-muted)] text-xs">API key ({created.label})</label>
                <button
                  onClick={copyToken}
                  className="flex items-center gap-1 text-xs px-2 py-1 rounded border border-[var(--border)] hover:bg-[var(--tab-hover)]"
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </div>
              <pre className="bg-[var(--sidebar-bg)] border border-[var(--border)] rounded p-3 text-xs overflow-x-auto whitespace-pre-wrap break-all">
                {created.token}
              </pre>
            </div>

            <button
              onClick={() => {
                setCreated(null)
                load()
              }}
              className="self-end text-xs py-1.5 px-4 rounded bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90"
            >
              Done
            </button>
          </div>
        ) : (
          // --- List + generate ---
          <div className="flex flex-col gap-4">
            {error && (
              <p className="text-danger text-xs border border-danger/30 rounded px-2 py-1.5">{error}</p>
            )}

            {vault && (
              <div className="flex items-start gap-2 rounded-lg border border-[var(--border)] bg-[var(--tab-hover)] p-2.5 text-[11px] text-[var(--icon-muted)]">
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                <p>
                  Your vault is encrypted. A new key will be able to <strong>decrypt your notes</strong>,
                  not just read/write ciphertext — revoking a key you no longer trust removes that
                  access immediately.
                </p>
              </div>
            )}

            <div>
              <label className="block text-[var(--icon-muted)] mb-2 text-xs">Existing keys</label>
              {loading ? (
                <p className="text-[var(--icon-muted)] flex items-center gap-2 py-2">
                  <Loader2 size={14} className="animate-spin" /> Loading…
                </p>
              ) : keys.length === 0 ? (
                <p className="text-[var(--icon-muted)] text-xs py-2">No API keys yet.</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {keys.map((k) => (
                    <li
                      key={k.id}
                      className="flex items-center justify-between gap-2 border border-[var(--border)] rounded px-2.5 py-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium truncate">{k.label}</span>
                          {k.revoked && (
                            <span className="text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-danger/20 text-danger">
                              revoked
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[var(--icon-muted)]">
                          created {fmtDate(k.createdAt)} · expires {fmtDate(k.expiresAt)}
                          {k.lastUsedAt ? ` · last used ${fmtDate(k.lastUsedAt)}` : ''}
                        </div>
                      </div>
                      {!k.revoked && (
                        <button
                          onClick={() => handleRevoke(k.id)}
                          title="Revoke key"
                          className="p-1.5 rounded hover:bg-danger/20 text-danger shrink-0"
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="pt-3 border-t border-[var(--border)]">
              <label className="block text-[var(--icon-muted)] mb-2 text-xs">Generate a new key</label>
              <div className="flex flex-col gap-2">
                <input
                  type="text"
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="Label (e.g. my-laptop-cli)"
                  className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded px-2 py-1.5 text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                />
                {vault && (
                  <PasswordField
                    value={vaultPassword}
                    onChange={setVaultPassword}
                    placeholder="Vault Password (to link this key to your vault)"
                    autoComplete="current-password"
                    name="current-password"
                    className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded pl-2 pr-9 py-1.5 text-[var(--fg)] focus:outline-none focus:border-[var(--accent)]"
                  />
                )}
                <div className="flex items-center gap-2">
                  <select
                    value={expiryIdx}
                    onChange={(e) => setExpiryIdx(parseInt(e.target.value, 10))}
                    className="bg-[var(--sidebar-bg)] border border-[var(--border)] rounded px-2 py-1.5"
                  >
                    {EXPIRY_OPTIONS.map((o, i) => (
                      <option key={o.label} value={i}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={handleGenerate}
                    disabled={creating}
                    className="flex-1 text-xs py-2 px-3 rounded bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-50 flex items-center justify-center gap-1.5"
                  >
                    {creating ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}
                    {creating ? 'Generating…' : 'Generate key'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
