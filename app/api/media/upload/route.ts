import { checkMediaWrite } from '@/lib/vaultWriteGuard'
import { readVault } from '@/lib/vaultStore'
import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/apiAuth'
import { getUserDataDir } from '@/lib/fileSystem'
import { logAudit } from '@/lib/audit'
import { saveMediaFile } from '@/lib/photoNote'
import type { MediaEntry, MediaUploadResponse, ErrorResponse } from '@/types/api'

const ALLOWED_MIME_PREFIXES = ['image/', 'audio/', 'video/']
const HEIC_MIME_TYPES = new Set(['image/heic', 'image/heif'])
const MAX_SIZE_BYTES = 100 * 1024 * 1024 // 100 MB (the encrypted form is at most a few hundred bytes larger — 16-byte GCM tag per 64 KiB chunk — so this limit applies equally to ciphertext)
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function isHeic(mimeType: string, filename: string): boolean {
  return HEIC_MIME_TYPES.has(mimeType) || /\.(heic|heif)$/i.test(filename)
}

/**
 * Reads the optional client-side encryption fields off the multipart form —
 * present only when the caller already chunk-encrypted `file`'s bytes (see
 * `lib/crypto/keyring.ts#encryptAttachmentUpload`). This route treats them
 * as opaque strings; it never inspects or validates the crypto inside them
 * (it can't — they're ciphertext-adjacent metadata), only that they're
 * present and well-formed enough to be worth persisting, the same
 * structural-only stance `lib/vaultStore.ts#validateVaultInput` takes for
 * `.vault.json`.
 */
function parseEncryptionFields(
  formData: FormData,
): { encryption?: MediaEntry['encryption']; mediaId?: string; error?: string } {
  const wrappedKey = formData.get('encWrappedKey')
  if (wrappedKey === null) return {} // not an encrypted upload — plaintext vault, untouched

  const noncePrefix = formData.get('encNoncePrefix')
  const chunkSize = formData.get('encChunkSize')
  const plaintextSize = formData.get('encPlaintextSize')
  const gen = formData.get('encGen')
  const mediaId = formData.get('mediaId')

  if (
    typeof wrappedKey !== 'string' || !wrappedKey ||
    typeof noncePrefix !== 'string' || !noncePrefix ||
    typeof chunkSize !== 'string' || !/^\d+$/.test(chunkSize) ||
    typeof plaintextSize !== 'string' || !/^\d+$/.test(plaintextSize) ||
    typeof gen !== 'string' || !/^\d+$/.test(gen) ||
    typeof mediaId !== 'string' || !UUID_RE.test(mediaId)
  ) {
    return { error: 'Malformed encryption metadata' }
  }

  return {
    mediaId,
    encryption: {
      wrappedKey,
      noncePrefix,
      chunkSize: Number(chunkSize),
      plaintextSize: Number(plaintextSize),
      gen: Number(gen),
    },
  }
}

/**
 * POST /api/media/upload
 * Accepts multipart/form-data with a `file` field.
 * Saves to .media/${uuid}${ext} and records in .media.json.
 */
export async function POST(
  request: NextRequest
): Promise<NextResponse<MediaUploadResponse | ErrorResponse>> {
  const auth = await requireAuth()
  if (auth instanceof NextResponse) return auth
  const userEmail = auth.user!.email!

  let formData: FormData
  try {
    formData = await request.formData()
  } catch {
    return NextResponse.json({ error: 'Failed to parse form data' }, { status: 400 })
  }

  const file = formData.get('file')
  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'Missing or invalid file field' }, { status: 400 })
  }

  const isHeicFile = isHeic(file.type, file.name)
  if (!isHeicFile && !ALLOWED_MIME_PREFIXES.some((prefix) => file.type.startsWith(prefix))) {
    return NextResponse.json(
      { error: 'Only image, audio, and video files are allowed' },
      { status: 400 }
    )
  }

  if (file.size > MAX_SIZE_BYTES) {
    return NextResponse.json({ error: 'File exceeds 100 MB limit' }, { status: 413 })
  }

  const { encryption, mediaId, error: encError } = parseEncryptionFields(formData)
  if (encError) {
    return NextResponse.json({ error: encError }, { status: 400 })
  }

  try {
    const userDir = await getUserDataDir(userEmail)
    const refusal = checkMediaWrite(encryption, await readVault(userDir))
    if (refusal) return NextResponse.json(refusal.body as unknown as ErrorResponse, { status: refusal.status })
    const entry = await saveMediaFile(userDir, file, encryption, mediaId)
    await logAudit(userDir, 'media-upload', entry.filename)
    return NextResponse.json({ ok: true, entry })
  } catch (err) {
    console.error('[media/upload] error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
