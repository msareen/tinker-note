import * as keyring from './keyring'
import type { AuthRecoverChallengeResponse } from '@/types/api'

/**
 * The client-side request sequence for resetting a login-password account
 * with its recovery key (Phase 3.5): fetch a challenge, answer it in the
 * keyring, post the result. Shared by the login page's "Forgot password?" form
 * and `store/vaultStore.ts#recoverAndSetPassword` so the two can't drift.
 */

export type LoginRecoveryFailure = 'bad-credentials' | 'rate-limited' | 'conflict' | 'network' | 'unknown'

export class LoginRecoveryError extends Error {
  constructor(public readonly kind: LoginRecoveryFailure) {
    super(`login recovery failed: ${kind}`)
    this.name = 'LoginRecoveryError'
  }
}

/** One user-facing sentence per failure kind. Deliberately generic for `bad-credentials`. */
export function loginRecoveryMessage(kind: LoginRecoveryFailure): string {
  switch (kind) {
    case 'bad-credentials':
      return 'Email or recovery key is incorrect.'
    case 'rate-limited':
      return 'Too many attempts — wait a few minutes and try again.'
    case 'conflict':
      return 'Your vault changed during recovery — please try again.'
    case 'network':
      return 'Failed to reach the server.'
    default:
      return 'Recovery failed. Please try again.'
  }
}

/**
 * Runs the whole recovery. On success the keyring is **unlocked** and the
 * returned `authProofNew` is what the caller signs in with (when signed out).
 * On any failure the keyring is left locked and a {@link LoginRecoveryError}
 * is thrown.
 */
export async function runLoginRecovery(
  emailInput: string,
  recoveryKey: string,
  newPassword: string,
): Promise<{ authProofNew: string }> {
  const email = emailInput.trim().toLowerCase()

  let challenge: AuthRecoverChallengeResponse
  try {
    const res = await fetch('/api/auth/recover/challenge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
      cache: 'no-store',
    })
    if (res.status === 429) throw new LoginRecoveryError('rate-limited')
    if (!res.ok) throw new LoginRecoveryError('unknown')
    challenge = (await res.json()) as AuthRecoverChallengeResponse
  } catch (err) {
    if (err instanceof LoginRecoveryError) throw err
    throw new LoginRecoveryError('network')
  }

  let payload: keyring.LoginRecoveryPayload
  try {
    payload = await keyring.recoverLoginPassword(email, recoveryKey, challenge, newPassword)
  } catch (err) {
    if (err instanceof keyring.WrongRecoveryKeyError) throw new LoginRecoveryError('bad-credentials')
    throw new LoginRecoveryError('unknown')
  }

  try {
    const res = await fetch('/api/auth/recover', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email,
        challengeId: challenge.challengeId,
        expiresAt: challenge.expiresAt,
        proof: payload.proof,
        authProofNew: payload.authProofNew,
        kdf: payload.kdf,
        passwordWrap: payload.passwordWrap,
        expectedRev: payload.expectedRev,
      }),
      cache: 'no-store',
    })
    if (!res.ok) {
      keyring.lock()
      if (res.status === 401) throw new LoginRecoveryError('bad-credentials')
      if (res.status === 409) throw new LoginRecoveryError('conflict')
      if (res.status === 429) throw new LoginRecoveryError('rate-limited')
      throw new LoginRecoveryError('unknown')
    }
  } catch (err) {
    keyring.lock()
    if (err instanceof LoginRecoveryError) throw err
    throw new LoginRecoveryError('network')
  }

  return { authProofNew: payload.authProofNew }
}
