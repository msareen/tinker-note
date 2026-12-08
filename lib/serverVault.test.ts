import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as keyring from '@/lib/crypto/keyring'
import { _resetForTests as resetRecordIds } from '@/lib/crypto/recordIds'
import { fromBase64Url } from '@/lib/crypto/primitives'
import {
  ServerVaultError,
  decryptNoteForUser,
  forgetServerUnlock,
  generateServerSeed,
  openServerCopy,
  rewrapIfOutdated,
  serverPublicKeyFor,
  unlockForUser,
  verifyServerCopy,
} from '@/lib/serverVault'
import type { VaultDeviceWrap, VaultFile } from '@/types/api'

/**
 * Cross-implementation: the browser keyring (WebCrypto + @noble) wraps the
 * Vault Key to the server public key; the server (node:crypto, via
 * connected-lib) must open it — and only for the right user.
 */

const ALICE = 'alice@example.com'
const BOB = 'bob@example.com'
const SEED_A = generateServerSeed()
const SEED_B = generateServerSeed()
const saved = { ...process.env }

function setServerKey(seed: string | undefined, kid = 'sk1', previous?: string) {
  if (seed) process.env.SERVER_VAULT_KEY = seed
  else delete process.env.SERVER_VAULT_KEY
  process.env.SERVER_VAULT_KEY_ID = kid
  if (previous) process.env.SERVER_VAULT_KEY_PREVIOUS = previous
  else delete process.env.SERVER_VAULT_KEY_PREVIOUS
}

beforeEach(() => {
  keyring.lock()
  resetRecordIds()
  setServerKey(SEED_A)
  forgetServerUnlock(ALICE)
  forgetServerUnlock(BOB)
})
afterEach(() => {
  keyring.lock()
  resetRecordIds()
  process.env = { ...saved }
})

/** A server-managed vault for `email`, made the way registration makes it, plus a note encrypted in the browser. */
async function serverManagedVault(email: string, note = 'hello from the browser') {
  const { vault } = await keyring.createVault('correct horse battery staple', 'login-password', {
    serverKey: serverPublicKeyFor(email),
  })
  const envelope = await keyring.encryptNote(note, 'n.md')
  return { vault: { ...vault, rev: 1 } as VaultFile, envelope }
}

describe('server public keys', () => {
  test('differ per user and per seed, and are stable', () => {
    const a1 = serverPublicKeyFor(ALICE)
    expect(serverPublicKeyFor(ALICE)).toEqual(a1)
    expect(serverPublicKeyFor(BOB).pub).not.toBe(a1.pub)
    expect(serverPublicKeyFor('ALICE@example.com').pub).toBe(a1.pub) // email is case-folded
    setServerKey(SEED_B)
    expect(serverPublicKeyFor(ALICE).pub).not.toBe(a1.pub)
  })

  test('throws when no server key is configured', () => {
    setServerKey(undefined)
    expect(() => serverPublicKeyFor(ALICE)).toThrow(ServerVaultError)
  })
})

describe('browser wrap ↔ server unwrap', () => {
  test('registration-style vault is server-managed and the server copy opens for its user', async () => {
    const { vault, envelope } = await serverManagedVault(ALICE)
    expect(vault.access).toBe('server-managed')
    expect(vault.wraps.server?.kind).toBe('server')
    expect(vault.wraps.server?.keyId).toBe('sk1')
    expect(() => verifyServerCopy(ALICE, vault)).not.toThrow()
    expect(decryptNoteForUser(ALICE, vault, envelope)).toBe('hello from the browser')
  })

  test('the key the server returns unlocks a fresh browser session', async () => {
    const { vault, envelope } = await serverManagedVault(ALICE, 'round trip')
    keyring.lock()
    const { vk, gen } = unlockForUser(ALICE, vault)
    await keyring.unlockWithServerKey(new Uint8Array(vk), gen)
    expect(keyring.isUnlocked()).toBe(true)
    expect(await keyring.decryptNote(envelope, 'n.md')).toBe('round trip')
  })

  test("user A's server copy is refused for user B, before any decryption", async () => {
    const { vault } = await serverManagedVault(ALICE)
    expect(() => openServerCopy(BOB, vault.wraps.server!)).toThrow(
      expect.objectContaining({ code: 'server-copy-wrong-user' }),
    )
    // Even pasted wholesale into Bob's vault file:
    expect(() => unlockForUser(BOB, vault)).toThrow(expect.objectContaining({ code: 'server-copy-wrong-user' }))
    expect(() => verifyServerCopy(BOB, vault)).toThrow(ServerVaultError)
  })

  test('a server copy holding some other vault’s key is rejected', async () => {
    const a = await serverManagedVault(ALICE)
    keyring.lock()
    const b = await serverManagedVault(ALICE) // a second, unrelated vault for the same user
    const mixed = { ...a.vault, wraps: { ...a.vault.wraps, server: b.vault.wraps.server } }
    expect(() => verifyServerCopy(ALICE, mixed)).toThrow(expect.objectContaining({ code: 'server-copy-invalid' }))
  })

  test('a zero-knowledge vault cannot be unlocked by the server', async () => {
    const { vault } = await keyring.createVault('pw pw pw pw pw pw', 'login-password')
    expect(() => unlockForUser(ALICE, { ...vault, rev: 1 })).toThrow(
      expect.objectContaining({ code: 'not-server-managed' }),
    )
  })

  test('without the server key, the copy is useless', async () => {
    const { vault } = await serverManagedVault(ALICE)
    setServerKey(undefined)
    expect(() => unlockForUser(ALICE, vault)).toThrow(ServerVaultError)
    setServerKey(SEED_B) // a different seed under the same kid
    expect(() => unlockForUser(ALICE, vault)).toThrow(expect.objectContaining({ code: 'server-copy-wrong-user' }))
  })
})

describe('enable on an existing vault (trustThisDeviceWithPassword to the server key)', () => {
  test('the wrap the Settings toggle builds verifies and opens', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple', 'separate-password')
    const { kid, pub } = serverPublicKeyFor(ALICE)
    const r = await keyring.trustThisDeviceWithPassword('correct horse battery staple', { ...vault, rev: 1 }, fromBase64Url(pub))
    const server: VaultDeviceWrap = { alg: 'X25519-HKDF-A256GCM', pub, epk: r.epk, iv: r.iv, ct: r.ct, label: 'Server', kind: 'server', keyId: kid, createdAt: new Date().toISOString() }
    const managed = { ...vault, rev: 2, access: 'server-managed' as const, wraps: { ...vault.wraps, server } }
    expect(() => verifyServerCopy(ALICE, managed)).not.toThrow()
  })
})

describe('server key rotation', () => {
  test('a copy under the previous key still opens and is re-made under the current one', async () => {
    const { vault, envelope } = await serverManagedVault(ALICE, 'survives rotation')
    setServerKey(SEED_B, 'sk2', `sk1:${SEED_A}`)
    const { vk } = unlockForUser(ALICE, vault)
    const fresh = rewrapIfOutdated(ALICE, vault, vk)
    expect(fresh?.keyId).toBe('sk2')
    const rotated = { ...vault, rev: 2, wraps: { ...vault.wraps, server: fresh! } }
    // Once the previous key is gone, only the re-made copy opens.
    setServerKey(SEED_B, 'sk2')
    forgetServerUnlock(ALICE)
    expect(() => unlockForUser(ALICE, vault)).toThrow(expect.objectContaining({ code: 'server-copy-unknown-key' }))
    expect(decryptNoteForUser(ALICE, rotated, envelope)).toBe('survives rotation')
  })

  test('nothing to re-make when the copy is already current', async () => {
    const { vault } = await serverManagedVault(ALICE)
    const { vk } = unlockForUser(ALICE, vault)
    expect(rewrapIfOutdated(ALICE, vault, vk)).toBeNull()
  })
})

describe('unlock cache', () => {
  test('is per user and dropped on a new rev', async () => {
    const { vault } = await serverManagedVault(ALICE)
    const first = unlockForUser(ALICE, vault).vk
    // A changed vault (new rev) is never answered from the cache.
    const tampered = { ...vault, rev: 2, wraps: { ...vault.wraps, server: { ...vault.wraps.server!, ct: vault.wraps.server!.epk } } }
    expect(() => unlockForUser(ALICE, tampered)).toThrow(ServerVaultError)
    expect(unlockForUser(ALICE, vault).vk.equals(first)).toBe(true)
    // The returned buffer is a copy: zeroing it doesn't poison the cache.
    first.fill(0)
    expect(unlockForUser(ALICE, vault).vk.equals(first)).toBe(false)
  })
})
