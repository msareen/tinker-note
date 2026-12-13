import { NextRequest, NextResponse } from '@/lib/http'
import { requireAuth } from '@/lib/apiAuth'
import { findApiKeyById } from '@/lib/apiKeyStore'
import { getGrant, listGrants } from '@/lib/oauth/store'
import { revokeGrant } from '@/lib/oauth/service'
import { logApi, logError } from '@/lib/logger'

/**
 * Settings → Connect coding agents → Remote: the web apps this account has
 * connected through OAuth (`lib/oauth/`), and a way to disconnect one. Their
 * access keys are not under API Keys; the grant is the thing to revoke.
 * Disconnecting deletes the grant and its keys at once.
 */

export async function GET(): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const email = auth.user!.email!
  try {
    logApi('GET', '/api/oauth/grants', email)
    const grants = await Promise.all(
      (await listGrants(email)).map(async ({ grant, clientName }) => ({
        id: grant.id,
        clientName,
        createdAt: grant.createdAt,
        lastUsedAt: (await findApiKeyById(grant.keyId))?.lastUsedAt ?? null,
        expiresAt: grant.expiresAt,
      })),
    )
    return NextResponse.json({ grants })
  } catch (err) {
    logError('GET', '/api/oauth/grants', email, err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const email = auth.user!.email!
  try {
    const id = new URL(request.url).searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })
    logApi('DELETE', `/api/oauth/grants?id=${id}`, email)
    const grant = await getGrant(id)
    if (!grant || grant.email !== email.toLowerCase()) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    await revokeGrant(grant)
    return NextResponse.json({ ok: true })
  } catch (err) {
    logError('DELETE', '/api/oauth/grants', email, err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
