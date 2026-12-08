import crypto from 'crypto'
import { findApiKeyById, touchApiKey } from '@/lib/apiKeyStore'

const AUDIENCE = 'tinkernote'
const CLOCK_SKEW_SEC = 30

function base64urlDecode(input: string): Buffer {
  const pad = input.length % 4 === 0 ? '' : '='.repeat(4 - (input.length % 4))
  const b64 = input.replace(/-/g, '+').replace(/_/g, '/') + pad
  return Buffer.from(b64, 'base64')
}

interface AssertionHeader {
  alg?: string
  typ?: string
  kid?: string
}

interface AssertionPayload {
  sub?: string
  iat?: number
  exp?: number
  aud?: string
}

/**
 * Verifies a programmatic CLI bearer assertion.
 *
 * The CLI mints a short-lived EdDSA (Ed25519) JWT signed with its private key:
 *   header  { alg:'EdDSA', typ:'JWT', kid:<keyId> }
 *   payload { sub:<email>, iat, exp:iat+120, aud:'tinkernote' }
 *
 * We look up the user's stored *public* key by `kid`, verify the signature,
 * and enforce expiry/revocation. Returns the authenticated email or null.
 * Any malformed input yields null (never throws).
 */
export async function verifyBearerAssertion(
  authHeader: string | null | undefined
): Promise<{ email: string; keyId: string; scope?: 'remote-mcp' } | null> {
  try {
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null
    const token = authHeader.slice('Bearer '.length).trim()
    const parts = token.split('.')
    if (parts.length !== 3) return null

    const [headerB64, payloadB64, signatureB64] = parts
    const header = JSON.parse(base64urlDecode(headerB64).toString('utf-8')) as AssertionHeader
    const payload = JSON.parse(base64urlDecode(payloadB64).toString('utf-8')) as AssertionPayload

    if (header.alg !== 'EdDSA') return null
    if (payload.aud !== AUDIENCE) return null
    if (typeof header.kid !== 'string' || !header.kid) return null
    if (typeof payload.sub !== 'string' || !payload.sub) return null
    if (typeof payload.iat !== 'number' || typeof payload.exp !== 'number') return null

    const now = Math.floor(Date.now() / 1000)
    if (payload.exp + CLOCK_SKEW_SEC < now) return null // expired
    if (payload.iat - CLOCK_SKEW_SEC > now) return null // issued in the future

    const key = await findApiKeyById(header.kid)
    if (!key || key.revoked) return null
    // The key must belong to the claimed subject.
    if (key.email !== payload.sub.toLowerCase()) return null
    if (key.expiresAt && Date.parse(key.expiresAt) < Date.now()) return null

    const signingInput = `${headerB64}.${payloadB64}`
    const signature = base64urlDecode(signatureB64)
    // Ed25519 (EdDSA) — no separate digest algorithm, so pass null.
    const ok = crypto.verify(null, Buffer.from(signingInput), key.publicKey, signature)
    if (!ok) return null

    // Best-effort usage stamp (non-blocking semantics, swallows its own errors).
    void touchApiKey(header.kid)

    return { email: key.email, keyId: key.id, ...(key.scope ? { scope: key.scope } : {}) }
  } catch {
    return null
  }
}
