/**
 * Mirrors the legacy `AppHost` fields onto the plugin registry while hosts still set them,
 * so a shell keeps working unchanged during the migration. Phase 3 moves each field to a real
 * plugin and deletes this.
 */
import type { AppHost } from '@/src/host'
import type { Plugin, PluginEnvironment } from './types'
import type { BackendCapabilities } from '@/lib/backend/types'

export const HOST_BRIDGE_ID = 'host'

/** A plugin carrying the host's `activityItems` (the desktop's Online/Local buttons), or null if there are none. */
export function hostBridgePlugin(host: AppHost): Plugin | null {
  const items = host.activityItems ?? []
  if (items.length === 0) return null
  return {
    manifest: { id: HOST_BRIDGE_ID, name: `${host.name} shell`, version: '1.0.0', apiVersion: 1, core: true },
    activate(ctx) {
      for (const item of items) {
        ctx.ribbon.add({
          id: item.id,
          icon: item.icon,
          title: item.title,
          active: item.active,
          onSelect: item.onSelect,
        })
      }
    },
  }
}

/** What plugins are told about where they run. */
export function environmentFor(
  hostName: string,
  backendKind: 'http' | 'local' | 'memory',
  caps: BackendCapabilities,
): PluginEnvironment {
  const capabilities: PluginEnvironment['capabilities'] = []
  // `search` is a mode ('server' | 'local'), every backend can search one way or the other.
  capabilities.push('search')
  for (const key of ['media', 'publish', 'recycle', 'sync', 'vault', 'ordering'] as const) {
    if (caps[key]) capabilities.push(key)
  }
  return {
    host: hostName === 'desktop' ? 'desktop' : 'web',
    mode: backendKind === 'local' ? 'local' : 'connected',
    capabilities,
  }
}
