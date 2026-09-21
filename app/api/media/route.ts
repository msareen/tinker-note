import { NextRequest, NextResponse } from 'next/server'
import { createReadStream } from 'fs'
import { Readable } from 'stream'
import fs from 'fs/promises'
import path from 'path'
import { requireAuth } from '@/lib/apiAuth'
import { logAudit } from '@/lib/audit'
import { getUserDataDir } from '@/lib/fileSystem'
import {
  findMediaEntry,
  deleteMediaEntry,
  renameMediaEntry,
  updateMediaEncryption,
  getMediaDirPath,
} from '@/lib/media'
import type { ErrorResponse, MediaEntry, OkResponse } from '@/types/api'

/** Validates that a filename param is a bare name with no path separators or traversal. */
function validateFilename(filename: string | null): filename is string {
  if (!filename) return false
  return !filename.includes('/') && !filename.includes('\\') && !filename.includes('..')
}

/**
 * GET /api/media?path=filename.ext
 * Serves a media file from the authenticated user's .media/ folder.
 * Supports HTTP Range requests for video/audio scrubbing.
 */
export async function GET(request: NextRequest): Promise<Response | NextResponse<ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  const filename = request.nextUrl.searchParams.get('path')
  if (!validateFilename(filename)) {
    return NextResponse.json({ error: 'Invalid path parameter' }, { status: 400 })
  }

  try {
    const userDir = await getUserDataDir(userEmail)
    const entry = await findMediaEntry(userDir, filename)
    if (!entry) {
      return NextResponse.json({ error: 'Media entry not found' }, { status: 404 })
    }

    const absPath = path.join(getMediaDirPath(userDir), filename)
    let stat: Awaited<ReturnType<typeof fs.stat>>
    try {
      stat = await fs.stat(absPath)
    } catch {
      return NextResponse.json({ error: 'File not found on disk' }, { status: 404 })
    }

    const rangeHeader = request.headers.get('range')

    if (rangeHeader) {
      const rangeMatch = rangeHeader.match(/bytes=(\d*)-(\d*)/)
      if (!rangeMatch) {
        return new Response('Invalid Range header', {
          status: 416,
          headers: { 'Content-Range': `bytes */${stat.size}` },
        })
      }
      const start = rangeMatch[1] ? parseInt(rangeMatch[1], 10) : 0
      const end = rangeMatch[2] ? parseInt(rangeMatch[2], 10) : stat.size - 1
      const clampedEnd = Math.min(end, stat.size - 1)

      if (start > clampedEnd || start < 0) {
        return new Response('Range Not Satisfiable', {
          status: 416,
          headers: { 'Content-Range': `bytes */${stat.size}` },
        })
      }

      const chunkSize = clampedEnd - start + 1
      const nodeStream = createReadStream(absPath, { start, end: clampedEnd })
      const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream

      return new Response(webStream, {
        status: 206,
        headers: {
          'Content-Range': `bytes ${start}-${clampedEnd}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(chunkSize),
          'Content-Type': entry.type,
          'Cache-Control': 'private, max-age=3600',
        },
      })
    }

    // Full file response
    const nodeStream = createReadStream(absPath)
    const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream

    return new Response(webStream, {
      status: 200,
      headers: {
        'Content-Type': entry.type,
        'Content-Length': String(stat.size),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'private, max-age=31536000, immutable',
      },
    })
  } catch (err) {
    console.error('[media] GET error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/**
 * DELETE /api/media?path=filename.ext
 * Removes the media file from disk and its entry from .media.json.
 */
export async function DELETE(
  request: NextRequest
): Promise<NextResponse<OkResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  const filename = request.nextUrl.searchParams.get('path')
  if (!validateFilename(filename)) {
    return NextResponse.json({ error: 'Invalid path parameter' }, { status: 400 })
  }

  try {
    const userDir = await getUserDataDir(userEmail)
    const entry = await findMediaEntry(userDir, filename)
    if (!entry) {
      return NextResponse.json({ error: 'Media entry not found' }, { status: 404 })
    }

    await deleteMediaEntry(userDir, entry.id)
    await logAudit(userDir, 'media-delete', filename)
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[media] DELETE error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/**
 * PATCH /api/media
 * Renames the display name of a media entry, and/or replaces its encryption
 * metadata (Vault Key rotation — see `lib/media.ts#updateMediaEncryption`).
 * Body: { id: string, newName?: string, encryption?: MediaEntry['encryption'] }
 * — at least one of `newName`/`encryption` is required.
 */
export async function PATCH(
  request: NextRequest
): Promise<NextResponse<OkResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let body: { id?: string; newName?: string; encryption?: MediaEntry['encryption'] }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const { id, newName, encryption } = body
  if (!id || (!newName?.trim() && !encryption)) {
    return NextResponse.json({ error: 'id and (newName or encryption) are required' }, { status: 400 })
  }
  if (
    encryption !== undefined &&
    (typeof encryption.wrappedKey !== 'string' ||
      typeof encryption.noncePrefix !== 'string' ||
      typeof encryption.chunkSize !== 'number' ||
      typeof encryption.plaintextSize !== 'number' ||
      typeof encryption.gen !== 'number')
  ) {
    return NextResponse.json({ error: 'Malformed encryption metadata' }, { status: 400 })
  }

  try {
    const userDir = await getUserDataDir(userEmail)
    if (newName?.trim()) await renameMediaEntry(userDir, id, newName.trim())
    if (encryption) await updateMediaEncryption(userDir, id, encryption)
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[media] PATCH error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
