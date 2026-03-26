import { NextRequest, NextResponse } from 'next/server'
import { getCache, setCache, invalidateCache } from '@/lib/fileCache'
import {
  buildFileTree,
  readFile,
  writeFile,
  deleteFile,
  FileExistsError,
  getUserDataDir,
} from '@/lib/fileSystem'
import { requireAuth } from '@/lib/apiAuth'

export async function GET(request: NextRequest) {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    const userBaseDir = await getUserDataDir(userEmail)
    const { searchParams } = new URL(request.url)
    const filePath = searchParams.get('path')

    if (filePath) {
      const file = await readFile(filePath, userBaseDir)
      return NextResponse.json(file)
    }

    // Return file tree (cached per user)
    let cached = getCache(userEmail)
    if (!cached) {
      const tree = await buildFileTree(userBaseDir)
      cached = { tree, builtAt: Date.now() }
      setCache(userEmail, cached)
    }

    return NextResponse.json({ tree: cached.tree, cachedAt: cached.builtAt })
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
    const { path: filePath, content } = await request.json()
    if (!filePath) return NextResponse.json({ error: 'path required' }, { status: 400 })
    await writeFile(filePath, content ?? '', userBaseDir, false)
    invalidateCache(userEmail)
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
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  try {
    const userBaseDir = await getUserDataDir(userEmail)
    const { path: filePath, content } = await request.json()
    if (!filePath) return NextResponse.json({ error: 'path required' }, { status: 400 })
    await writeFile(filePath, content ?? '', userBaseDir)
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
    const filePath = searchParams.get('path')
    if (!filePath) return NextResponse.json({ error: 'path required' }, { status: 400 })
    await deleteFile(filePath, userBaseDir)
    invalidateCache(userEmail)
    return NextResponse.json({ ok: true })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}
