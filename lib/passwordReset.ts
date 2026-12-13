import { readVault, updateVault, VaultConflictError } from '@/lib/vaultStore'
import { replaceAuthProof } from '@/lib/authStore'
import { bumpSessionEpoch } from '@/lib/fileSystem'
import { logError } from '@/lib/logger'
import type { VaultKdfParams, VaultKeyWrap } from '@/types/api'

export type ApplyLoginPasswordChangeResult =
  | { ok: true; rev: number; /** The user's new session epoch, or null if it could not be bumped. */ epoch: number | null }
  | { ok: false; status: 404; error: string }
  | { ok: false; status: 409; error: 'vault-conflict'; current: unknown }
  | { ok: false; status: 500; error: string }

/**
 * Rewraps a login-password account's Vault Key under a new KEK and replaces
 * the stored `authProof` hash — the write shared by `PUT /api/auth/password`
 * (authorized by the old password) and `POST /api/auth/recover` (authorized by
 * a recovery-key proof). **Authorization is the caller's job**; this only
 * performs the change.
 *
 * The two writes (`.vault.json` then `.auth.json`) are not atomic across
 * files, so failure is handled asymmetrically on purpose: a `.vault.json`
 * failure leaves the account untouched, but a `.vault.json` success followed by
 * an `.auth.json` failure would leave the login credential and key wrap
 * disagreeing — so that path rolls the vault back to its previous wrap.
 */
export async function applyLoginPasswordChange(
  email: string,
  baseDir: string,
  change: { authProofNew: string; kdf: VaultKdfParams; passwordWrap: VaultKeyWrap; expectedRev: number },
  logLabel: string,
): Promise<ApplyLoginPasswordChangeResult> {
  const currentVault = await readVault(baseDir)
  if (!currentVault) return { ok: false, status: 404, error: 'No vault to update' }
  const previousWraps = currentVault.wraps

  let updated
  try {
    updated = await updateVault(
      baseDir,
      { ...currentVault, kdf: change.kdf, wraps: { ...currentVault.wraps, password: change.passwordWrap } },
      change.expectedRev,
    )
  } catch (err) {
    if (err instanceof VaultConflictError) {
      return { ok: false, status: 409, error: 'vault-conflict', current: err.current }
    }
    throw err
  }

  try {
    await replaceAuthProof(email, change.authProofNew)
  } catch (err) {
    logError('PUT', logLabel, email, err)
    try {
      await updateVault(baseDir, { ...currentVault, wraps: previousWraps }, updated.rev)
    } catch (rollbackErr) {
      logError('PUT', `${logLabel} (rollback)`, email, rollbackErr)
    }
    return { ok: false, status: 500, error: 'Password change failed' }
  }

  // A changed password ends every other session (a stolen cookie must not
  // outlive the password change the owner made in response). The caller who
  // is signed in re-issues its own cookie under the new epoch.
  let epoch: number | null = null
  try {
    epoch = await bumpSessionEpoch(email)
  } catch (err) {
    logError('PUT', `${logLabel} (session epoch)`, email, err)
  }

  return { ok: true, rev: updated.rev, epoch }
}
