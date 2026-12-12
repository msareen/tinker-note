import fs from 'fs/promises'
import path from 'path'
import { isEnvelope } from '@/lib/crypto/envelope'
import { getRecycleDirPath } from '@/lib/recycle'
import { readMediaJson } from '@/lib/media'
import type { VaultScan } from '@/types/api'
import { isNotePath } from '@/lib/fileTypes'
import { scanPluginData } from '@/lib/pluginData'

/**
 * Counts what a vault directory holds by on-disk *shape* — envelope or not —
 * for the two places the server must not take the client's word for it:
 *
 * - `PUT /api/vault` moving `enrollment.state` to `'done'`: refuse while any
 *   plaintext note remains, so "done" can never be recorded over a partial run.
 * - `DELETE /api/vault` (Disable encryption): refuse while any envelope or
 *   encrypted attachment remains, so the key material is never deleted out
 *   from under ciphertext that can then never be read again.
 *
 * Header-only: it reads the first few bytes of each note, never the content,
 * so the server learns nothing it couldn't already see (`isEnvelope` is the
 * same check `POST`/`PUT /api/files` run on every write). Walks the same way
 * `buildFileTree` does — skipping dot-prefixed entries, `.md` only — so "what
 * the app lists" and "what is counted here" agree. `.recycle/` is walked
 * separately because the tree hides it but it holds plaintext notes too.
 * `.plugin-data/` is walked separately (`lib/pluginData.ts`) for the same reason: hidden from the
 * tree, but it holds whatever plugins stored, which must be in the vault's form like everything else.
 * `.published/` and `.shared/` are deliberately not counted: they are
 * plaintext by the user's explicit choice.
 */

/** Enough to cover `---\ntnk: <n>\n`, which is all `isEnvelope` looks at. */
const HEADER_BYTES = 128

async function headerIsEnvelope(absPath: string): Promise<boolean> {
  const handle = await fs.open(absPath, 'r')
  try {
    const buf = Buffer.alloc(HEADER_BYTES)
    const { bytesRead } = await handle.read(buf, 0, HEADER_BYTES, 0)
    return isEnvelope(buf.subarray(0, bytesRead).toString('utf-8'))
  } finally {
    await handle.close()
  }
}

async function countMarkdown(dir: string, recurse: boolean): Promise<{ plaintext: number; envelope: number }> {
  const out = { plaintext: 0, envelope: 0 }
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return out
    throw err
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const abs = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!recurse) continue
      const sub = await countMarkdown(abs, true)
      out.plaintext += sub.plaintext
      out.envelope += sub.envelope
    } else if (entry.isFile() && isNotePath(entry.name)) {
      if (await headerIsEnvelope(abs)) out.envelope++
      else out.plaintext++
    }
  }
  return out
}

export async function scanVault(baseDir: string): Promise<VaultScan> {
  const notes = await countMarkdown(baseDir, true)

  // The recycle bin's files are named `<stem>__<uuid>.md` and sit directly in
  // `.recycle/` (never nested), so a non-recursive pass is the whole bin.
  // `countMarkdown` skips dot-entries, so `.recycle.json` is ignored for free.
  const recycle = await countMarkdown(getRecycleDirPath(baseDir), false)

  const media = await readMediaJson(baseDir)
  let encryptedMedia = 0
  let plaintextMedia = 0
  for (const entry of media.entries) {
    if (entry.encryption) encryptedMedia++
    else plaintextMedia++
  }

  const pluginData = await scanPluginData(baseDir)

  return {
    plaintextNotes: notes.plaintext,
    envelopeNotes: notes.envelope,
    plaintextRecycle: recycle.plaintext,
    envelopeRecycle: recycle.envelope,
    plaintextMedia,
    encryptedMedia,
    plaintextPluginData: pluginData.plaintext,
    envelopePluginData: pluginData.envelope,
  }
}
