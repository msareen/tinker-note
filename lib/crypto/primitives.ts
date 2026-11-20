/**
 * Low-level cryptographic building blocks for the zero-knowledge vault.
 *
 * Everything here operates on raw `Uint8Array`s and thin wrappers around the
 * browser's own WebCrypto (`crypto.subtle`) plus two small, audited
 * libraries — `hash-wasm` for Argon2id (WebCrypto has no memory-hard KDF) and
 * `@noble/curves` for X25519 (WebCrypto's X25519 support is still uneven
 * across browsers). Everything else — AES-GCM, AES-KW, HKDF, secure random —
 * is native WebCrypto, per the design's preference for established
 * primitives over anything home-grown.
 *
 * This module is deliberately dumb: no key lifetime management, no vault
 * concepts, no persistence. `lib/crypto/keyring.ts` owns what a key *means*
 * and how long it lives; this module only knows how to derive, wrap and
 * encrypt bytes.
 */

import { argon2id as argon2idHash } from 'hash-wasm'
import { x25519 } from '@noble/curves/ed25519.js'

/**
 * TypeScript 5.7+ parameterizes `Uint8Array` over its backing buffer type
 * (`Uint8Array<ArrayBufferLike>` by default), but WebCrypto's `BufferSource`
 * only accepts the `ArrayBuffer`-backed form — not the `SharedArrayBuffer`-
 * inclusive default. Every function boundary in this module that flows into
 * `crypto.subtle` uses this alias instead of a bare `Uint8Array` so callers
 * get a type WebCrypto actually accepts, and to keep that annotation from
 * needing to be repeated at every call site.
 */
export type Bytes = Uint8Array<ArrayBuffer>

// ---------------------------------------------------------------------------
// Random bytes
// ---------------------------------------------------------------------------

export function randomBytes(length: number): Bytes {
  return crypto.getRandomValues(new Uint8Array(length))
}

// ---------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------

const B64URL_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const B64URL_LOOKUP: Record<string, number> = Object.fromEntries(
  [...B64URL_CHARS].map((c, i) => [c, i]),
)

/**
 * Encodes to base64url with no padding. Deliberately not `Buffer`-based —
 * this module runs in the browser, where `Buffer` isn't guaranteed to exist —
 * and not `btoa`-based, since `btoa` operates on a string of code units
 * rather than bytes, which is a common source of encoding bugs.
 */
export function toBase64Url(bytes: Bytes): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = bytes[i + 1]
    const b2 = bytes[i + 2]
    out += B64URL_CHARS[b0 >> 2]
    out += B64URL_CHARS[((b0 & 0x03) << 4) | (b1 === undefined ? 0 : b1 >> 4)]
    if (b1 !== undefined) {
      out += B64URL_CHARS[((b1 & 0x0f) << 2) | (b2 === undefined ? 0 : b2 >> 6)]
    }
    if (b2 !== undefined) {
      out += B64URL_CHARS[b2 & 0x3f]
    }
  }
  return out
}

export function fromBase64Url(s: string): Bytes {
  const bytes: number[] = []
  let buffer = 0
  let bits = 0
  for (const ch of s) {
    const val = B64URL_LOOKUP[ch]
    if (val === undefined) throw new Error(`invalid base64url character: ${JSON.stringify(ch)}`)
    buffer = (buffer << 6) | val
    bits += 6
    if (bits >= 8) {
      bits -= 8
      bytes.push((buffer >> bits) & 0xff)
    }
  }
  return new Uint8Array(bytes)
}

export function utf8ToBytes(s: string): Bytes {
  return new TextEncoder().encode(s)
}

export function bytesToUtf8(b: Bytes): string {
  // `ignoreBOM: true` keeps a leading U+FEFF in the output. The default
  // *strips* it, so a note that began with a byte-order mark would decrypt to
  // different bytes than were encrypted — invisible in the editor, but it
  // breaks the byte-for-byte round trip "Disable encryption" promises.
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(b)
}

// ---------------------------------------------------------------------------
// Constant-time comparison and best-effort zeroization
// ---------------------------------------------------------------------------

/** Constant-time equality — length is not secret, so a length mismatch may short-circuit. */
export function constantTimeEqual(a: Bytes, b: Bytes): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

/**
 * Overwrites a buffer with zeros in place.
 *
 * Best-effort only: JS gives no guarantee the JIT hasn't copied the bytes
 * elsewhere, or that a `CryptoKey` derived from them can be scrubbed at all
 * (non-extractable `CryptoKey`s are opaque to script by design — see
 * `lib/crypto/keyring.ts`). This closes the easy, common case: a raw key
 * buffer sitting in a local variable after its one use.
 */
export function zeroize(bytes: Bytes): void {
  bytes.fill(0)
}

// ---------------------------------------------------------------------------
// Argon2id — Vault Password -> master key material
// ---------------------------------------------------------------------------

export interface Argon2Params {
  /** Memory cost in KiB (e.g. 65536 = 64 MiB). */
  m: number
  /** Time cost (iterations). */
  t: number
  /** Parallelism. */
  p: number
}

/** The default parameters this design uses for new vaults. */
export const DEFAULT_ARGON2_PARAMS: Argon2Params = { m: 65536, t: 3, p: 1 }

/**
 * Derives master key material (`MK`) from a password and salt.
 *
 * `MK` is never stored; callers immediately derive purpose-specific subkeys
 * from it (see `lib/crypto/keyring.ts`) and zeroize the returned buffer.
 */
export async function argon2idDerive(
  password: string,
  salt: Bytes,
  params: Argon2Params = DEFAULT_ARGON2_PARAMS,
  outputLength = 32,
): Promise<Bytes> {
  const out = await argon2idHash({
    password: utf8ToBytes(password),
    salt,
    iterations: params.t,
    parallelism: params.p,
    memorySize: params.m,
    hashLength: outputLength,
    outputType: 'binary',
  })
  return out as Bytes
}

// ---------------------------------------------------------------------------
// HKDF — domain-separated subkey derivation
// ---------------------------------------------------------------------------

/**
 * Imports raw bytes as an HKDF input-keying-material key.
 *
 * Always non-extractable — WebCrypto disallows `extractable: true` for
 * HKDF/PBKDF2 imports outright (they're key-derivation-only algorithms), so
 * this happens to line up exactly with what the design wants anyway: once
 * the Vault Key is imported here, it can never be exported back to raw bytes
 * by script again, for the rest of the session.
 */
export async function importHkdfKey(ikm: Bytes): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
}

/**
 * HKDF-Expand (RFC 5869) with SHA-256, from an already-imported base key.
 *
 * `info` is the domain-separation label — see the `tnk.v1.*` labels in
 * `lib/crypto/keyring.ts`. Different labels are what makes it safe for the
 * server to hold `authProof` (email/password login) without being able to
 * derive `KEK` from it: inverting HKDF to recover the shared input keying
 * material is what would be required, and HKDF is designed to resist that.
 */
export async function hkdfExpand(
  baseKey: CryptoKey,
  info: string,
  lengthBytes = 32,
  salt: Bytes = new Uint8Array(0),
): Promise<Bytes> {
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info: utf8ToBytes(info) },
    baseKey,
    lengthBytes * 8,
  )
  return new Uint8Array(bits)
}

/**
 * Convenience one-shot HKDF over raw input keying material.
 *
 * Equivalent to {@link importHkdfKey} followed by {@link hkdfExpand} — it
 * exists so a caller deriving a single subkey (e.g. `authProof` during
 * login) doesn't need to juggle an intermediate `CryptoKey`. For deriving
 * *several* subkeys from the same input — the Vault Key's `VK_wrap`,
 * `VK_idn`, `VK_idx` — call {@link importHkdfKey} once and reuse that key
 * with {@link hkdfExpand}, rather than re-importing the input each time.
 */
export async function hkdfSha256(
  ikm: Bytes,
  info: string,
  lengthBytes = 32,
  salt: Bytes = new Uint8Array(0),
): Promise<Bytes> {
  const baseKey = await importHkdfKey(ikm)
  return hkdfExpand(baseKey, info, lengthBytes, salt)
}

/**
 * HMAC-SHA256 — used by the login-password recovery proof
 * (`lib/crypto/recoverProof.ts`) and the server's stateless challenge
 * derivation (`lib/recoverChallenge.ts`).
 */
export async function hmacSha256(key: Bytes, data: Bytes): Promise<Bytes> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data))
}

// ---------------------------------------------------------------------------
// AES-KW — key wrapping (deterministic, no nonce to manage)
// ---------------------------------------------------------------------------

/**
 * Wraps `keyToWrap` under `wrappingKey`, both raw bytes in, wrapped bytes out.
 *
 * Deliberately raw-bytes-in-raw-bytes-out rather than `CryptoKey`-in: this
 * module has no opinion on how long the unwrapped result should live. The
 * caller — typically `lib/crypto/keyring.ts` — decides whether to immediately
 * re-import the result as a non-extractable key and zeroize the raw buffer,
 * or use it briefly and discard it.
 */
export async function aesKwWrap(wrappingKey: Bytes, keyToWrap: Bytes): Promise<Bytes> {
  const wrapper = await crypto.subtle.importKey('raw', wrappingKey, 'AES-KW', false, ['wrapKey'])
  // AES-KW wraps a CryptoKey, not raw bytes, so the key-to-wrap is imported as
  // an ephemeral extractable key purely to carry its bytes through wrapKey()'s
  // export step. The algorithm tag here ('AES-GCM') is arbitrary and doesn't
  // survive into the wrapped output — unwrapKey() below specifies its own.
  const toWrap = await crypto.subtle.importKey('raw', keyToWrap, { name: 'AES-GCM' }, true, ['encrypt'])
  const wrapped = await crypto.subtle.wrapKey('raw', toWrap, wrapper, 'AES-KW')
  return new Uint8Array(wrapped)
}

/** Inverse of {@link aesKwWrap}. Throws if `wrapped` doesn't unwrap under `wrappingKey`. */
export async function aesKwUnwrap(wrappingKey: Bytes, wrapped: Bytes): Promise<Bytes> {
  const wrapper = await crypto.subtle.importKey('raw', wrappingKey, 'AES-KW', false, ['unwrapKey'])
  const unwrapped = await crypto.subtle.unwrapKey(
    'raw',
    wrapped,
    wrapper,
    'AES-KW',
    { name: 'AES-GCM' },
    true,
    ['encrypt', 'decrypt'],
  )
  return new Uint8Array(await crypto.subtle.exportKey('raw', unwrapped))
}

// ---------------------------------------------------------------------------
// AES-GCM — authenticated encryption for note bodies and attachment chunks
// ---------------------------------------------------------------------------

export const AES_GCM_IV_LENGTH = 12

export async function aesGcmEncrypt(
  key: Bytes,
  iv: Bytes,
  plaintext: Bytes,
  aad?: Bytes,
): Promise<Bytes> {
  const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'AES-GCM' }, false, ['encrypt'])
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, ...(aad ? { additionalData: aad } : {}) },
    cryptoKey,
    plaintext,
  )
  return new Uint8Array(ct)
}

/** Throws (tag mismatch, tampering, or wrong key/AAD) rather than returning garbage. */
export async function aesGcmDecrypt(
  key: Bytes,
  iv: Bytes,
  ciphertext: Bytes,
  aad?: Bytes,
): Promise<Bytes> {
  const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'AES-GCM' }, false, ['decrypt'])
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, ...(aad ? { additionalData: aad } : {}) },
    cryptoKey,
    ciphertext,
  )
  return new Uint8Array(pt)
}

// ---------------------------------------------------------------------------
// X25519 — device wraps and user-to-user sharing (the only asymmetric use)
// ---------------------------------------------------------------------------

export interface X25519KeyPair {
  secretKey: Bytes
  publicKey: Bytes
}

export function generateX25519KeyPair(): X25519KeyPair {
  const { secretKey, publicKey } = x25519.keygen()
  return { secretKey: secretKey as Bytes, publicKey: publicKey as Bytes }
}

export function x25519PublicKeyFrom(secretKey: Bytes): Bytes {
  return x25519.getPublicKey(secretKey) as Bytes
}

/** Raw ECDH shared secret — callers must run this through HKDF before using it as a key. */
export function x25519SharedSecret(secretKey: Bytes, publicKey: Bytes): Bytes {
  return x25519.getSharedSecret(secretKey, publicKey) as Bytes
}

// ---------------------------------------------------------------------------
// Native X25519 — the device key, specifically
// ---------------------------------------------------------------------------
//
// Everything above uses @noble/curves because it's pure JS over raw byte
// scalars — fine for one-shot ephemeral keys (used once, discarded), but
// that also means there is no such thing as a "non-extractable" @noble
// secret key: the scalar is just a Uint8Array any script holding a reference
// to it can read. A device's own long-lived private key is the opposite
// case — it sits in IndexedDB for as long as the device is trusted, so it's
// exactly the key `lib/crypto/keyring.ts`'s module doc means by "a
// non-extractable CryptoKey can be used but not exfiltrated" (see
// AGENTS.md's client-side key lifetime notes). That property only exists
// for a genuine WebCrypto `CryptoKey`, not a @noble byte array, so the
// device key specifically goes through native `crypto.subtle` X25519
// instead. Chrome, Firefox and Safari all support it as of their current
// releases; `lib/crypto/device.ts` is the only caller.
//
// The two implementations interoperate freely on the wire — X25519 public
// keys are just 32 raw bytes regardless of which library produced them, so
// an ephemeral @noble keypair (`generateX25519KeyPair` above) and a native
// device keypair can ECDH with each other without issue; only a *private*
// key's representation differs, and it never crosses that boundary.

/** A device's own long-lived keypair. `privateKey` is `extractable: false` — see above. */
export interface NativeX25519KeyPair {
  privateKey: CryptoKey
  publicKey: CryptoKey
}

export async function generateNativeX25519KeyPair(): Promise<NativeX25519KeyPair> {
  const pair = (await crypto.subtle.generateKey({ name: 'X25519' }, false, ['deriveBits'])) as CryptoKeyPair
  return { privateKey: pair.privateKey, publicKey: pair.publicKey }
}

export async function exportNativeX25519PublicKey(publicKey: CryptoKey): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.exportKey('raw', publicKey)) as Bytes
}

/** Imports a peer's raw X25519 public key bytes (from `@noble/curves` or another native key) for ECDH. */
export async function importNativeX25519PublicKey(raw: Bytes): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', raw, { name: 'X25519' }, false, [])
}

/**
 * ECDH using a native (possibly non-extractable) private key — the
 * device-key side of a wrap/unwrap. Interoperates with a peer keypair
 * generated either natively or via `@noble/curves` (see module doc above).
 */
export async function nativeX25519SharedSecret(privateKey: CryptoKey, peerPublicKey: CryptoKey): Promise<Bytes> {
  const bits = await crypto.subtle.deriveBits({ name: 'X25519', public: peerPublicKey } as EcdhKeyDeriveParams, privateKey, 256)
  return new Uint8Array(bits) as Bytes
}
