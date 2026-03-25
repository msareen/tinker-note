import { NextRequest, NextResponse } from 'next/server'
import { buildFolderTree, createFolder, deleteFolder, resolveSafePath } from '@/lib/fileSystem'
import { invalidateCache } from '@/lib/fileCache'
import path from 'path'

function getNotesDir(): string {
  const dir = process.env.ORGANIZER_DIR
  if (!dir) throw new Error('ORGANIZER_DIR not set')
  return path.resolve(dir)
}

export async function GET() {
  try {
    const tree = await buildFolderTree(getNotesDir())
    return NextResponse.json({ tree })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const { path: folderPath } = await request.json()
    if (!folderPath) return NextResponse.json({ error: 'path required' }, { status: 400 })
    await createFolder(folderPath)
    invalidateCache()
    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const folderPath = searchParams.get('path')
    if (!folderPath) return NextResponse.json({ error: 'path required' }, { status: 400 })
    await deleteFolder(folderPath)
    invalidateCache()
    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
