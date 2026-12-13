import { NextRequest, NextResponse } from '@/lib/http'
import { requireAuth } from '@/lib/apiAuth'
import { getAppOrigin } from '@/lib/appUrl'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { setRemoteMcpEnabled } from '@/lib/appState'
import { remoteMcpStatus } from '@/lib/remoteMcp'
import { issueCode } from '@/lib/oauth/core'
import { checkAuthorizeRequest, pickAuthorizeParams, redirectWith, type AuthorizeCheck } from '@/lib/oauth/service'
import { logApi, logError } from '@/lib/logger'

/**
 * The consent step of the OAuth flow for web connectors (see `server/oauth.ts`).
 * The page at `/oauth/authorize` (the SPA) calls this: GET to check the request
 * and describe who is asking, POST to allow or refuse.
 *
 * **Session only.** A bearer credential — least of all a remote MCP key — must
 * not be able to approve another app; `requireAuth({ sessionOnly: true })`
 * refuses it. Browser writes also need a same-origin `Origin` (server guard).
 */

const ZERO_KNOWLEDGE_MESSAGE =
  'Your vault is end-to-end encrypted, so this server cannot read it for a remote app. ' +
  'Use the local MCP server instead, or switch the vault to server-managed in Settings → Vault Security.'

function describeRedirect(redirectUri: string): string {
  const u = new URL(redirectUri)
  return u.protocol === 'https:' || u.protocol === 'http:' ? u.host : `${u.protocol}//${u.host}`
}

function refusal(check: Extract<AuthorizeCheck, { ok: false }>): NextResponse {
  if ('fatal' in check) return NextResponse.json({ error: 'invalid-request', message: check.fatal }, { status: 400 })
  return NextResponse.json(
    { error: check.error, message: check.description, redirectTo: check.redirectTo },
    { status: 400 },
  )
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const auth = await requireAuth({ sessionOnly: true })
  if (auth instanceof NextResponse) return auth
  const email = auth.user!.email!
  let baseDir: string | undefined
  try {
    baseDir = await getUserDataDir(email)
    logApi('GET', '/api/oauth/authorize', email)
    const url = new URL(request.url)
    const params = pickAuthorizeParams(Object.fromEntries(url.searchParams))
    const check = await checkAuthorizeRequest(getAppOrigin(request), params)
    if (!check.ok) return refusal(check)
    const status = await remoteMcpStatus(baseDir)
    return NextResponse.json({
      clientName: check.client.name,
      redirectHost: describeRedirect(check.redirectUri),
      // `disabled` is fine: approving switches remote MCP on. Only an end-to-end vault blocks it.
      blocked: !status.allowed && status.reason === 'zero-knowledge' ? ZERO_KNOWLEDGE_MESSAGE : null,
      remoteMcpOn: status.allowed,
    })
  } catch (err) {
    logError('GET', '/api/oauth/authorize', email, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, baseDir) }, { status: 500 })
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const auth = await requireAuth({ sessionOnly: true })
  if (auth instanceof NextResponse) return auth
  const email = auth.user!.email!
  let baseDir: string | undefined
  try {
    baseDir = await getUserDataDir(email)
    const body = (await request.json().catch(() => ({}))) as { params?: unknown; decision?: unknown }
    if (body.decision !== 'approve' && body.decision !== 'deny') {
      return NextResponse.json({ error: 'decision must be "approve" or "deny"' }, { status: 400 })
    }
    logApi('POST', '/api/oauth/authorize', email)
    const origin = getAppOrigin(request)
    const check = await checkAuthorizeRequest(origin, pickAuthorizeParams(body.params))
    if (!check.ok) return refusal(check)

    if (body.decision === 'deny') {
      return NextResponse.json({
        redirectTo: redirectWith(check.redirectUri, origin, {
          error: 'access_denied',
          error_description: 'The user declined.',
          state: check.state,
        }),
      })
    }

    const status = await remoteMcpStatus(baseDir)
    if (!status.allowed && status.reason === 'zero-knowledge') {
      return NextResponse.json({ error: 'zero-knowledge', message: ZERO_KNOWLEDGE_MESSAGE }, { status: 409 })
    }
    // Allowing an app is the opt-in that Settings → Remote MCP otherwise asks for separately.
    if (!status.allowed) await setRemoteMcpEnabled(baseDir, true)

    const code = issueCode({
      clientId: check.client.id,
      redirectUri: check.redirectUri,
      codeChallenge: check.codeChallenge,
      email: email.toLowerCase(),
      resource: check.resource,
    })
    return NextResponse.json({ redirectTo: redirectWith(check.redirectUri, origin, { code, state: check.state }) })
  } catch (err) {
    logError('POST', '/api/oauth/authorize', email, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, baseDir) }, { status: 500 })
  }
}
