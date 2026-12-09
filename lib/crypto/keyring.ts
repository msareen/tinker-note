/**
 * The Vault Key session singleton.
 *
 * This is the one place in the app that ever holds the Vault Key. It is a
 * plain module-level variable — deliberately not Zustand state, so devtools
 * can never serialize it and a React re-render can never hand out a stale
 * reference — holding a `CryptoKey` imported with `extractable: false`,
 * which means script can never export it back to raw bytes again once
 * {@link unlockWithPassword} or {@link createVault} has run (see
 * `lib/crypto/primitives.ts#importHkdfKey`).
 *
 * Feature code should only ever import from this module for note content —
 * never `lib/crypto/records.ts` or `lib/crypto/primitives.ts` directly — so
 * a session's worth of encrypt/decrypt calls all go through one place that
 * can enforce "locked means locked".
 *
 * `store/vaultStore.ts` (UI-facing Zustand state, not yet built) is expected
 * to mirror {@link getLockState} via {@link subscribe} purely for rendering
 * the unlock gate — it must never be asked to hold the key itself.
 */

import {
  aesGcmDecrypt,
  aesGcmEncrypt,
  aesKwUnwrap,
  aesKwWrap,
  AES_GCM_IV_LENGTH,
  argon2idDerive,
  constantTimeEqual,
  DEFAULT_ARGON2_PARAMS,
  fromBase64Url,
  generateX25519KeyPair,
  hkdfExpand,
  hkdfSha256,
  importHkdfKey,
  randomBytes,
  toBase64Url,
  x25519PublicKeyFrom,
  x25519SharedSecret,
  zeroize,
  type Argon2Params,
  type Bytes,
} from './primitives'
import { computeRecoverProof } from './recoverProof'
import { deviceSharedSecret } from './device'
import { decryptNote as decryptNoteRecord, encryptNote as encryptNoteRecord } from './records'
import {
  decryptAttachment as decryptAttachmentRecord,
  encryptAttachment as encryptAttachmentRecord,
  PLAINTEXT_CHUNK_SIZE,
  type AttachmentMeta,
} from './attachments'
import { decodeEnvelope } from './envelope'
import { generateRecoveryKey, normalizeRecoveryKeyInput } from './recovery'
import { getOrCreateRecordId, observeRecordId } from './recordIds'
import type { AuthRecoverChallengeResponse, VaultDeviceWrap, VaultFile } from '@/types/api'

// ---------------------------------------------------------------------------
// Domain-separation labels — see the key hierarchy diagram in AGENTS.md
// ---------------------------------------------------------------------------

/** Password-derived MK -> the AES-KW key that wraps/unwraps the Vault Key. */
const INFO_KEK = 'tnk.v1.kek'
/** VK -> the AES-KW key that wraps/unwraps per-record and per-attachment keys. */
const INFO_WRAP = 'tnk.v1.wrap'
/** VK -> the AES-GCM key that wraps the identity (sharing) private key. */
const INFO_IDENTITY = 'tnk.v1.identity'
/** Recovery key bytes -> the AES-KW key that wraps/unwraps the Vault Key. */
const INFO_RECOVERY = 'tnk.v1.rec'
/** Password-derived MK -> the value sent to the server to authenticate a login-password account. */
const INFO_AUTH = 'tnk.v1.auth'
/** ECDH shared secret (ephemeral <-> device key) -> the AES-GCM key that wraps/unwraps VK for a device. */
const INFO_DEVICE = 'tnk.v1.device'

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class VaultLockedError extends Error {
  constructor() {
    super('vault is locked')
    this.name = 'VaultLockedError'
  }
}

export class WrongPasswordError extends Error {
  constructor() {
    super('incorrect vault password')
    this.name = 'WrongPasswordError'
  }
}

export class AttachmentWrongKeyError extends Error {
  constructor() {
    super('failed to unwrap attachment key')
    this.name = 'AttachmentWrongKeyError'
  }
}

export class WrongRecoveryKeyError extends Error {
  constructor() {
    super('incorrect recovery key')
    this.name = 'WrongRecoveryKeyError'
  }
}

export class WrongDeviceKeyError extends Error {
  constructor() {
    super('this device wrap could not be unwrapped with the stored device key')
    this.name = 'WrongDeviceKeyError'
  }
}

// ---------------------------------------------------------------------------
// Session state
// ---------------------------------------------------------------------------

export type VaultLockState = 'locked' | 'unlocking' | 'unlocked'

interface Session {
  /** Non-extractable HKDF base key imported from the Vault Key. Never raw bytes again after this. */
  vkHkdfKey: CryptoKey
  gen: number
}

let session: Session | null = null
let lockState: VaultLockState = 'locked'

type Listener = (state: VaultLockState) => void
const listeners = new Set<Listener>()

/** Subscribes to lock-state changes. Returns an unsubscribe function. */
export function subscribe(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function setLockState(next: VaultLockState): void {
  lockState = next
  for (const listener of listeners) listener(next)
}

export function getLockState(): VaultLockState {
  return lockState
}

export function isUnlocked(): boolean {
  return lockState === 'unlocked' && session !== null
}

/**
 * The key generation this session encrypts with, or `null` when locked. Lets a
 * tab tell "the vault changed on another device" from its own rotation having
 * just switched it to the new key.
 */
export function getSessionGen(): number | null {
  return session && lockState === 'unlocked' ? session.gen : null
}

function requireSession(): Session {
  if (!session) throw new VaultLockedError()
  return session
}

/**
 * Drops the session. The `CryptoKey` reference is released for garbage
 * collection — WebCrypto gives no way to scrub a `CryptoKey`'s internal
 * state directly, so this is the best a non-extractable key allows, which is
 * the whole point of importing it non-extractable in the first place: there
 * were never any raw bytes here left to zero out.
 */
export function lock(): void {
  session = null
  disarmAutoLock()
  setLockState('locked')
}

// ---------------------------------------------------------------------------
// Subkey derivation from a live session
// ---------------------------------------------------------------------------

async function deriveVkWrap(s: Session): Promise<Bytes> {
  return hkdfExpand(s.vkHkdfKey, INFO_WRAP, 32)
}

async function deriveVkIdentity(s: Session): Promise<Bytes> {
  return hkdfExpand(s.vkHkdfKey, INFO_IDENTITY, 32)
}

// ---------------------------------------------------------------------------
// Unlock
// ---------------------------------------------------------------------------

/**
 * Derives `KEK_wrap` from a password and unwraps the Vault Key from
 * `vault.wraps.password`.
 *
 * @throws {@link WrongPasswordError} if the password doesn't unwrap the
 *   stored record — including a malformed record, since either way the
 *   Vault Key can't be recovered.
 */
export async function unlockWithPassword(password: string, vault: VaultFile): Promise<void> {
  setLockState('unlocking')
  try {
    const salt = fromBase64Url(vault.kdf.salt)
    const mk = await argon2idDerive(password, salt, {
      m: vault.kdf.m,
      t: vault.kdf.t,
      p: vault.kdf.p,
    })
    let kekWrap: Bytes | null = null
    let vk: Bytes | null = null
    try {
      kekWrap = await hkdfSha256(mk, INFO_KEK)
      vk = await unwrapVaultKey(kekWrap, vault.wraps.password.ct, WrongPasswordError)
      await adoptVaultKey(vk, vault.gen)
    } finally {
      zeroize(mk)
      if (kekWrap) zeroize(kekWrap)
      if (vk) zeroize(vk)
    }
    setLockState('unlocked')
  } catch (err) {
    setLockState('locked')
    throw err
  }
}

/**
 * Checks that `password` unwraps `vault.wraps.password`, **without** touching
 * the session — it neither unlocks nor locks anything. For re-confirming the
 * Vault Password before a destructive action (Disable encryption) in a session
 * that is already unlocked, where silently re-adopting the key would be
 * pointless and a failed attempt must not lock the user out of their own work.
 *
 * @throws {@link WrongPasswordError} if the password doesn't unwrap the record.
 */
export async function verifyVaultPassword(password: string, vault: VaultFile): Promise<void> {
  const salt = fromBase64Url(vault.kdf.salt)
  const mk = await argon2idDerive(password, salt, { m: vault.kdf.m, t: vault.kdf.t, p: vault.kdf.p })
  let kekWrap: Bytes | null = null
  let vk: Bytes | null = null
  try {
    kekWrap = await hkdfSha256(mk, INFO_KEK)
    vk = await unwrapVaultKey(kekWrap, vault.wraps.password.ct, WrongPasswordError)
  } finally {
    zeroize(mk)
    if (kekWrap) zeroize(kekWrap)
    if (vk) zeroize(vk)
  }
}

/**
 * Derives the recovery wrapping key from a recovery key and unwraps the
 * Vault Key from `vault.wraps.recovery`.
 *
 * Per the design, this is meant to be followed immediately by setting a new
 * Vault Password (a fresh salt + rewrap of `wraps.password`) — recovery is
 * not a way to keep using the old password.
 */
export async function unlockWithRecoveryKey(recoveryKeyInput: string, vault: VaultFile): Promise<void> {
  if (!vault.wraps.recovery) throw new WrongRecoveryKeyError()
  setLockState('unlocking')
  try {
    const recoveryBytes = normalizeRecoveryKeyInput(recoveryKeyInput)
    let recoveryWrap: Bytes | null = null
    let vk: Bytes | null = null
    try {
      recoveryWrap = await hkdfSha256(recoveryBytes, INFO_RECOVERY)
      vk = await unwrapVaultKey(recoveryWrap, vault.wraps.recovery.ct, WrongRecoveryKeyError)
      await adoptVaultKey(vk, vault.gen)
    } finally {
      zeroize(recoveryBytes)
      if (recoveryWrap) zeroize(recoveryWrap)
      if (vk) zeroize(vk)
    }
    setLockState('unlocked')
  } catch (err) {
    setLockState('locked')
    throw err
  }
}

export interface LoginCredential {
  /** base64url — send to the credentials sign-in (/api/auth/callback/credentials) as `authProof`. */
  authProof: string
  /**
   * Raw `KEK_wrap` bytes. Hold this locally (e.g. component state on the
   * login page) across the `signIn()` call and the follow-up `GET /api/vault`,
   * then pass it to {@link unlockWithDerivedKek} and zeroize it — do not let
   * it outlive that. See AGENTS.md's design notes, §8, "Login, and why it
   * unlocks in one step": this is what lets a password login unlock the
   * vault without a second prompt.
   */
  kek: Bytes
}

/**
 * Derives `KEK` and `authProof` from a password for a `login-password`
 * account — the first step of login, run against the salt/params from
 * `POST /api/auth/salt` (fetched before any authentication, since the
 * client needs this to even attempt one).
 */
export async function deriveLoginCredential(
  password: string,
  saltB64: string,
  params: Argon2Params,
): Promise<LoginCredential> {
  const salt = fromBase64Url(saltB64)
  const mk = await argon2idDerive(password, salt, params)
  try {
    const kek = await hkdfSha256(mk, INFO_KEK)
    const authProofBytes = await hkdfSha256(mk, INFO_AUTH)
    const authProof = toBase64Url(authProofBytes)
    zeroize(authProofBytes)
    return { authProof, kek }
  } finally {
    zeroize(mk)
  }
}

/**
 * Unwraps the Vault Key using an already-derived `KEK` (from
 * {@link deriveLoginCredential}) rather than deriving one from a password —
 * the second half of a `login-password` login, run after `signIn()` and
 * `GET /api/vault` have both succeeded.
 *
 * @throws {@link WrongPasswordError} if `kek` doesn't unwrap
 *   `vault.wraps.password` — in practice this should only happen if the
 *   vault was changed between salt lookup and this call (e.g. a concurrent
 *   password change on another device), since a correct password already
 *   passed server-side verification to reach this point.
 */
export async function unlockWithDerivedKek(kek: Bytes, vault: VaultFile): Promise<void> {
  setLockState('unlocking')
  try {
    const vk = await unwrapVaultKey(kek, vault.wraps.password.ct, WrongPasswordError)
    try {
      await adoptVaultKey(vk, vault.gen)
    } finally {
      zeroize(vk)
    }
    setLockState('unlocked')
  } catch (err) {
    setLockState('locked')
    throw err
  }
}

// ---------------------------------------------------------------------------
// Device wraps — "trust this device" and silent per-device unlock
// ---------------------------------------------------------------------------
//
// A device wrap is an X25519-ECDH-derived AES-GCM wrap of the Vault Key,
// keyed to a device's own long-lived keypair (`lib/crypto/device.ts`). The
// wrapping side (whichever device is *creating* the wrap — the currently
// unlocked one, re-deriving VK from the password; see
// `trustThisDeviceWithPassword`'s doc comment for why it doesn't just reuse
// the live session) generates a fresh, one-shot ephemeral keypair via
// `@noble/curves` (raw bytes, discarded immediately after use — see
// `lib/crypto/primitives.ts`'s X25519 section); ECDH's it against the target
// device's public key; and HKDFs the shared secret into an AES-GCM key that
// wraps VK. The device later unwraps using its own (non-extractable, native
// WebCrypto) private key and the ephemeral public key recorded in the wrap.
//
// This is also exactly how "trust this device" and "onboard a second
// device" both work — the only difference is whose public key is being
// wrapped to (this browser's own, or one obtained out-of-band — QR or a
// pasted code — from a second device being onboarded);
// `trustThisDeviceWithPassword` doesn't care which.

export interface DeviceWrapResult {
  epk: string
  iv: string
  ct: string
}

/** Computes a device wrap's crypto, given VK's raw bytes and the target device's public key. */
async function wrapVaultKeyForDevice(vk: Bytes, devicePublicKey: Bytes): Promise<DeviceWrapResult> {
  const ephemeral = generateX25519KeyPair()
  let sharedSecret: Bytes | null = null
  let wrapKey: Bytes | null = null
  try {
    sharedSecret = x25519SharedSecret(ephemeral.secretKey, devicePublicKey)
    wrapKey = await hkdfSha256(sharedSecret, INFO_DEVICE)
    const iv = randomBytes(AES_GCM_IV_LENGTH)
    const ct = await aesGcmEncrypt(wrapKey, iv, vk)
    return { epk: toBase64Url(ephemeral.publicKey), iv: toBase64Url(iv), ct: toBase64Url(ct) }
  } finally {
    zeroize(ephemeral.secretKey)
    if (sharedSecret) zeroize(sharedSecret)
    if (wrapKey) zeroize(wrapKey)
  }
}

/**
 * Creates a device wrap by re-deriving VK from the Vault Password — **not**
 * from the current session, even if one is already unlocked.
 *
 * This is deliberate, not a missed optimization: once
 * {@link adoptVaultKey} imports VK as a non-extractable `vkHkdfKey`, there
 * is no operation that gets its raw bytes back out (that's the entire point
 * of importing it non-extractable — see this module's doc comment). Wrapping
 * VK to a brand new device is exactly the kind of operation AGENTS.md's
 * design notes call out as properly re-prompting for the password: *"adding
 * a device... need[s] raw VK bytes that the non-extractable singleton
 * deliberately cannot produce. This falls out of the key handling rather
 * than being bolted on."* So this function derives its own fresh KEK from
 * `password` (the same way {@link unlockWithPassword} does), unwraps VK,
 * uses those raw bytes for exactly one wrap, and — since the caller now has
 * proven they know the password anyway — also adopts VK into the session,
 * so "trust this device" during an unlock replaces the plain unlock call
 * rather than requiring both.
 *
 * @throws {@link WrongPasswordError} if `password` doesn't unwrap
 *   `vault.wraps.password`. The session is left locked in that case, exactly
 *   like a failed {@link unlockWithPassword}.
 */
export async function trustThisDeviceWithPassword(
  password: string,
  vault: VaultFile,
  devicePublicKey: Bytes,
): Promise<DeviceWrapResult> {
  // Called both from the unlock gate (locked → this *is* the unlock) and from
  // an already-unlocked session as a password re-proof (API Keys, Devices →
  // add by code). In the latter case the lock state must not move: the store
  // mirrors it, and UnlockGate unmounts the whole app — open modal and the
  // one-time API key it's about to show included — for anything but
  // 'unlocked'. A wrong re-proof password must not lock the vault either.
  const reproof = isUnlocked()
  if (!reproof) setLockState('unlocking')
  try {
    const salt = fromBase64Url(vault.kdf.salt)
    const mk = await argon2idDerive(password, salt, { m: vault.kdf.m, t: vault.kdf.t, p: vault.kdf.p })
    let kekWrap: Bytes | null = null
    let vk: Bytes
    try {
      kekWrap = await hkdfSha256(mk, INFO_KEK)
      vk = await unwrapVaultKey(kekWrap, vault.wraps.password.ct, WrongPasswordError)
    } finally {
      zeroize(mk)
      if (kekWrap) zeroize(kekWrap)
    }
    let result: DeviceWrapResult
    try {
      result = await wrapVaultKeyForDevice(vk, devicePublicKey)
      if (!reproof) await adoptVaultKey(vk, vault.gen)
    } finally {
      zeroize(vk)
    }
    if (!reproof) setLockState('unlocked')
    return result
  } catch (err) {
    if (!reproof) setLockState('locked')
    throw err
  }
}

/**
 * Unlocks with a raw Vault Key handed back by the server for a server-managed
 * vault (`POST /api/vault/unlock`). The bytes are imported into the same
 * non-extractable session key as any other unlock and then zeroed, so from
 * here on the browser encrypts and decrypts exactly as it always does.
 */
export async function unlockWithServerKey(vk: Bytes, vaultGen: number): Promise<void> {
  setLockState('unlocking')
  try {
    if (vk.length !== 32) throw new Error('server returned a malformed vault key')
    await adoptVaultKey(vk, vaultGen)
    setLockState('unlocked')
  } catch (err) {
    setLockState('locked')
    throw err
  } finally {
    zeroize(vk)
  }
}

/**
 * Unlocks using a stored device private key and this device's
 * `VaultDeviceWrap` from `.vault.json` — no password or recovery key needed.
 * This is what makes "trust this device" actually save the user a prompt on
 * their next visit.
 *
 * @throws {@link WrongDeviceKeyError} if the wrap doesn't unwrap under this
 *   device's key — e.g. the wrap was created for a different device, or was
 *   rewrapped by a Vault Key rotation this device hasn't picked up yet (a
 *   rotation rewraps every *kept* device, but a revoked-then-recreated
 *   device identity would no longer match).
 */
export async function unlockWithDeviceWrap(
  devicePrivateKey: CryptoKey,
  wrap: { epk: string; iv: string; ct: string },
  vaultGen: number,
): Promise<void> {
  setLockState('unlocking')
  try {
    const epk = fromBase64Url(wrap.epk)
    let sharedSecret: Bytes | null = null
    let wrapKey: Bytes | null = null
    let vk: Bytes
    try {
      sharedSecret = await deviceSharedSecret(devicePrivateKey, epk)
      wrapKey = await hkdfSha256(sharedSecret, INFO_DEVICE)
      try {
        vk = await aesGcmDecrypt(wrapKey, fromBase64Url(wrap.iv), fromBase64Url(wrap.ct))
      } catch {
        throw new WrongDeviceKeyError()
      }
    } finally {
      if (sharedSecret) zeroize(sharedSecret)
      if (wrapKey) zeroize(wrapKey)
    }
    try {
      await adoptVaultKey(vk, vaultGen)
    } finally {
      zeroize(vk)
    }
    setLockState('unlocked')
  } catch (err) {
    setLockState('locked')
    throw err
  }
}

async function unwrapVaultKey<E extends Error>(
  wrappingKey: Bytes,
  wrappedCt: string,
  ErrorCtor: new () => E,
): Promise<Bytes> {
  try {
    return await aesKwUnwrap(wrappingKey, fromBase64Url(wrappedCt))
  } catch {
    // AES-KW's tag-verification failure (wrong key) and a malformed base64url
    // record both land here — both mean "this credential can't recover the
    // Vault Key", which is the one thing the caller needs to know.
    throw new ErrorCtor()
  }
}

/** Imports raw VK bytes as the session's non-extractable HKDF base key. */
async function adoptVaultKey(vk: Bytes, gen: number): Promise<void> {
  const vkHkdfKey = await importHkdfKey(vk)
  session = { vkHkdfKey, gen }
}

// ---------------------------------------------------------------------------
// Vault creation
// ---------------------------------------------------------------------------

export interface NewVault {
  /** The `.vault.json` record to PUT with `expectedRev: 0`. */
  vault: Omit<VaultFile, 'rev'>
  /** Hyphen-grouped recovery key — show this to the user exactly once. */
  recoveryKey: string
  /**
   * Present only when `kekSource: 'login-password'` — base64url, send this
   * to `POST /api/auth/register` alongside `vault`. Absent for
   * `'separate-password'` (Google accounts, or a password account that
   * opted for an isolated Vault Password), which authenticates some other
   * way and has nothing for the server to verify here.
   */
  authProof?: string
}

/**
 * Generates a brand-new Vault Key, wraps it under the given password and a
 * fresh recovery key, generates the sharing identity keypair, and leaves the
 * new vault **unlocked** in this session (there's no reason to make the
 * caller who just chose the password immediately re-enter it).
 *
 * Does **not** call `PUT /api/vault` — the caller does that (via
 * `lib/crypto/vaultFile.ts#putVault`, or `POST /api/auth/register` for a
 * password account) once it has decided this is really what should be
 * written, and does not add a device wrap for "this device" — that is
 * `lib/crypto/device.ts`'s job (not part of this module), offered as a
 * separate step in the creation wizard.
 *
 * `kekSource: 'login-password'` (email/password registration) additionally
 * derives `authProof` from the same `MK`, via a different HKDF label than
 * `KEK` — that domain separation is what lets the server verify `authProof`
 * without being able to compute `KEK` from it. It also sets
 * `enrollment.state: 'done'` immediately: a password account is encrypted
 * from birth and has no plaintext phase to convert, unlike
 * `'separate-password'` (default; Google accounts, or an opted-out password
 * account), which always starts `'running'` — see AGENTS.md's zero-knowledge
 * design notes, §7, for why even an empty vault goes through one enrollment
 * pass rather than special-casing "nothing to convert".
 */
export async function createVault(
  password: string,
  kekSource: VaultFile['kekSource'] = 'separate-password',
  opts: {
    gen?: number
    /**
     * Create the vault server-managed: also wrap the new Vault Key to this
     * server public key (`{ kid, pub }` from `/api/vault/server-key` or, before
     * an account exists, `POST /api/auth/server-key`).
     */
    serverKey?: { kid: string; pub: string }
  } = {},
): Promise<NewVault> {
  // A vault created after another was deleted must start above the old one's
  // key generation (`GET /api/vault`'s `minGen`), so the server can tell notes
  // encrypted with the old key apart and refuse them. `gen` is only a label in
  // each envelope's header — no key is derived from it — so any start works.
  const gen = opts.gen ?? 1
  if (!Number.isInteger(gen) || gen < 1) throw new Error('gen must be a positive integer')
  const salt = randomBytes(16)
  const mk = await argon2idDerive(password, salt, DEFAULT_ARGON2_PARAMS)
  const vk = randomBytes(32)
  const recovery = generateRecoveryKey()

  let kekWrap: Bytes | null = null
  let recoveryWrap: Bytes | null = null
  let passwordWrapCt: Bytes
  let recoveryWrapCt: Bytes
  let authProof: string | undefined
  try {
    kekWrap = await hkdfSha256(mk, INFO_KEK)
    passwordWrapCt = await aesKwWrap(kekWrap, vk)

    recoveryWrap = await hkdfSha256(recovery.bytes, INFO_RECOVERY)
    recoveryWrapCt = await aesKwWrap(recoveryWrap, vk)

    if (kekSource === 'login-password') {
      const authProofBytes = await hkdfSha256(mk, INFO_AUTH)
      authProof = toBase64Url(authProofBytes)
      zeroize(authProofBytes)
    }
  } finally {
    zeroize(mk)
    if (kekWrap) zeroize(kekWrap)
    if (recoveryWrap) zeroize(recoveryWrap)
  }

  // Adopt the Vault Key into this session before zeroizing the raw bytes, so
  // the identity wrap below (and everything after) goes through the same
  // non-extractable-key path a normal unlock would.
  await adoptVaultKey(vk, gen)
  const s = requireSession()

  const identity = generateX25519KeyPair()
  const identityIv = randomBytes(AES_GCM_IV_LENGTH)
  let vkIdentity: Bytes | null = null
  let identityCt: Bytes
  let serverWrap: VaultDeviceWrap | undefined
  try {
    vkIdentity = await deriveVkIdentity(s)
    identityCt = await aesGcmEncrypt(vkIdentity, identityIv, identity.secretKey)
    if (opts.serverKey) {
      const wrapped = await wrapVaultKeyForDevice(vk, fromBase64Url(opts.serverKey.pub))
      serverWrap = {
        alg: 'X25519-HKDF-A256GCM',
        pub: opts.serverKey.pub,
        epk: wrapped.epk,
        iv: wrapped.iv,
        ct: wrapped.ct,
        label: 'Server',
        kind: 'server',
        keyId: opts.serverKey.kid,
        createdAt: new Date().toISOString(),
      }
    }
  } finally {
    if (vkIdentity) zeroize(vkIdentity)
    zeroize(identity.secretKey)
    zeroize(vk)
    zeroize(recovery.bytes)
  }

  const vault: Omit<VaultFile, 'rev'> = {
    version: 1,
    gen,
    kdf: { alg: 'argon2id', ...DEFAULT_ARGON2_PARAMS, salt: toBase64Url(salt) },
    kekSource,
    enrollment: { state: kekSource === 'login-password' ? 'done' : 'running' },
    wraps: {
      password: { alg: 'AES-KW', ct: toBase64Url(passwordWrapCt), createdAt: new Date().toISOString() },
      recovery: { alg: 'AES-KW', ct: toBase64Url(recoveryWrapCt), createdAt: new Date().toISOString() },
      devices: {},
      ...(serverWrap ? { server: serverWrap } : {}),
    },
    identity: {
      x25519Pub: toBase64Url(identity.publicKey),
      wrappedPriv: { iv: toBase64Url(identityIv), ct: toBase64Url(identityCt) },
    },
    ...(serverWrap ? { access: 'server-managed' as const } : {}),
  }

  setLockState('unlocked')
  return { vault, recoveryKey: recovery.formatted, authProof }
}

export interface PasswordChangePayload {
  authProofOld: string
  authProofNew: string
  kdf: VaultFile['kdf']
  passwordWrap: VaultFile['wraps']['password']
}

/**
 * Prepares a password change for a `login-password` account: rewraps the
 * Vault Key under a fresh salt/KEK and derives both the old and new
 * `authProof`, without touching this session's lock state (it independently
 * re-derives everything from `oldPassword` against `vault`'s existing wrap,
 * so it works whether or not the caller is currently unlocked).
 *
 * Returns the payload for `PUT /api/auth/password`, which the caller sends
 * along with `expectedRev: vault.rev` — that route verifies `authProofOld`
 * itself before accepting the rewrap, so a wrong `oldPassword` here just
 * means the server rejects it, not a locally-thrown error.
 *
 * Only meaningful for `kekSource: 'login-password'` — a `'separate-password'`
 * account (Google, or an opted-out password account) has no `authProof` for
 * the server to check and would change its Vault Password by rewrapping
 * `wraps.password` directly via `PUT /api/vault` instead, with no
 * `.auth.json` involved.
 *
 * @throws {@link WrongPasswordError} if `oldPassword` doesn't unwrap
 *   `vault.wraps.password`.
 */
export async function preparePasswordChange(
  oldPassword: string,
  newPassword: string,
  vault: VaultFile,
): Promise<PasswordChangePayload> {
  const oldSalt = fromBase64Url(vault.kdf.salt)
  const mkOld = await argon2idDerive(oldPassword, oldSalt, {
    m: vault.kdf.m,
    t: vault.kdf.t,
    p: vault.kdf.p,
  })
  let kekOld: Bytes | null = null
  let vk: Bytes
  let authProofOld: string
  try {
    kekOld = await hkdfSha256(mkOld, INFO_KEK)
    const authProofOldBytes = await hkdfSha256(mkOld, INFO_AUTH)
    authProofOld = toBase64Url(authProofOldBytes)
    zeroize(authProofOldBytes)
    vk = await unwrapVaultKey(kekOld, vault.wraps.password.ct, WrongPasswordError)
  } finally {
    zeroize(mkOld)
    if (kekOld) zeroize(kekOld)
  }

  const newSalt = randomBytes(16)
  const mkNew = await argon2idDerive(newPassword, newSalt, DEFAULT_ARGON2_PARAMS)
  let kekNew: Bytes | null = null
  let passwordWrapCt: Bytes
  let authProofNew: string
  try {
    kekNew = await hkdfSha256(mkNew, INFO_KEK)
    passwordWrapCt = await aesKwWrap(kekNew, vk)
    const authProofNewBytes = await hkdfSha256(mkNew, INFO_AUTH)
    authProofNew = toBase64Url(authProofNewBytes)
    zeroize(authProofNewBytes)
  } finally {
    zeroize(mkNew)
    if (kekNew) zeroize(kekNew)
    zeroize(vk)
  }

  return {
    authProofOld,
    authProofNew,
    kdf: { alg: 'argon2id', ...DEFAULT_ARGON2_PARAMS, salt: toBase64Url(newSalt) },
    passwordWrap: { alg: 'AES-KW', ct: toBase64Url(passwordWrapCt), createdAt: new Date().toISOString() },
  }
}

export interface SeparatePasswordChangePayload {
  kdf: VaultFile['kdf']
  passwordWrap: VaultFile['wraps']['password']
}

/**
 * Prepares a password change for a `'separate-password'` vault (a Google
 * account, or a password account that opted out of sharing its login
 * password with the vault) — a pure rewrap of `wraps.password` under a
 * fresh salt/KEK, with no `authProof`/`.auth.json` involved at all, unlike
 * {@link preparePasswordChange}. The caller PUTs the result directly via
 * `lib/crypto/vaultFile.ts#updateVaultWithRetry` — there is no
 * `PUT /api/auth/password` step for this path, since the server never
 * verifies anything about this password to begin with.
 *
 * Also used for the mandatory post-recovery password reset: per the design,
 * a successful `unlockWithRecoveryKey` must be followed by setting a new
 * Vault Password before normal use resumes (recovery is not a way to keep
 * using the old, possibly-compromised one) — this is exactly that rewrap,
 * called with the just-recovered `vault` record.
 *
 * @throws {@link WrongPasswordError} if `oldPassword` doesn't unwrap
 *   `vault.wraps.password`. (For the post-recovery case, callers that
 *   already hold VK from a live session — see `startPasswordChangeFromSession`
 *   below — should prefer that instead, since the user may not remember an
 *   old password at all if they're here because they forgot it.)
 */
export async function prepareSeparatePasswordChange(
  oldPassword: string,
  newPassword: string,
  vault: VaultFile,
): Promise<SeparatePasswordChangePayload> {
  const oldSalt = fromBase64Url(vault.kdf.salt)
  const mkOld = await argon2idDerive(oldPassword, oldSalt, { m: vault.kdf.m, t: vault.kdf.t, p: vault.kdf.p })
  let kekOld: Bytes | null = null
  let vk: Bytes
  try {
    kekOld = await hkdfSha256(mkOld, INFO_KEK)
    vk = await unwrapVaultKey(kekOld, vault.wraps.password.ct, WrongPasswordError)
  } finally {
    zeroize(mkOld)
    if (kekOld) zeroize(kekOld)
  }
  try {
    return await rewrapPasswordFromRawVk(vk, newPassword)
  } finally {
    zeroize(vk)
  }
}

/**
 * The post-recovery counterpart to {@link unlockWithRecoveryKey}: unwraps VK
 * from the recovery key, immediately rewraps it under a brand-new password,
 * and adopts the result into the session — all in one call, so raw VK bytes
 * never have to survive a round-trip through UI state between "unlock" and
 * "now set a new password" (they can't: once adopted, {@link adoptVaultKey}'s
 * non-extractable import makes VK's raw bytes unrecoverable, by design —
 * the same constraint that shapes {@link trustThisDeviceWithPassword}).
 *
 * This is the only correct way to fulfil the design's recovery rule
 * ("recovery is not a way to keep using the old password" — AGENTS.md §3f):
 * the caller's form must collect the recovery key *and* the new password
 * together, not sequentially, and this function is what makes that atomic.
 *
 * Does not rotate the recovery key itself — offering that as a follow-up
 * step is the caller's choice, not this function's.
 *
 * @throws {@link WrongRecoveryKeyError} if `recoveryKeyInput` doesn't unwrap
 *   `vault.wraps.recovery`. The session is left locked, exactly like a
 *   failed {@link unlockWithRecoveryKey}.
 */
export async function unlockWithRecoveryKeyAndSetPassword(
  recoveryKeyInput: string,
  vault: VaultFile,
  newPassword: string,
): Promise<SeparatePasswordChangePayload> {
  if (!vault.wraps.recovery) throw new WrongRecoveryKeyError()
  setLockState('unlocking')
  try {
    const recoveryBytes = normalizeRecoveryKeyInput(recoveryKeyInput)
    let recoveryWrap: Bytes | null = null
    let vk: Bytes
    try {
      recoveryWrap = await hkdfSha256(recoveryBytes, INFO_RECOVERY)
      vk = await unwrapVaultKey(recoveryWrap, vault.wraps.recovery.ct, WrongRecoveryKeyError)
    } finally {
      zeroize(recoveryBytes)
      if (recoveryWrap) zeroize(recoveryWrap)
    }
    let payload: SeparatePasswordChangePayload
    try {
      payload = await rewrapPasswordFromRawVk(vk, newPassword)
      await adoptVaultKey(vk, vault.gen)
    } finally {
      zeroize(vk)
    }
    setLockState('unlocked')
    return payload
  } catch (err) {
    setLockState('locked')
    throw err
  }
}

export interface LoginRecoveryPayload {
  authProofNew: string
  kdf: VaultFile['kdf']
  passwordWrap: VaultFile['wraps']['password']
  expectedRev: number
  /** MAC proving possession of the Vault Key — see `lib/crypto/recoverProof.ts`. */
  proof: string
}

/**
 * Resets a `login-password` account's password using its recovery key, for a
 * user who may be signed out and has forgotten the password (Phase 3.5).
 *
 * Unwraps `VK` from the recovery key, recovers the vault's identity private
 * key with it, and answers the server's challenge with a MAC over the exact
 * change being requested. Derives the new `KEK` and the new `authProof` from a
 * **single** `MK`, so the login credential and the key wrap can't disagree.
 * Leaves the session unlocked on success.
 *
 * Unlike {@link unlockWithRecoveryKeyAndSetPassword} this never touches
 * `.vault.json` itself: the returned payload goes to `POST /api/auth/recover`,
 * which updates the vault and the login credential together. **If that request
 * fails, the caller must call {@link lock}** — the session must not stay
 * unlocked on a recovery the server rejected.
 *
 * @param email - lowercased and trimmed; bound into the proof.
 * @throws {@link WrongRecoveryKeyError} if the recovery key doesn't unwrap the
 *   challenge's `recoveryCt` or doesn't recover the vault's identity key —
 *   which is also what a decoy challenge for an unknown email produces. The
 *   session is left locked.
 */
export async function recoverLoginPassword(
  email: string,
  recoveryKeyInput: string,
  challenge: AuthRecoverChallengeResponse,
  newPassword: string,
): Promise<LoginRecoveryPayload> {
  setLockState('unlocking')
  let recoveryBytes: Bytes | null = null
  let recoveryWrap: Bytes | null = null
  let vk: Bytes | null = null
  let vkIdn: Bytes | null = null
  let identityPriv: Bytes | null = null
  let shared: Bytes | null = null
  try {
    recoveryBytes = normalizeRecoveryKeyInput(recoveryKeyInput)
    recoveryWrap = await hkdfSha256(recoveryBytes, INFO_RECOVERY)
    vk = await unwrapVaultKey(recoveryWrap, challenge.vault.recoveryCt, WrongRecoveryKeyError)

    const { identity } = challenge.vault
    try {
      vkIdn = await hkdfSha256(vk, INFO_IDENTITY)
      identityPriv = await aesGcmDecrypt(
        vkIdn,
        fromBase64Url(identity.wrappedPriv.iv),
        fromBase64Url(identity.wrappedPriv.ct),
      )
    } catch {
      throw new WrongRecoveryKeyError()
    }
    // A key that decrypts but doesn't match the public half means the
    // challenge's identity record isn't this vault's — treat it as a failure
    // rather than sign a proof the server can't verify.
    if (!constantTimeEqual(x25519PublicKeyFrom(identityPriv), fromBase64Url(identity.x25519Pub))) {
      throw new WrongRecoveryKeyError()
    }

    const rewrapped = await rewrapLoginPasswordFromRawVk(vk, newPassword)

    shared = x25519SharedSecret(identityPriv, fromBase64Url(challenge.ephPub))
    const proof = await computeRecoverProof(shared, {
      email,
      challengeId: challenge.challengeId,
      expiresAt: challenge.expiresAt,
      authProofNew: rewrapped.authProofNew,
      kdfSalt: rewrapped.kdf.salt,
      passwordWrapCt: rewrapped.passwordWrap.ct,
      expectedRev: challenge.vault.rev,
    })

    await adoptVaultKey(vk, challenge.vault.gen)
    setLockState('unlocked')
    return {
      authProofNew: rewrapped.authProofNew,
      kdf: rewrapped.kdf,
      passwordWrap: rewrapped.passwordWrap,
      expectedRev: challenge.vault.rev,
      proof,
    }
  } catch (err) {
    setLockState('locked')
    throw err
  } finally {
    for (const b of [recoveryBytes, recoveryWrap, vk, vkIdn, identityPriv, shared]) {
      if (b) zeroize(b)
    }
  }
}

/** Like {@link rewrapPasswordFromRawVk}, but also derives `authProof` from the same `MK` for a login-password account. */
async function rewrapLoginPasswordFromRawVk(
  vk: Bytes,
  newPassword: string,
): Promise<SeparatePasswordChangePayload & { authProofNew: string }> {
  const newSalt = randomBytes(16)
  const mkNew = await argon2idDerive(newPassword, newSalt, DEFAULT_ARGON2_PARAMS)
  let kekNew: Bytes | null = null
  try {
    kekNew = await hkdfSha256(mkNew, INFO_KEK)
    const passwordWrapCt = await aesKwWrap(kekNew, vk)
    const authProofBytes = await hkdfSha256(mkNew, INFO_AUTH)
    const authProofNew = toBase64Url(authProofBytes)
    zeroize(authProofBytes)
    return {
      kdf: { alg: 'argon2id', ...DEFAULT_ARGON2_PARAMS, salt: toBase64Url(newSalt) },
      passwordWrap: { alg: 'AES-KW', ct: toBase64Url(passwordWrapCt), createdAt: new Date().toISOString() },
      authProofNew,
    }
  } finally {
    zeroize(mkNew)
    if (kekNew) zeroize(kekNew)
  }
}

/**
 * Admin reset of a server-managed `login-password` account (`/reset`): given
 * the raw Vault Key the server handed back for a valid reset token, wraps it
 * under a fresh salt and KEK for `newPassword` and derives the new `authProof`
 * from the same `MK`. The new password never leaves this browser. `vk` is
 * zeroed before returning.
 */
export async function prepareAdminReset(
  vk: Bytes,
  newPassword: string,
): Promise<SeparatePasswordChangePayload & { authProofNew: string }> {
  try {
    return await rewrapLoginPasswordFromRawVk(vk, newPassword)
  } finally {
    zeroize(vk)
  }
}

/** Shared by both password-change paths: wraps `vk` under a freshly salted KEK for `newPassword`. */
async function rewrapPasswordFromRawVk(vk: Bytes, newPassword: string): Promise<SeparatePasswordChangePayload> {
  const newSalt = randomBytes(16)
  const mkNew = await argon2idDerive(newPassword, newSalt, DEFAULT_ARGON2_PARAMS)
  let kekNew: Bytes | null = null
  try {
    kekNew = await hkdfSha256(mkNew, INFO_KEK)
    const passwordWrapCt = await aesKwWrap(kekNew, vk)
    return {
      kdf: { alg: 'argon2id', ...DEFAULT_ARGON2_PARAMS, salt: toBase64Url(newSalt) },
      passwordWrap: { alg: 'AES-KW', ct: toBase64Url(passwordWrapCt), createdAt: new Date().toISOString() },
    }
  } finally {
    zeroize(mkNew)
    if (kekNew) zeroize(kekNew)
  }
}

// ---------------------------------------------------------------------------
// Note content — the primary feature-code entry point
// ---------------------------------------------------------------------------

/**
 * Encrypts `plaintext` into an on-disk envelope for `path`, using the
 * current session's Vault Key.
 *
 * Callers never manage the envelope id themselves — `path` is looked up in
 * `lib/crypto/recordIds.ts`, which returns the id an existing envelope for
 * this path was last observed to carry (via {@link decryptNote} or a direct
 * `observeRecordId` call), or mints and remembers a fresh one the first time
 * a path is encrypted. This is what lets every boundary point that saves a
 * note — the editor's autosave, the sync loop's push, an offline queued
 * create — agree on the same stable id without passing it around.
 *
 * @throws {@link VaultLockedError} if called while locked.
 */
export async function encryptNote(plaintext: string, path: string): Promise<string> {
  const s = requireSession()
  const vkWrap = await deriveVkWrap(s)
  try {
    const id = getOrCreateRecordId(path)
    return await encryptNoteRecord(plaintext, vkWrap, { id, gen: s.gen })
  } finally {
    zeroize(vkWrap)
  }
}

/**
 * Decrypts an on-disk envelope for `path` using the current session's Vault
 * Key, and records the envelope's id against `path` in
 * `lib/crypto/recordIds.ts` so a later {@link encryptNote} call for the same
 * path reuses it rather than minting a new one.
 *
 * @throws {@link VaultLockedError} if called while locked. Throws whatever
 *   `lib/crypto/records.ts#decryptNote` throws for a malformed envelope, a
 *   wrong-generation record, or tampering.
 */
export async function decryptNote(envelope: string, path: string): Promise<string> {
  const s = requireSession()
  const vkWrap = await deriveVkWrap(s)
  try {
    const plaintext = await decryptNoteRecord(envelope, vkWrap)
    observeRecordId(path, decodeEnvelope(envelope).header.id)
    return plaintext
  } finally {
    zeroize(vkWrap)
  }
}

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

export interface EncryptedAttachmentUpload {
  ciphertext: Bytes
  /** Everything `.media.json` needs to store alongside the entry — see `lib/media.ts#MediaEntry`. */
  meta: {
    /** base64url AES-KW(VK_wrap, AK) — mirrors how a note's Record Key is wrapped. */
    wrappedKey: string
    noncePrefix: string
    chunkSize: number
    plaintextSize: number
    gen: number
  }
}

/**
 * Encrypts a file for upload: generates a fresh Attachment Key, chunk-
 * encrypts `plaintext` under it (`lib/crypto/attachments.ts`), and wraps the
 * key under this session's `VK_wrap` — the same AES-KW pattern
 * {@link encryptNote} uses for a note's Record Key, so the Vault Key itself
 * never leaves this module.
 *
 * `mediaId` should be the id the upload will be stored under (the server
 * assigns this — `lib/photoNote.ts#saveMediaFile` mints a UUID before
 * writing — so in practice this is called with an id the caller generated
 * client-side and also sends to the server, not one read back after the
 * fact; see `hooks/useMediaUpload.ts`).
 *
 * @throws {@link VaultLockedError} if called while locked.
 */
export async function encryptAttachmentUpload(plaintext: Bytes, mediaId: string): Promise<EncryptedAttachmentUpload> {
  const s = requireSession()
  const ak = randomBytes(32)
  let vkWrap: Bytes | null = null
  try {
    const encrypted = await encryptAttachmentRecord(plaintext, ak, mediaId)
    vkWrap = await deriveVkWrap(s)
    const wrappedKeyBytes = await aesKwWrap(vkWrap, ak)
    return {
      ciphertext: encrypted.ciphertext,
      meta: {
        wrappedKey: toBase64Url(wrappedKeyBytes),
        noncePrefix: toBase64Url(encrypted.noncePrefix),
        chunkSize: PLAINTEXT_CHUNK_SIZE,
        plaintextSize: encrypted.plaintextSize,
        gen: s.gen,
      },
    }
  } finally {
    zeroize(ak)
    if (vkWrap) zeroize(vkWrap)
  }
}

/**
 * Decrypts a downloaded attachment: unwraps its Attachment Key under this
 * session's `VK_wrap`, then chunk-decrypts `ciphertext`.
 *
 * Note `meta.chunkSize` is recorded for forward compatibility (so a future
 * change to {@link PLAINTEXT_CHUNK_SIZE} doesn't strand attachments encrypted
 * under the old size) but isn't actually consulted yet — `lib/crypto/attachments.ts`
 * always decrypts against its current constant. Nothing in this phase
 * changes that constant, so it's a documented gap rather than a live bug.
 *
 * @throws {@link VaultLockedError} if called while locked. Throws whatever
 *   `lib/crypto/attachments.ts#decryptAttachment` throws for a wrong key,
 *   tampering, or truncation.
 */
export async function decryptAttachmentDownload(
  ciphertext: Bytes,
  meta: AttachmentMeta & { wrappedKey: string },
  mediaId: string,
): Promise<Bytes> {
  const s = requireSession()
  const vkWrap = await deriveVkWrap(s)
  let ak: Bytes | null = null
  try {
    ak = await unwrapVaultKey(vkWrap, meta.wrappedKey, AttachmentWrongKeyError)
    return await decryptAttachmentRecord(ciphertext, ak, meta, mediaId)
  } finally {
    zeroize(vkWrap)
    if (ak) zeroize(ak)
  }
}

// ---------------------------------------------------------------------------
// Vault Key rotation
// ---------------------------------------------------------------------------
//
// Rotation replaces VK with a brand-new one and rewraps everything under it:
// every note's Record Key, every attachment's Attachment Key, the identity
// private key, and every credential (password, a fresh recovery key, every
// device kept). It's resumable and the vault stays fully readable throughout
// — each rewritten note is independently valid the moment it's PUT, and a
// reader that hasn't seen the new `gen` yet simply can't read notes already
// rotated (the same "wrong generation, decrypt fails closed" behavior as
// any other wrong key), rather than there being a "half-rotated" broken
// state. The caller (a Settings wizard) walks the file tree, calls
// {@link rewrapNoteForRotation} per note, then {@link finishRotation} once,
// then PUTs the result.
//
// **Deviation from the plan's literal description, found while implementing
// this phase:** the design doc describes rotation as "only the `rk:` header
// field changes — note bodies are never re-encrypted, so ciphertext is
// byte-identical before and after." That isn't achievable with the envelope
// format this codebase actually shipped in Phase 1: `records.ts` binds the
// **entire header** — including `rk` and `gen` — into the AEAD's additional
// authenticated data (`canonicalHeader()`), specifically so the server can't
// tamper with any header field undetectably. Changing `rk`/`gen` therefore
// necessarily invalidates the existing body ciphertext's authentication tag;
// there is no way to swap only the header and keep the same tag valid. The
// alternative — excluding `rk`/`gen` from the AAD so they could be swapped
// freely — would remove tamper-evidence from exactly the fields most worth
// protecting, for a performance win that doesn't matter (AES-GCM encryption
// of a typical note body costs microseconds). So rotation here fully
// decrypts and re-encrypts each note's body under a fresh Record Key, IV,
// and the new `gen` — the *envelope bytes* change, but the plan's actual
// goals (cheap, resumable, one PUT per note, old-generation access revoked)
// all still hold exactly as described. Attachments are unaffected by this:
// their chunk AAD binds only `mediaId:index:totalChunks`, never the wrapped
// key, so an attachment really is a metadata-only rewrap with zero
// ciphertext changes, exactly as the plan describes.

export interface RotationSession {
  /** VK_wrap for the CURRENT (pre-rotation) Vault Key — decrypts existing records. */
  oldVkWrap: Bytes
  /** Raw bytes of the brand-new Vault Key. Zeroized by {@link endRotation}. */
  newVk: Bytes
  /** VK_wrap for the new Vault Key — encrypts rewrapped records. */
  newVkWrap: Bytes
  oldGen: number
  newGen: number
}

/**
 * Begins a rotation: generates a fresh VK and derives its `VK_wrap`, without
 * adopting it into the session yet — the current session's VK stays live
 * throughout the walk, since every note not yet processed still needs it.
 *
 * @throws {@link VaultLockedError} if called while locked.
 */
export async function startRotation(): Promise<RotationSession> {
  const s = requireSession()
  const oldVkWrap = await deriveVkWrap(s)
  const newVk = randomBytes(32)
  const newVkHkdfKey = await importHkdfKey(newVk)
  const newVkWrap = await hkdfExpand(newVkHkdfKey, INFO_WRAP, 32)
  return { oldVkWrap, newVk, newVkWrap, oldGen: s.gen, newGen: s.gen + 1 }
}

/** Zeroizes every raw-key field of a rotation session. Call once the rotation is complete or abandoned. */
export function endRotation(rot: RotationSession): void {
  zeroize(rot.oldVkWrap)
  zeroize(rot.newVk)
  zeroize(rot.newVkWrap)
}

/**
 * Fully decrypts and re-encrypts one note's envelope under the new Vault
 * Key — see this section's doc comment for why the body ciphertext changes
 * even though only the key generation logically did. The note's stable id
 * is preserved.
 *
 * Resumability is the caller's responsibility: before calling this, check
 * whether the note's *current* server content already has `header.gen ===
 * rot.newGen` (via `decodeEnvelope`) and skip it if so — this function
 * always does the work unconditionally.
 */
export async function rewrapNoteForRotation(envelope: string, rot: RotationSession): Promise<string> {
  const { header } = decodeEnvelope(envelope)
  const plaintext = await decryptNoteRecord(envelope, rot.oldVkWrap)
  return encryptNoteRecord(plaintext, rot.newVkWrap, { id: header.id, gen: rot.newGen })
}

/**
 * Rewraps one attachment's Attachment Key under the new Vault Key — no
 * ciphertext blob involved (see this section's doc comment). Returns the
 * fields to merge into that entry's `MediaEntry.encryption` via
 * `PATCH /api/media` (`wrappedKey` and `gen`; `noncePrefix`/`chunkSize`/
 * `plaintextSize` are unchanged and should be carried over as-is).
 */
export async function rewrapAttachmentForRotation(
  wrappedKeyOld: string,
  rot: RotationSession,
): Promise<{ wrappedKey: string; gen: number }> {
  const ak = await unwrapVaultKey(rot.oldVkWrap, wrappedKeyOld, AttachmentWrongKeyError)
  try {
    const wrapped = await aesKwWrap(rot.newVkWrap, ak)
    return { wrappedKey: toBase64Url(wrapped), gen: rot.newGen }
  } finally {
    zeroize(ak)
  }
}

export interface FinishRotationResult {
  gen: number
  wraps: VaultFile['wraps']
  identity: VaultFile['identity']
  /** Hyphen-grouped, freshly generated — show this to the user exactly once, same as vault creation. */
  recoveryKey: string
}

/**
 * Completes a rotation: rewraps the identity private key, wraps the new VK
 * under a fresh KEK derived from `currentPassword` (the password itself
 * isn't changing — same salt, new key generation only) and under a brand
 * new recovery key, and rewraps it to every device in `devicesToKeep` using
 * only that device's already-public key from its existing wrap (no
 * round-trip to the device itself is needed — see this section's doc
 * comment). Adopts the new VK into the session on success.
 *
 * Call this only after every note and attachment has been rewrapped via
 * {@link rewrapNoteForRotation}/{@link rewrapAttachmentForRotation} and
 * saved — this is the point of no return: the returned `wraps`/`identity`
 * are what the caller PUTs to `.vault.json` (bumping `gen`), after which
 * `rot.oldVkWrap` can no longer decrypt anything new.
 *
 * @throws {@link WrongPasswordError} if `currentPassword` doesn't unwrap
 *   `vault.wraps.password` — checked explicitly before this touches
 *   anything, so a mistyped password fails loudly here rather than silently
 *   producing a `wraps.password` nobody can unlock afterward.
 */
export async function finishRotation(
  rot: RotationSession,
  currentPassword: string,
  vault: VaultFile,
  devicesToKeep: Record<string, VaultDeviceWrap>,
  /**
   * The server's copy to re-make under the new key, in a server-managed vault
   * (its public key comes from the existing copy, like a device's). Omit it to
   * drop the server's access — which is what switching back to zero-knowledge
   * does, and why that switch is followed by a rotation.
   */
  serverToKeep?: VaultDeviceWrap,
): Promise<FinishRotationResult> {
  const s = requireSession()

  // Verify currentPassword against the vault's *existing* wrap before using
  // it to build the new one — see the @throws note above.
  const oldSalt = fromBase64Url(vault.kdf.salt)
  const mkCheck = await argon2idDerive(currentPassword, oldSalt, { m: vault.kdf.m, t: vault.kdf.t, p: vault.kdf.p })
  let kekCheck: Bytes | null = null
  try {
    kekCheck = await hkdfSha256(mkCheck, INFO_KEK)
    const stillValid = await unwrapVaultKey(kekCheck, vault.wraps.password.ct, WrongPasswordError)
    zeroize(stillValid)
  } finally {
    zeroize(mkCheck)
    if (kekCheck) zeroize(kekCheck)
  }

  // 1. Rewrap the identity private key: decrypt under the OLD VK_idn (still
  //    live in the session), re-encrypt under the NEW VK_idn.
  const oldVkIdentity = await deriveVkIdentity(s)
  let identityPriv: Bytes
  try {
    identityPriv = await aesGcmDecrypt(
      oldVkIdentity,
      fromBase64Url(vault.identity.wrappedPriv.iv),
      fromBase64Url(vault.identity.wrappedPriv.ct),
    )
  } finally {
    zeroize(oldVkIdentity)
  }

  const newVkHkdfKey = await importHkdfKey(rot.newVk)
  const newVkIdentity = await hkdfExpand(newVkHkdfKey, INFO_IDENTITY, 32)
  const newIdentityIv = randomBytes(AES_GCM_IV_LENGTH)
  let newIdentityCt: Bytes
  try {
    newIdentityCt = await aesGcmEncrypt(newVkIdentity, newIdentityIv, identityPriv)
  } finally {
    zeroize(identityPriv)
    zeroize(newVkIdentity)
  }

  // 2. Wrap the new VK under a fresh KEK from the (now-verified) current
  //    password, keeping the existing salt/params — the password isn't
  //    changing, only which VK it protects.
  const mkPassword = await argon2idDerive(currentPassword, oldSalt, {
    m: vault.kdf.m,
    t: vault.kdf.t,
    p: vault.kdf.p,
  })
  let kekPassword: Bytes | null = null
  let passwordWrapCt: Bytes
  try {
    kekPassword = await hkdfSha256(mkPassword, INFO_KEK)
    passwordWrapCt = await aesKwWrap(kekPassword, rot.newVk)
  } finally {
    zeroize(mkPassword)
    if (kekPassword) zeroize(kekPassword)
  }

  // 3. Wrap the new VK under a brand-new recovery key — rotation invalidates
  //    the old one, same as it invalidates old device access; the user
  //    should be shown this exactly like at vault creation.
  const recovery = generateRecoveryKey()
  let recoveryWrap: Bytes | null = null
  let recoveryWrapCt: Bytes
  try {
    recoveryWrap = await hkdfSha256(recovery.bytes, INFO_RECOVERY)
    recoveryWrapCt = await aesKwWrap(recoveryWrap, rot.newVk)
  } finally {
    zeroize(recovery.bytes)
    if (recoveryWrap) zeroize(recoveryWrap)
  }

  // 4. Rewrap the new VK to every device being kept, using only its already
  //    public `pub` field — no device round-trip needed.
  const newDeviceWraps: Record<string, VaultDeviceWrap> = {}
  for (const [deviceId, oldWrap] of Object.entries(devicesToKeep)) {
    const result = await wrapVaultKeyForDevice(rot.newVk, fromBase64Url(oldWrap.pub))
    newDeviceWraps[deviceId] = {
      alg: 'X25519-HKDF-A256GCM',
      pub: oldWrap.pub,
      epk: result.epk,
      iv: result.iv,
      ct: result.ct,
      label: oldWrap.label,
      kind: oldWrap.kind,
      keyId: oldWrap.keyId,
      createdAt: oldWrap.createdAt,
      lastSeenAt: oldWrap.lastSeenAt,
    }
  }

  let newServerWrap: VaultDeviceWrap | undefined
  if (serverToKeep) {
    const result = await wrapVaultKeyForDevice(rot.newVk, fromBase64Url(serverToKeep.pub))
    newServerWrap = { ...serverToKeep, epk: result.epk, iv: result.iv, ct: result.ct }
  }

  await adoptVaultKey(rot.newVk, rot.newGen)

  return {
    gen: rot.newGen,
    wraps: {
      password: { alg: 'AES-KW', ct: toBase64Url(passwordWrapCt), createdAt: new Date().toISOString() },
      recovery: { alg: 'AES-KW', ct: toBase64Url(recoveryWrapCt), createdAt: new Date().toISOString() },
      devices: newDeviceWraps,
      ...(newServerWrap ? { server: newServerWrap } : {}),
    },
    identity: {
      x25519Pub: vault.identity.x25519Pub,
      wrappedPriv: { iv: toBase64Url(newIdentityIv), ct: toBase64Url(newIdentityCt) },
    },
    recoveryKey: recovery.formatted,
  }
}

// ---------------------------------------------------------------------------
// Auto-lock
// ---------------------------------------------------------------------------

let autoLockTimer: ReturnType<typeof setTimeout> | null = null
let autoLockTimeoutMs: number | null = null

/** Arms (or re-arms with a new timeout) the idle auto-lock timer. */
export function armAutoLock(timeoutMs: number): void {
  autoLockTimeoutMs = timeoutMs
  resetAutoLockTimer()
}

export function disarmAutoLock(): void {
  autoLockTimeoutMs = null
  if (autoLockTimer !== null) {
    clearTimeout(autoLockTimer)
    autoLockTimer = null
  }
}

/** Call on user activity (keystroke, click, …) to push the auto-lock deadline out. */
export function touchActivity(): void {
  if (autoLockTimeoutMs !== null) resetAutoLockTimer()
}

function resetAutoLockTimer(): void {
  if (autoLockTimer !== null) clearTimeout(autoLockTimer)
  if (autoLockTimeoutMs === null) return
  autoLockTimer = setTimeout(lock, autoLockTimeoutMs)
}
