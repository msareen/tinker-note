import { NextRequest, NextResponse } from 'next/server'
import { getCache, setCache, invalidateCache } from '@/lib/fileCache'
import {
  buildFileTree,
  readFile,
  writeFile,
  deleteFile,
  FileExistsError,
} from '@/lib/fileSystem'
import { requireAuth } from '@/lib/apiAuth'
import path from 'path'

function getNotesDir(): string {
  const dir = process.env.ORGANIZER_DIR
  if (!dir) throw new Error('ORGANIZER_DIR not set')
  return path.resolve(dir)
}

export async function GET(request: NextRequest) {
  const denied = await requireAuth()
  if (denied) return denied

  try {
    const { searchParams } = new URL(request.url)
    const filePath = searchParams.get('path')

    if (filePath) {
      const file = await readFile(filePath)
      return NextResponse.json(file)
    }

    // Return file tree (cached)
    let cached = getCache()
    if (!cached) {
      const tree = await buildFileTree(getNotesDir())
      cached = { tree, builtAt: Date.now() }
      setCache(cached)
    }

    return NextResponse.json({ tree: cached.tree, cachedAt: cached.builtAt })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const denied = await requireAuth()
  if (denied) return denied

  try {
    const { path: filePath, content } = await request.json()
    if (!filePath) return NextResponse.json({ error: 'path required' }, { status: 400 })
    await writeFile(filePath, content ?? '', false)
    invalidateCache()
    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    if (err instanceof FileExistsError) {
      return NextResponse.json({ error: err.message }, { status: 409 })
    }
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  const denied = await requireAuth()
  if (denied) return denied

  try {
    const { path: filePath, content } = await request.json()
    if (!filePath) return NextResponse.json({ error: 'path required' }, { status: 400 })
    await writeFile(filePath, content ?? '')
    invalidateCache()
    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  const denied = await requireAuth()
  if (denied) return denied

  try {
    const { searchParams } = new URL(request.url)
    const filePath = searchParams.get('path')
    if (!filePath) return NextResponse.json({ error: 'path required' }, { status: 400 })
    await deleteFile(filePath)
    invalidateCache()
    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
