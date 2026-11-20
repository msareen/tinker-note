/**
 * Tracks each note's stable envelope record id (`EnvelopeHeader.id`) by path,
 * for this browser session only.
 *
 * The id is meant to survive renames and outlive any single encryption (see
 * `lib/crypto/envelope.ts`'s module doc), but it is *generated* the first
 * time a note is encrypted and otherwise only ever *observed* from an
 * existing envelope — never derived from the path itself, so a rename must
 * never change it. This module is the one place that decides "does this path
 * already have an id, or does it need a fresh one", so every caller that
 * encrypts a note (`lib/crypto/keyring.ts`, and transitively every boundary
 * point that calls it) agrees on the same id without needing to coordinate
 * with each other directly.
 *
 * Deliberately in-memory and unpersisted: on a fresh page load, the real id
 * for any existing note is re-observed from its envelope the first time it's
 * read (server fetch or IDB cache decrypt), which happens before that note
 * could ever be re-encrypted. A brand new note has no id to recover anyway.
 */

const ids = new Map<string, string>()

/** Records the id an existing envelope already carries for `path`. */
export function observeRecordId(path: string, id: string): void {
  ids.set(path, id)
}

/** Returns `path`'s known id, minting and remembering a fresh one if it has none yet. */
export function getOrCreateRecordId(path: string): string {
  let id = ids.get(path)
  if (id === undefined) {
    id = crypto.randomUUID()
    ids.set(path, id)
  }
  return id
}

/** Carries a path's id forward across a rename, so the envelope id doesn't change. */
export function renameRecordId(oldPath: string, newPath: string): void {
  const id = ids.get(oldPath)
  if (id !== undefined) {
    ids.delete(oldPath)
    ids.set(newPath, id)
  }
}

export function forgetRecordId(path: string): void {
  ids.delete(path)
}

/** Test-only: clears all tracked ids. */
export function _resetForTests(): void {
  ids.clear()
}
