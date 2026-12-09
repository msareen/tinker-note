import { NextRequest, NextResponse } from '@/lib/http'
import { requestHeaders } from '@/lib/requestContext'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { readAppState, setRemoteMcpEnabled } from '@/lib/appState'
import { remoteMcpStatus } from '@/lib/remoteMcp'
import { logApi, logError } from '@/lib/logger'
import type { ErrorResponse } from '@/types/api'

interface RemoteMcpResponse {
  /** The user's setting. */
  enabled: boolean
  /** Whether remote MCP actually works right now (setting on *and* vault server-managed or absent). */
  allowed: boolean
  /** Why not, when it doesn't. */
  reason?: 'zero-knowledge' | 'disabled'
}

async function describe(baseDir: string, enabled: boolean): Promise<RemoteMcpResponse> {
  const status = await remoteMcpStatus(baseDir)
  return status.allowed ? { enabled, allowed: true } : { enabled, allowed: false, reason: status.reason }
}

/** Settings → Connect coding agents: is remote MCP on for this account, and would it work. */
export async function GET(): Promise<NextResponse<RemoteMcpResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const email = auth.user!.email!
  let baseDir: string | undefined
  try {
    baseDir = await getUserDataDir(email)
    logApi('GET', '/api/app-state/remote-mcp', email)
    const state = await readAppState(baseDir)
    return NextResponse.json(await describe(baseDir, state.remoteMcpEnabled))
  } catch (err) {
    logError('GET', '/api/app-state/remote-mcp', email, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, baseDir) }, { status: 500 })
  }
}

/**
 * Turns remote MCP on or off. Browser session only: an API key — least of all
 * a remote one — must not be able to widen its own access.
 */
export async function PUT(request: NextRequest): Promise<NextResponse<RemoteMcpResponse | ErrorResponse>> {
  if ((await requestHeaders()).get('authorization')?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Change this setting from the app' }, { status: 403 })
  }
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const email = auth.user!.email!
  let baseDir: string | undefined
  try {
    baseDir = await getUserDataDir(email)
    const body = (await request.json().catch(() => ({}))) as { enabled?: unknown }
    if (typeof body.enabled !== 'boolean') {
      return NextResponse.json({ error: 'enabled must be a boolean' }, { status: 400 })
    }
    logApi('PUT', '/api/app-state/remote-mcp', email)
    const enabled = await setRemoteMcpEnabled(baseDir, body.enabled)
    return NextResponse.json(await describe(baseDir, enabled))
  } catch (err) {
    logError('PUT', '/api/app-state/remote-mcp', email, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, baseDir) }, { status: 500 })
  }
}
