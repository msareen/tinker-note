'use client'

/**
 * Vault Password change and Vault Key rotation — the two "mint new access"
 * operations that need the raw Vault Password re-entered, per
 * `lib/crypto/keyring.ts`'s design (a live session's non-extractable VK
 * can't be exported back out for either of these).
 */

import { useState } from 'react'
import { backend } from '@/lib/activeBackend'
import { AlertTriangle, KeyRound, Loader2, RefreshCw, X } from 'lucide-react'
import { useVaultStore } from '@/store/vaultStore'
import { fetchVault, updateVaultWithRetry } from '@/lib/crypto/vaultFile'
import { pauseSync } from '@/lib/syncPause'
import * as keyring from '@/lib/crypto/keyring'
import { decodeEnvelope, isEnvelope } from '@/lib/crypto/envelope'
import { rotatePluginData } from '@/lib/crypto/rotatePluginData'
import { createConversionIO } from '@/lib/crypto/vaultConversionIO'
import { NoRecoveryWarning, PasswordField, RecoveryReveal } from '@/components/vault/UnlockGate'
import { DisableSection, EnrollmentSection } from '@/components/settings/EncryptionSection'
import { ServerManagedSection } from '@/components/settings/ServerManagedSection'
import type { FileTreeNode } from '@/types'
import type { FileContent, MediaListResponse } from '@/types/api'
import { isNotePath } from '@/lib/fileTypes'

interface Props {
  onClose: () => void
}

const MIN_PASSWORD_LENGTH = 12

function flattenMdPaths(nodes: FileTreeNode[]): string[] {
  const out: string[] = []
  for (const n of nodes) {
    if (n.type === 'file' && isNotePath(n.path)) out.push(n.path)
    if (n.children) out.push(...flattenMdPaths(n.children))
  }
  return out
}

function PasswordChangeSection() {
  const vault = useVaultStore((s) => s.vault)
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  const mismatch = confirm.length > 0 && newPassword !== confirm
  const tooShort = newPassword.length > 0 && newPassword.length < MIN_PASSWORD_LENGTH
  const canSubmit = oldPassword && newPassword.length >= MIN_PASSWORD_LENGTH && newPassword === confirm && !submitting

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!canSubmit || !vault) return
    setSubmitting(true)
    setError(null)
    try {
      if (vault.kekSource === 'login-password') {
        const payload = await keyring.preparePasswordChange(oldPassword, newPassword, vault)
        const res = await fetch('/api/auth/password', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, expectedRev: vault.rev }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
        const refreshed = await fetchVault()
        if (refreshed) useVaultStore.setState({ vault: refreshed })
      } else {
        const payload = await keyring.prepareSeparatePasswordChange(oldPassword, newPassword, vault)
        const updated = await updateVaultWithRetry((current) => {
          const base = current ?? vault
          return { ...base, kdf: payload.kdf, wraps: { ...base.wraps, password: payload.passwordWrap } }
        })
        useVaultStore.setState({ vault: updated })
      }
      setDone(true)
      setOldPassword('')
      setNewPassword('')
      setConfirm('')
    } catch (err) {
      setError(
        err instanceof keyring.WrongPasswordError
          ? 'Incorrect current password'
          : err instanceof Error
            ? err.message
            : 'Failed to change password',
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="pt-3 border-t border-[var(--border)]">
      <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-2">
        Vault Password
      </label>
      {done && (
        <p className="text-xs text-accent mb-2">
          Password changed. No note was re-encrypted — this only rewrapped your Vault Key.
        </p>
      )}
      {error && (
        <div className="mb-2 p-2 rounded-sm bg-danger/10 border border-danger/30 text-danger text-xs flex items-start gap-2">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {vault?.access === 'server-managed' ? (
        <p className="mb-3 text-[11px] text-[var(--icon-muted)]">
          {vault.kekSource === 'login-password'
            ? 'Server-managed vault: if you forget this password, the server admin can send you a reset link, or use your recovery key.'
            : 'Server-managed vault: the server unlocks it without this password, and your recovery key still works too.'}
        </p>
      ) : (
        <NoRecoveryWarning />
      )}
      <form onSubmit={handleSubmit} className="flex flex-col gap-2">
        <PasswordField
          value={oldPassword}
          onChange={setOldPassword}
          placeholder="Current password"
          autoComplete="current-password"
          name="current-password"
          className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm pl-2 pr-9 py-1.5"
        />
        <PasswordField
          value={newPassword}
          onChange={setNewPassword}
          placeholder="New password"
          autoComplete="new-password"
          name="new-password"
          className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm pl-2 pr-9 py-1.5"
        />
        {tooShort && <p className="text-[11px] text-warning">At least {MIN_PASSWORD_LENGTH} characters.</p>}
        <PasswordField
          value={confirm}
          onChange={setConfirm}
          placeholder="Confirm new password"
          autoComplete="new-password"
          name="new-password-confirm"
          className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm pl-2 pr-9 py-1.5"
        />
        {mismatch && <p className="text-[11px] text-danger">Passwords don&apos;t match.</p>}
        <button
          type="submit"
          disabled={!canSubmit}
          className="flex items-center justify-center gap-2 text-xs py-1.5 px-2 rounded-sm bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-50"
        >
          {submitting ? <Loader2 size={12} className="animate-spin" /> : <KeyRound size={12} />}
          {submitting ? 'Changing…' : 'Change password'}
        </button>
      </form>
    </div>
  )
}

type RotationPhase = 'idle' | 'password' | 'running' | 'reveal' | 'error'

function RotationSection() {
  const vault = useVaultStore((s) => s.vault)
  const [phase, setPhase] = useState<RotationPhase>('idle')
  const [password, setPassword] = useState('')
  const [progress, setProgress] = useState({ done: 0, total: 0, label: '' })
  const [error, setError] = useState<string | null>(null)
  const [recoveryKey, setRecoveryKey] = useState<string | null>(null)
  const [rot, setRot] = useState<keyring.RotationSession | null>(null)

  async function runWalk(): Promise<keyring.RotationSession> {
    const session = await keyring.startRotation()
    setRot(session)

    setProgress({ done: 0, total: 0, label: 'Listing notes…' })
    const treeRes = await backend().tree({ invalidate: true })
    if (!treeRes.ok) throw new Error('Failed to list notes')
    const paths = flattenMdPaths(treeRes.data.tree)

    setProgress({ done: 0, total: paths.length, label: 'Rewrapping notes…' })
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i]
      const getRes = await backend().read(path)
      if (!getRes.ok) continue // best-effort: a note that vanished mid-walk isn't fatal
      const { content }: FileContent = getRes.data
      if (isEnvelope(content)) {
        // Resumable: a note already on the new generation (from an
        // interrupted earlier run of this same rotation) is skipped rather
        // than rewrapped again.
        if (decodeEnvelope(content).header.gen === session.newGen) {
          setProgress((p) => ({ ...p, done: i + 1 }))
          continue
        }
        const rewrapped = await keyring.rewrapNoteForRotation(content, session)
        await backend().update(path, rewrapped)
      }
      setProgress((p) => ({ ...p, done: i + 1 }))
    }

    // What plugins stored is encrypted under the same key, so it moves with it.
    setProgress({ done: 0, total: 0, label: 'Rewrapping plugin data…' })
    await rotatePluginData(createConversionIO(), session, (done, total) =>
      setProgress({ done, total, label: 'Rewrapping plugin data…' }),
    )

    setProgress({ done: 0, total: 0, label: 'Rewrapping attachments…' })
    const mediaRes = await backend().media.list()
    if (mediaRes.ok) {
      const { entries }: MediaListResponse = mediaRes.data
      const encrypted = entries.filter((e) => e.encryption)
      setProgress({ done: 0, total: encrypted.length, label: 'Rewrapping attachments…' })
      for (let i = 0; i < encrypted.length; i++) {
        const entry = encrypted[i]
        if (entry.encryption!.gen !== session.newGen) {
          const { wrappedKey, gen } = await keyring.rewrapAttachmentForRotation(entry.encryption!.wrappedKey, session)
          await backend().media.setEncryption(entry.id, { ...entry.encryption!, wrappedKey, gen })
        }
        setProgress((p) => ({ ...p, done: i + 1 }))
      }
    }

    return session
  }

  async function handleConfirmPassword(e: React.FormEvent) {
    e.preventDefault()
    if (!password || !vault) return
    setPhase('running')
    setError(null)
    // Keep the background sync loop out of the way for the whole rotation: it
    // would otherwise pull notes already rewrapped to the new key, and — once
    // finishRotation adopts the new key but before the vault PUT lands — see
    // the manifest's old gen differ from this tab's and lock it as if the vault
    // had changed elsewhere (lib/vaultChange.ts).
    const resumeSync = pauseSync()
    try {
      const session = rot ?? (await runWalk())
      setProgress({ done: 0, total: 0, label: 'Finalizing…' })
      // Build the new wraps from the vault as it is on the server now, not this
      // tab's cached copy: a device trusted, or server management switched on or
      // off, on another device must be reflected, or the PUT below would fail
      // validation on every retry (access and wraps.server out of step).
      const fresh = await fetchVault()
      if (!fresh) throw new Error('The vault was removed on another device.')
      // A server-managed vault keeps its server copy through a rotation (re-made
      // under the new key); switching back to zero-knowledge removes the copy
      // first, so nothing is re-made for the server then.
      const serverToKeep = fresh.access === 'server-managed' ? fresh.wraps.server : undefined
      const result = await keyring.finishRotation(session, password, fresh, fresh.wraps.devices, serverToKeep)
      const updated = await updateVaultWithRetry((current) => {
        const base = current ?? fresh
        if ((base.access ?? 'zero-knowledge') !== (fresh.access ?? 'zero-knowledge')) {
          throw new Error('Encryption settings changed on another device during the rotation. Try again.')
        }
        // A rotation is what completes a switch back from server-managed: the
        // server never saw this new key, so the reminder can go.
        const { serverAccessRevokedAtGen: _owed, ...rest } = base
        return { ...rest, gen: result.gen, wraps: result.wraps, identity: result.identity }
      })
      useVaultStore.setState({ vault: updated })
      keyring.endRotation(session)
      setRot(null)
      setPassword('')
      setRecoveryKey(result.recoveryKey)
      setPhase('reveal')
    } catch (err) {
      // rot is deliberately kept alive on failure (not cleared) — a wrong
      // password here only means finishRotation's own check failed; every
      // note/attachment already rewrapped under session.newVkWrap is still
      // valid, so retrying re-uses the same session instead of re-walking
      // everything from scratch.
      setError(
        err instanceof keyring.WrongPasswordError
          ? 'Incorrect current password'
          : err instanceof Error
            ? err.message
            : 'Rotation failed',
      )
      setPhase('password')
    } finally {
      resumeSync()
    }
  }

  if (phase === 'reveal' && recoveryKey) {
    return (
      <div className="pt-3 border-t border-[var(--border)]">
        <RecoveryReveal recoveryKey={recoveryKey} onContinue={() => setPhase('idle')} />
      </div>
    )
  }

  return (
    <div className="pt-3 border-t border-[var(--border)]">
      <label className="block text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mb-2">
        Vault Key rotation
      </label>
      <p className="text-[11px] text-[var(--icon-muted)] mb-2">
        Generates a brand-new Vault Key and rewraps every note and attachment under it — use this
        after a suspected compromise, or after revoking a device you no longer trust. This
        invalidates your current recovery key; a new one is shown once, at the end.
      </p>

      {error && (
        <div className="mb-2 p-2 rounded-sm bg-danger/10 border border-danger/30 text-danger text-xs flex items-start gap-2">
          <AlertTriangle size={12} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {phase === 'idle' && (
        <button
          onClick={() => setPhase('password')}
          className="flex items-center gap-1.5 text-xs py-1.5 px-2 rounded-sm border border-warning/40 text-warning hover:bg-warning/10"
        >
          <RefreshCw size={12} /> Rotate Vault Key
        </button>
      )}

      {phase === 'password' && (
        <form onSubmit={handleConfirmPassword} className="flex flex-col gap-2">
          <PasswordField
            value={password}
            onChange={setPassword}
            placeholder="Confirm your Vault Password to proceed"
            autoFocus
            autoComplete="current-password"
            name="current-password"
            className="w-full bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-sm pl-2 pr-9 py-1.5"
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setPhase('idle')}
              className="flex-1 text-xs py-1.5 px-2 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!password}
              className="flex-1 text-xs py-1.5 px-2 rounded-sm bg-warning text-black disabled:opacity-50"
            >
              Rotate
            </button>
          </div>
        </form>
      )}

      {phase === 'running' && (
        <div className="text-xs text-[var(--icon-muted)] flex items-center gap-2">
          <Loader2 size={12} className="animate-spin" />
          {progress.label} {progress.total > 0 ? `(${progress.done}/${progress.total})` : ''}
        </div>
      )}
    </div>
  )
}

export default function VaultSecurityModal({ onClose }: Props) {
  return (
    <div
      className="anim-backdrop fixed inset-0 z-[60] flex items-center justify-center bg-black/50 backdrop-blur-[2px]"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="anim-pop bg-[var(--bg)] border border-[var(--border)] rounded-xl shadow-2xl w-full max-w-lg mx-4 p-5 text-sm max-h-[85vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-semibold text-base flex items-center gap-2">
            <KeyRound size={16} /> Vault Security
          </h2>
          <button onClick={onClose} className="p-1 rounded-sm hover:bg-[var(--tab-hover)] text-[var(--icon-muted)]">
            <X size={16} />
          </button>
        </div>
        <div className="flex flex-col gap-4">
          <EnrollmentSection />
          <ServerManagedSection />
          <PasswordChangeSection />
          <RotationSection />
          <DisableSection />
        </div>
      </div>
    </div>
  )
}
