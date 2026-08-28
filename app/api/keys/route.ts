import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { randomUUID } from 'crypto'
import { requireAuth } from '@/lib/apiAuth'
import { addApiKey, listApiKeys, revokeApiKey } from '@/lib/apiKeyStore'
import { encodeTinkerToken } from '@/lib/apiKeyToken'
import { logApi, logError } from '@/lib/logger'
import type { ApiKeyRecord } from '@/lib/apiKeyStore'

const DEFAULT_EXPIRES_DAYS = 90

/** Public-facing metadata for a key — never includes key material. */
function toMetadata(k: ApiKeyRecord) {
  return {
    id: k.id,
    label: k.label,
    createdAt: k.createdAt,
    expiresAt: k.expiresAt,
    lastUsedAt: k.lastUsedAt ?? null,
    revoked: k.revoked ?? false,
  }
}

/**
 * Lists the caller's API keys (metadata only — no public or private key material).
 */
export async function GET(): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const email = auth.user!.email!

  try {
    logApi('GET', '/api/keys', email)
    const keys = await listApiKeys(email)
    return NextResponse.json({ keys: keys.map(toMetadata) })
  } catch (err) {
    logError('GET', '/api/keys', email, err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/**
 * Generates a new Ed25519 API key. The server stores only the public key; the
 * private key + the single-string `tnk_…` token are returned ONCE and never
 * persisted.
 *
 * Body: { label: string, expiresInDays?: number | null }
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const email = auth.user!.email!

  try {
    const body = await request.json().catch(() => ({}))
    const label = typeof body.label === 'string' ? body.label.trim() : ''
    if (!label) {
      return NextResponse.json({ error: 'label is required' }, { status: 400 })
    }

    let expiresInDays: number | null = DEFAULT_EXPIRES_DAYS
    if (body.expiresInDays === null) {
      expiresInDays = null
    } else if (typeof body.expiresInDays === 'number' && body.expiresInDays > 0) {
      expiresInDays = Math.floor(body.expiresInDays)
    }

    logApi('POST', '/api/keys', email)

    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })

    const id = randomUUID()
    const createdAt = new Date().toISOString()
    const expiresAt =
      expiresInDays === null
        ? null
        : new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).toISOString()

    await addApiKey(email, { id, label, publicKey, createdAt, expiresAt })

    const apiUrl = process.env.NEXTAUTH_URL || 'http://localhost:3000'
    // Single-string credential the user pastes into `tinkernote auth`. The
    // raw PEM is still returned for anyone wiring the env vars up by hand.
    const token = encodeTinkerToken({ apiUrl, email, keyId: id, privateKey })

    return NextResponse.json({
      id,
      label,
      publicKey,
      createdAt,
      expiresAt,
      privateKey,
      token,
    })
  } catch (err) {
    logError('POST', '/api/keys', email, err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/**
 * Revokes an API key by id. Query: ?id=<keyId>
 */
export async function DELETE(request: NextRequest): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const email = auth.user!.email!

  try {
    const id = new URL(request.url).searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })

    logApi('DELETE', `/api/keys?id=${id}`, email)
    const ok = await revokeApiKey(email, id)
    if (!ok) return NextResponse.json({ error: 'Key not found' }, { status: 404 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    logError('DELETE', '/api/keys', email, err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
