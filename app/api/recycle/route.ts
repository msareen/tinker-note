import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir, sanitizeErrorMessage } from '@/lib/fileSystem'
import { listEntries, purgeAll, purgeEntry, RecycleNotFoundError } from '@/lib/recycle'
import { logApi, logError } from '@/lib/logger'

export async function GET(): Promise<NextResponse> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!
  let userBaseDir: string | undefined
  try {
    userBaseDir = await getUserDataDir(userEmail)
    logApi('GET', '/api/recycle', userEmail)
    const entries = await listEntries(userBaseDir)
    return NextResponse.json({ entries })
  } catch (err) {
    logError('GET', '/api/recycle', userEmail, err)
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
