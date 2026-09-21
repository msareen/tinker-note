import { NextRequest, NextResponse } from 'next/server'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { readVault, updateVault, VaultConflictError } from '@/lib/vaultStore'
import { verifyAndTrack, replaceAuthProof } from '@/lib/authStore'
import { requireAuth } from '@/lib/apiAuth'
import { logApi, logError } from '@/lib/logger'
import type { AuthChangePasswordRequest, ErrorResponse, VaultConflictResponse } from '@/types/api'

/**
 * Changes a login-password account's password: rewraps the Vault Key under
 * a new KEK and replaces the stored `authProof` hash. No note is
 * re-encrypted — see CLAUDE.md's zero-knowledge design notes on why this is
 * a rewrap, not a re-encrypt.
 *
 * Not whitelisted as public — unlike `salt`/`register`, this requires an
 * existing session (`requireAuth()`), *and* `authProofOld` on top of that:
 * a valid session alone would let a hijacked-but-not-fully-compromised
 * session silently swap credentials, which the current-password check
 * exists to prevent.
 *
 * The two writes below (`.vault.json` then `.auth.json`) are not atomic
 * across files, so failure modes are handled asymmetrically on purpose: a
 * `.vault.json` write that fails leaves the account exactly as it was
 * (nothing rolled back needed). A `.vault.json` success followed by an
 * `.auth.json` failure is the dangerous case — the login credential and the
 * key wrap would disagree — so that path explicitly rolls the vault back to
 * its previous wrap rather than leaving a half-changed account.
 *
 * @param request - `{ authProofOld, authProofNew, kdf, passwordWrap,
 *   expectedRev }` — see {@link AuthChangePasswordRequest}.
 * @returns `{ ok: true, rev }`. `401` if the session or `authProofOld` is
 *   invalid, `409` on a vault compare-and-swap conflict.
 */
export async function PUT(
  request: NextRequest,
): Promise<NextResponse<{ ok: true; rev: number } | VaultConflictResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const body = (await request.json()) as Partial<AuthChangePasswordRequest>
    const { authProofOld, authProofNew, kdf, passwordWrap, expectedRev } = body

    if (
      typeof authProofOld !== 'string' ||
      typeof authProofNew !== 'string' ||
      !authProofOld ||
      !authProofNew ||
      typeof expectedRev !== 'number' ||
      !kdf ||
      kdf.alg !== 'argon2id' ||
      typeof kdf.salt !== 'string' ||
      !passwordWrap ||
      passwordWrap.alg !== 'AES-KW' ||
      typeof passwordWrap.ct !== 'string'
    ) {
      return NextResponse.json({ error: 'Malformed request' }, { status: 400 })
    }

    logApi('PUT', '/api/auth/password', userEmail)

    const verify = await verifyAndTrack(userEmail, authProofOld)
    if (!verify.ok) {
      return NextResponse.json({ error: 'Incorrect current password' }, { status: 401 })
    }

    const currentVault = await readVault(userBaseDir)
    if (!currentVault) {
      return NextResponse.json({ error: 'No vault to update' }, { status: 404 })
    }
    const previousWraps = currentVault.wraps

    let updated
    try {
      updated = await updateVault(
        userBaseDir,
        { ...currentVault, kdf, wraps: { ...currentVault.wraps, password: passwordWrap } },
        expectedRev,
      )
    } catch (err) {
      if (err instanceof VaultConflictError) {
        return NextResponse.json({ error: 'vault-conflict', current: err.current }, { status: 409 })
      }
      throw err
    }

    try {
      await replaceAuthProof(userEmail, authProofNew)
    } catch (err) {
      // Roll back the vault to its previous wrap rather than leave the
      // account with a new key wrap but the old login credential (or vice
      // versa) — see the module doc's note on why this asymmetric failure
      // mode is the dangerous one.
      logError('PUT', '/api/auth/password', userEmail, err)
      try {
        await updateVault(userBaseDir, { ...currentVault, wraps: previousWraps }, updated.rev)
      } catch (rollbackErr) {
        logError('PUT', '/api/auth/password (rollback)', userEmail, rollbackErr)
      }
      return NextResponse.json({ error: 'Password change failed' }, { status: 500 })
    }

    return NextResponse.json({ ok: true, rev: updated.rev })
  } catch (err) {
    logError('PUT', '/api/auth/password', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
