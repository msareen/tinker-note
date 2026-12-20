import { checkNoteWrite } from '@/lib/vaultWriteGuard'
import { readVault } from '@/lib/vaultStore'
import { NextRequest, NextResponse } from '@/lib/http'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import {
  listEntries,
  purgeAll,
  purgeEntry,
  readRecycleContent,
  writeRecycleContent,
  RecycleNotFoundError,
} from '@/lib/recycle'
import { logApi, logError } from '@/lib/logger'
import type { RecycleContentRequest, RecycleContentResponse } from '@/types/api'

/**
 * Lists the recycle bin, or — with `?id=` — returns that one note's raw
 * content (see {@link RecycleContentResponse}), which encryption enrollment and
 * "Disable encryption" use to convert deleted notes like any other.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  // Remote MCP may list and read the bin (`list_deleted`, `read_deleted`); PUT
  // (enrollment's in-place rewrite) and DELETE (gone for good) stay off the list.
  const auth = await requireAuth({ allowRemoteMcp: true })
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!
  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const id = new URL(request.url).searchParams.get('id')
    if (id) {
      logApi('GET', `/api/recycle?id=${id}`, userEmail)
      const { entry, content } = await readRecycleContent(id, userBaseDir)
      return NextResponse.json({ id, fileName: entry.fileName, content } satisfies RecycleContentResponse)
    }
    logApi('GET', '/api/recycle', userEmail)
    const entries = await listEntries(userBaseDir)
    return NextResponse.json({ entries })
  } catch (err) {
    if (err instanceof RecycleNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 })
    }
    logError('GET', '/api/recycle', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}

/**
 * Replaces one recycled note's content in place — see
 * {@link RecycleContentRequest}. The entry's name and deletion time are kept.
 */
export async function PUT(request: NextRequest): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!
  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    const body = (await request.json().catch(() => null)) as Partial<RecycleContentRequest> | null
    if (!body || typeof body.id !== 'string' || !body.id || typeof body.content !== 'string') {
      return NextResponse.json({ error: 'id and content are required' }, { status: 400 })
    }
    logApi('PUT', `/api/recycle?id=${body.id}`, userEmail)
    const refusal = checkNoteWrite(body.content, await readVault(userBaseDir))
    if (refusal) return NextResponse.json(refusal.body, { status: refusal.status })
    await writeRecycleContent(body.id, body.content, userBaseDir)
    return NextResponse.json({ ok: true })
  } catch (err) {
    if (err instanceof RecycleNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 })
    }
    logError('PUT', '/api/recycle', userEmail, err)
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
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    const all = searchParams.get('all')
    if (all === '1') {
      logApi('DELETE', '/api/recycle?all=1', userEmail)
      await purgeAll(userBaseDir)
      return NextResponse.json({ ok: true })
    }
    if (!id) return NextResponse.json({ error: 'id or all=1 required' }, { status: 400 })
    logApi('DELETE', `/api/recycle?id=${id}`, userEmail)
    await purgeEntry(id, userBaseDir)
    return NextResponse.json({ ok: true })
  } catch (err) {
    if (err instanceof RecycleNotFoundError) {
      return NextResponse.json({ error: err.message }, { status: 404 })
    }
    logError('DELETE', '/api/recycle', userEmail, err)
    return NextResponse.json({ error: sanitizeErrorMessage(err, userBaseDir) }, { status: 500 })
  }
}
