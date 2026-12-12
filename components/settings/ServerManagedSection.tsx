'use client'

/**
 * Settings → Vault Security → "Who can unlock this vault".
 *
 * Switches between **zero-knowledge** (only the user's devices and keys can
 * decrypt — the default) and **server-managed** (the server holds one more
 * wrapped copy of the same Vault Key, `lib/serverVault.ts`). Turning it on
 * re-encrypts nothing and is instant. Turning it off removes the server's copy;
 * because the server has already seen the current key, the user is then asked
 * to rotate it (the rotation section below), and Settings keeps saying "Action
 * needed" until they do.
 */

import { useEffect, useState } from 'react'
import { AlertTriangle, HelpCircle, Loader2, Server, ShieldCheck } from 'lucide-react'
import { useVaultStore } from '@/store/vaultStore'
import { fetchServerKey } from '@/lib/crypto/vaultFile'
import * as keyring from '@/lib/crypto/keyring'
import { PasswordField } from '@/components/vault/UnlockGate'

type Availability = 'checking' | 'available' | 'unavailable'

export function ServerManagedSection() {
  const vault = useVaultStore((s) => s.vault)
  const enableServerManaged = useVaultStore((s) => s.enableServerManaged)
  const disableServerManaged = useVaultStore((s) => s.disableServerManaged)
  const [availability, setAvailability] = useState<Availability>('checking')
  const [step, setStep] = useState<'idle' | 'confirm-on' | 'confirm-off' | 'working'>('idle')
  const [password, setPassword] = useState('')
  const [understood, setUnderstood] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    fetchServerKey()
      .then(() => !cancelled && setAvailability('available'))
      .catch(() => !cancelled && setAvailability('unavailable'))
    return () => {
      cancelled = true
    }
  }, [])

  if (!vault) return null
  const serverManaged = vault.access === 'server-managed'
  const rotationOwed = vault.serverAccessRevokedAtGen !== undefined && vault.gen <= vault.serverAccessRevokedAtGen
  const passwordWord = vault.kekSource === 'login-password' ? 'your password' : 'your Vault Password'

  async function turnOn(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setStep('working')
    try {
      await enableServerManaged(password)
      setPassword('')
      setUnderstood(false)
      setStep('idle')
    } catch (err) {
      setError(
        err instanceof keyring.WrongPasswordError
          ? `Incorrect ${passwordWord.replace('your ', '')}`
          : err instanceof Error
            ? err.message
            : 'Failed',
      )
      setStep('confirm-on')
    }
  }

  async function turnOff() {
    setError(null)
    setStep('working')
    try {
      await disableServerManaged()
      setStep('idle')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed')
      setStep('confirm-off')
    }
  }

  return (
    <div className="pt-3 border-t border-[var(--border)]">
      <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-2">
        Who can unlock this vault
      </label>

      <div className="flex items-start gap-2 mb-2 text-xs">
        {serverManaged ? (
          <Server size={14} className="mt-0.5 shrink-0 text-warning" />
        ) : (
          <ShieldCheck size={14} className="mt-0.5 shrink-0 text-[var(--accent)]" />
        )}
        <div>
          <div className="font-medium">
            {serverManaged ? 'Server-managed — encrypted, the server can unlock it' : 'End-to-end — only your devices can unlock it'}
          </div>
          <p className="text-[11px] text-[var(--icon-muted)] mt-0.5">
            {serverManaged
              ? 'Notes stay encrypted on disk, and a copy of the notes folder alone can’t be read. The server can unlock them for you: no password prompt on a new device, search on the server, an admin password reset, and remote MCP access.'
              : 'The server never holds a key that can read your notes. If you forget your password, only your recovery key can get you back in.'}
          </p>
        </div>
      </div>

      {rotationOwed && (
        <div className="mb-2 p-2 rounded-sm bg-warning/10 border border-warning/30 text-warning text-xs flex items-start gap-2">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span>
            Action needed: the server held your current key, so rotate it below to finish switching back to end-to-end.
            Until then the server could still read anything encrypted with it.
          </span>
        </div>
      )}

      {error && (
        <div className="mb-2 p-2 rounded-sm bg-danger/10 border border-danger/30 text-danger text-xs flex items-start gap-2">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {availability === 'checking' && (
        <div className="text-xs text-[var(--icon-muted)] flex items-center gap-2">
          <Loader2 size={12} className="animate-spin" /> Checking this server…
        </div>
      )}

      {availability === 'unavailable' && !serverManaged && (
        <p className="text-[11px] text-[var(--icon-muted)]">
          Server-managed mode isn’t available on this server (no server key is configured).
        </p>
      )}

      {availability === 'available' && !serverManaged && step === 'idle' && (
        <p className="text-[11px] text-[var(--icon-muted)] mb-2">
          Optional, and reversible any time. Give this server a copy of your vault key so it can unlock your notes on
          your behalf.
          <button
            type="button"
            onClick={() => setHelpOpen((o) => !o)}
            aria-expanded={helpOpen}
            aria-label="What does trusting the server mean?"
            className="inline-flex align-middle ml-1 text-[var(--icon-muted)] hover:text-[var(--fg)]"
          >
            <HelpCircle size={13} />
          </button>
        </p>
      )}

      {helpOpen && availability === 'available' && !serverManaged && step === 'idle' && (
        <div className="mb-2 p-2.5 rounded-sm border border-[var(--border)] bg-[var(--sidebar-bg)] text-[11px] text-[var(--icon-muted)] flex flex-col gap-2">
          <div>
            <div className="font-medium text-[var(--fg)] mb-0.5">What it does</div>
            Your notes stay encrypted on disk, but the server keeps one extra copy of your vault key (itself locked
            with a key only the server holds). It can then unlock your vault without you typing a password.
          </div>
          <div>
            <div className="font-medium text-[var(--fg)] mb-0.5">What you get</div>
            <ul className="list-disc pl-4 space-y-0.5">
              <li>No password prompt on a new device</li>
              <li>Search on the server</li>
              <li>Remote MCP access for coding agents</li>
              <li>Admin password reset if you forget your password</li>
            </ul>
          </div>
          <div>
            <div className="font-medium text-[var(--fg)] mb-0.5">What it costs you</div>
            It is no longer end-to-end. Anyone who runs the server, or breaks into it, can read your notes. A copy of
            the notes folder alone still can’t be read.
          </div>
          <div>
            <div className="font-medium text-[var(--fg)] mb-0.5">Reversible any time</div>
            Switch back to end-to-end whenever you like. The server’s copy is removed and you rotate your key. Anything the server already read can’t
            be taken back.
          </div>
        </div>
      )}

      {availability === 'available' && !serverManaged && step === 'idle' && (
        <button
          onClick={() => setStep('confirm-on')}
          className="flex items-center gap-1.5 text-xs py-1.5 px-2 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
        >
          <Server size={12} /> Trust server with key…
        </button>
      )}

      {(step === 'confirm-on' || (step === 'working' && !serverManaged)) && (
        <form onSubmit={turnOn} className="flex flex-col gap-2">
          <p className="text-[11px] text-[var(--icon-muted)]">
            Your notes stay encrypted, but this is no longer end-to-end: whoever runs or breaks into the server can read
            them. You can switch back at any time (it then asks you to rotate your key).
          </p>
          <label className="flex items-start gap-2 text-[11px]">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-0.5" />
            <span>I understand the server will be able to read my notes.</span>
          </label>
          <PasswordField
            value={password}
            onChange={setPassword}
            placeholder={`Confirm ${passwordWord}`}
            autoComplete="current-password"
            name="current-password"
            className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm pl-2 pr-9 py-1.5"
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setStep('idle')
                setPassword('')
                setError(null)
              }}
              className="flex-1 text-xs py-1.5 px-2 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!password || !understood || step === 'working'}
              className="flex-1 text-xs py-1.5 px-2 rounded-sm bg-warning text-black disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              {step === 'working' && <Loader2 size={12} className="animate-spin" />} Make server-managed
            </button>
          </div>
        </form>
      )}

      {serverManaged && step === 'idle' && (
        <button
          onClick={() => setStep('confirm-off')}
          className="flex items-center gap-1.5 text-xs py-1.5 px-2 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
        >
          <ShieldCheck size={12} /> Switch back to end-to-end…
        </button>
      )}

      {(step === 'confirm-off' || (step === 'working' && serverManaged)) && (
        <div className="flex flex-col gap-2">
          <p className="text-[11px] text-[var(--icon-muted)]">
            The server’s copy of your key is removed straight away, and remote MCP stops working. The server has seen your
            current key, so you’ll then rotate it (below): every note is re-encrypted under a new key the server never
            sees. Anything the server already read while it could can’t be taken back.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setStep('idle')}
              className="flex-1 text-xs py-1.5 px-2 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={turnOff}
              disabled={step === 'working'}
              className="flex-1 text-xs py-1.5 px-2 rounded-sm bg-[var(--accent)] text-white disabled:opacity-50 flex items-center justify-center gap-1.5"
            >
              {step === 'working' && <Loader2 size={12} className="animate-spin" />} Switch back
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
