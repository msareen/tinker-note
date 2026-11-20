/**
 * Recovery key encoding — the printed, one-time fallback that unwraps the
 * Vault Key when the Vault Password is lost. See `lib/crypto/keyring.ts` for
 * how it's used (`wraps.recovery`) and AGENTS.md's zero-knowledge design
 * notes for why there is deliberately no server-side reset.
 */

import { randomBytes, type Bytes } from './primitives'

/** RFC 4648 base32 alphabet, no padding. Avoids 0/1/8/O/I ambiguity by construction (no digits 0/1, no letter O/I). */
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

export const RECOVERY_KEY_BYTES = 32
const GROUP_SIZE = 4

export function bytesToBase32(bytes: Bytes): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of bytes) {
    value = (value << 8) | byte
    bits += 8
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 0x1f]
      bits -= 5
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 0x1f]
  }
  return out
}

export function base32ToBytes(s: string): Bytes {
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const ch of s) {
    const idx = BASE32_ALPHABET.indexOf(ch)
    if (idx === -1) throw new Error(`invalid base32 character: ${JSON.stringify(ch)}`)
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes.push((value >>> bits) & 0xff)
    }
  }
  return new Uint8Array(bytes) as Bytes
}

/** Groups an unbroken base32 string into hyphenated chunks for display/printing. */
export function formatRecoveryKey(bytes: Bytes): string {
  const raw = bytesToBase32(bytes)
  const groups: string[] = []
  for (let i = 0; i < raw.length; i += GROUP_SIZE) groups.push(raw.slice(i, i + GROUP_SIZE))
  return groups.join('-')
}

export interface RecoveryKey {
  /** Raw bytes — feed this to HKDF to derive the recovery wrapping key. Zeroize after use. */
  bytes: Bytes
  /** Hyphen-grouped base32, for display/printing/copying — shown to the user exactly once. */
  formatted: string
}

export function generateRecoveryKey(): RecoveryKey {
  const bytes = randomBytes(RECOVERY_KEY_BYTES)
  return { bytes, formatted: formatRecoveryKey(bytes) }
}

/**
 * Parses a recovery key as the user typed it back in — tolerant of the
 * hyphens and whitespace {@link formatRecoveryKey} adds, and case-insensitive
 * (base32 has no case-sensitive characters by convention here, so this is a
 * pure convenience, not a security-relevant normalization).
 *
 * Throws if the input doesn't decode to exactly {@link RECOVERY_KEY_BYTES}
 * bytes — never silently truncates or pads a malformed key.
 */
export function normalizeRecoveryKeyInput(input: string): Bytes {
  const stripped = input.toUpperCase().replace(/[\s-]/g, '')
  const bytes = base32ToBytes(stripped)
  if (bytes.length !== RECOVERY_KEY_BYTES) {
    throw new Error(`recovery key must decode to ${RECOVERY_KEY_BYTES} bytes (got ${bytes.length})`)
  }
  return bytes
}
