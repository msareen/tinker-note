/**
 * cli/crypto.ts — envelope decrypt/encrypt for the CLI, using only
 * `node:crypto`. Zero dependencies, by design: this is the entire reason the
 * "API key as a device" design was chosen (see the app's AGENTS.md,
 * "End-to-end encryption" → "Programmatic access") — the CLI stays a
 * dependency-free npm package while still being able to decrypt a vault.
 *
 * This module independently re-implements just enough of the app's
 * `lib/crypto/{primitives,envelope,records}.ts` to unwrap a device wrap and
 * decrypt/encrypt a note envelope. It does **not** import from `lib/crypto/`
 * — that code is browser/WebCrypto-only and lives in the main Next.js app,
 * a separate package from this one. Every primitive used here
 * (X25519 ECDH via raw-key DER wrapping, HKDF-SHA256, AES-256-KW via
 * `id-aes256-wrap`, AES-256-GCM) was verified byte-for-byte identical to the
 * browser's WebCrypto output before this file was written — see
 * `crypto.test.ts`'s cross-implementation tests, which encrypt with the
 * app's own `lib/crypto/records.ts` and decrypt here, and vice versa.
 */
import crypto from 'node:crypto'

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class CliCryptoError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CliCryptoError'
  }
}

// ---------------------------------------------------------------------------
// base64url helpers (Buffer already supports the encoding natively)
// ---------------------------------------------------------------------------

export function b64u(buf: Buffer): string {
  return buf.toString('base64url')
}

export function fromB64u(s: string): Buffer {
  return Buffer.from(s, 'base64url')
}

// ---------------------------------------------------------------------------
// X25519 — raw 32-byte key import via DER wrapping (RFC 8410)
// ---------------------------------------------------------------------------
//
// node:crypto's createPrivateKey/createPublicKey want JWK, PEM, or DER — not
// raw key bytes directly. X25519's DER framing is fixed-size and simple
// enough to hand-wrap: a constant ASN.1 prefix followed by the raw key.

const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')

function x25519PrivateKeyFromRaw(seed: Buffer): crypto.KeyObject {
  if (seed.length !== 32) throw new CliCryptoError('X25519 private key must be 32 bytes')
  return crypto.createPrivateKey({
    key: Buffer.concat([X25519_PKCS8_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8',
  })
}

function x25519PublicKeyFromRaw(raw: Buffer): crypto.KeyObject {
  if (raw.length !== 32) throw new CliCryptoError('X25519 public key must be 32 bytes')
  return crypto.createPublicKey({
    key: Buffer.concat([X25519_SPKI_PREFIX, raw]),
    format: 'der',
    type: 'spki',
  })
}

// ---------------------------------------------------------------------------
// HKDF-SHA256
// ---------------------------------------------------------------------------

function hkdf(ikm: Buffer, info: string, lengthBytes = 32): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', ikm, Buffer.alloc(0), Buffer.from(info, 'utf-8'), lengthBytes))
}

// ---------------------------------------------------------------------------
// AES-256-KW (RFC 3394), hand-rolled over AES-256-ECB block encryption
// ---------------------------------------------------------------------------
//
// node:crypto also exposes this directly as the 'id-aes256-wrap' cipher name
// under real Node — verified byte-for-byte identical to this hand-rolled
// version and to the browser's WebCrypto AES-KW before this file was
// written. That cipher name isn't available under Bun's node:crypto shim,
// though, and this repo's whole test suite runs on `bun test` — so this is
// implemented directly over 'aes-256-ecb' (universally available) instead,
// which is both simpler to keep dependency-free and runs identically under
// Bun (this file's own tests) and real Node (the CLI's actual runtime).
// RFC 3394's algorithm, verbatim: <https://www.rfc-editor.org/rfc/rfc3394>.

/** RFC 3394's fixed default IV. */
const KW_IV = Buffer.from('A6A6A6A6A6A6A6A6', 'hex')

function aesEcbBlock(key: Buffer, block: Buffer, mode: 'encrypt' | 'decrypt'): Buffer {
  const fn = mode === 'encrypt' ? crypto.createCipheriv : crypto.createDecipheriv
  const c = fn('aes-256-ecb', key, null)
  c.setAutoPadding(false)
  return Buffer.concat([c.update(block), c.final()])
}

function xor8(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.alloc(8)
  for (let i = 0; i < 8; i++) out[i] = a[i] ^ b[i]
  return out
}

/** Encodes the RFC 3394 counter `t` (fits comfortably in 32 bits for any realistic key count) into an 8-byte big-endian block. */
function counterBlock(t: number): Buffer {
  const buf = Buffer.alloc(8)
  buf.writeUInt32BE(t, 4)
  return buf
}

function aesKwWrap(kek: Buffer, keyToWrap: Buffer): Buffer {
  if (keyToWrap.length % 8 !== 0 || keyToWrap.length === 0) {
    throw new CliCryptoError('AES-KW plaintext must be a non-zero multiple of 8 bytes')
  }
  const n = keyToWrap.length / 8
  let A: Buffer = Buffer.from(KW_IV)
  const R: Buffer[] = []
  for (let i = 0; i < n; i++) R.push(Buffer.from(keyToWrap.subarray(i * 8, i * 8 + 8)))

  for (let j = 0; j <= 5; j++) {
    for (let i = 0; i < n; i++) {
      const B = aesEcbBlock(kek, Buffer.concat([A, R[i]]), 'encrypt')
      A = xor8(B.subarray(0, 8), counterBlock(n * j + (i + 1)))
      R[i] = Buffer.from(B.subarray(8, 16))
    }
  }
  return Buffer.concat([A, ...R])
}

function aesKwUnwrap(kek: Buffer, wrapped: Buffer): Buffer {
  if (wrapped.length % 8 !== 0 || wrapped.length < 16) {
    throw new CliCryptoError('failed to unwrap key (wrong key or corrupted data)')
  }
  const n = wrapped.length / 8 - 1
  let A: Buffer = Buffer.from(wrapped.subarray(0, 8))
  const R: Buffer[] = []
  for (let i = 0; i < n; i++) R.push(Buffer.from(wrapped.subarray(8 + i * 8, 16 + i * 8)))

  for (let j = 5; j >= 0; j--) {
    for (let i = n - 1; i >= 0; i--) {
      const AxorT = xor8(A, counterBlock(n * j + (i + 1)))
      const B = aesEcbBlock(kek, Buffer.concat([AxorT, R[i]]), 'decrypt')
      A = Buffer.from(B.subarray(0, 8))
      R[i] = Buffer.from(B.subarray(8, 16))
    }
  }
  if (!A.equals(KW_IV)) throw new CliCryptoError('failed to unwrap key (wrong key or corrupted data)')
  return Buffer.concat(R)
}

// ---------------------------------------------------------------------------
// AES-256-GCM — tag appended to ciphertext, matching WebCrypto's convention
// ---------------------------------------------------------------------------

const GCM_TAG_LENGTH = 16

function aesGcmEncrypt(key: Buffer, iv: Buffer, plaintext: Buffer, aad?: Buffer): Buffer {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  if (aad) cipher.setAAD(aad)
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()])
  return Buffer.concat([ct, cipher.getAuthTag()])
}

function aesGcmDecrypt(key: Buffer, iv: Buffer, ciphertextWithTag: Buffer, aad?: Buffer): Buffer {
  if (ciphertextWithTag.length < GCM_TAG_LENGTH) throw new CliCryptoError('ciphertext too short')
  const tag = ciphertextWithTag.subarray(ciphertextWithTag.length - GCM_TAG_LENGTH)
  const ct = ciphertextWithTag.subarray(0, ciphertextWithTag.length - GCM_TAG_LENGTH)
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv)
    if (aad) decipher.setAAD(aad)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ct), decipher.final()])
  } catch {
    throw new CliCryptoError('decryption failed (wrong key, tampered data, or wrong AAD)')
  }
}

// ---------------------------------------------------------------------------
// Envelope format — minimal mirror of lib/crypto/envelope.ts
// ---------------------------------------------------------------------------
//
// Deliberately not a full port (no exhaustive field validation, no rejection
// of unknown header lines) — this is read/write by a client that already
// trusts the server's response shape within one authenticated session, not a
// hardening boundary the way the app-side module is. `isEnvelope` uses the
// same cheap prefix sniff.

const HEADER_FIELDS = ['tnk', 'id', 'alg', 'gen', 'rk', 'iv', 'plen'] as const

export interface EnvelopeHeader {
  tnk: number
  id: string
  alg: string
  gen: number
  rk: string
  iv: string
  plen: number
}

export function isEnvelope(content: string): boolean {
  if (!content.startsWith('---')) return false
  const nl = content.indexOf('\n')
  if (nl < 0) return false
  const firstField = content.slice(nl + 1, content.indexOf('\n', nl + 1))
  return /^tnk:\s*\d+\s*$/.test(firstField)
}

function canonicalHeader(h: EnvelopeHeader): string {
  return HEADER_FIELDS.map((k) => `${k}: ${h[k]}`).join('\n') + '\n'
}

interface DecodedEnvelope {
  header: EnvelopeHeader
  ciphertext: Buffer
  aad: Buffer
}

function decodeEnvelope(content: string): DecodedEnvelope {
  if (!content.startsWith('---\n')) throw new CliCryptoError('not an envelope: missing opening delimiter')
  const end = content.indexOf('\n---\n', 3)
  if (end < 0) throw new CliCryptoError('not an envelope: missing closing delimiter')
  const headerText = content.slice(4, end + 1)
  const body = content.slice(end + 5)

  const raw: Record<string, string> = {}
  for (const line of headerText.split('\n')) {
    if (!line.trim()) continue
    const colon = line.indexOf(':')
    if (colon < 0) throw new CliCryptoError(`malformed header line: ${line}`)
    raw[line.slice(0, colon).trim()] = line.slice(colon + 1).trim()
  }
  for (const field of HEADER_FIELDS) {
    if (!(field in raw)) throw new CliCryptoError(`missing header field: ${field}`)
  }

  const header: EnvelopeHeader = {
    tnk: Number(raw.tnk),
    id: raw.id,
    alg: raw.alg,
    gen: Number(raw.gen),
    rk: raw.rk,
    iv: raw.iv,
    plen: Number(raw.plen),
  }
  if (header.alg !== 'A256GCM') throw new CliCryptoError(`unsupported alg: ${header.alg}`)

  const ciphertextB64 = body.replace(/\s+/g, '')
  if (!ciphertextB64) throw new CliCryptoError('empty ciphertext')

  return { header, ciphertext: fromB64u(ciphertextB64), aad: Buffer.from(canonicalHeader(header), 'utf-8') }
}

const WRAP_COLUMNS = 76

function encodeEnvelope(header: EnvelopeHeader, ciphertext: Buffer): string {
  const raw = b64u(ciphertext)
  const wrapped = raw.replace(new RegExp(`.{1,${WRAP_COLUMNS}}`, 'g'), '$&\n')
  return `---\n${canonicalHeader(header)}---\n${wrapped}`
}

// ---------------------------------------------------------------------------
// Device wrap unwrapping — mirrors lib/crypto/keyring.ts's device-wrap chain
// ---------------------------------------------------------------------------

const INFO_WRAP = 'tnk.v1.wrap'
const INFO_DEVICE = 'tnk.v1.device'

export interface DeviceWrap {
  epk: string
  iv: string
  ct: string
}

/**
 * Unwraps the Vault Key using this CLI's X25519 private key (from the
 * `tnk_` token) and its device wrap from `.vault.json`. No AAD is used for
 * the device-wrap AES-GCM step, matching `lib/crypto/keyring.ts#wrapVaultKeyForDevice`
 * (verified to produce byte-identical output either way — see `crypto.test.ts`).
 *
 * @throws {@link CliCryptoError} if the wrap doesn't unwrap under this key
 *   (wrong device, or a Vault Key rotation this key hasn't been re-wrapped
 *   for — the same "wrong generation" failure mode as any other stale key).
 */
export function unwrapVaultKey(devicePrivateKeyRaw: Buffer, wrap: DeviceWrap): Buffer {
  const devicePriv = x25519PrivateKeyFromRaw(devicePrivateKeyRaw)
  const epk = x25519PublicKeyFromRaw(fromB64u(wrap.epk))
  const sharedSecret = crypto.diffieHellman({ privateKey: devicePriv, publicKey: epk })
  const wrapKey = hkdf(sharedSecret, INFO_DEVICE)
  return aesGcmDecrypt(wrapKey, fromB64u(wrap.iv), fromB64u(wrap.ct))
}

/**
 * The reverse of {@link unwrapVaultKey}: wraps a raw Vault Key to an X25519
 * public key with a fresh ephemeral key pair — byte-compatible with
 * `lib/crypto/keyring.ts#wrapVaultKeyForDevice`. Used by the server to re-make
 * its own copy when its key is rotated.
 */
export function wrapVaultKeyForPublicKey(vk: Buffer, publicKeyRaw: Buffer): DeviceWrap {
  const ephemeral = crypto.generateKeyPairSync('x25519')
  const sharedSecret = crypto.diffieHellman({ privateKey: ephemeral.privateKey, publicKey: x25519PublicKeyFromRaw(publicKeyRaw) })
  const wrapKey = hkdf(sharedSecret, INFO_DEVICE)
  const iv = crypto.randomBytes(12)
  const ct = aesGcmEncrypt(wrapKey, iv, vk)
  const epkRaw = ephemeral.publicKey.export({ format: 'der', type: 'spki' }).subarray(X25519_SPKI_PREFIX.length)
  return { epk: b64u(Buffer.from(epkRaw)), iv: b64u(iv), ct: b64u(ct) }
}

/** The raw 32-byte X25519 public key for a raw private key. */
export function x25519PublicFromPrivate(privateKeyRaw: Buffer): Buffer {
  const pub = crypto.createPublicKey(x25519PrivateKeyFromRaw(privateKeyRaw))
  return Buffer.from(pub.export({ format: 'der', type: 'spki' }).subarray(X25519_SPKI_PREFIX.length))
}

const INFO_IDENTITY = 'tnk.v1.identity'

/**
 * True when `vk` is the Vault Key of the vault whose identity this is: it
 * decrypts the identity private key (`VK_idn` = HKDF(VK, "tnk.v1.identity"),
 * AES-GCM, as in `lib/crypto/keyring.ts#createVault`) and checks it matches the
 * recorded public key. Lets the server prove a wrap it was handed holds the
 * *real* key, not just any 32 bytes.
 */
export function vaultKeyMatchesIdentity(
  vk: Buffer,
  identity: { x25519Pub: string; wrappedPriv: { iv: string; ct: string } },
): boolean {
  try {
    const vkIdentity = hkdf(vk, INFO_IDENTITY)
    const priv = aesGcmDecrypt(vkIdentity, fromB64u(identity.wrappedPriv.iv), fromB64u(identity.wrappedPriv.ct))
    return crypto.timingSafeEqual(x25519PublicFromPrivate(priv), fromB64u(identity.x25519Pub))
  } catch {
    return false
  }
}

// ---------------------------------------------------------------------------
// Public API — note content
// ---------------------------------------------------------------------------

/**
 * Decrypts an on-disk envelope, given this CLI's X25519 private key and its
 * device wrap from `.vault.json`.
 *
 * @throws {@link CliCryptoError} on a malformed envelope, a wrap that
 *   doesn't unwrap under this key, or tampering.
 */
export function decryptEnvelope(envelope: string, devicePrivateKeyRaw: Buffer, wrap: DeviceWrap): string {
  return decryptEnvelopeWithVaultKey(envelope, unwrapVaultKey(devicePrivateKeyRaw, wrap))
}

/** {@link decryptEnvelope} given the raw Vault Key directly (server-managed unlock). */
export function decryptEnvelopeWithVaultKey(envelope: string, vk: Buffer): string {
  const vkWrap = hkdf(vk, INFO_WRAP)
  const { header, ciphertext, aad } = decodeEnvelope(envelope)
  const rk = aesKwUnwrap(vkWrap, fromB64u(header.rk))
  const plaintext = aesGcmDecrypt(rk, fromB64u(header.iv), ciphertext, aad)
  if (plaintext.length !== header.plen) {
    throw new CliCryptoError(`decrypted length (${plaintext.length}) does not match header.plen (${header.plen})`)
  }
  return plaintext.toString('utf-8')
}

/**
 * Encrypts `plaintext` into a fresh envelope. `id` should be the existing
 * envelope's id when re-saving a note (`decodeEnvelopeId`), or a freshly
 * generated UUID (`crypto.randomUUID()`) the first time a plaintext note is
 * enveloped. `gen` should be the vault's current generation
 * (`VaultFile.gen`, from `GET /api/vault`).
 */
export function encryptEnvelope(
  plaintext: string,
  devicePrivateKeyRaw: Buffer,
  wrap: DeviceWrap,
  id: string,
  gen: number,
): string {
  return encryptEnvelopeWithVaultKey(plaintext, unwrapVaultKey(devicePrivateKeyRaw, wrap), id, gen)
}

/** {@link encryptEnvelope} given the raw Vault Key directly (server-managed unlock). */
export function encryptEnvelopeWithVaultKey(plaintext: string, vk: Buffer, id: string, gen: number): string {
  const vkWrap = hkdf(vk, INFO_WRAP)
  const rk = crypto.randomBytes(32)
  const iv = crypto.randomBytes(12)
  const plaintextBuf = Buffer.from(plaintext, 'utf-8')

  const header: EnvelopeHeader = {
    tnk: 1,
    id,
    alg: 'A256GCM',
    gen,
    rk: b64u(aesKwWrap(vkWrap, rk)),
    iv: b64u(iv),
    plen: plaintextBuf.length,
  }
  const aad = Buffer.from(canonicalHeader(header), 'utf-8')
  const ciphertext = aesGcmEncrypt(rk, iv, plaintextBuf, aad)
  return encodeEnvelope(header, ciphertext)
}

// ---------------------------------------------------------------------------
// Attachments (decrypt only) — byte-compatible with lib/crypto/attachments.ts
// ---------------------------------------------------------------------------

const ATTACHMENT_CHUNK_SIZE = 64 * 1024
const ATTACHMENT_NONCE_PREFIX_LENGTH = 8

export interface AttachmentEncryption {
  wrappedKey: string
  noncePrefix: string
  plaintextSize: number
}

/**
 * Decrypts an encrypted attachment with the raw Vault Key: unwraps its
 * Attachment Key (AES-KW under `VK_wrap`), then each 64 KiB chunk (AES-GCM,
 * nonce `noncePrefix ‖ index`, AAD `mediaId:index:total`).
 *
 * @throws {@link CliCryptoError} on a wrong key, tampering or truncation.
 */
export function decryptAttachmentWithVaultKey(
  ciphertext: Buffer,
  meta: AttachmentEncryption,
  mediaId: string,
  vk: Buffer,
): Buffer {
  const ak = aesKwUnwrap(hkdf(vk, INFO_WRAP), fromB64u(meta.wrappedKey))
  const prefix = fromB64u(meta.noncePrefix)
  if (prefix.length !== ATTACHMENT_NONCE_PREFIX_LENGTH) throw new CliCryptoError('bad attachment nonce prefix')
  const total = Math.ceil(meta.plaintextSize / ATTACHMENT_CHUNK_SIZE)
  const out = Buffer.alloc(meta.plaintextSize)
  let ct = 0
  let pt = 0
  for (let i = 0; i < total; i++) {
    const plainLen = i === total - 1 ? meta.plaintextSize - i * ATTACHMENT_CHUNK_SIZE : ATTACHMENT_CHUNK_SIZE
    const cipherLen = plainLen + GCM_TAG_LENGTH
    if (ct + cipherLen > ciphertext.length) throw new CliCryptoError('truncated attachment')
    const nonce = Buffer.alloc(12)
    prefix.copy(nonce, 0)
    nonce.writeUInt32BE(i, ATTACHMENT_NONCE_PREFIX_LENGTH)
    const chunk = aesGcmDecrypt(ak, nonce, ciphertext.subarray(ct, ct + cipherLen), Buffer.from(`${mediaId}:${i}:${total}`, 'utf-8'))
    chunk.copy(out, pt)
    ct += cipherLen
    pt += chunk.length
  }
  if (ct !== ciphertext.length || pt !== meta.plaintextSize) throw new CliCryptoError('attachment length mismatch')
  return out
}

/** Returns an existing envelope's stable record id, for re-encrypting the same note. */
export function decodeEnvelopeId(envelope: string): string {
  return decodeEnvelope(envelope).header.id
}
