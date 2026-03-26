import { NextRequest, NextResponse } from 'next/server'
import { renameFile } from '@/lib/fileSystem'
import { invalidateCache } from '@/lib/fileCache'
import { requireAuth } from '@/lib/apiAuth'

export async function POST(request: NextRequest) {
  const denied = await requireAuth()
  if (denied) return denied

  try {
    const { oldPath, newPath } = await request.json()
    if (!oldPath || !newPath) {
      return NextResponse.json({ error: 'oldPath and newPath required' }, { status: 400 })
    }
    await renameFile(oldPath, newPath)
    invalidateCache()
    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
