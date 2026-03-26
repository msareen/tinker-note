import { NextRequest, NextResponse } from 'next/server'
import { buildFolderTree, createFolder, deleteFolder, getUserDataDir } from '@/lib/fileSystem'
import { invalidateCache } from '@/lib/fileCache'
import { requireAuth } from '@/lib/apiAuth'

export async function GET() {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    const userBaseDir = await getUserDataDir(userEmail)
    const tree = await buildFolderTree(userBaseDir)
    return NextResponse.json({ tree })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    const userBaseDir = await getUserDataDir(userEmail)
    const { path: folderPath } = await request.json()
    if (!folderPath) return NextResponse.json({ error: 'path required' }, { status: 400 })
    await createFolder(folderPath, userBaseDir)
    invalidateCache(userEmail)
    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    const userBaseDir = await getUserDataDir(userEmail)
    const { searchParams } = new URL(request.url)
    const folderPath = searchParams.get('path')
    if (!folderPath) return NextResponse.json({ error: 'path required' }, { status: 400 })
    await deleteFolder(folderPath, userBaseDir)
    invalidateCache(userEmail)
    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
