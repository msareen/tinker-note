/**
 * Encrypted note envelope — encoding, decoding and detection.
 *
 * A note in an encrypted vault is stored on disk shaped like a YAML frontmatter
 * document: a plaintext crypto header, then the base64url ciphertext of the note
 * body.
 *
 * ```
 * ---
 * tnk: 1
 * id: 9f3c1e6a-7b2d-4c8e-9a1f-3d5b7c9e1a2f
 * alg: A256GCM
 * gen: 1
 * rk: PXk2…          (AES-KW wrapped record key)
 * iv: kQ7fS…         (12-byte GCM nonce)
 * plen: 4213         (plaintext byte length)
 * ---
 * X7bQpFm2nR8sKdT4vY1zHjLwEc9aUgIoP5xNqMrBtS6yWfCvA3hZuD0eJkG…
 * ```
 *
 * The frontmatter shape is deliberate. `POST`/`PUT /api/files` prepends a
 * `date`/`source` frontmatter block to any `.md` body that doesn't start with
 * `---`, which would corrupt a bare ciphertext blob. Looking like frontmatter
 * means that guard passes, `gray-matter` can still parse the header, and `git`,
 * `cp` and `vim` all keep working on the file. (The routes also check
 * {@link isEnvelope} explicitly rather than relying on that coincidence.)
 *
 * This module is intentionally **pure string handling with no crypto**, so the
 * server and the dependency-free CLI can both detect and parse envelopes without
 * holding any key material. Encryption lives in `lib/crypto/records.ts`.
 */

/** Envelope format version. Bump only for a breaking layout change. */
export const ENVELOPE_VERSION = 1

/** The AEAD used for note bodies. Only one value is defined today. */
export type EnvelopeAlg = 'A256GCM'

export interface EnvelopeHeader {
  /** Envelope format version — the `tnk` field, and the marker that this is an envelope. */
  tnk: number
  /**
   * Stable record id, generated once when a note is first encrypted and
   * preserved across renames. Part of the AEAD's additional data, so the server
   * cannot swap two notes' bodies undetectably.
   */
  id: string
  alg: EnvelopeAlg
  /** Vault Key generation this record's wrapped key belongs to. */
  gen: number
  /** base64url AES-KW(VK_wrap, RK) — the per-record key, wrapped. */
  rk: string
  /** base64url 12-byte AES-GCM nonce. */
  iv: string
  /**
   * Plaintext byte length.
   *
   * This leaks nothing the vault doesn't already leak: the file's `size` on disk
   * reveals the ciphertext length, from which the plaintext length follows
   * deterministically. It's here so the CLI's `sync` size pre-filter keeps
   * working. If length-hiding padding is ever added, drop this field.
   */
  plen: number
}

/** Header fields, in the fixed order they are serialized. Anything else is rejected. */
const HEADER_FIELDS = ['tnk', 'id', 'alg', 'gen', 'rk', 'iv', 'plen'] as const

const DELIMITER = '---'
/** base64url ciphertext is wrapped at this width so the file stays diff- and editor-friendly. */
const WRAP_COLUMNS = 76

export class EnvelopeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EnvelopeError'
  }
}

/**
 * True when `content` is an encrypted envelope.
 *
 * Deliberately cheap and allocation-light: this runs on every write in
 * `app/api/files/route.ts`, and on every note during the enrollment scan. It
 * only inspects the header, never the body, so calling it server-side costs no
 * zero-knowledge.
 */
export function isEnvelope(content: string): boolean {
  if (!content.startsWith(DELIMITER)) return false
  // The marker must be the first field, so a plaintext note that merely happens
  // to open with frontmatter is never mistaken for an envelope.
  const afterDelimiter = content.indexOf('\n')
  if (afterDelimiter < 0) return false
  const firstField = content.slice(afterDelimiter + 1, content.indexOf('\n', afterDelimiter + 1))
  return /^tnk:\s*\d+\s*$/.test(firstField)
}

/**
 * Serializes a header to its canonical form — the exact text written between the
 * `---` delimiters, and the additional authenticated data for the body.
 *
 * Encrypt and decrypt both derive the AAD from the *parsed* header rather than
 * from the raw file bytes, so reformatting whitespace can't silently change what
 * was authenticated. {@link decodeEnvelope} rejects unknown fields, which is
 * what stops an attacker smuggling data past the AAD that way.
 */
export function canonicalHeader(header: EnvelopeHeader): string {
  return HEADER_FIELDS.map((k) => `${k}: ${header[k]}`).join('\n') + '\n'
}

/** Builds the on-disk envelope text. */
export function encodeEnvelope(header: EnvelopeHeader, ciphertext: string): string {
  const wrapped = ciphertext.replace(new RegExp(`.{1,${WRAP_COLUMNS}}`, 'g'), '$&\n')
  return `${DELIMITER}\n${canonicalHeader(header)}${DELIMITER}\n${wrapped}`
}

export interface DecodedEnvelope {
  header: EnvelopeHeader
  /** base64url ciphertext, with the line wrapping removed. */
  ciphertext: string
  /** The AAD to authenticate the body against. */
  aad: string
}

/**
 * Parses an envelope, validating every header field.
 *
 * Throws {@link EnvelopeError} rather than returning a partial result: a
 * malformed envelope must never be mistaken for an empty or plaintext note,
 * because that is how a vault silently loses data.
 */
export function decodeEnvelope(content: string): DecodedEnvelope {
  if (!content.startsWith(`${DELIMITER}\n`)) {
    throw new EnvelopeError('not an envelope: missing opening delimiter')
  }
  const end = content.indexOf(`\n${DELIMITER}\n`, DELIMITER.length)
  if (end < 0) throw new EnvelopeError('not an envelope: missing closing delimiter')

  const headerText = content.slice(DELIMITER.length + 1, end + 1)
  const body = content.slice(end + DELIMITER.length + 2)

  const raw: Record<string, string> = {}
  for (const line of headerText.split('\n')) {
    if (!line.trim()) continue
    const colon = line.indexOf(':')
    if (colon < 0) throw new EnvelopeError(`malformed header line: ${line}`)
    const key = line.slice(0, colon).trim()
    if (!(HEADER_FIELDS as readonly string[]).includes(key)) {
      // Unknown fields are rejected, not ignored — otherwise they'd be a channel
      // for data the AAD never covers.
      throw new EnvelopeError(`unknown header field: ${key}`)
    }
    if (key in raw) throw new EnvelopeError(`duplicate header field: ${key}`)
    raw[key] = line.slice(colon + 1).trim()
  }

  for (const field of HEADER_FIELDS) {
    if (!(field in raw)) throw new EnvelopeError(`missing header field: ${field}`)
  }

  const tnk = parseIntStrict(raw.tnk, 'tnk')
  if (tnk !== ENVELOPE_VERSION) {
    throw new EnvelopeError(`unsupported envelope version: ${tnk}`)
  }
  if (raw.alg !== 'A256GCM') throw new EnvelopeError(`unsupported alg: ${raw.alg}`)
  if (!raw.id) throw new EnvelopeError('empty record id')
  assertBase64Url(raw.rk, 'rk')
  assertBase64Url(raw.iv, 'iv')

  const header: EnvelopeHeader = {
    tnk,
    id: raw.id,
    alg: 'A256GCM',
    gen: parseIntStrict(raw.gen, 'gen'),
    rk: raw.rk,
    iv: raw.iv,
    plen: parseIntStrict(raw.plen, 'plen'),
  }

  const ciphertext = body.replace(/\s+/g, '')
  if (!ciphertext) throw new EnvelopeError('empty ciphertext')
  assertBase64Url(ciphertext, 'ciphertext')

  return { header, ciphertext, aad: canonicalHeader(header) }
}

function parseIntStrict(value: string, field: string): number {
  if (!/^\d+$/.test(value)) throw new EnvelopeError(`${field} must be a non-negative integer`)
  const n = Number(value)
  if (!Number.isSafeInteger(n)) throw new EnvelopeError(`${field} out of range`)
  return n
}

function assertBase64Url(value: string, field: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new EnvelopeError(`${field} is not valid base64url`)
  }
}
