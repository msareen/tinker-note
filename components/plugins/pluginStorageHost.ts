import { backend } from '@/lib/activeBackend'
import * as keyring from '@/lib/crypto/keyring'
import { createPluginStorage, type StorageDeps } from '@/lib/plugins/storage'
import type { PluginStorage } from '@/lib/plugins/types'

/**
 * The real dependencies behind `ctx.storage`: the active backend (so it follows a switch between
 * Local and Online) and the vault keyring. Kept out of `lib/plugins/` so the registry and the
 * storage logic stay free of the app's singletons and testable without them.
 */
const deps: StorageDeps = {
  backend: () => backend(),
  isUnlocked: () => keyring.isUnlocked(),
  encrypt: (plaintext, path) => keyring.encryptNote(plaintext, path),
  decrypt: (envelope, path) => keyring.decryptNote(envelope, path),
}

export function storageFor(pluginId: string): PluginStorage {
  return createPluginStorage(pluginId, deps)
}
