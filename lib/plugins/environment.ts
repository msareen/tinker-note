import type { BackendCapabilities } from '@/lib/backend/types'
import type { PluginEnvironment } from './types'

/** What plugins are told about where they run. */
export function environmentFor(
  hostName: string,
  backendKind: 'http' | 'local' | 'memory',
  caps: BackendCapabilities,
  homeFolder = '',
): PluginEnvironment {
  // `search` is a mode ('server' | 'local'): every backend can search one way or the other.
  const capabilities: PluginEnvironment['capabilities'] = ['search']
  for (const key of ['media', 'publish', 'recycle', 'sync', 'vault', 'ordering', 'pluginData'] as const) {
    if (caps[key]) capabilities.push(key)
  }
  return {
    host: hostName === 'desktop' ? 'desktop' : 'web',
    mode: backendKind === 'local' ? 'local' : 'connected',
    capabilities,
    ...(homeFolder ? { homeFolder } : {}),
  }
}
