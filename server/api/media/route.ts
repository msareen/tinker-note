import { readVault } from '@/lib/vaultStore'
import { checkMediaWrite } from '@/lib/vaultWriteGuard'
import { NextRequest, NextResponse } from '@/lib/http'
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
  replaceMediaContent,
  updateMediaEncryption,
  mediaFilePath,
} from '@/lib/media'
import { ownerMediaType, mediaSecurityHeaders } from '@/lib/mediaTypes'
import type { ErrorResponse, MediaEntry, OkResponse } from '@/types/api'

const MAX_REPLACE_BYTES = 100 * 1024 * 1024 // same cap as the upload route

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

    const absPath = mediaFilePath(userDir, filename)
    // Type from the stored file's extension, not from `.media.json` (S-03).
    const securityHeaders = mediaSecurityHeaders(ownerMediaType(filename), filename)
    let stat: Awaited<ReturnType<typeof fs.stat>>
    try {
      stat = await fs.stat(absPath)
    } catch {
      return NextResponse.json({ error: 'File not found on disk' }, { status: 404 })
    }

    // Revalidate on every use rather than `immutable`: a file's bytes now
    // change in place when encryption is enabled or disabled, and a browser
    // holding "immutable" bytes for this URL would keep serving the old form
    // — a plaintext copy after enabling, or undecryptable ciphertext after
    // disabling. The weak ETag changes with the size/mtime that any
    // replacement changes, so an unchanged file is a cheap `304`.
    const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`
    const rangeHeader = request.headers.get('range')

    if (!rangeHeader && request.headers.get('if-none-match') === etag) {
      return new Response(null, {
        status: 304,
        headers: { ETag: etag, 'Cache-Control': 'private, no-cache', ...securityHeaders },
      })
    }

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
          'Cache-Control': 'private, no-cache',
          ETag: etag,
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
        'Cache-Control': 'private, no-cache',
        ETag: etag,
      },
    })
  } catch (err) {
    console.error('[media] GET error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/**
 * PUT /api/media
 * Replaces an existing attachment's bytes **and** encryption metadata in
 * place, keeping its id, filename and display name — used by encryption
 * enrollment (plaintext → ciphertext) and "Disable encryption" (ciphertext →
 * plaintext). Accepts multipart/form-data: `id`, `file`, and — only when the
 * new bytes are ciphertext — the same `enc*` fields `POST /api/media/upload`
 * takes (`encWrappedKey`, `encNoncePrefix`, `encChunkSize`, `encPlaintextSize`,
 * `encGen`). Omitting them stores plaintext and clears the entry's
 * `encryption` field.
 *
 * Like the upload route, the encryption fields are treated as opaque: only
 * their presence and shape are checked. `mediaId` is not accepted here — the
 * ciphertext's chunk AAD binds the entry's own `id`, which already exists.
 */
export async function PUT(request: NextRequest): Promise<NextResponse<OkResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return NextResponse.json({ error: 'Failed to parse form data' }, { status: 400 })
  }

  const id = formData.get('id')
  const file = formData.get('file')
  if (typeof id !== 'string' || !id || !(file instanceof File)) {
    return NextResponse.json({ error: 'id and file are required' }, { status: 400 })
  }
  if (file.size > MAX_REPLACE_BYTES) {
    return NextResponse.json({ error: 'File exceeds 100 MB limit' }, { status: 413 })
  }

  let encryption: MediaEntry['encryption'] | undefined
  const wrappedKey = formData.get('encWrappedKey')
  if (wrappedKey !== null) {
    const noncePrefix = formData.get('encNoncePrefix')
    const chunkSize = formData.get('encChunkSize')
    const plaintextSize = formData.get('encPlaintextSize')
    const gen = formData.get('encGen')
    if (
      typeof wrappedKey !== 'string' || !wrappedKey ||
      typeof noncePrefix !== 'string' || !noncePrefix ||
      typeof chunkSize !== 'string' || !/^\d+$/.test(chunkSize) ||
      typeof plaintextSize !== 'string' || !/^\d+$/.test(plaintextSize) ||
      typeof gen !== 'string' || !/^\d+$/.test(gen)
    ) {
      return NextResponse.json({ error: 'Malformed encryption metadata' }, { status: 400 })
    }
    encryption = {
      wrappedKey,
      noncePrefix,
      chunkSize: Number(chunkSize),
      plaintextSize: Number(plaintextSize),
      gen: Number(gen),
    }
  }

  try {
    const userDir = await getUserDataDir(userEmail)
    const refusal = checkMediaWrite(encryption, await readVault(userDir))
    if (refusal) return NextResponse.json(refusal.body as unknown as ErrorResponse, { status: refusal.status })
    const entry = await replaceMediaContent(userDir, id, Buffer.from(await file.arrayBuffer()), encryption)
    if (!entry) return NextResponse.json({ error: 'Media entry not found' }, { status: 404 })
    // Deliberately not audited: this is an in-place re-encoding of an existing
    // attachment (same content, same name), not a user-visible change, and
    // logging it as an upload would bury the real activity log under one
    // entry per attachment for the duration of a conversion.
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[media] PUT error', err)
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
    if (encryption) {
      const refusal = checkMediaWrite(encryption, await readVault(userDir))
      if (refusal) return NextResponse.json(refusal.body as unknown as ErrorResponse, { status: refusal.status })
    }
    if (newName?.trim()) await renameMediaEntry(userDir, id, newName.trim())
    if (encryption) await updateMediaEncryption(userDir, id, encryption)
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[media] PATCH error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
