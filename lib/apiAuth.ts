import { getSession } from '@/lib/auth'
import { ensureUserVaultDir, getUserByEmail, getUserDataDir } from '@/lib/fileSystem'
import { verifyBearerAssertion } from '@/lib/apiKeyAuth'
import { REMOTE_MCP_HEADER, remoteMcpRefusalMessage, remoteMcpStatus } from '@/lib/remoteMcp'
import { requestHeaders } from '@/lib/requestContext'
import { NextResponse } from '@/lib/http'
import type { Session } from '@/types/session'
import type { ErrorResponse } from '@/types/api'

/** Shared approval/vault gate used by both the cookie and bearer auth paths. */
async function approvedSessionForEmail(
  email: string
): Promise<Session | NextResponse<ErrorResponse>> {
  try {
    await getUserDataDir(email)
  } catch {
    return NextResponse.json({ error: 'User vault does not exist' }, { status: 401 })
  }

  const entry = await getUserByEmail(email)
  if (!entry || entry.approval !== 'approved') {
    return NextResponse.json({ error: 'Account is not approved' }, { status: 403 })
  }

  // Self-heal vaults for users approved before approval provisioned the
  // folder on disk. Cached, so this is a no-op after the first request.
  await ensureUserVaultDir(email)

  return { user: { email, name: entry.name }, expires: '' } as Session
}

export interface RequireAuthOptions {
  /**
   * Accept a `remote-mcp` API key on this route (still only while the account
   * allows remote MCP). **Off by default**: a remote key is sent to a server on
   * every request, so it is only good for what the MCP tools need — reading and
   * writing notes and folders, search, and unlocking a server-managed vault —
   * never for managing keys, devices or the vault itself.
   */
  allowRemoteMcp?: boolean
  /**
   * Refuse a bearer (API key) credential outright: the route needs a browser
   * session. For routes that mint or replace credentials (`POST /api/keys`,
   * `PUT /api/auth/password`), so a stolen key can't create its own successor
   * or change the login proof. `403 session-required`.
   */
  sessionOnly?: boolean
}

export async function requireAuth(opts: RequireAuthOptions = {}): Promise<Session | NextResponse<ErrorResponse>> {
  // Programmatic CLI access: an EdDSA bearer assertion signed with the user's
  // API key. Verified here (not in the edge middleware, which lacks the crypto).
  const authHeader = (await requestHeaders()).get('authorization')
  if (authHeader?.startsWith('Bearer ')) {
    if (opts.sessionOnly) {
      return NextResponse.json(
        { error: 'session-required', message: 'This needs a signed-in browser session, not an API key.' },
        { status: 403 },
      ) as NextResponse<ErrorResponse>
    }
    const verified = await verifyBearerAssertion(authHeader)
    if (!verified) {
      return NextResponse.json({ error: 'Invalid API key' }, { status: 401 })
    }
    // Reuse the same approval/vault gate so revoked users lose CLI access too.
    const session = await approvedSessionForEmail(verified.email)
    if (session instanceof NextResponse) return session
    if (verified.scope !== 'remote-mcp') {
      // Forwarded by the remote MCP service: only a remote MCP key may be used
      // there, or any ordinary key would bypass the checks below.
      if ((await requestHeaders()).get(REMOTE_MCP_HEADER)) {
        return NextResponse.json(
          { error: 'remote-mcp-not-allowed', message: remoteMcpRefusalMessage('not-remote-key') },
          { status: 403 },
        ) as NextResponse<ErrorResponse>
      }
      return session
    }

    if (!opts.allowRemoteMcp) {
      return NextResponse.json(
        { error: 'remote-mcp-not-allowed', message: remoteMcpRefusalMessage('route') },
        { status: 403 },
      ) as NextResponse<ErrorResponse>
    }
    const status = await remoteMcpStatus(await getUserDataDir(verified.email))
    if (!status.allowed) {
      return NextResponse.json(
        { error: 'remote-mcp-not-allowed', message: remoteMcpRefusalMessage(status.reason) },
        { status: 403 },
      ) as NextResponse<ErrorResponse>
    }
    return session
  }

  const session = await getSession()
  if (!session?.user?.email) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // Enforce vault existence + approval state on every request so revoke takes
  // effect immediately, even for users with an existing JWT.
  return approvedSessionForEmail(session.user.email)
}

export async function requireAdmin(): Promise<Session | NextResponse<ErrorResponse>> {
  const result = await requireAuth()
  if (result instanceof NextResponse) return result

  const adminEmail = process.env.ADMIN_EMAIL?.toLowerCase()
  const callerEmail = result.user?.email?.toLowerCase()

  if (!adminEmail || !callerEmail || callerEmail !== adminEmail) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  return result
}
