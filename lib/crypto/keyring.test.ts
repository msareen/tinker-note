import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as keyring from './keyring'
import { rotatePluginData } from './rotatePluginData'
import { decodeEnvelope } from './envelope'
import { _resetForTests as resetRecordIds } from './recordIds'
import { exportNativeX25519PublicKey, generateNativeX25519KeyPair, toBase64Url } from './primitives'
import type { VaultDeviceWrap, VaultFile } from '@/types/api'

// keyring.ts (and the recordIds map it uses) are module-level singletons by
// design (see keyring's module doc), so every test resets them to avoid
// state bleeding across cases.
beforeEach(() => {
  keyring.lock()
  resetRecordIds()
})
afterEach(() => {
  keyring.lock()
  resetRecordIds()
})

function toFullVault(vault: Omit<VaultFile, 'rev'>, rev = 1): VaultFile {
  return { ...vault, rev }
}

describe('createVault', () => {
  test('leaves the session unlocked', async () => {
    await keyring.createVault('correct horse battery staple')
    expect(keyring.isUnlocked()).toBe(true)
    expect(keyring.getLockState()).toBe('unlocked')
  })

  test('produces a well-formed vault record', async () => {
    const { vault, recoveryKey } = await keyring.createVault('correct horse battery staple')
    expect(vault.version).toBe(1)
    expect(vault.gen).toBe(1)
    expect(vault.kekSource).toBe('separate-password')
    expect(vault.enrollment.state).toBe('running')
    expect(vault.wraps.password.alg).toBe('AES-KW')
    expect(vault.wraps.recovery?.alg).toBe('AES-KW')
    expect(vault.wraps.devices).toEqual({})
    expect(vault.identity.x25519Pub.length).toBeGreaterThan(0)
    expect(vault.identity.wrappedPriv.iv.length).toBeGreaterThan(0)
    expect(vault.identity.wrappedPriv.ct.length).toBeGreaterThan(0)
    expect(recoveryKey).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4})*$/)
  })

  test('two vaults created with the same password have independent keys and wraps', async () => {
    const a = await keyring.createVault('same password')
    const b = await keyring.createVault('same password')
    expect(a.vault.kdf.salt).not.toBe(b.vault.kdf.salt)
    expect(a.vault.wraps.password.ct).not.toBe(b.vault.wraps.password.ct)
    expect(a.recoveryKey).not.toBe(b.recoveryKey)
  })
})

describe('unlockWithPassword', () => {
  test('unlocks a freshly created vault with the same password', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    keyring.lock()
    expect(keyring.isUnlocked()).toBe(false)
    await keyring.unlockWithPassword('correct horse battery staple', toFullVault(vault))
    expect(keyring.isUnlocked()).toBe(true)
  })

  test('rejects the wrong password and leaves the vault locked', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    keyring.lock()
    await expect(keyring.unlockWithPassword('wrong password', toFullVault(vault))).rejects.toThrow(
      keyring.WrongPasswordError,
    )
    expect(keyring.isUnlocked()).toBe(false)
    expect(keyring.getLockState()).toBe('locked')
  })

  test("does not unlock a different vault's record", async () => {
    const a = await keyring.createVault('password A')
    keyring.lock()
    const b = await keyring.createVault('password B')
    keyring.lock()
    await expect(keyring.unlockWithPassword('password A', toFullVault(b.vault))).rejects.toThrow(
      keyring.WrongPasswordError,
    )
    // Sanity: password A does unlock its own vault.
    await keyring.unlockWithPassword('password A', toFullVault(a.vault))
    expect(keyring.isUnlocked()).toBe(true)
  })
})

describe('unlockWithRecoveryKey', () => {
  test('unlocks with the recovery key shown at creation', async () => {
    const { vault, recoveryKey } = await keyring.createVault('correct horse battery staple')
    keyring.lock()
    await keyring.unlockWithRecoveryKey(recoveryKey, toFullVault(vault))
    expect(keyring.isUnlocked()).toBe(true)
  })

  test('rejects an incorrect recovery key', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    keyring.lock()
    await expect(
      keyring.unlockWithRecoveryKey('AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA', toFullVault(vault)),
    ).rejects.toThrow(keyring.WrongRecoveryKeyError)
    expect(keyring.isUnlocked()).toBe(false)
  })

  test('rejects when the vault has no recovery wrap', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    keyring.lock()
    const noRecovery = { ...vault, wraps: { ...vault.wraps, recovery: undefined } }
    await expect(keyring.unlockWithRecoveryKey('AAAA-AAAA', toFullVault(noRecovery))).rejects.toThrow(
      keyring.WrongRecoveryKeyError,
    )
  })
})

describe('encryptNote / decryptNote via the session', () => {
  test('round-trips content while unlocked', async () => {
    await keyring.createVault('correct horse battery staple')
    const envelope = await keyring.encryptNote('hello vault', 'Notes/a.md')
    expect(await keyring.decryptNote(envelope, 'Notes/a.md')).toBe('hello vault')
  })

  test('embeds the vault generation automatically', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const envelope = await keyring.encryptNote('hello', 'a.md')
    expect(decodeEnvelope(envelope).header.gen).toBe(vault.gen)
  })

  test('throws VaultLockedError when called locked', async () => {
    keyring.lock()
    await expect(keyring.encryptNote('hello', 'a.md')).rejects.toThrow(keyring.VaultLockedError)
    await expect(keyring.decryptNote('---\ntnk: 1\n---\nAAAA', 'a.md')).rejects.toThrow(keyring.VaultLockedError)
  })

  test('a note encrypted before lock cannot be decrypted after lock (without unlocking again)', async () => {
    await keyring.createVault('correct horse battery staple')
    const envelope = await keyring.encryptNote('secret', 'a.md')
    keyring.lock()
    await expect(keyring.decryptNote(envelope, 'a.md')).rejects.toThrow(keyring.VaultLockedError)
  })

  test('decrypting after re-unlocking with the right password works again', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const envelope = await keyring.encryptNote('secret', 'a.md')
    keyring.lock()
    await keyring.unlockWithPassword('correct horse battery staple', toFullVault(vault))
    expect(await keyring.decryptNote(envelope, 'a.md')).toBe('secret')
  })

  test('the same path keeps the same envelope id across saves', async () => {
    await keyring.createVault('correct horse battery staple')
    const first = await keyring.encryptNote('v1', 'a.md')
    const second = await keyring.encryptNote('v2', 'a.md')
    expect(decodeEnvelope(first).header.id).toBe(decodeEnvelope(second).header.id)
  })

  test('different paths get different envelope ids', async () => {
    await keyring.createVault('correct horse battery staple')
    const a = await keyring.encryptNote('hello', 'a.md')
    const b = await keyring.encryptNote('hello', 'b.md')
    expect(decodeEnvelope(a).header.id).not.toBe(decodeEnvelope(b).header.id)
  })

  test('decrypting an existing envelope makes a later save for that path reuse its id', async () => {
    // Simulates: a note already has an envelope on disk; a fresh session (new
    // tab/reload — recordIds starts empty) reads it, then re-saves it. The
    // re-save must carry forward the SAME id, not mint a fresh one, since the
    // id is meant to survive across sessions, not just within one.
    const { vault } = await keyring.createVault('correct horse battery staple')
    const original = await keyring.encryptNote('original content', 'shared/note.md')
    const originalId = decodeEnvelope(original).header.id

    resetRecordIds() // simulate a fresh session that has never seen this path
    await keyring.decryptNote(original, 'shared/note.md')
    const resaved = await keyring.encryptNote('edited content', 'shared/note.md')
    expect(decodeEnvelope(resaved).header.id).toBe(originalId)
  })

  test('an envelope that fails to decrypt never seeds an id for its path', async () => {
    await keyring.createVault('vault A password')
    const fromVaultA = await keyring.encryptNote('secret', 'shared/note.md')
    keyring.lock()

    await keyring.createVault('vault B password')
    resetRecordIds()
    await expect(keyring.decryptNote(fromVaultA, 'shared/note.md')).rejects.toThrow()
    // No id was observed, so this path is untouched — saving it now mints a
    // fresh id rather than silently trusting the envelope that just failed
    // to authenticate.
    const saved = await keyring.encryptNote('vault B content', 'shared/note.md')
    expect(decodeEnvelope(saved).header.id).not.toBe(decodeEnvelope(fromVaultA).header.id)
  })
})

describe('subscribe', () => {
  test('notifies listeners of lock-state transitions in order', async () => {
    const states: keyring.VaultLockState[] = []
    const unsubscribe = keyring.subscribe((s) => states.push(s))
    try {
      await keyring.createVault('correct horse battery staple')
      keyring.lock()
      expect(states).toEqual(['unlocked', 'locked'])
    } finally {
      unsubscribe()
    }
  })

  test('unsubscribe stops further notifications', async () => {
    const states: keyring.VaultLockState[] = []
    const unsubscribe = keyring.subscribe((s) => states.push(s))
    unsubscribe()
    await keyring.createVault('correct horse battery staple')
    expect(states).toEqual([])
  })

  test('a failed unlock still notifies "locked"', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    keyring.lock()
    const states: keyring.VaultLockState[] = []
    const unsubscribe = keyring.subscribe((s) => states.push(s))
    try {
      await expect(keyring.unlockWithPassword('wrong', toFullVault(vault))).rejects.toThrow()
      expect(states).toEqual(['unlocking', 'locked'])
    } finally {
      unsubscribe()
    }
  })
})

describe('auto-lock', () => {
  test('locks after the idle timeout elapses', async () => {
    await keyring.createVault('correct horse battery staple')
    keyring.armAutoLock(20)
    expect(keyring.isUnlocked()).toBe(true)
    await new Promise((r) => setTimeout(r, 60))
    expect(keyring.isUnlocked()).toBe(false)
  })

  test('touchActivity pushes the deadline out', async () => {
    await keyring.createVault('correct horse battery staple')
    keyring.armAutoLock(50)
    // Keep touching activity faster than the timeout for longer than the
    // original deadline would have allowed.
    for (let i = 0; i < 4; i++) {
      await new Promise((r) => setTimeout(r, 25))
      keyring.touchActivity()
    }
    expect(keyring.isUnlocked()).toBe(true)
  })

  test('disarmAutoLock cancels a pending lock', async () => {
    await keyring.createVault('correct horse battery staple')
    keyring.armAutoLock(20)
    keyring.disarmAutoLock()
    await new Promise((r) => setTimeout(r, 60))
    expect(keyring.isUnlocked()).toBe(true)
  })

  test('lock() disarms the timer so it cannot fire again later', async () => {
    await keyring.createVault('correct horse battery staple')
    keyring.armAutoLock(20)
    keyring.lock()
    await keyring.createVault('correct horse battery staple') // re-unlock, no armAutoLock call
    await new Promise((r) => setTimeout(r, 60))
    expect(keyring.isUnlocked()).toBe(true)
  })
})

describe('createVault with kekSource', () => {
  test('defaults to separate-password with no authProof', async () => {
    const { vault, authProof } = await keyring.createVault('correct horse battery staple')
    expect(vault.kekSource).toBe('separate-password')
    expect(authProof).toBeUndefined()
  })

  test('separate-password starts enrollment as running', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple', 'separate-password')
    expect(vault.enrollment.state).toBe('running')
  })

  test('login-password returns a base64url authProof and starts enrollment as done', async () => {
    const { vault, authProof } = await keyring.createVault('correct horse battery staple', 'login-password')
    expect(vault.kekSource).toBe('login-password')
    expect(vault.enrollment.state).toBe('done')
    expect(authProof).toBeDefined()
    expect(authProof).toMatch(/^[A-Za-z0-9_-]+$/)
  })

  test('login-password still unlocks the session immediately, same as separate-password', async () => {
    await keyring.createVault('correct horse battery staple', 'login-password')
    expect(keyring.isUnlocked()).toBe(true)
  })

  test('the same password produces a different authProof per vault (fresh salt each time)', async () => {
    const a = await keyring.createVault('same password', 'login-password')
    keyring.lock()
    const b = await keyring.createVault('same password', 'login-password')
    expect(a.authProof).not.toBe(b.authProof)
  })
})

describe('deriveLoginCredential / unlockWithDerivedKek', () => {
  test('unlocks the vault created alongside the same password', async () => {
    const { vault, authProof: registeredAuthProof } = await keyring.createVault(
      'correct horse battery staple',
      'login-password',
    )
    keyring.lock()
    const full = toFullVault(vault)

    const { authProof, kek } = await keyring.deriveLoginCredential(
      'correct horse battery staple',
      full.kdf.salt,
      { m: full.kdf.m, t: full.kdf.t, p: full.kdf.p },
    )
    // What the server would check on login must match what registration stored.
    expect(registeredAuthProof).toBeDefined()
    expect(authProof).toBe(registeredAuthProof!)

    await keyring.unlockWithDerivedKek(kek, full)
    expect(keyring.isUnlocked()).toBe(true)
  })

  test('a derived KEK from the wrong password fails to unlock', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple', 'login-password')
    keyring.lock()
    const full = toFullVault(vault)

    const { kek } = await keyring.deriveLoginCredential('totally wrong password', full.kdf.salt, {
      m: full.kdf.m,
      t: full.kdf.t,
      p: full.kdf.p,
    })
    await expect(keyring.unlockWithDerivedKek(kek, full)).rejects.toThrow(keyring.WrongPasswordError)
  })

  test('the derived authProof differs from the derived kek (domain separation)', async () => {
    const { authProof, kek } = await keyring.deriveLoginCredential('a password', 'c29tZXNhbHQ', {
      m: 8,
      t: 1,
      p: 1,
    })
    // authProof is base64url text; kek is raw bytes — just confirm kek's
    // encoding doesn't equal authProof's, i.e. they aren't the same value
    // wearing two hats.
    const { toBase64Url } = await import('./primitives')
    expect(toBase64Url(kek)).not.toBe(authProof)
  })
})

describe('preparePasswordChange', () => {
  test('produces a payload that unlocks with the new password', async () => {
    const { vault } = await keyring.createVault('old password here', 'login-password')
    const full = toFullVault(vault)

    const payload = await keyring.preparePasswordChange('old password here', 'new password here', full)
    expect(payload.authProofOld).toBeDefined()
    expect(payload.authProofNew).toBeDefined()
    expect(payload.authProofOld).not.toBe(payload.authProofNew)

    const changedVault = toFullVault(
      { ...vault, kdf: payload.kdf, wraps: { ...vault.wraps, password: payload.passwordWrap } },
      full.rev,
    )
    keyring.lock()
    await keyring.unlockWithPassword('new password here', changedVault)
    expect(keyring.isUnlocked()).toBe(true)
  })

  test('the old password no longer unlocks the rewrapped vault', async () => {
    const { vault } = await keyring.createVault('old password here', 'login-password')
    const full = toFullVault(vault)
    const payload = await keyring.preparePasswordChange('old password here', 'new password here', full)
    const changedVault = toFullVault(
      { ...vault, kdf: payload.kdf, wraps: { ...vault.wraps, password: payload.passwordWrap } },
      full.rev,
    )
    keyring.lock()
    await expect(keyring.unlockWithPassword('old password here', changedVault)).rejects.toThrow(
      keyring.WrongPasswordError,
    )
  })

  test('does not re-encrypt any notes — recovery wrap is untouched', async () => {
    const { vault } = await keyring.createVault('old password here', 'login-password')
    const full = toFullVault(vault)
    const payload = await keyring.preparePasswordChange('old password here', 'new password here', full)
    // preparePasswordChange only returns kdf + passwordWrap — proving by
    // construction that wraps.recovery is never touched by this function.
    expect(Object.keys(payload).sort()).toEqual(['authProofNew', 'authProofOld', 'kdf', 'passwordWrap'])
  })

  test('rejects the wrong old password', async () => {
    const { vault } = await keyring.createVault('old password here', 'login-password')
    const full = toFullVault(vault)
    await expect(keyring.preparePasswordChange('wrong old password', 'new password here', full)).rejects.toThrow(
      keyring.WrongPasswordError,
    )
  })
})

describe('encryptAttachmentUpload / decryptAttachmentDownload', () => {
  test('round-trips a small file', async () => {
    await keyring.createVault('correct horse battery staple')
    const plaintext = new TextEncoder().encode('not a real image, just test bytes') as Uint8Array<ArrayBuffer>
    const mediaId = crypto.randomUUID()

    const { ciphertext, meta } = await keyring.encryptAttachmentUpload(plaintext, mediaId)
    expect(new TextDecoder().decode(ciphertext)).not.toContain('not a real image')

    const decrypted = await keyring.decryptAttachmentDownload(ciphertext, meta, mediaId)
    expect(new TextDecoder().decode(decrypted)).toBe('not a real image, just test bytes')
  })

  test('meta carries the current vault generation', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const plaintext = new Uint8Array(10) as Uint8Array<ArrayBuffer>
    const { meta } = await keyring.encryptAttachmentUpload(plaintext, crypto.randomUUID())
    expect(meta.gen).toBe(vault.gen)
  })

  test('throws VaultLockedError when called locked', async () => {
    keyring.lock()
    const plaintext = new Uint8Array(10) as Uint8Array<ArrayBuffer>
    await expect(keyring.encryptAttachmentUpload(plaintext, crypto.randomUUID())).rejects.toThrow(
      keyring.VaultLockedError,
    )
  })

  test('decrypting with a wrapped key from a different vault fails', async () => {
    const plaintext = new Uint8Array(10) as Uint8Array<ArrayBuffer>
    const mediaId = crypto.randomUUID()
    await keyring.createVault('vault A password')
    const { ciphertext, meta } = await keyring.encryptAttachmentUpload(plaintext, mediaId)
    keyring.lock()

    await keyring.createVault('vault B password')
    await expect(keyring.decryptAttachmentDownload(ciphertext, meta, mediaId)).rejects.toThrow(
      keyring.AttachmentWrongKeyError,
    )
  })

  test('decrypting with the wrong mediaId fails (AAD mismatch surfaces as a keyring error)', async () => {
    await keyring.createVault('correct horse battery staple')
    const plaintext = new Uint8Array(10) as Uint8Array<ArrayBuffer>
    const { ciphertext, meta } = await keyring.encryptAttachmentUpload(plaintext, crypto.randomUUID())
    await expect(keyring.decryptAttachmentDownload(ciphertext, meta, crypto.randomUUID())).rejects.toThrow()
  })
})

describe('trustThisDeviceWithPassword / unlockWithDeviceWrap', () => {
  test('a device wrap unlocks silently without the password afterward', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const device = await generateNativeX25519KeyPair()
    const devicePub = await exportNativeX25519PublicKey(device.publicKey)

    const wrap = await keyring.trustThisDeviceWithPassword(
      'correct horse battery staple',
      toFullVault(vault),
      devicePub,
    )
    // Also unlocks as a side effect — the caller just proved they know the password.
    expect(keyring.isUnlocked()).toBe(true)

    keyring.lock()
    expect(keyring.isUnlocked()).toBe(false)
    await keyring.unlockWithDeviceWrap(device.privateKey, wrap, vault.gen)
    expect(keyring.isUnlocked()).toBe(true)
  })

  test('the device-unlocked session decrypts notes correctly (not just a flipped flag)', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const envelope = await keyring.encryptNote('device unlock round trip', 'a.md')
    const device = await generateNativeX25519KeyPair()
    const devicePub = await exportNativeX25519PublicKey(device.publicKey)
    const wrap = await keyring.trustThisDeviceWithPassword(
      'correct horse battery staple',
      toFullVault(vault),
      devicePub,
    )
    keyring.lock()
    await keyring.unlockWithDeviceWrap(device.privateKey, wrap, vault.gen)
    expect(await keyring.decryptNote(envelope, 'a.md')).toBe('device unlock round trip')
  })

  test('creating a wrap rejects the wrong password and leaves the session locked', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    keyring.lock()
    const device = await generateNativeX25519KeyPair()
    const devicePub = await exportNativeX25519PublicKey(device.publicKey)
    await expect(
      keyring.trustThisDeviceWithPassword('wrong password', toFullVault(vault), devicePub),
    ).rejects.toThrow(keyring.WrongPasswordError)
    expect(keyring.isUnlocked()).toBe(false)
  })

  // Regression: Settings → API Keys re-proves the password while unlocked.
  // Emitting 'unlocking' made UnlockGate unmount the app, closing the modal
  // before it could show the one-time token.
  test('a re-proof while unlocked emits no lock-state change', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const devicePub = await exportNativeX25519PublicKey((await generateNativeX25519KeyPair()).publicKey)
    const states: string[] = []
    const unsubscribe = keyring.subscribe((s) => states.push(s))
    try {
      await keyring.trustThisDeviceWithPassword('correct horse battery staple', toFullVault(vault), devicePub)
    } finally {
      unsubscribe()
    }
    expect(states).toEqual([])
    expect(keyring.getLockState()).toBe('unlocked')
  })

  test('a wrong re-proof password while unlocked throws but keeps the vault unlocked', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const envelope = await keyring.encryptNote('still readable', 'a.md')
    const devicePub = await exportNativeX25519PublicKey((await generateNativeX25519KeyPair()).publicKey)
    await expect(
      keyring.trustThisDeviceWithPassword('wrong password', toFullVault(vault), devicePub),
    ).rejects.toThrow(keyring.WrongPasswordError)
    expect(keyring.isUnlocked()).toBe(true)
    expect(await keyring.decryptNote(envelope, 'a.md')).toBe('still readable')
  })

  test("unlocking with a different device's private key fails", async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const deviceA = await generateNativeX25519KeyPair()
    const devicePubA = await exportNativeX25519PublicKey(deviceA.publicKey)
    const wrap = await keyring.trustThisDeviceWithPassword(
      'correct horse battery staple',
      toFullVault(vault),
      devicePubA,
    )
    keyring.lock()
    const deviceB = await generateNativeX25519KeyPair()
    await expect(keyring.unlockWithDeviceWrap(deviceB.privateKey, wrap, vault.gen)).rejects.toThrow(
      keyring.WrongDeviceKeyError,
    )
  })

  test('a tampered wrap ciphertext fails to unlock', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const device = await generateNativeX25519KeyPair()
    const devicePub = await exportNativeX25519PublicKey(device.publicKey)
    const wrap = await keyring.trustThisDeviceWithPassword(
      'correct horse battery staple',
      toFullVault(vault),
      devicePub,
    )
    keyring.lock()
    const flipped = wrap.ct[0] === 'A' ? 'B' : 'A'
    const tampered = { ...wrap, ct: flipped + wrap.ct.slice(1) }
    await expect(keyring.unlockWithDeviceWrap(device.privateKey, tampered, vault.gen)).rejects.toThrow(
      keyring.WrongDeviceKeyError,
    )
  })

  test('two wraps for the same device use different ephemeral keys (different ciphertext)', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const device = await generateNativeX25519KeyPair()
    const devicePub = await exportNativeX25519PublicKey(device.publicKey)
    const wrapA = await keyring.trustThisDeviceWithPassword(
      'correct horse battery staple',
      toFullVault(vault),
      devicePub,
    )
    keyring.lock()
    const wrapB = await keyring.trustThisDeviceWithPassword(
      'correct horse battery staple',
      toFullVault(vault),
      devicePub,
    )
    expect(wrapA.epk).not.toBe(wrapB.epk)
    expect(wrapA.ct).not.toBe(wrapB.ct)
  })
})

describe('unlockWithRecoveryKeyAndSetPassword', () => {
  test('unlocks, and the new password works afterward while the old one no longer does', async () => {
    const { vault, recoveryKey } = await keyring.createVault('old password here')
    keyring.lock()

    const payload = await keyring.unlockWithRecoveryKeyAndSetPassword(
      recoveryKey,
      toFullVault(vault),
      'brand new password',
    )
    expect(keyring.isUnlocked()).toBe(true)

    const rewrapped = toFullVault({
      ...vault,
      kdf: payload.kdf,
      wraps: { ...vault.wraps, password: payload.passwordWrap },
    })
    keyring.lock()
    await keyring.unlockWithPassword('brand new password', rewrapped)
    expect(keyring.isUnlocked()).toBe(true)

    keyring.lock()
    await expect(keyring.unlockWithPassword('old password here', rewrapped)).rejects.toThrow(
      keyring.WrongPasswordError,
    )
  })

  test('rejects an incorrect recovery key and leaves the session locked', async () => {
    const { vault } = await keyring.createVault('old password here')
    keyring.lock()
    await expect(
      keyring.unlockWithRecoveryKeyAndSetPassword(
        'AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA',
        toFullVault(vault),
        'new password',
      ),
    ).rejects.toThrow(keyring.WrongRecoveryKeyError)
    expect(keyring.isUnlocked()).toBe(false)
  })
})

describe('prepareSeparatePasswordChange', () => {
  test('produces a payload that unlocks with the new password', async () => {
    const { vault } = await keyring.createVault('old password here', 'separate-password')
    const full = toFullVault(vault)
    const payload = await keyring.prepareSeparatePasswordChange('old password here', 'new password here', full)
    const changed = toFullVault({
      ...vault,
      kdf: payload.kdf,
      wraps: { ...vault.wraps, password: payload.passwordWrap },
    })
    keyring.lock()
    await keyring.unlockWithPassword('new password here', changed)
    expect(keyring.isUnlocked()).toBe(true)
  })

  test('the old password no longer unlocks the rewrapped vault', async () => {
    const { vault } = await keyring.createVault('old password here')
    const full = toFullVault(vault)
    const payload = await keyring.prepareSeparatePasswordChange('old password here', 'new password here', full)
    const changed = toFullVault({
      ...vault,
      kdf: payload.kdf,
      wraps: { ...vault.wraps, password: payload.passwordWrap },
    })
    keyring.lock()
    await expect(keyring.unlockWithPassword('old password here', changed)).rejects.toThrow(
      keyring.WrongPasswordError,
    )
  })

  test('rejects the wrong old password', async () => {
    const { vault } = await keyring.createVault('old password here')
    await expect(
      keyring.prepareSeparatePasswordChange('wrong old password', 'new password here', toFullVault(vault)),
    ).rejects.toThrow(keyring.WrongPasswordError)
  })
})

describe('Vault Key rotation', () => {
  test('a rewrapped note carries the new generation and the same id, and decrypts after finishRotation', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const envelope = await keyring.encryptNote('secret content', 'a.md')
    const originalId = decodeEnvelope(envelope).header.id

    const rot = await keyring.startRotation()
    expect(rot.newGen).toBe(vault.gen + 1)
    const rewrapped = await keyring.rewrapNoteForRotation(envelope, rot)
    expect(decodeEnvelope(rewrapped).header.gen).toBe(rot.newGen)
    expect(decodeEnvelope(rewrapped).header.id).toBe(originalId)
    // The plan describes rotation as changing only the rk: header field —
    // this codebase's envelope AAD binds rk+gen into the body's own
    // authentication, so the ciphertext bytes necessarily differ too (see
    // the deviation note in lib/crypto/keyring.ts's rotation section).
    expect(decodeEnvelope(rewrapped).ciphertext).not.toBe(decodeEnvelope(envelope).ciphertext)

    const result = await keyring.finishRotation(rot, 'correct horse battery staple', toFullVault(vault), {})
    keyring.endRotation(rot)
    expect(result.gen).toBe(vault.gen + 1)
    expect(keyring.isUnlocked()).toBe(true)

    expect(await keyring.decryptNote(rewrapped, 'a.md')).toBe('secret content')
  })

  test('rotatePluginData rewraps every old-generation value, skips the rest, and is resumable', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const stored = new Map<string, { content: string; mtime: number }>()
    const put = async (id: string, text: string) =>
      stored.set(id, { content: await keyring.encryptNote(text, `.plugin-data/${id}.json`), mtime: 1_690_000_000 })
    await put('tasks/list', '{"a":1}')
    await put('reminders/due', '[]')
    stored.set('legacy/plain', { content: '{"plain":true}', mtime: 5 })
    const io = {
      listPluginData: async () => [...stored.keys()].map((id) => ({ plugin: id.split('/')[0], key: id.split('/')[1] })),
      readPluginData: async (r: { plugin: string; key: string }) => stored.get(`${r.plugin}/${r.key}`) ?? null,
      writePluginData: async (r: { plugin: string; key: string }, content: string, mtime: number) => {
        stored.set(`${r.plugin}/${r.key}`, { content, mtime })
      },
    }

    const rot = await keyring.startRotation()
    const first = await rotatePluginData(io, rot)
    expect(first).toEqual({ rewrapped: 2, skipped: 1 })
    expect(decodeEnvelope(stored.get('tasks/list')!.content).header.gen).toBe(rot.newGen)
    expect(stored.get('tasks/list')!.mtime).toBe(1_690_000_000)
    expect(stored.get('legacy/plain')!.content).toBe('{"plain":true}') // plaintext is left for conversion

    // An interrupted run picks up where it stopped: nothing is rewrapped twice.
    expect(await rotatePluginData(io, rot)).toEqual({ rewrapped: 0, skipped: 3 })

    await keyring.finishRotation(rot, 'correct horse battery staple', toFullVault(vault), {})
    keyring.endRotation(rot)
    expect(await keyring.decryptNote(stored.get('tasks/list')!.content, '.plugin-data/tasks/list.json')).toBe('{"a":1}')
    expect(await keyring.decryptNote(stored.get('reminders/due')!.content, '.plugin-data/reminders/due.json')).toBe('[]')
  })

  test('after rotation, the pre-rotation envelope no longer decrypts under the new session', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const envelope = await keyring.encryptNote('secret content', 'a.md')

    const rot = await keyring.startRotation()
    await keyring.finishRotation(rot, 'correct horse battery staple', toFullVault(vault), {})
    keyring.endRotation(rot)

    await expect(keyring.decryptNote(envelope, 'a.md')).rejects.toThrow()
  })

  test('finishRotation rejects the wrong current password and does not adopt the new VK', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const rot = await keyring.startRotation()
    await expect(
      keyring.finishRotation(rot, 'wrong password', toFullVault(vault), {}),
    ).rejects.toThrow(keyring.WrongPasswordError)
    keyring.endRotation(rot)
    // Still unlocked under the ORIGINAL vault (session untouched by the failed attempt).
    expect(keyring.isUnlocked()).toBe(true)
    const stillOldEnvelope = await keyring.encryptNote('still on gen 1', 'b.md')
    expect(decodeEnvelope(stillOldEnvelope).header.gen).toBe(vault.gen)
  })

  test('rewrapped attachment key decrypts the original ciphertext after rotation', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const plaintext = new Uint8Array([1, 2, 3, 4, 5]) as Uint8Array<ArrayBuffer>
    const mediaId = crypto.randomUUID()
    const { ciphertext, meta } = await keyring.encryptAttachmentUpload(plaintext, mediaId)

    const rot = await keyring.startRotation()
    const rewrapped = await keyring.rewrapAttachmentForRotation(meta.wrappedKey, rot)
    expect(rewrapped.gen).toBe(rot.newGen)
    expect(rewrapped.wrappedKey).not.toBe(meta.wrappedKey)

    await keyring.finishRotation(rot, 'correct horse battery staple', toFullVault(vault), {})
    keyring.endRotation(rot)

    // Same ciphertext blob, new key metadata — no re-upload needed.
    const newMeta = { ...meta, wrappedKey: rewrapped.wrappedKey, gen: rewrapped.gen }
    const decrypted = await keyring.decryptAttachmentDownload(ciphertext, newMeta, mediaId)
    expect(Array.from(decrypted)).toEqual(Array.from(plaintext))
  })

  test('rotation preserves the identity public key and rewraps the private key', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const rot = await keyring.startRotation()
    const result = await keyring.finishRotation(rot, 'correct horse battery staple', toFullVault(vault), {})
    keyring.endRotation(rot)
    expect(result.identity.x25519Pub).toBe(vault.identity.x25519Pub)
    expect(result.identity.wrappedPriv.ct).not.toBe(vault.identity.wrappedPriv.ct)
  })

  test('rotation issues a fresh recovery key; the old one stops working, the new one works', async () => {
    const { vault, recoveryKey: oldRecoveryKey } = await keyring.createVault('correct horse battery staple')
    const rot = await keyring.startRotation()
    const result = await keyring.finishRotation(rot, 'correct horse battery staple', toFullVault(vault), {})
    keyring.endRotation(rot)

    const rotatedVault = toFullVault(
      { ...vault, gen: result.gen, wraps: result.wraps, identity: result.identity },
      2,
    )
    keyring.lock()
    await expect(keyring.unlockWithRecoveryKey(oldRecoveryKey, rotatedVault)).rejects.toThrow(
      keyring.WrongRecoveryKeyError,
    )
    await keyring.unlockWithRecoveryKey(result.recoveryKey, rotatedVault)
    expect(keyring.isUnlocked()).toBe(true)
  })

  test('rotation rewraps a kept device to the same device key without needing the device online', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const device = await generateNativeX25519KeyPair()
    const devicePub = await exportNativeX25519PublicKey(device.publicKey)
    const wrap = await keyring.trustThisDeviceWithPassword(
      'correct horse battery staple',
      toFullVault(vault),
      devicePub,
    )
    const deviceEntry: VaultDeviceWrap = {
      alg: 'X25519-HKDF-A256GCM',
      pub: toBase64Url(devicePub),
      epk: wrap.epk,
      iv: wrap.iv,
      ct: wrap.ct,
      label: 'test device',
      kind: 'browser',
      createdAt: new Date().toISOString(),
    }

    const rot = await keyring.startRotation()
    const result = await keyring.finishRotation(rot, 'correct horse battery staple', toFullVault(vault), {
      d1: deviceEntry,
    })
    keyring.endRotation(rot)

    expect(result.wraps.devices.d1).toBeDefined()
    expect(result.wraps.devices.d1.ct).not.toBe(deviceEntry.ct)
    expect(result.wraps.devices.d1.pub).toBe(deviceEntry.pub)

    keyring.lock()
    await keyring.unlockWithDeviceWrap(device.privateKey, result.wraps.devices.d1, result.gen)
    expect(keyring.isUnlocked()).toBe(true)
  })

  test('a device NOT in devicesToKeep is dropped from the rotated vault (revoke-by-omission)', async () => {
    const { vault } = await keyring.createVault('correct horse battery staple')
    const rot = await keyring.startRotation()
    const result = await keyring.finishRotation(rot, 'correct horse battery staple', toFullVault(vault), {})
    keyring.endRotation(rot)
    expect(Object.keys(result.wraps.devices)).toEqual([])
  })
})
