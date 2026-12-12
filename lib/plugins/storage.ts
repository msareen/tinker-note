import { isEnvelope } from '@/lib/crypto/envelope'
import { isOfflineError, type BackendFailure, type NotesBackend } from '@/lib/backend/types'
import { MAX_PLUGIN_VALUE_BYTES, isValidPluginKey, pluginDataPath } from '@/lib/pluginDataPath'
import type { PluginStorage } from './types'

/**
 * `ctx.storage`: key/value storage for a plugin, kept **in the vault** (`.plugin-data/<id>/<key>.json`),
 * so it follows the user across devices and, in an encrypted vault, is encrypted like a note — the
 * server stores an envelope and never sees the value.
 *
 * This module is pure over {@link StorageDeps} (the backend, and the vault's encrypt/decrypt), so it
 * runs under `bun test` with the in-memory backend and the real keyring. `components/plugins/
 * pluginStorageHost.ts` supplies the real dependencies; the registry hands each plugin a
 * {@link gateStorage}d instance so a plugin without the `storage` permission cannot use it.
 *
 * Values are JSON. There is no offline queue or local cache yet: with no connection, calls fail with
 * `code: 'offline'` rather than pretending to have saved.
 */

export type PluginStorageErrorCode =
  /** The manifest does not declare the `storage` permission. */
  | 'permission'
  /** This backend has no plugin storage (desktop Local mode), or nothing is wired up. */
  | 'unavailable'
  /** The vault is encrypted and locked. */
  | 'locked'
  /** The vault's key changed (rotated, or re-created on another device); reload and unlock again. */
  | 'vault-changed'
  | 'invalid'
  | 'offline'
  | 'server'

export class PluginStorageError extends Error {
  constructor(
    readonly code: PluginStorageErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'PluginStorageError'
  }
}

export interface StorageDeps {
  backend(): NotesBackend
  isUnlocked(): boolean
  encrypt(plaintext: string, path: string): Promise<string>
  decrypt(envelope: string, path: string): Promise<string>
}

function describe(failure: BackendFailure): PluginStorageError {
  switch (failure.code) {
    case 'unsupported':
      return new PluginStorageError('unavailable', 'This app has no plugin storage here.')
    case 'vault-encrypted':
      return new PluginStorageError('locked', 'The vault is encrypted and locked. Unlock it to use plugin storage.')
    case 'stale-vault':
    case 'no-vault':
      return new PluginStorageError('vault-changed', failure.error)
    case 'invalid':
      return new PluginStorageError('invalid', failure.error)
    default:
      return new PluginStorageError('server', failure.error)
  }
}

async function guard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof PluginStorageError) throw err
    if (isOfflineError(err)) throw new PluginStorageError('offline', 'The server cannot be reached.')
    throw err
  }
}

function checkKey(key: string): void {
  if (!isValidPluginKey(key)) {
    throw new PluginStorageError('invalid', `Invalid storage key "${key}": use letters, digits, ".", "_" or "-" (up to 80).`)
  }
}

export function createPluginStorage(pluginId: string, deps: StorageDeps): PluginStorage {
  return {
    get: <T = unknown>(key: string) =>
      guard(async () => {
        checkKey(key)
        const res = await deps.backend().pluginData.read(pluginId, key, { noStore: true })
        if (res.status === 404) return undefined
        if (!res.ok) throw describe(res)
        let text = res.data.content
        if (isEnvelope(text)) {
          if (!deps.isUnlocked()) throw new PluginStorageError('locked', 'The vault is locked. Unlock it to read plugin data.')
          text = await deps.decrypt(text, pluginDataPath(pluginId, key))
        }
        return JSON.parse(text) as T
      }),

    set: (key, value) =>
      guard(async () => {
        checkKey(key)
        const json = JSON.stringify(value)
        if (json === undefined) throw new PluginStorageError('invalid', 'That value cannot be stored (it is not JSON).')
        if (new TextEncoder().encode(json).length > MAX_PLUGIN_VALUE_BYTES) {
          throw new PluginStorageError('invalid', `A stored value is limited to ${MAX_PLUGIN_VALUE_BYTES / 1024} KiB.`)
        }
        const body = deps.isUnlocked() ? await deps.encrypt(json, pluginDataPath(pluginId, key)) : json
        const res = await deps.backend().pluginData.write(pluginId, key, body)
        if (!res.ok) throw describe(res)
      }),

    delete: (key) =>
      guard(async () => {
        checkKey(key)
        const res = await deps.backend().pluginData.remove(pluginId, key)
        if (!res.ok) throw describe(res)
      }),

    keys: () =>
      guard(async () => {
        const res = await deps.backend().pluginData.list(pluginId, { noStore: true })
        if (!res.ok) throw describe(res)
        return res.data.entries.map((e) => e.key)
      }),
  }
}

/** What a plugin without the permission, or with no storage wired up, is handed. */
function refusing(code: PluginStorageErrorCode, message: string): PluginStorage {
  const refuse = () => Promise.reject(new PluginStorageError(code, message))
  return { get: refuse, set: refuse, delete: refuse, keys: refuse }
}

/**
 * The storage a plugin actually receives: the real one only if the manifest asks for the `storage`
 * permission and the host has storage to give. Resolved on each call so a late-bound host (or a
 * switch from Local to Online) is picked up without re-activating the plugin.
 */
export function gateStorage(pluginId: string, permitted: boolean, resolve: () => PluginStorage | null): PluginStorage {
  if (!permitted) {
    return refusing('permission', `Plugin "${pluginId}" must declare the "storage" permission to use ctx.storage.`)
  }
  const unavailable = refusing('unavailable', 'Plugin storage is not available here.')
  return {
    get: (key) => (resolve() ?? unavailable).get(key),
    set: (key, value) => (resolve() ?? unavailable).set(key, value),
    delete: (key) => (resolve() ?? unavailable).delete(key),
    keys: () => (resolve() ?? unavailable).keys(),
  }
}

/** Host-side cleanup (the marketplace's "remove my data too"): not on `PluginContext`. */
export async function deleteAllPluginData(pluginId: string, backend: NotesBackend): Promise<void> {
  const res = await backend.pluginData.remove(pluginId)
  if (!res.ok) throw describe(res)
}
