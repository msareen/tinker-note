import { NextRequest, NextResponse } from 'next/server'
import { renameFile } from '@/lib/fileSystem'
import { invalidateCache } from '@/lib/fileCache'

export async function POST(request: NextRequest) {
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
