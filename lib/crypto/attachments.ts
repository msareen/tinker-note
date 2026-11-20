/**
 * Chunked attachment encryption — turns a plaintext file into an opaque
 * ciphertext blob and back, one fixed-size chunk at a time.
 *
 * Deliberately stateless, like `lib/crypto/records.ts`: this module takes
 * the Attachment Key (`AK`) as a plain parameter and knows nothing about the
 * Vault Key or a session. `lib/crypto/keyring.ts#wrapAttachmentKey`/
 * `unwrapAttachmentKey` are what stand between this module and `VK_wrap`,
 * mirroring exactly how `records.ts` never touches `VK` directly either.
 *
 * ## Why chunked, not one `encrypt()` call
 *
 * A single AES-GCM call over the whole file would mean the entire ciphertext
 * has to be fetched and decrypted before a single byte of an audio/video
 * file is playable, and would break HTTP Range entirely (there is no way to
 * decrypt "the middle" of one AEAD ciphertext without the rest). Splitting
 * the plaintext into fixed {@link PLAINTEXT_CHUNK_SIZE} pieces, each its own
 * independent AES-256-GCM ciphertext, means a byte range maps onto a chunk
 * range — `app/api/media/route.ts`'s existing 206 streaming keeps working
 * for scrubbing.
 *
 * ## Wire format
 *
 * The ciphertext blob is simply every chunk's ciphertext-plus-tag
 * concatenated in order — no extra framing. Each chunk's nonce is
 * `noncePrefix (8 bytes) ‖ chunkIndex (4 bytes, big-endian)`, unique per
 * chunk without needing to store one nonce per chunk. Each chunk's
 * additional authenticated data binds `mediaId`, its own index, and the
 * total chunk count — so a chunk from one attachment can't be replayed into
 * another, reordered, or silently dropped from the end without decryption
 * failing (see {@link decryptAttachment}'s length check).
 */

import { aesGcmDecrypt, aesGcmEncrypt, fromBase64Url, randomBytes, utf8ToBytes, type Bytes } from './primitives'

export const PLAINTEXT_CHUNK_SIZE = 64 * 1024
const NONCE_PREFIX_LENGTH = 8
const GCM_TAG_LENGTH = 16
const CIPHERTEXT_CHUNK_OVERHEAD = GCM_TAG_LENGTH

export class AttachmentDecryptError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AttachmentDecryptError'
  }
}

export interface AttachmentMeta {
  /** base64url 8-byte nonce prefix, shared by every chunk of this attachment. */
  noncePrefix: string
  plaintextSize: number
}

function chunkNonce(noncePrefix: Bytes, index: number): Bytes {
  const nonce = new Uint8Array(NONCE_PREFIX_LENGTH + 4) as Bytes
  nonce.set(noncePrefix, 0)
  new DataView(nonce.buffer).setUint32(NONCE_PREFIX_LENGTH, index, false)
  return nonce
}

function chunkAad(mediaId: string, index: number, totalChunks: number): Bytes {
  return utf8ToBytes(`${mediaId}:${index}:${totalChunks}`)
}

export function totalChunksFor(plaintextSize: number): number {
  return Math.ceil(plaintextSize / PLAINTEXT_CHUNK_SIZE)
}

export interface EncryptedAttachment {
  ciphertext: Bytes
  noncePrefix: Bytes
  plaintextSize: number
}

/**
 * Encrypts `plaintext` under `ak` (the attachment's own random key — never
 * `VK` directly), chunk by chunk.
 */
export async function encryptAttachment(plaintext: Bytes, ak: Bytes, mediaId: string): Promise<EncryptedAttachment> {
  const noncePrefix = randomBytes(NONCE_PREFIX_LENGTH)
  const totalChunks = totalChunksFor(plaintext.length)
  const chunks: Bytes[] = []

  for (let i = 0; i < totalChunks; i++) {
    const start = i * PLAINTEXT_CHUNK_SIZE
    const chunk = plaintext.subarray(start, start + PLAINTEXT_CHUNK_SIZE) as Bytes
    const ct = await aesGcmEncrypt(ak, chunkNonce(noncePrefix, i), chunk, chunkAad(mediaId, i, totalChunks))
    chunks.push(ct)
  }

  const ciphertext = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0)) as Bytes
  let offset = 0
  for (const c of chunks) {
    ciphertext.set(c, offset)
    offset += c.length
  }

  return { ciphertext, noncePrefix, plaintextSize: plaintext.length }
}

/**
 * Decrypts `ciphertext` under `ak`, using `meta` (sourced from `.media.json`
 * — see `lib/media.ts`) to know the nonce prefix and expected plaintext
 * size.
 *
 * Fails closed rather than returning a partial result: the ciphertext must
 * contain *exactly* the number of chunks `meta.plaintextSize` implies (a
 * short blob — truncated upload, truncated proxy response — is rejected
 * before decrypting anything), and the assembled plaintext's length must
 * exactly equal `meta.plaintextSize` (a mismatch here, despite every
 * individual chunk authenticating, would mean the wrong `plaintextSize` was
 * supplied — still a bug worth surfacing rather than silently trusting the
 * data's own apparent length).
 */
export async function decryptAttachment(ciphertext: Bytes, ak: Bytes, meta: AttachmentMeta, mediaId: string): Promise<Bytes> {
  const noncePrefix = fromBase64Url(meta.noncePrefix)
  if (noncePrefix.length !== NONCE_PREFIX_LENGTH) {
    throw new AttachmentDecryptError(`noncePrefix must be ${NONCE_PREFIX_LENGTH} bytes`)
  }

  const totalChunks = totalChunksFor(meta.plaintextSize)
  const plaintext = new Uint8Array(meta.plaintextSize) as Bytes
  let ctOffset = 0
  let ptOffset = 0

  for (let i = 0; i < totalChunks; i++) {
    const isLast = i === totalChunks - 1
    const plainChunkSize = isLast ? meta.plaintextSize - i * PLAINTEXT_CHUNK_SIZE : PLAINTEXT_CHUNK_SIZE
    const cipherChunkSize = plainChunkSize + CIPHERTEXT_CHUNK_OVERHEAD

    if (ctOffset + cipherChunkSize > ciphertext.length) {
      throw new AttachmentDecryptError(
        `truncated ciphertext: expected chunk ${i}/${totalChunks} (${cipherChunkSize} bytes) but only ${ciphertext.length - ctOffset} remain`,
      )
    }

    const chunkCt = ciphertext.subarray(ctOffset, ctOffset + cipherChunkSize) as Bytes
    let plainChunk: Bytes
    try {
      plainChunk = await aesGcmDecrypt(ak, chunkNonce(noncePrefix, i), chunkCt, chunkAad(mediaId, i, totalChunks))
    } catch {
      throw new AttachmentDecryptError(`chunk ${i}/${totalChunks} failed to authenticate`)
    }

    plaintext.set(plainChunk, ptOffset)
    ctOffset += cipherChunkSize
    ptOffset += plainChunk.length
  }

  if (ctOffset !== ciphertext.length) {
    throw new AttachmentDecryptError(
      `ciphertext has ${ciphertext.length - ctOffset} extra trailing bytes past the expected ${totalChunks} chunks`,
    )
  }
  if (ptOffset !== meta.plaintextSize) {
    throw new AttachmentDecryptError(`assembled plaintext length (${ptOffset}) does not match plaintextSize (${meta.plaintextSize})`)
  }

  return plaintext
}
