'use client'

/**
 * Vault device management — list, per-device revoke, and the receiving side
 * of manual device pairing (`components/vault/UnlockGate.tsx#PairingOfferPanel`
 * is the offering side; see `lib/crypto/devicePairing.ts` for why this is
 * copy/paste rather than a camera QR scan).
 *
 * Modelled on `ApiKeysModal.tsx`'s list-with-revoke chrome.
 */

import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Laptop, Loader2, Trash2, X } from 'lucide-react'
import { useVaultStore } from '@/store/vaultStore'
import { getDeviceIdentity } from '@/lib/crypto/device'
import { PasswordField } from '@/components/vault/UnlockGate'
import { decodePairingCode } from '@/lib/crypto/devicePairing'

interface Props {
  onClose: () => void
}

function fmtDate(iso: string | undefined): string {
  if (!iso) return 'never'
  try {
    return new Date(iso).toLocaleDateString()
  } catch {
    return iso
  }
}

export default function DevicesModal({ onClose }: Props) {
  const { vault, revokeDevice, addDeviceByCode, error, clearError } = useVaultStore()
  const [thisDeviceId, setThisDeviceId] = useState<string | null>(null)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [pairingCode, setPairingCode] = useState('')
  const [pairingLabel, setPairingLabel] = useState('')
  const [pairingPassword, setPairingPassword] = useState('')
  const [pairing, setPairing] = useState(false)
  const [showAddForm, setShowAddForm] = useState(false)
  const backdropRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    getDeviceIdentity().then((identity) => setThisDeviceId(identity?.deviceId ?? null))
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  function handleBackdrop(e: React.MouseEvent) {
    if (e.target === backdropRef.current) onClose()
  }

  async function handleRevoke(deviceId: string, label: string) {
    if (!confirm(`Revoke "${label}"? It will no longer be able to unlock this vault.`)) return
    setRevokingId(deviceId)
    try {
      await revokeDevice(deviceId)
    } finally {
      setRevokingId(null)
    }
  }

  async function handleAddDevice(e: React.FormEvent) {
    e.preventDefault()
    if (!pairingCode || !pairingPassword) return
    setPairing(true)
    try {
      const offer = decodePairingCode(pairingCode)
      await addDeviceByCode(pairingPassword, offer.deviceId, offer.publicKey, pairingLabel.trim() || 'Paired device')
      if (!useVaultStore.getState().error) {
        setPairingCode('')
        setPairingLabel('')
        setPairingPassword('')
        setShowAddForm(false)
      }
    } catch {
      // decodePairingCode throws a plain Error for a malformed code — surface it the same way.
      useVaultStore.setState({ error: 'Invalid pairing code' })
    } finally {
      setPairing(false)
    }
  }

  const devices = vault ? Object.entries(vault.wraps.devices) : []

  return (
    <div
      ref={backdropRef}
      className="anim-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-[2px]"
      onClick={handleBackdrop}
    >
      <div className="anim-pop bg-[var(--bg)] border border-[var(--border)] rounded-xl shadow-2xl w-full max-w-lg mx-4 p-5 text-sm max-h-[85vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-semibold text-base flex items-center gap-2">
            <Laptop size={16} /> Devices
          </h2>
          <button onClick={onClose} className="p-1 rounded-sm hover:bg-[var(--tab-hover)] text-[var(--icon-muted)]">
            <X size={16} />
          </button>
        </div>

        {error && (
          <div className="mb-4 p-2.5 rounded-lg bg-danger/10 border border-danger/30 text-danger text-xs flex items-start gap-2">
            <AlertTriangle size={14} className="mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex flex-col gap-1.5 mb-4">
          {devices.length === 0 && (
            <p className="text-[var(--icon-muted)] text-xs py-2">No trusted devices yet.</p>
          )}
          {devices.map(([deviceId, wrap]) => (
            <div
              key={deviceId}
              className="flex items-center justify-between gap-2 border border-[var(--border)] rounded-sm px-2.5 py-2"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium truncate">{wrap.label}</span>
                  {deviceId === thisDeviceId && (
                    <span className="text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded-sm bg-accent/20 text-accent">
                      this device
                    </span>
                  )}
                  {wrap.kind === 'api-key' && (
                    <span className="text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded-sm bg-[var(--tab-hover)] text-[var(--icon-muted)]">
                      API key
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-[var(--icon-muted)]">
                  added {fmtDate(wrap.createdAt)}
                  {wrap.lastSeenAt ? ` · last used ${fmtDate(wrap.lastSeenAt)}` : ''}
                </div>
              </div>
              <button
                onClick={() => handleRevoke(deviceId, wrap.label)}
                disabled={revokingId === deviceId}
                title="Revoke"
                className="p-1.5 rounded-sm hover:bg-danger/20 text-danger shrink-0 disabled:opacity-50"
              >
                {revokingId === deviceId ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
              </button>
            </div>
          ))}
        </div>

        <div className="pt-3 border-t border-[var(--border)]">
          {!showAddForm ? (
            <button
              onClick={() => setShowAddForm(true)}
              className="w-full text-xs py-1.5 px-2 rounded-md border border-[var(--border)] hover:bg-[var(--tab-hover)]"
            >
              Add a device
            </button>
          ) : (
            <form onSubmit={handleAddDevice} className="flex flex-col gap-2">
              <label className="text-[var(--icon-muted)] text-xs">
                Paste the code shown on the other device&apos;s unlock screen
              </label>
              <textarea
                value={pairingCode}
                onChange={(e) => {
                  setPairingCode(e.target.value)
                  if (error) clearError()
                }}
                rows={2}
                placeholder="deviceId:publicKey"
                className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm px-2 py-1.5 text-xs font-mono resize-none"
              />
              <input
                type="text"
                value={pairingLabel}
                onChange={(e) => setPairingLabel(e.target.value)}
                placeholder="Label (e.g. Sarah's laptop)"
                className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm px-2 py-1.5"
              />
              <PasswordField
                value={pairingPassword}
                onChange={(v) => {
                  setPairingPassword(v)
                  if (error) clearError()
                }}
                placeholder="Your Vault Password"
                autoComplete="current-password"
                name="current-password"
                className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm pl-2 pr-9 py-1.5"
              />
              <p className="text-[11px] text-[var(--icon-muted)]">
                Adding a device needs your password again — the unlocked session's key can&apos;t be
                exported to wrap for another device.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  className="flex-1 text-xs py-1.5 px-2 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={pairing || !pairingCode || !pairingPassword}
                  className="flex-1 text-xs py-1.5 px-2 rounded-sm bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-50"
                >
                  {pairing ? 'Adding…' : 'Add device'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}
