import { backend } from '@/lib/activeBackend'
import { decryptNote, encryptAttachmentUpload, encryptNote, isUnlocked } from '@/lib/crypto/keyring'
import type { Bytes } from '@/lib/crypto/primitives'
import type { ImageFile, ImportEnv } from '@/lib/importToVault'
import type { DroppedTree } from '@/lib/dropEntries'

/** Uploads one attachment the way `useMediaUpload` does: encrypted client-side whenever the vault is unlocked. */
async function uploadAttachment(file: ImageFile): Promise<string> {
  const form = new FormData()
  if (isUnlocked()) {
    const mediaId = crypto.randomUUID()
    const { ciphertext, meta } = await encryptAttachmentUpload(file.bytes as Bytes, mediaId)
    form.append('file', new Blob([ciphertext], { type: file.type }), file.name)
    form.append('mediaId', mediaId)
    form.append('encWrappedKey', meta.wrappedKey)
    form.append('encNoncePrefix', meta.noncePrefix)
    form.append('encChunkSize', String(meta.chunkSize))
    form.append('encPlaintextSize', String(meta.plaintextSize))
    form.append('encGen', String(meta.gen))
  } else {
    form.append('file', new File([file.bytes as BlobPart], file.name, { type: file.type }))
  }
  const res = await backend().media.upload(form)
  if (!res.ok || !res.data || !('entry' in res.data)) throw new Error(res.ok ? 'Upload failed' : (res.detail ?? 'Upload failed'))
  return res.data.entry.filename
}

/** The live app's import environment: the active backend, the unlocked vault's keys, and the media pipeline. */
export function liveImportEnv(dropped: Pick<DroppedTree, 'readAsset'>): ImportEnv {
  return {
    backend: backend(),
    readAsset: dropped.readAsset,
    uploadMedia: uploadAttachment,
    encrypt: isUnlocked() ? (content, path) => encryptNote(content, path) : undefined,
    decrypt: (content, path) => (isUnlocked() ? decryptNote(content, path) : Promise.resolve(content)),
  }
}

/** One-paragraph summary for a toast. */
export function summariseImport(r: import('@/lib/importToVault').ImportResult): string {
  const parts = [`Imported ${r.imported.length} note${r.imported.length === 1 ? '' : 's'}`]
  if (r.mediaUploaded) parts.push(`${r.mediaUploaded} image${r.mediaUploaded === 1 ? '' : 's'}`)
  if (r.alreadyThere.length) parts.push(`${r.alreadyThere.length} already there`)
  if (r.skipped.length) parts.push(`${r.skipped.length} skipped`)
  if (r.notNotes.length) parts.push(`${r.notNotes.length} not notes`)
  if (r.missingImages.length) parts.push(`${r.missingImages.length} image${r.missingImages.length === 1 ? '' : 's'} not found`)
  if (r.failed.length) parts.push(`${r.failed.length} failed`)
  if (r.cancelled) parts.push('cancelled')
  return parts.join(', ')
}
