import { NextRequest, NextResponse } from '@/lib/http'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { readVault } from '@/lib/vaultStore'
import { checkNoteWrite } from '@/lib/vaultWriteGuard'
import { logAudit } from '@/lib/audit'
import { logApi, logError } from '@/lib/logger'
import {
  deletePluginData,
  listPluginData,
  MAX_PLUGIN_VALUE_BYTES,
  PluginDataNameError,
  PluginDataNotFoundError,
  pluginDataPath,
  readPluginData,
  writePluginData,
} from '@/lib/pluginData'
import type {
  ErrorResponse,
  PluginDataContentResponse,
  PluginDataListResponse,
  PluginDataWriteRequest,
} from '@/types/api'

/**
 * Plugin storage (`.plugin-data/<plugin>/<key>.json`). Values are opaque text: JSON for a plaintext
 * vault, an **envelope** for an encrypted one, written by the client. The server only ever looks at
 * an envelope's header (`checkNoteWrite`, the same guard notes use), so an encrypted vault stays
 * zero-knowledge when a plugin stores something.
 *
 * - `GET` — no params lists every value (no contents); `?plugin=` lists one plugin's; `?plugin=&key=`
 *   returns that value's content.
 * - `PUT` — `{ plugin, key, content, mtime? }`. Refused with the vault write guard's `409`s
 *   (`vault-encrypted`, `no-vault`, `stale-vault`) exactly as a note write would be.
 * - `DELETE` — `?plugin=&key=` removes one value, `?plugin=` all of a plugin's data. Idempotent.
 */
export async function GET(request: NextRequest): Promise<NextResponse<PluginDataListResponse | PluginDataContentResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!
  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const params = new URL(request.url).searchParams
    const plugin = params.get('plugin') ?? undefined
    const key = params.get('key') ?? undefined
    if (key !== undefined && plugin === undefined) {
      return NextResponse.json({ error: 'plugin is required with key' }, { status: 400 })
    }
    if (plugin !== undefined && key !== undefined) {
      logApi('GET', `/api/plugin-data?plugin=${plugin}&key=${key}`, userEmail)
      const { content, mtime } = await readPluginData(userBaseDir, plugin, key)
      return NextResponse.json({ plugin, key, content, mtime })
    }
    logApi('GET', '/api/plugin-data', userEmail)
    return NextResponse.json({ entries: await listPluginData(userBaseDir, plugin) })
  } catch (err) {
    if (err instanceof PluginDataNameError) return NextResponse.json({ error: err.message }, { status: 400 })
    if (err instanceof PluginDataNotFoundError) return NextResponse.json({ error: err.message }, { status: 404 })
    logError('GET', '/api/plugin-data', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}

export async function PUT(request: NextRequest): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!
  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const body = (await request.json().catch(() => null)) as Partial<PluginDataWriteRequest> | null
    if (!body || typeof body.plugin !== 'string' || typeof body.key !== 'string' || typeof body.content !== 'string') {
      return NextResponse.json({ error: 'plugin, key and content are required' }, { status: 400 })
    }
    if (Buffer.byteLength(body.content, 'utf-8') > MAX_PLUGIN_VALUE_BYTES) {
      return NextResponse.json({ error: `A stored value is limited to ${MAX_PLUGIN_VALUE_BYTES / 1024} KiB` }, { status: 413 })
    }
    logApi('PUT', `/api/plugin-data?plugin=${body.plugin}&key=${body.key}`, userEmail)
    const refusal = checkNoteWrite(body.content, await readVault(userBaseDir))
    if (refusal) return NextResponse.json(refusal.body, { status: refusal.status })
    const mtime = await writePluginData(userBaseDir, body.plugin, body.key, body.content, body.mtime)
    await logAudit(userBaseDir, 'plugin-data-write', pluginDataPath(body.plugin, body.key))
    return NextResponse.json({ ok: true, mtime })
  } catch (err) {
    if (err instanceof PluginDataNameError) return NextResponse.json({ error: err.message }, { status: 400 })
    logError('PUT', '/api/plugin-data', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!
  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const params = new URL(request.url).searchParams
    const plugin = params.get('plugin')
    const key = params.get('key') ?? undefined
    if (!plugin) return NextResponse.json({ error: 'plugin is required' }, { status: 400 })
    logApi('DELETE', `/api/plugin-data?plugin=${plugin}${key ? `&key=${key}` : ''}`, userEmail)
    await deletePluginData(userBaseDir, plugin, key)
    await logAudit(userBaseDir, 'plugin-data-delete', key ? pluginDataPath(plugin, key) : `.plugin-data/${plugin}`)
    return NextResponse.json({ ok: true })
  } catch (err) {
    if (err instanceof PluginDataNameError) return NextResponse.json({ error: err.message }, { status: 400 })
    logError('DELETE', '/api/plugin-data', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
