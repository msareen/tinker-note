import { defaultNewParent, getHost } from '@/src/host'
import { backend, subscribeBackend } from '@/lib/activeBackend'
import { environmentFor } from '@/lib/plugins/environment'
import { registerPlugin, setNotesProvider, setPluginEnabled, setPluginEnvironment, setStorageProvider, setViewController, usePluginStore } from '@/lib/plugins/registry'
import { explorerPlugin } from './explorerPlugin'
import { pluginsCorePlugin } from './pluginsCore'
import { applyCachedPluginStates, loadPluginStates } from './pluginStateHost'
import { storageFor } from './pluginStorageHost'
import { notesFor } from './notesHost'
import { todoPlugin } from './todo/todoPlugin'
import { viewController } from './viewControllerHost'

// The default folder for new items doubles as plugins' home: '' normally, the first folder of a multi-folder workspace.
const currentEnvironment = () => environmentFor(getHost().name, backend().kind, backend().capabilities, defaultNewParent())

let started = false

/**
 * Registers the built-in plugins and tells the registry where the app is running. Idempotent;
 * called by both shells (desktop-size and phone) on first render, after the host and backend are set.
 */
export function startPlugins(): void {
  if (started) return
  started = true
  setViewController(viewController)
  setStorageProvider(storageFor) // before any plugin activates, so ctx.storage is live from the start
  setNotesProvider(notesFor)
  void applyCachedPluginStates() // what this device last saw, before anything activates
  void registerPlugin(explorerPlugin)
  void registerPlugin(pluginsCorePlugin)
  void registerPlugin(todoPlugin)
  // Whatever the shell adds (the desktop app's mode buttons, settings, file actions).
  for (const plugin of getHost().plugins ?? []) void registerPlugin(plugin)
  void setPluginEnvironment(currentEnvironment())
  void loadPluginStates()
  // Switching location (Local <-> Online) swaps the backend: plugins gate on it, and each location
  // has its own choices.
  subscribeBackend(() => {
    void setPluginEnvironment(currentEnvironment())
    void applyCachedPluginStates().then(loadPluginStates)
  })
  // Development builds only (the branch is removed from production): lets browser tests register
  // extra plugins and inspect the registry, which is otherwise module-private.
  if (process.env.NODE_ENV !== 'production') {
    ;(window as unknown as { __tinkerPlugins?: unknown }).__tinkerPlugins = { registerPlugin, setPluginEnabled, usePluginStore }
  }
}
