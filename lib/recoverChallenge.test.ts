import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import * as keyring from '@/lib/crypto/keyring'
import { _resetForTests as resetRecordIds } from '@/lib/crypto/recordIds'
import { fromBase64Url, toBase64Url, x25519PublicKeyFrom } from '@/lib/crypto/primitives'
import { computeRecoverProof, recoverMessage, type RecoverProofInput } from '@/lib/crypto/recoverProof'
import {
  deriveEphemeralPriv,
  issueChallenge,
  issueDecoyChallenge,
  verifyRecoverProof,
} from '@/lib/recoverChallenge'
import type { AuthRecoverChallengeResponse, AuthRecoverRequest, VaultFile } from '@/types/api'

const EMAIL = 'user@example.com'

beforeAll(() => {
  process.env.NEXTAUTH_SECRET = 'test-secret-for-recover-challenge'
})
beforeEach(() => {
  keyring.lock()
  resetRecordIds()
})
afterEach(() => {
  keyring.lock()
  resetRecordIds()
})

/** A real login-password vault, locked again, plus the recovery key that opens it. */
async function makeVault(): Promise<{ vault: VaultFile; recoveryKey: string }> {
  const created = await keyring.createVault('old password for the vault', 'login-password')
  keyring.lock()
  return { vault: { ...created.vault, rev: 1 }, recoveryKey: created.recoveryKey }
}

function toRequest(
  payload: keyring.LoginRecoveryPayload,
  challenge: AuthRecoverChallengeResponse,
  email = EMAIL,
): AuthRecoverRequest {
  return {
    email,
    challengeId: challenge.challengeId,
    expiresAt: challenge.expiresAt,
    proof: payload.proof,
    authProofNew: payload.authProofNew,
    kdf: payload.kdf,
    passwordWrap: payload.passwordWrap,
    expectedRev: payload.expectedRev,
  }
}

describe('computeRecoverProof', () => {
  const base: RecoverProofInput = {
    email: EMAIL,
    challengeId: 'cid',
    expiresAt: 1_700_000_000_000,
    authProofNew: 'ap',
    kdfSalt: 'salt',
    passwordWrapCt: 'ct',
    expectedRev: 3,
  }
  const shared = new Uint8Array(32).fill(7)

  test('is deterministic for identical inputs', async () => {
    expect(await computeRecoverProof(shared, base)).toBe(await computeRecoverProof(shared, base))
  })

  test('changing any single field changes the proof', async () => {
    const original = await computeRecoverProof(shared, base)
    const variants: Partial<RecoverProofInput>[] = [
      { email: 'other@example.com' },
      { challengeId: 'cid2' },
      { expiresAt: base.expiresAt + 1 },
      { authProofNew: 'ap2' },
      { kdfSalt: 'salt2' },
      { passwordWrapCt: 'ct2' },
      { expectedRev: 4 },
    ]
    for (const v of variants) {
      expect(await computeRecoverProof(shared, { ...base, ...v })).not.toBe(original)
    }
  })

  test('the message lists fields in the documented order', () => {
    expect(new TextDecoder().decode(recoverMessage(base))).toBe(
      ['tnk.v1.recover', EMAIL, 'cid', '1700000000000', 'ap', 'salt', 'ct', '3'].join('\n'),
    )
  })
})

describe('recovery-key login reset', () => {
  test('a legitimate recovery produces a proof the server accepts, and leaves the session unlocked', async () => {
    const { vault, recoveryKey } = await makeVault()
    const challenge = issueChallenge(EMAIL, vault)
    const payload = await keyring.recoverLoginPassword(EMAIL, recoveryKey, challenge, 'a brand new password')

    expect(keyring.isUnlocked()).toBe(true)
    expect(await verifyRecoverProof(toRequest(payload, challenge), vault.identity.x25519Pub)).toBe(true)
  })

  test('the new password unlocks the rewrapped vault; the old one no longer does', async () => {
    const { vault, recoveryKey } = await makeVault()
    const challenge = issueChallenge(EMAIL, vault)
    const payload = await keyring.recoverLoginPassword(EMAIL, recoveryKey, challenge, 'a brand new password')
    keyring.lock()

    const updated: VaultFile = { ...vault, kdf: payload.kdf, wraps: { ...vault.wraps, password: payload.passwordWrap } }
    await keyring.unlockWithPassword('a brand new password', updated)
    expect(keyring.isUnlocked()).toBe(true)

    keyring.lock()
    await expect(keyring.unlockWithPassword('old password for the vault', updated)).rejects.toBeInstanceOf(
      keyring.WrongPasswordError,
    )
  })

  test('a wrong recovery key throws and leaves the session locked', async () => {
    const { vault } = await makeVault()
    const other = await keyring.createVault('someone else', 'login-password')
    keyring.lock()
    const challenge = issueChallenge(EMAIL, vault)

    await expect(
      keyring.recoverLoginPassword(EMAIL, other.recoveryKey, challenge, 'a brand new password'),
    ).rejects.toBeInstanceOf(keyring.WrongRecoveryKeyError)
    expect(keyring.isUnlocked()).toBe(false)
    expect(keyring.getLockState()).toBe('locked')
  })

  test('a payload changed after the proof was computed is rejected', async () => {
    const { vault, recoveryKey } = await makeVault()
    const challenge = issueChallenge(EMAIL, vault)
    const payload = await keyring.recoverLoginPassword(EMAIL, recoveryKey, challenge, 'a brand new password')
    const req = toRequest(payload, challenge)

    expect(await verifyRecoverProof({ ...req, authProofNew: 'attacker-chosen' }, vault.identity.x25519Pub)).toBe(false)
    expect(
      await verifyRecoverProof({ ...req, passwordWrap: { ...req.passwordWrap, ct: 'AAAA' } }, vault.identity.x25519Pub),
    ).toBe(false)
    expect(await verifyRecoverProof({ ...req, expectedRev: 99 }, vault.identity.x25519Pub)).toBe(false)
  })

  test('a proof for one email does not verify for another', async () => {
    const { vault, recoveryKey } = await makeVault()
    const challenge = issueChallenge(EMAIL, vault)
    const payload = await keyring.recoverLoginPassword(EMAIL, recoveryKey, challenge, 'a brand new password')

    expect(
      await verifyRecoverProof(toRequest(payload, challenge, 'other@example.com'), vault.identity.x25519Pub),
    ).toBe(false)
  })

  test('a garbage proof is rejected', async () => {
    const { vault, recoveryKey } = await makeVault()
    const challenge = issueChallenge(EMAIL, vault)
    const payload = await keyring.recoverLoginPassword(EMAIL, recoveryKey, challenge, 'a brand new password')
    const req = toRequest(payload, challenge)

    expect(await verifyRecoverProof({ ...req, proof: 'not base64url!!' }, vault.identity.x25519Pub)).toBe(false)
    expect(await verifyRecoverProof({ ...req, proof: toBase64Url(new Uint8Array(32)) }, vault.identity.x25519Pub)).toBe(
      false,
    )
  })

  /** A challenge the server "issued" with an arbitrary `expiresAt`, so the time window is what's under test. */
  function challengeExpiring(vault: VaultFile, expiresAt: number): AuthRecoverChallengeResponse {
    const challengeId = 'fixed-challenge-id'
    const ephPub = toBase64Url(x25519PublicKeyFrom(deriveEphemeralPriv(EMAIL, challengeId, expiresAt)))
    return {
      challengeId,
      expiresAt,
      ephPub,
      vault: { rev: vault.rev, gen: vault.gen, recoveryCt: vault.wraps.recovery!.ct, identity: vault.identity },
    }
  }

  test('an expired challenge is rejected even with an otherwise valid proof', async () => {
    const { vault, recoveryKey } = await makeVault()
    const challenge = challengeExpiring(vault, Date.now() - 1_000)
    const payload = await keyring.recoverLoginPassword(EMAIL, recoveryKey, challenge, 'a brand new password')
    expect(await verifyRecoverProof(toRequest(payload, challenge), vault.identity.x25519Pub)).toBe(false)
  })

  test('a challenge claiming a far-future expiry is rejected', async () => {
    const { vault, recoveryKey } = await makeVault()
    const challenge = challengeExpiring(vault, Date.now() + 60 * 60_000)
    const payload = await keyring.recoverLoginPassword(EMAIL, recoveryKey, challenge, 'a brand new password')
    expect(await verifyRecoverProof(toRequest(payload, challenge), vault.identity.x25519Pub)).toBe(false)
  })

  test('a challenge within its window is accepted', async () => {
    const { vault, recoveryKey } = await makeVault()
    const challenge = challengeExpiring(vault, Date.now() + 60_000)
    const payload = await keyring.recoverLoginPassword(EMAIL, recoveryKey, challenge, 'a brand new password')
    expect(await verifyRecoverProof(toRequest(payload, challenge), vault.identity.x25519Pub)).toBe(true)
  })
})

describe('issueDecoyChallenge', () => {
  test('has the same shape and byte lengths as a real challenge', async () => {
    const { vault } = await makeVault()
    const real = issueChallenge(EMAIL, vault)
    const decoy = issueDecoyChallenge('nobody@example.com')

    expect(Object.keys(decoy).sort()).toEqual(Object.keys(real).sort())
    expect(Object.keys(decoy.vault).sort()).toEqual(Object.keys(real.vault).sort())
    expect(fromBase64Url(decoy.ephPub).length).toBe(fromBase64Url(real.ephPub).length)
    expect(fromBase64Url(decoy.vault.recoveryCt).length).toBe(fromBase64Url(real.vault.recoveryCt).length)
    expect(fromBase64Url(decoy.vault.identity.x25519Pub).length).toBe(
      fromBase64Url(real.vault.identity.x25519Pub).length,
    )
    expect(fromBase64Url(decoy.vault.identity.wrappedPriv.iv).length).toBe(
      fromBase64Url(real.vault.identity.wrappedPriv.iv).length,
    )
    expect(fromBase64Url(decoy.vault.identity.wrappedPriv.ct).length).toBe(
      fromBase64Url(real.vault.identity.wrappedPriv.ct).length,
    )
  })

  test('is deterministic per email in its vault material, and differs between emails', () => {
    const a1 = issueDecoyChallenge('a@example.com')
    const a2 = issueDecoyChallenge('a@example.com')
    const b = issueDecoyChallenge('b@example.com')
    expect(a1.vault).toEqual(a2.vault)
    expect(a1.vault.recoveryCt).not.toBe(b.vault.recoveryCt)
  })

  test('answering a decoy fails as an ordinary wrong recovery key', async () => {
    const { recoveryKey } = await makeVault()
    const decoy = issueDecoyChallenge('nobody@example.com')
    await expect(
      keyring.recoverLoginPassword('nobody@example.com', recoveryKey, decoy, 'a brand new password'),
    ).rejects.toBeInstanceOf(keyring.WrongRecoveryKeyError)
    expect(keyring.isUnlocked()).toBe(false)
  })
})
