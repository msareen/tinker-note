import { NextRequest, NextResponse } from '@/lib/http'
import { createReadStream } from 'fs'
import { Readable } from 'stream'
import fs from 'fs/promises'
import { getBlogUserBaseDirBySlug, getPublishedMediaPath } from '@/lib/blog'
import { publicMediaType, mediaSecurityHeaders } from '@/lib/mediaTypes'
import type { ErrorResponse } from '@/types/api'

/** Validates that a filename param is a bare name with no path separators or traversal. */
function validateFilename(filename: string | null): filename is string {
  if (!filename) return false
  return !filename.includes('/') && !filename.includes('\\') && !filename.includes('..')
}

/**
 * GET /api/blog/media?path=filename.ext
 *
 * Public (no auth required) — serves media from **`.published/media/`**,
 * never a blog owner's whole `.media/` library. Existence in
 * `.published/media/` is itself the access check: `lib/blog.ts#publishFile`
 * only ever copies a file there when a currently-published post's content
 * references it (`media://<filename>`), and `unpublishFile` leaves it in
 * place rather than trying to prove nothing else still references it (see
 * that file's comment) — either way, this route was previously serving
 * *any* file registered in the owner's `.media.json`, published or not,
 * to anyone who knew the slug and filename. That's what this fixes.
 */
export async function GET(request: NextRequest): Promise<Response | NextResponse<ErrorResponse>> {
  const blogSlug = request.nextUrl.searchParams.get('blogSlug')
  if (!blogSlug) return NextResponse.json({ error: 'blogSlug is required' }, { status: 400 })

  const filename = request.nextUrl.searchParams.get('path')
  if (!validateFilename(filename)) {
    return NextResponse.json({ error: 'Invalid path parameter' }, { status: 400 })
  }

  try {
    // The type comes from the file extension through a fixed allowlist, never
    // from `.media.json` (a user can write it). SVG and unknown types are refused.
    const served = publicMediaType(filename)
    if (!served) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    const securityHeaders = mediaSecurityHeaders(served, filename)

    const baseDir = await getBlogUserBaseDirBySlug(blogSlug)
    const absPath = getPublishedMediaPath(baseDir, filename)

    let stat: Awaited<ReturnType<typeof fs.stat>>
    try {
      stat = await fs.stat(absPath)
    } catch {
      return NextResponse.json({ error: 'Not found' }, { status: 404 })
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
          ...securityHeaders,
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
        ...securityHeaders,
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
