import { createHmac } from 'crypto'
import { getUserDataDir } from '@/lib/fileSystem'
import { readVault } from '@/lib/vaultStore'
import { getAuthRecord } from '@/lib/authStore'
import {
  fromBase64Url,
  randomBytes,
  toBase64Url,
  x25519PublicKeyFrom,
  x25519SharedSecret,
  zeroize,
  type Bytes,
} from '@/lib/crypto/primitives'
import { computeRecoverProof, recoverProofsEqual, RECOVER_CHALLENGE_TTL_MS } from '@/lib/crypto/recoverProof'
import type { AuthRecoverChallengeResponse, AuthRecoverRequest, VaultFile } from '@/types/api'

/**
 * Server side of the recovery-key login reset (Phase 3.5). See
 * `lib/crypto/recoverProof.ts` for what the proof is and why it is safe, and
 * `feature/e2ee-vault/phase-3.5-login-password-recovery.md` for the full design.
 *
 * **Stateless challenges.** Nothing is stored per challenge. The server's
 * ephemeral private key is `HMAC(NEXTAUTH_SECRET, email, challengeId,
 * expiresAt)`, recomputed when the proof arrives. Replays are harmless: the
 * proof is bound to one exact payload, and `updateVault`'s compare-and-swap on
 * `expectedRev` rejects a second application.
 */

function serverSecret(): string {
  // Same secret `server/api/auth/salt/route.ts` uses for its decoys — already
  // required for session cookies, so this adds no new configuration. No fallback: an
  // unset secret must fail loudly.
  const secret = process.env.NEXTAUTH_SECRET
  if (!secret) throw new Error('NEXTAUTH_SECRET environment variable is not set')
  return secret
}

function hmac(label: string): Bytes {
  return new Uint8Array(createHmac('sha256', serverSecret()).update(label).digest())
}

/** The server's ephemeral X25519 private key for one challenge — 32 bytes. */
export function deriveEphemeralPriv(email: string, challengeId: string, expiresAt: number): Bytes {
  return hmac(`tnk.v1.recover.eph\n${email}\n${challengeId}\n${expiresAt}`)
}

function newChallengeEnvelope(email: string): { challengeId: string; expiresAt: number; ephPub: string } {
  const challengeId = toBase64Url(randomBytes(16))
  const expiresAt = Date.now() + RECOVER_CHALLENGE_TTL_MS
  const ephPriv = deriveEphemeralPriv(email, challengeId, expiresAt)
  try {
    return { challengeId, expiresAt, ephPub: toBase64Url(x25519PublicKeyFrom(ephPriv)) }
  } finally {
    zeroize(ephPriv)
  }
}

/** The full response for a real, eligible account. */
export function issueChallenge(email: string, vault: VaultFile): AuthRecoverChallengeResponse {
  return {
    ...newChallengeEnvelope(email),
    vault: {
      rev: vault.rev,
      gen: vault.gen,
      recoveryCt: vault.wraps.recovery!.ct,
      identity: vault.identity,
    },
  }
}

/**
 * Same shape and byte lengths as a real challenge, with deterministic fake
 * vault material — so an unknown email is indistinguishable from a real one,
 * the same reason `POST /api/auth/salt` returns a decoy salt. The client's own
 * recovery-key unwrap fails against the fake `recoveryCt`, surfacing as an
 * ordinary "incorrect recovery key".
 */
export function issueDecoyChallenge(email: string): AuthRecoverChallengeResponse {
  const field = (name: string, length: number): string =>
    toBase64Url(hmac(`tnk.v1.recover.decoy\n${email}\n${name}`).slice(0, length) as Bytes)
  // HMAC-SHA256 yields 32 bytes; longer fields are built from two blocks.
  const long = (name: string, length: number): string => {
    const bytes = new Uint8Array(length)
    bytes.set(hmac(`tnk.v1.recover.decoy\n${email}\n${name}\n0`), 0)
    if (length > 32) bytes.set(hmac(`tnk.v1.recover.decoy\n${email}\n${name}\n1`).slice(0, length - 32), 32)
    return toBase64Url(bytes)
  }
  // A real vault's counters grow with use (each trusted device, password
  // change or rotation), so a constant `rev: 1, gen: 1` would mark every decoy.
  // Draw stable, plausible values from the same HMAC instead.
  const counters = hmac(`tnk.v1.recover.decoy
${email}
counters`)
  const rev = 1 + (counters[0] % 12)
  const gen = counters[1] < 40 ? 2 : 1
  return {
    ...newChallengeEnvelope(email),
    vault: {
      rev,
      gen,
      recoveryCt: long('recoveryCt', 40),
      identity: {
        x25519Pub: field('x25519Pub', 32),
        wrappedPriv: { iv: field('iv', 12), ct: long('wrappedPriv', 48) },
      },
    },
  }
}

/**
 * Loads the account only if it can actually be recovered this way: has a
 * login credential, a vault, `kekSource: 'login-password'`, a recovery wrap and
 * an identity. Any failure collapses to `null` so callers can't distinguish
 * "no such account" from "ineligible account" (mirrors `salt/route.ts`).
 */
export async function loadEligibleAccount(email: string): Promise<{ baseDir: string; vault: VaultFile } | null> {
  try {
    if (!(await getAuthRecord(email))) return null
    const baseDir = await getUserDataDir(email)
    const vault = await readVault(baseDir)
    if (!vault) return null
    if (vault.kekSource !== 'login-password') return null
    if (!vault.wraps.recovery || !vault.identity?.x25519Pub) return null
    return { baseDir, vault }
  } catch {
    return null
  }
}

/**
 * True only when the challenge is still within its window and `body.proof` is
 * the MAC the real Vault Key holder would have produced for exactly this
 * payload. `identityPubB64` must come from the vault on disk, never the request.
 */
export async function verifyRecoverProof(body: AuthRecoverRequest, identityPubB64: string): Promise<boolean> {
  const now = Date.now()
  if (!Number.isFinite(body.expiresAt)) return false
  if (body.expiresAt <= now) return false
  if (body.expiresAt > now + RECOVER_CHALLENGE_TTL_MS + 5_000) return false

  let ephPriv: Bytes | null = null
  let shared: Bytes | null = null
  try {
    ephPriv = deriveEphemeralPriv(body.email, body.challengeId, body.expiresAt)
    shared = x25519SharedSecret(ephPriv, fromBase64Url(identityPubB64))
    const expected = await computeRecoverProof(shared, {
      email: body.email,
      challengeId: body.challengeId,
      expiresAt: body.expiresAt,
      authProofNew: body.authProofNew,
      kdfSalt: body.kdf.salt,
      passwordWrapCt: body.passwordWrap.ct,
      expectedRev: body.expectedRev,
    })
    return recoverProofsEqual(expected, body.proof)
  } catch {
    return false
  } finally {
    if (ephPriv) zeroize(ephPriv)
    if (shared) zeroize(shared)
  }
}
