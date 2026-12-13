import crypto from 'crypto'
import { findApiKeyById, touchApiKey } from '@/lib/apiKeyStore'

const AUDIENCE = 'tinkernote'
const CLOCK_SKEW_SEC = 30
/** Longest lifetime (`exp - iat`) an assertion may claim. The CLI mints 120 s. */
const MAX_ASSERTION_LIFETIME_SEC = 300
/** Bound on remembered `jti`s; the oldest are dropped first. */
const MAX_REMEMBERED_JTI = 50_000

/**
 * Recently seen assertion ids (`kid:jti` → forget-at ms). An assertion that
 * names a `jti` is accepted once; replaying a captured one inside its lifetime
 * is refused. Older clients send no `jti` and are unaffected (they keep the
 * short lifetime as their only replay bound). Per process, which is how the app
 * runs. Only consulted after the signature verified, so an unauthenticated
 * caller can't fill it.
 */
const seenJti = new Map<string, number>()

function rememberJti(kid: string, jti: string, forgetAtMs: number): boolean {
  const now = Date.now()
  for (const [k, until] of seenJti) {
    if (until > now) break // insertion order is roughly expiry order
    seenJti.delete(k)
  }
  const key = `${kid}:${jti}`
  if (seenJti.has(key)) return false
  while (seenJti.size >= MAX_REMEMBERED_JTI) seenJti.delete(seenJti.keys().next().value as string)
  seenJti.set(key, forgetAtMs)
  return true
}

/** Test hook. */
export function resetAssertionReplayCache(): void {
  seenJti.clear()
}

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
  jti?: string
}

/**
 * Verifies a programmatic CLI bearer assertion.
 *
 * The CLI mints a short-lived EdDSA (Ed25519) JWT signed with its private key:
 *   header  { alg:'EdDSA', typ:'JWT', kid:<keyId> }
 *   payload { sub:<email>, iat, exp:iat+120, aud:'tinkernote', jti?:<uuid> }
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
    if (payload.exp - payload.iat > MAX_ASSERTION_LIFETIME_SEC) return null // claims too long a life
    if (payload.jti !== undefined && (typeof payload.jti !== 'string' || !payload.jti || payload.jti.length > 100)) return null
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

    if (payload.jti && !rememberJti(header.kid, payload.jti, (payload.exp + CLOCK_SKEW_SEC) * 1000)) return null // replayed

    // Best-effort usage stamp (non-blocking semantics, swallows its own errors).
    void touchApiKey(header.kid)

    return { email: key.email, keyId: key.id, ...(key.scope ? { scope: key.scope } : {}) }
  } catch {
    return null
  }
}
