/**
 * "Notes changed" signals between parts of the app that don't know each other: the file tree, the
 * editor's save, the sync loop and plugin writes (`ctx.notes`). Listeners re-read what they show.
 *
 * `source` lets a listener ignore its own echo: the file tree refreshes on a `plugin` change but not
 * on the `tree` change it emits itself.
 */
export type VaultChangeSource = 'tree' | 'save' | 'sync' | 'plugin'

export interface VaultChange {
  source: VaultChangeSource
  /** The note that changed, when it is one note. */
  path?: string
}

type Listener = (change: VaultChange) => void

const listeners = new Set<Listener>()

export function onVaultChange(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function emitVaultChange(change: VaultChange): void {
  for (const l of [...listeners]) {
    try {
      l(change)
    } catch (err) {
      console.error('[vaultEvents] listener failed:', err)
    }
  }
}
