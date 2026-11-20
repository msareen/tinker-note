/**
 * The proof a client sends to reset a `login-password` account's login
 * credential using its recovery key (Phase 3.5).
 *
 * Shared by the client (`keyring.ts#recoverLoginPassword`) and the server
 * (`lib/recoverChallenge.ts`) on purpose, so the exact byte string being
 * MAC'd can never drift between the two. Pure functions only — no keys held,
 * no I/O.
 *
 * The idea: whoever holds the Vault Key can decrypt the vault's identity
 * private key, so they can compute an ECDH shared secret with a server-chosen
 * ephemeral key; the server computes the same secret from the identity
 * *public* key. The MAC binds that secret to the exact change being asked
 * for, so a captured proof can't be lifted onto a different payload.
 */

import { constantTimeEqual, fromBase64Url, hkdfSha256, hmacSha256, toBase64Url, utf8ToBytes, zeroize, type Bytes } from './primitives'

export const INFO_RECOVER = 'tnk.v1.recover'

/** How long a challenge stays valid after it is issued. */
export const RECOVER_CHALLENGE_TTL_MS = 120_000

export interface RecoverProofInput {
  /** Lowercased and trimmed by the caller. */
  email: string
  challengeId: string
  expiresAt: number
  authProofNew: string
  kdfSalt: string
  passwordWrapCt: string
  expectedRev: number
}

/** The exact byte string that gets MAC'd — field order is part of the protocol. */
export function recoverMessage(input: RecoverProofInput): Bytes {
  return utf8ToBytes(
    [
      INFO_RECOVER,
      input.email,
      input.challengeId,
      String(input.expiresAt),
      input.authProofNew,
      input.kdfSalt,
      input.passwordWrapCt,
      String(input.expectedRev),
    ].join('\n'),
  )
}

/** `base64url(HMAC(HKDF(shared, INFO_RECOVER), recoverMessage(input)))`. */
export async function computeRecoverProof(sharedSecret: Bytes, input: RecoverProofInput): Promise<string> {
  const macKey = await hkdfSha256(sharedSecret, INFO_RECOVER)
  try {
    return toBase64Url(await hmacSha256(macKey, recoverMessage(input)))
  } finally {
    zeroize(macKey)
  }
}

/** Constant-time comparison of two base64url proofs. Malformed input compares unequal rather than throwing. */
export function recoverProofsEqual(a: string, b: string): boolean {
  try {
    return constantTimeEqual(fromBase64Url(a), fromBase64Url(b))
  } catch {
    return false
  }
}
