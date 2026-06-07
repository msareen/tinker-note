import { NextRequest, NextResponse } from 'next/server'
import { createReadStream } from 'fs'
import { Readable } from 'stream'
import fs from 'fs/promises'
import path from 'path'
import { getBlogUserBaseDirBySlug } from '@/lib/blog'
import { findMediaEntry, getMediaDirPath } from '@/lib/media'
import type { ErrorResponse } from '@/types/api'

/** Validates that a filename param is a bare name with no path separators or traversal. */
function validateFilename(filename: string | null): filename is string {
  if (!filename) return false
  return !filename.includes('/') && !filename.includes('\\') && !filename.includes('..')
}

/**
 * GET /api/blog/media?path=filename.ext
 * Public (no auth required) — serves media from the blog user's .media/ folder.
 * Used by published blog posts so readers can see images, audio, and video.
 */
export async function GET(request: NextRequest): Promise<Response | NextResponse<ErrorResponse>> {
  const blogSlug = request.nextUrl.searchParams.get('blogSlug')
  if (!blogSlug) return NextResponse.json({ error: 'blogSlug is required' }, { status: 400 })

  const filename = request.nextUrl.searchParams.get('path')
  if (!validateFilename(filename)) {
    return NextResponse.json({ error: 'Invalid path parameter' }, { status: 400 })
  }

  try {
    const baseDir = await getBlogUserBaseDirBySlug(blogSlug)
    const entry = await findMediaEntry(baseDir, filename)
    if (!entry) {
      return NextResponse.json({ error: 'Media entry not found' }, { status: 404 })
    }

    const absPath = path.join(getMediaDirPath(baseDir), filename)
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
          'Cache-Control': 'public, max-age=3600',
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
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    })
  } catch (err) {
    console.error('[blog/media] GET error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
