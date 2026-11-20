/**
 * A tiny reference-counted "don't sync right now" switch.
 *
 * Encryption enrollment and "Disable encryption" rewrite every note on the
 * server. If the background sync loop (`hooks/useSyncLoop.ts`) ran in the
 * middle, it would diff a half-converted vault against the IndexedDB cache and
 * pull or push notes in whatever form it happened to see. Holding a pause for
 * the duration of the run keeps the two from interleaving.
 *
 * Module-level on purpose (like `lib/fileCache.ts`): the loop and the wizard
 * are unrelated components with no shared parent state, and a pause that
 * survives a re-render is exactly what's wanted.
 */

let holds = 0

/** Pauses background sync until the returned function is called. Safe to call the release more than once. */
export function pauseSync(): () => void {
  holds++
  let released = false
  return () => {
    if (released) return
    released = true
    holds--
  }
}

export function isSyncPaused(): boolean {
  return holds > 0
}

/** Test-only. */
export function _resetSyncPauseForTests(): void {
  holds = 0
}
