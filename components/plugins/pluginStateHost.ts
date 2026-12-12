import { create } from 'zustand'
import { backend } from '@/lib/activeBackend'
import { ACTION_RESULT, normalizePluginStates, type CatalogAction, type PluginStates } from '@/lib/plugins/catalog'
import { setPluginChoices, usePluginStore } from '@/lib/plugins/registry'
import { deleteAllPluginData } from '@/lib/plugins/storage'

/**
 * Which plugins are on, per vault: loaded from the backend (`/api/app-state/plugins`, or this
 * location's localStorage in desktop Local mode), applied to the registry, changed from the
 * marketplace. The registry only knows the choices; this is where they come from and go to.
 */

interface PluginStatesStore {
  states: PluginStates
  /** True once the backend has answered (until then `states` is the cached or empty map). */
  loaded: boolean
}

export const usePluginStatesStore = create<PluginStatesStore>(() => ({ states: {}, loaded: false }))

// The last map this device saw, per backend kind, so the first paint already respects it
// (otherwise a plugin the user switched off would flash on until the server answers).
const cacheKey = () => `plugin-states-cache:${backend().kind}`

function readCache(): PluginStates {
  try {
    return normalizePluginStates(JSON.parse(localStorage.getItem(cacheKey()) ?? '{}'))
  } catch {
    return {}
  }
}

function writeCache(states: PluginStates): void {
  try {
    localStorage.setItem(cacheKey(), JSON.stringify(states))
  } catch {
    /* blocked or full: the choices still apply for this session */
  }
}

/** Applies the cached choices straight away (synchronously, before the first activation). */
export function applyCachedPluginStates(): Promise<void> {
  const states = readCache()
  usePluginStatesStore.setState({ states, loaded: false })
  return setPluginChoices(states)
}

async function adopt(states: PluginStates): Promise<void> {
  usePluginStatesStore.setState({ states, loaded: true })
  writeCache(states)
  await setPluginChoices(states)
}

/** Reads this vault's choices from the backend and applies them. A failure keeps the cached ones. */
export async function loadPluginStates(): Promise<void> {
  try {
    const res = await backend().pluginStates.get()
    if (res.ok) await adopt(normalizePluginStates(res.data.states))
  } catch {
    /* offline: keep what the cache gave us */
  }
}

export class PluginActionError extends Error {}

/**
 * Applies a marketplace action. The backend records it first, so a refusal leaves everything as it
 * was; then the registry activates or deactivates the plugin. `deleteData` (only meaningful for
 * `remove`) wipes the plugin's stored values *after* it has stopped, so it can't write them back.
 */
export async function changePluginState(id: string, action: CatalogAction, opts: { deleteData?: boolean } = {}): Promise<void> {
  if (usePluginStore.getState().records[id]?.plugin.manifest.core) throw new PluginActionError('A core plugin cannot be changed.')
  const res = await backend().pluginStates.set(id, ACTION_RESULT[action])
  if (!res.ok) throw new PluginActionError(res.detail ?? 'Could not save that choice.')
  await adopt(normalizePluginStates(res.data.states))
  if (action === 'remove' && opts.deleteData) {
    try {
      await deleteAllPluginData(id, backend())
    } catch (err) {
      // Not having plugin storage here (Local mode) means there is nothing to delete.
      if ((err as { code?: string }).code !== 'unavailable') throw new PluginActionError('The plugin was removed, but its data could not be deleted.')
    }
  }
}
