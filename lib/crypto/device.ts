/**
 * This device's own trusted-device identity — an X25519 keypair whose
 * private half lives only in this browser's IndexedDB, as a genuinely
 * non-extractable `CryptoKey` (see `lib/db.ts`'s module doc and
 * `lib/crypto/primitives.ts`'s native-X25519 section for why that requires
 * native WebCrypto rather than the `@noble/curves` math used elsewhere in
 * `lib/crypto/`).
 *
 * This module only manages the *local* half of a device wrap — generating
 * and persisting the keypair, and computing the shared secret needed to
 * unwrap the Vault Key from a `VaultDeviceWrap` the server hands back.
 * Creating that wrap in the first place (which needs the live Vault Key) is
 * `lib/crypto/keyring.ts#createDeviceWrap`'s job; this module never touches
 * VK or session state.
 */

import { openDB } from '@/lib/db'
import {
  exportNativeX25519PublicKey,
  generateNativeX25519KeyPair,
  importNativeX25519PublicKey,
  nativeX25519SharedSecret,
  type Bytes,
} from './primitives'

const STORE_NAME = 'vault'
const RECORD_KEY = 'devicePrivateKey'

interface DeviceKeyRecord {
  key: typeof RECORD_KEY
  deviceId: string
  privateKey: CryptoKey
  /**
   * Raw public key bytes, captured at generation time. WebCrypto has no
   * "derive the public key from this private CryptoKey" operation for
   * X25519 — the public key only ever exists as a separate object handed
   * back once, by `generateKey()` — so it has to be stored alongside the
   * private key up front rather than recomputed on demand.
   */
  publicKey: Bytes
}

async function getRecord(): Promise<DeviceKeyRecord | undefined> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get(RECORD_KEY)
    req.onsuccess = () => resolve(req.result as DeviceKeyRecord | undefined)
    req.onerror = () => reject(req.error)
  })
}

async function putRecord(record: DeviceKeyRecord): Promise<void> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).put(record)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
  })
}

export interface DeviceIdentity {
  deviceId: string
  privateKey: CryptoKey
  publicKey: Bytes
}

/**
 * Returns this browser's device identity, generating and persisting one on
 * first use. Stable across reloads — a second call in the same browser
 * profile returns the exact same keypair, which is what lets a
 * `VaultDeviceWrap` created for this device keep working after a refresh.
 */
export async function getOrCreateDeviceIdentity(): Promise<DeviceIdentity> {
  const existing = await getRecord()
  if (existing) {
    return { deviceId: existing.deviceId, privateKey: existing.privateKey, publicKey: existing.publicKey }
  }

  const pair = await generateNativeX25519KeyPair()
  const publicKey = await exportNativeX25519PublicKey(pair.publicKey)
  const deviceId = crypto.randomUUID()
  await putRecord({ key: RECORD_KEY, deviceId, privateKey: pair.privateKey, publicKey })
  return { deviceId, privateKey: pair.privateKey, publicKey }
}

export async function hasDeviceIdentity(): Promise<boolean> {
  return (await getRecord()) !== undefined
}

/**
 * Returns this browser's device identity if one has already been created,
 * `undefined` otherwise — unlike {@link getOrCreateDeviceIdentity}, this
 * never creates one. Used for the silent-unlock check on boot
 * (`store/vaultStore.ts#checkVault`), which must never *register* a device
 * identity just by looking for one — that only happens when the user
 * explicitly opts in via "trust this device".
 */
export async function getDeviceIdentity(): Promise<DeviceIdentity | undefined> {
  const record = await getRecord()
  if (!record) return undefined
  return { deviceId: record.deviceId, privateKey: record.privateKey, publicKey: record.publicKey }
}

/** Removes this device's local identity — called after revoking it, or on "sign out everywhere". */
export async function forgetDeviceIdentity(): Promise<void> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).delete(RECORD_KEY)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
  })
}

/**
 * Computes the ECDH shared secret between this device's private key and a
 * peer's raw public key (an ephemeral key from a `VaultDeviceWrap`) — the
 * local half of unwrapping a device wrap. The caller (`keyring.ts`) runs
 * this through HKDF and AES-GCM to recover the Vault Key.
 */
export async function deviceSharedSecret(privateKey: CryptoKey, peerPublicKeyRaw: Bytes): Promise<Bytes> {
  const peerPublicKey = await importNativeX25519PublicKey(peerPublicKeyRaw)
  return nativeX25519SharedSecret(privateKey, peerPublicKey)
}
