import { getHost } from '@/src/host'
import { backend, subscribeBackend } from '@/lib/activeBackend'
import { environmentFor } from '@/lib/plugins/environment'
import { registerPlugin, setPluginEnabled, setPluginEnvironment, usePluginStore } from '@/lib/plugins/registry'
import { explorerPlugin } from './explorerPlugin'

const currentEnvironment = () => environmentFor(getHost().name, backend().kind, backend().capabilities)

let started = false

/**
 * Registers the built-in plugins and tells the registry where the app is running. Idempotent;
 * called by the desktop-size shell on first render, which is after the host and backend are set.
 */
export function startPlugins(): void {
  if (started) return
  started = true
  void registerPlugin(explorerPlugin)
  // Whatever the shell adds (the desktop app's mode buttons, settings, file actions).
  for (const plugin of getHost().plugins ?? []) void registerPlugin(plugin)
  void setPluginEnvironment(currentEnvironment())
  // Switching location (Local <-> Online) swaps the backend; plugins gate on it.
  subscribeBackend(() => void setPluginEnvironment(currentEnvironment()))
  // Development builds only (the branch is removed from production): lets browser tests register
  // extra plugins and inspect the registry, which is otherwise module-private.
  if (process.env.NODE_ENV !== 'production') {
    ;(window as unknown as { __tinkerPlugins?: unknown }).__tinkerPlugins = { registerPlugin, setPluginEnabled, usePluginStore }
  }
}
