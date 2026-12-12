import {
  PLUGIN_API_VERSION,
  type PluginEnvironment,
  type PluginManifest,
  type PluginRequirements,
} from './types'

export class PluginError extends Error {}

const ID_PATTERN = /^[a-z][a-z0-9-]{1,39}$/

/** Throws a `PluginError` naming the first problem with a manifest. */
export function validateManifest(manifest: PluginManifest): void {
  if (!manifest || typeof manifest !== 'object') throw new PluginError('Plugin has no manifest')
  if (typeof manifest.id !== 'string' || !ID_PATTERN.test(manifest.id)) {
    throw new PluginError(`Invalid plugin id "${String(manifest.id)}" (use 2-40 chars: a-z, 0-9, "-", starting with a letter)`)
  }
  if (!manifest.name?.trim()) throw new PluginError(`Plugin "${manifest.id}" has no name`)
  if (!manifest.version?.trim()) throw new PluginError(`Plugin "${manifest.id}" has no version`)
  if (manifest.apiVersion !== PLUGIN_API_VERSION) {
    throw new PluginError(
      `Plugin "${manifest.id}" targets API version ${String(manifest.apiVersion)}, this app provides ${PLUGIN_API_VERSION}`,
    )
  }
}

export type Availability = { ok: true } | { ok: false; reason: string }

const HOST_LABEL: Record<PluginEnvironment['host'], string> = { web: 'the web app', desktop: 'the desktop app' }
const MODE_LABEL: Record<PluginEnvironment['mode'], string> = {
  local: 'Local mode (notes on this computer)',
  connected: 'a connected server',
}

/** Whether `requires` holds in `env`, with a reason fit to show a user when it does not. */
export function checkAvailability(requires: PluginRequirements | undefined, env: PluginEnvironment): Availability {
  if (!requires) return { ok: true }
  if (requires.host && requires.host !== env.host) return { ok: false, reason: `Needs ${HOST_LABEL[requires.host]}` }
  if (requires.mode && requires.mode !== env.mode) return { ok: false, reason: `Needs ${MODE_LABEL[requires.mode]}` }
  for (const cap of requires.capabilities ?? []) {
    if (!env.capabilities.includes(cap)) return { ok: false, reason: `Needs the "${cap}" feature, which is not available here` }
  }
  return { ok: true }
}
