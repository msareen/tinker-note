/**
 * Encoding for the manual device-pairing code shown by an unpaired device and
 * typed (or scanned) into an already-unlocked one.
 *
 * Per `design.md` §3g, the real exchange is "new device generates an
 * ephemeral offer (public key + nonce), an already-unlocked device receives
 * it and completes the wrap." A full camera-based QR *reader* is out of
 * scope for this pass — `react-qr-code` still renders the code as a QR for
 * convenience, but pairing is done by copy/paste, which exercises the exact
 * same real ECDH/HKDF/AES-GCM wrap either way (see
 * `lib/crypto/keyring.ts#trustThisDeviceWithPassword`, which doesn't care
 * whether the public key it's wrapping to belongs to this browser or a
 * pasted-in one).
 */

import { fromBase64Url, toBase64Url, type Bytes } from './primitives'

export interface DevicePairingOffer {
  deviceId: string
  publicKey: Bytes
}

/** `deviceId` is a UUID (no colons) and `publicKey` is base64url (no colons), so a single colon-join round-trips safely. */
export function encodePairingCode(offer: DevicePairingOffer): string {
  return `${offer.deviceId}:${toBase64Url(offer.publicKey)}`
}

export function decodePairingCode(code: string): DevicePairingOffer {
  const trimmed = code.trim()
  const colon = trimmed.indexOf(':')
  if (colon < 0) throw new Error('Invalid pairing code')
  const deviceId = trimmed.slice(0, colon)
  const publicKey = fromBase64Url(trimmed.slice(colon + 1))
  if (!deviceId || publicKey.length !== 32) throw new Error('Invalid pairing code')
  return { deviceId, publicKey }
}
