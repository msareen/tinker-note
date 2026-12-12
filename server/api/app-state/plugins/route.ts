import { NextRequest, NextResponse } from '@/lib/http'
import { requestHeaders } from '@/lib/requestContext'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { readAppState, setPluginState } from '@/lib/appState'
import { isPluginState } from '@/lib/plugins/catalog'
import { logApi, logError } from '@/lib/logger'
import type { ErrorResponse, PluginStatesResponse } from '@/types/api'

/** The marketplace's per-vault choices: plugin id → `enabled | disabled | removed`. */
export async function GET(): Promise<NextResponse<PluginStatesResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const email = auth.user!.email!
  let baseDir: string | undefined
  try {
    baseDir = await getUserDataDir(email)
    logApi('GET', '/api/app-state/plugins', email)
    return NextResponse.json({ states: (await readAppState(baseDir)).plugins })
  } catch (err) {
    logError('GET', '/api/app-state/plugins', email, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, baseDir) }, { status: 500 })
  }
}

/**
 * Sets one plugin's choice: `{ id, state }`, where `state: null` goes back to the plugin's default.
 * Browser session only — what runs in the app (a terminal, say) is not for an API key to switch on.
 */
export async function PUT(request: NextRequest): Promise<NextResponse<PluginStatesResponse | ErrorResponse>> {
  if ((await requestHeaders()).get('authorization')?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Change this setting from the app' }, { status: 403 })
  }
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const email = auth.user!.email!
  let baseDir: string | undefined
  try {
    baseDir = await getUserDataDir(email)
    const body = (await request.json().catch(() => ({}))) as { id?: unknown; state?: unknown }
    if (typeof body.id !== 'string' || !/^[a-z][a-z0-9-]{1,39}$/.test(body.id)) {
      return NextResponse.json({ error: 'id must be a plugin id' }, { status: 400 })
    }
    if (body.state !== null && !isPluginState(body.state)) {
      return NextResponse.json({ error: 'state must be "enabled", "disabled", "removed" or null' }, { status: 400 })
    }
    logApi('PUT', `/api/app-state/plugins?id=${body.id}`, email)
    return NextResponse.json({ states: await setPluginState(baseDir, body.id, body.state) })
  } catch (err) {
    logError('PUT', '/api/app-state/plugins', email, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, baseDir) }, { status: 500 })
  }
}
