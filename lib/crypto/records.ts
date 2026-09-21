/**
 * Note-body encryption — turns plaintext markdown into an on-disk envelope
 * and back. This is the module feature code should import for note content;
 * everything else in `lib/crypto/` is plumbing this builds on.
 *
 * Deliberately stateless: this module knows nothing about the Vault Key, a
 * session, or where `VK_wrap` comes from — it only takes the wrapping key's
 * raw bytes as a parameter. `lib/crypto/keyring.ts` is what holds the live
 * Vault Key for a session and hands this module `VK_wrap` on each call.
 */

import {
  canonicalHeader,
  decodeEnvelope,
  encodeEnvelope,
  ENVELOPE_VERSION,
  type EnvelopeHeader,
} from './envelope'
import {
  aesGcmDecrypt,
  aesGcmEncrypt,
  aesKwUnwrap,
  aesKwWrap,
  AES_GCM_IV_LENGTH,
  bytesToUtf8,
  fromBase64Url,
  randomBytes,
  toBase64Url,
  utf8ToBytes,
  type Bytes,
} from './primitives'

export interface EncryptNoteOptions {
  /**
   * Stable record id, preserved across saves and renames. Pass the id from
   * the note's existing envelope (`decodeEnvelope(old).header.id`) when
   * re-encrypting; generate a fresh one (`crypto.randomUUID()`) the first
   * time a plaintext note is enveloped.
   */
  id: string
  /** The Vault Key generation `vkWrap` belongs to. */
  gen: number
}

/**
 * Encrypts `plaintext` into an on-disk envelope.
 *
 * A fresh Record Key is generated on every call — notes are never
 * re-encrypted under a reused RK, which is what makes per-record AES-GCM
 * nonce management a non-problem (see `lib/crypto/envelope.ts`'s module doc).
 */
export async function encryptNote(
  plaintext: string,
  vkWrap: Bytes,
  options: EncryptNoteOptions,
): Promise<string> {
  const rk = randomBytes(32)
  const iv = randomBytes(AES_GCM_IV_LENGTH)
  const plaintextBytes = utf8ToBytes(plaintext)

  const header: EnvelopeHeader = {
    tnk: ENVELOPE_VERSION,
    id: options.id,
    alg: 'A256GCM',
    gen: options.gen,
    rk: toBase64Url(await aesKwWrap(vkWrap, rk)),
    iv: toBase64Url(iv),
    plen: plaintextBytes.length,
  }
  const aad = utf8ToBytes(canonicalHeader(header))
  const ciphertext = await aesGcmEncrypt(rk, iv, plaintextBytes, aad)
  return encodeEnvelope(header, toBase64Url(ciphertext))
}

/**
 * Decrypts an on-disk envelope back to plaintext.
 *
 * Throws on any tampering or wrong key — a malformed envelope
 * ({@link decodeEnvelope}), a wrong Vault Key generation (`vkWrap` unwraps
 * `rk` to the wrong bytes, which then fails GCM authentication), or a
 * tampered header or body (the header is the AEAD's additional data, so
 * flipping even one header byte invalidates the tag). Never returns partial
 * or best-guess plaintext.
 */
export async function decryptNote(envelope: string, vkWrap: Bytes): Promise<string> {
  const { header, ciphertext, aad } = decodeEnvelope(envelope)
  const rk = await aesKwUnwrap(vkWrap, fromBase64Url(header.rk))
  const iv = fromBase64Url(header.iv)
  const plaintextBytes = await aesGcmDecrypt(rk, iv, fromBase64Url(ciphertext), utf8ToBytes(aad))

  // plen is itself part of the authenticated header, so a mismatch here can
  // only mean a bug in this module, not tampering (GCM would already have
  // rejected a header that disagreed with what was actually encrypted). Kept
  // as a cheap assertion, not a security control.
  if (plaintextBytes.length !== header.plen) {
    throw new Error(`decrypted length (${plaintextBytes.length}) does not match header.plen (${header.plen})`)
  }

  return bytesToUtf8(plaintextBytes)
}
