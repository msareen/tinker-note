import { NextRequest, NextResponse } from 'next/server'
import { sanitizeErrorMessage } from '@/lib/fileSystem'
import { checkRateLimit, getClientIp } from '@/lib/rateLimit'
import { loadEligibleAccount, verifyRecoverProof } from '@/lib/recoverChallenge'
import { applyLoginPasswordChange } from '@/lib/passwordReset'
import { logApi, logError } from '@/lib/logger'
import type { AuthRecoverRequest, ErrorResponse, VaultConflictResponse } from '@/types/api'

const FAILED: ErrorResponse = { error: 'Recovery failed' }

/**
 * Resets a login-password account's login credential and password wrap,
 * authorized by proof that the caller holds the Vault Key (obtained from the
 * recovery key) — **not** by a session or the old password, since the caller
 * forgot it. See `lib/crypto/recoverProof.ts` for the proof and
 * `feature/e2ee-vault/phase-3.5-login-password-recovery.md` for the design.
 *
 * Unauthenticated, so every failure before the proof check (unknown email,
 * ineligible account, bad proof) returns the identical `401`. A failed proof
 * deliberately does **not** touch the account's login lockout counter: the
 * proof is a 256-bit MAC and cannot be guessed, so counting failures would
 * only let an attacker who knows the email lock the real owner out.
 *
 * @param request - see {@link AuthRecoverRequest}.
 * @returns `{ ok: true, rev }`; `401` on any authorization failure; `409` on a
 *   vault compare-and-swap conflict; `429` when rate limited.
 */
export async function POST(
  request: NextRequest,
): Promise<NextResponse<{ ok: true; rev: number } | VaultConflictResponse | ErrorResponse>> {
  const ip = getClientIp(request)
  if (!checkRateLimit(`recover:ip:${ip}`, { maxAttempts: 10, windowMs: 60_000 })) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }

  const body = (await request.json().catch(() => null)) as Partial<AuthRecoverRequest> | null
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!body || !email) return NextResponse.json({ error: 'Malformed request' }, { status: 400 })

  if (!checkRateLimit(`recover:email:${email}`, { maxAttempts: 10, windowMs: 15 * 60_000 })) {
    return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  }

  const { challengeId, expiresAt, proof, authProofNew, kdf, passwordWrap, expectedRev } = body
  if (
    typeof challengeId !== 'string' ||
    !challengeId ||
    typeof expiresAt !== 'number' ||
    typeof proof !== 'string' ||
    !proof ||
    typeof authProofNew !== 'string' ||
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

  logApi('POST', '/api/auth/recover', email)

  try {
    const account = await loadEligibleAccount(email)
    if (!account) return NextResponse.json(FAILED, { status: 401 })

    const valid = await verifyRecoverProof(
      { email, challengeId, expiresAt, proof, authProofNew, kdf, passwordWrap, expectedRev },
      account.vault.identity.x25519Pub,
    )
    if (!valid) return NextResponse.json(FAILED, { status: 401 })

    const result = await applyLoginPasswordChange(
      email,
      account.baseDir,
      { authProofNew, kdf, passwordWrap, expectedRev },
      '/api/auth/recover',
    )
    if (!result.ok) {
      if (result.status === 409) {
        return NextResponse.json(
          { error: 'vault-conflict', current: result.current as VaultConflictResponse['current'] },
          { status: 409 },
        )
      }
      return NextResponse.json({ error: result.error }, { status: result.status })
    }
    return NextResponse.json({ ok: true, rev: result.rev })
  } catch (err) {
    logError('POST', '/api/auth/recover', email, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, undefined) }, { status: 500 })
  }
}
