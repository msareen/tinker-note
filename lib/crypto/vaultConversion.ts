import * as keyring from './keyring'
import { isEnvelope } from './envelope'
import type { Bytes } from './primitives'
import type { MediaEntry } from '@/types/api'
import { pluginDataPath } from '@/lib/pluginDataPath'

/**
 * The conversion pass behind "Encrypt existing notes" (enrollment) and
 * "Disable encryption": walk every note, deleted note, plugin value and
 * attachment and put it in the other form.
 *
 * **Stateless and resumable.** There is no cursor to lose or corrupt. Each item
 * is checked on its own — already in the target form means skip — so closing the
 * tab halfway and running it again just finishes the job. A half-converted vault
 * is always fully usable, because reading never depends on which form a note is
 * in (`isEnvelope` is per file).
 *
 * **Pure over {@link ConversionIO}.** All server access goes through the
 * injected interface (`vaultConversionIO.ts` is the real one), which is what
 * lets the tests run the real keyring against an in-memory fake.
 *
 * **Never destroys the only copy of something unverified.** Before a note or
 * attachment is written back over its original, the converted form is decrypted
 * again in memory and compared to the source. A bug in the crypto then fails the
 * one item loudly instead of overwriting it with something unreadable.
 */

export type ConversionDirection = 'encrypt' | 'decrypt'
export type ConversionKind = 'note' | 'recycle' | 'attachment' | 'plugin-data'

export interface RecycleItem {
  id: string
  fileName: string
}

/** One value a plugin stored: `.plugin-data/<plugin>/<key>.json`. */
export interface PluginValueRef {
  plugin: string
  key: string
}

/** The vault-relative path a plugin value's envelope is bound to. */
export function pluginValuePath(ref: PluginValueRef): string {
  return pluginDataPath(ref.plugin, ref.key)
}

export interface ConversionIO {
  listNotePaths(): Promise<string[]>
  /** `null` if the note vanished since it was listed (deleted on another device) — not an error. */
  readNote(path: string): Promise<{ content: string; mtime: number } | null>
  /** Must preserve `mtime` (seconds), so converting doesn't reshuffle "modified" sort order. */
  writeNote(path: string, content: string, mtime: number): Promise<void>
  listRecycle(): Promise<RecycleItem[]>
  readRecycle(id: string): Promise<string | null>
  writeRecycle(id: string, content: string): Promise<void>
  listPluginData(): Promise<PluginValueRef[]>
  /** `null` if the value vanished since it was listed. */
  readPluginData(ref: PluginValueRef): Promise<{ content: string; mtime: number } | null>
  /** Must preserve `mtime` (seconds). */
  writePluginData(ref: PluginValueRef, content: string, mtime: number): Promise<void>
  listAttachments(): Promise<MediaEntry[]>
  readAttachment(entry: MediaEntry): Promise<Bytes | null>
  /** `encryption` set ⇒ `bytes` is ciphertext; omitted ⇒ plaintext, and the entry's metadata is cleared. */
  writeAttachment(entry: MediaEntry, bytes: Bytes, encryption?: MediaEntry['encryption']): Promise<void>
}

export interface ConversionProgress {
  phase: ConversionKind
  done: number
  total: number
}

export interface ConversionFailure {
  kind: ConversionKind
  /** A note path, a recycled note's file name, or an attachment's display name. */
  label: string
  reason: string
}

export interface ConversionResult {
  converted: Record<ConversionKind, number>
  /** Already in the target form (a resumed run) or vanished mid-run. */
  skipped: Record<ConversionKind, number>
  failed: ConversionFailure[]
  aborted: boolean
}

export interface ConversionOptions {
  /** Notes in flight at once. Attachments are always one at a time — they can be large. */
  concurrency?: number
  signal?: AbortSignal
  onProgress?: (progress: ConversionProgress) => void
  /** Default `true`. Set `false` when the caller has already purged or deliberately skipped the bin. */
  includeRecycle?: boolean
  /** Default `true`. */
  includeAttachments?: boolean
  /** Default `true`. */
  includePluginData?: boolean
}

const DEFAULT_CONCURRENCY = 4

function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Runs `fn` over `items` with at most `limit` in flight, stopping early if `signal` aborts. */
async function mapPool<T>(
  items: T[],
  limit: number,
  signal: AbortSignal | undefined,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0
  const worker = async () => {
    while (next < items.length && !signal?.aborted) {
      const item = items[next++]
      await fn(item)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker))
}

/**
 * Converts one note body to the target form, or returns `null` when it is
 * already there. `path` is what binds the envelope's record id (see
 * `lib/crypto/recordIds.ts`); recycled notes pass a stable pseudo-path.
 */
async function convertText(direction: ConversionDirection, path: string, content: string): Promise<string | null> {
  if (direction === 'encrypt') {
    if (isEnvelope(content)) return null
    const envelope = await keyring.encryptNote(content, path)
    // Verify before this replaces the original: if the round trip doesn't give
    // back exactly what went in, fail this one note and leave it untouched.
    const back = await keyring.decryptNote(envelope, path)
    if (back !== content) throw new Error('verification failed: decrypted result differs from the original')
    return envelope
  }
  if (!isEnvelope(content)) return null
  return keyring.decryptNote(content, path)
}

function sameBytes(a: Bytes, b: Bytes): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/**
 * Runs the conversion in `direction` over everything `io` can see. Never
 * throws for a single item's failure — it is collected in `failed` and the pass
 * continues — so one corrupt attachment can't strand the other 4,999 notes.
 * Listing failures (the vault can't be enumerated at all) do throw.
 *
 * Requires an unlocked keyring; the first encrypt/decrypt will throw
 * {@link keyring.VaultLockedError} otherwise, recorded against that item.
 */
export async function runConversion(
  direction: ConversionDirection,
  io: ConversionIO,
  options: ConversionOptions = {},
): Promise<ConversionResult> {
  const { concurrency = DEFAULT_CONCURRENCY, signal, onProgress, includeRecycle = true, includeAttachments = true, includePluginData = true } =
    options

  const result: ConversionResult = {
    converted: { note: 0, recycle: 0, attachment: 0, 'plugin-data': 0 },
    skipped: { note: 0, recycle: 0, attachment: 0, 'plugin-data': 0 },
    failed: [],
    aborted: false,
  }

  const fail = (kind: ConversionKind, label: string, err: unknown) => {
    result.failed.push({ kind, label, reason: reasonOf(err) })
  }

  // ── Notes ────────────────────────────────────────────────────────────────
  const paths = await io.listNotePaths()
  let done = 0
  onProgress?.({ phase: 'note', done, total: paths.length })
  await mapPool(paths, concurrency, signal, async (path) => {
    try {
      keyring.touchActivity() // a long run must not trip the idle auto-lock mid-way
      const file = await io.readNote(path)
      if (!file) {
        result.skipped.note++
      } else {
        const converted = await convertText(direction, path, file.content)
        if (converted === null) {
          result.skipped.note++
        } else {
          await io.writeNote(path, converted, file.mtime)
          result.converted.note++
        }
      }
    } catch (err) {
      fail('note', path, err)
    }
    onProgress?.({ phase: 'note', done: ++done, total: paths.length })
  })

  // ── Recycle bin ──────────────────────────────────────────────────────────
  if (includeRecycle && !signal?.aborted) {
    const items = await io.listRecycle()
    done = 0
    onProgress?.({ phase: 'recycle', done, total: items.length })
    await mapPool(items, concurrency, signal, async (item) => {
      try {
        keyring.touchActivity()
        const content = await io.readRecycle(item.id)
        if (content === null) {
          result.skipped.recycle++
        } else {
          // A stable pseudo-path per entry: encryption mints and remembers a
          // record id by path, and a restored note re-learns its real path's
          // id when it is next decrypted there.
          const converted = await convertText(direction, `.recycle/${item.id}`, content)
          if (converted === null) {
            result.skipped.recycle++
          } else {
            await io.writeRecycle(item.id, converted)
            result.converted.recycle++
          }
        }
      } catch (err) {
        fail('recycle', item.fileName, err)
      }
      onProgress?.({ phase: 'recycle', done: ++done, total: items.length })
    })
  }

  // ── Plugin data ──────────────────────────────────────────────────────────
  // Before attachments: small, and a vault is not "done" while plugin values are in the old form.
  if (includePluginData && !signal?.aborted) {
    const refs = await io.listPluginData()
    done = 0
    onProgress?.({ phase: 'plugin-data', done, total: refs.length })
    await mapPool(refs, concurrency, signal, async (ref) => {
      const path = pluginValuePath(ref)
      try {
        keyring.touchActivity()
        const file = await io.readPluginData(ref)
        if (!file) {
          result.skipped['plugin-data']++
        } else {
          const converted = await convertText(direction, path, file.content)
          if (converted === null) {
            result.skipped['plugin-data']++
          } else {
            await io.writePluginData(ref, converted, file.mtime)
            result.converted['plugin-data']++
          }
        }
      } catch (err) {
        fail('plugin-data', path, err)
      }
      onProgress?.({ phase: 'plugin-data', done: ++done, total: refs.length })
    })
  }

  // ── Attachments ──────────────────────────────────────────────────────────
  if (includeAttachments && !signal?.aborted) {
    const entries = await io.listAttachments()
    done = 0
    onProgress?.({ phase: 'attachment', done, total: entries.length })
    // One at a time: an attachment can be ~100 MB, and encrypting holds the
    // source, the ciphertext and the verification copy in memory together.
    await mapPool(entries, 1, signal, async (entry) => {
      try {
        keyring.touchActivity()
        const alreadyDone = direction === 'encrypt' ? !!entry.encryption : !entry.encryption
        if (alreadyDone) {
          result.skipped.attachment++
        } else {
          const bytes = await io.readAttachment(entry)
          if (!bytes) {
            result.skipped.attachment++
          } else if (direction === 'encrypt') {
            const { ciphertext, meta } = await keyring.encryptAttachmentUpload(bytes, entry.id)
            const back = await keyring.decryptAttachmentDownload(ciphertext, meta, entry.id)
            if (!sameBytes(back, bytes)) throw new Error('verification failed: decrypted result differs from the original')
            await io.writeAttachment(entry, ciphertext, meta)
            result.converted.attachment++
          } else {
            const plaintext = await keyring.decryptAttachmentDownload(bytes, entry.encryption!, entry.id)
            await io.writeAttachment(entry, plaintext)
            result.converted.attachment++
          }
        }
      } catch (err) {
        fail('attachment', entry.name, err)
      }
      onProgress?.({ phase: 'attachment', done: ++done, total: entries.length })
    })
  }

  result.aborted = !!signal?.aborted
  return result
}
