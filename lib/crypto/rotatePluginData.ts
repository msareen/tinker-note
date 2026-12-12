import * as keyring from './keyring'
import { decodeEnvelope, isEnvelope } from './envelope'
import type { ConversionIO } from './vaultConversion'

/**
 * The plugin-data leg of a Vault Key rotation: rewrap every stored value that is still on the old
 * key generation. Plugin values are envelopes like notes, so rotation that skipped them would leave
 * them readable only by the key being retired.
 *
 * **Resumable**, same as the note walk: a value already on the new generation (an interrupted run of
 * this same rotation) is skipped, and plaintext values (a vault part-way through enrolling) are left
 * for the conversion pass. A value that vanished mid-walk is not an error. The file's time is kept.
 */
export async function rotatePluginData(
  io: Pick<ConversionIO, 'listPluginData' | 'readPluginData' | 'writePluginData'>,
  rot: keyring.RotationSession,
  onProgress?: (done: number, total: number) => void,
): Promise<{ rewrapped: number; skipped: number }> {
  const refs = await io.listPluginData()
  let rewrapped = 0
  let skipped = 0
  let done = 0
  onProgress?.(0, refs.length)
  for (const ref of refs) {
    const file = await io.readPluginData(ref)
    if (!file || !isEnvelope(file.content) || decodeEnvelope(file.content).header.gen === rot.newGen) {
      skipped++
    } else {
      await io.writePluginData(ref, await keyring.rewrapNoteForRotation(file.content, rot), file.mtime)
      rewrapped++
    }
    onProgress?.(++done, refs.length)
  }
  return { rewrapped, skipped }
}
