import { NextRequest, NextResponse } from 'next/server'
import { renameFile, getUserDataDir } from '@/lib/fileSystem'
import { invalidateCache } from '@/lib/fileCache'
import { requireAuth } from '@/lib/apiAuth'

export async function POST(request: NextRequest) {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    const userBaseDir = await getUserDataDir(userEmail)
    const { oldPath, newPath } = await request.json()
    if (!oldPath || !newPath) {
      return NextResponse.json({ error: 'oldPath and newPath required' }, { status: 400 })
    }
    await renameFile(oldPath, newPath, userBaseDir)
    invalidateCache(userEmail)
    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
