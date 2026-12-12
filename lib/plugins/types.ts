/**
 * The plugin contract. This file is the single source of truth for what a plugin
 * is and what it is handed; the plugin-writing skill and the docs point here.
 *
 * Runtime-readiness rules (so a sandboxed loader can be added later without changing
 * plugin code): icons are names or inline SVG strings, never React components; commands
 * and views are referred to by id, never by function reference across a boundary; views are
 * described declaratively; a plugin never imports app internals, it only receives a
 * `PluginContext`.
 */
import type { ReactNode } from 'react'
import type { FileAction, FileActionTarget } from '@/src/host'

export const PLUGIN_API_VERSION = 1

/** The backend features a plugin can require (mirrors `BackendCapabilities`). */
export type CapabilityName = 'search' | 'media' | 'publish' | 'recycle' | 'sync' | 'vault' | 'ordering' | 'pluginData'

/**
 * What a plugin may touch. Enforced by the context facade. For built-in plugins this is NOT a
 * security boundary (they are first-party code in the bundle); it exists so the API is already
 * least-privilege when third-party plugins arrive, and so the install dialog can tell the truth.
 */
export type Permission = 'notes:read' | 'notes:write' | 'storage' | 'host:terminal'

/** Where the app is running, as plugins see it. */
export interface PluginEnvironment {
  host: 'web' | 'desktop'
  /** `local` = notes on this computer (desktop Local mode); `connected` = a tinker-note server. */
  mode: 'local' | 'connected'
  capabilities: CapabilityName[]
}

export interface PluginRequirements {
  host?: PluginEnvironment['host']
  mode?: PluginEnvironment['mode']
  capabilities?: CapabilityName[]
}

export interface PluginManifest {
  /** kebab-case, unique, 2-40 chars. Prefixes every id the plugin registers. */
  id: string
  name: string
  version: string
  description?: string
  /** Bumped on breaking changes to `PluginContext`. */
  apiVersion: typeof PLUGIN_API_VERSION
  /** The plugin is offered only where these hold; otherwise it is listed as unavailable with the reason. */
  requires?: PluginRequirements
  permissions?: Permission[]
  /** A core plugin is always on and cannot be disabled or removed (the file explorer). */
  core?: boolean
  /** Shown in the marketplace. Built-in plugins are published by the app's owner. */
  author?: string
  /**
   * Whether a vault that never chose has the plugin on. Default `true`, so a plugin that already
   * existed stays on for everyone; a new optional plugin sets it to `false` and is installed
   * from the marketplace.
   */
  defaultEnabled?: boolean
}

export interface Disposable {
  dispose(): void
}

/** An icon is a name from the app's icon set, or an inline `<svg …>` string. Never a component. */
export type PluginIcon = string

export interface RibbonItemSpec {
  /** Unique within the plugin. */
  id: string
  icon: PluginIcon
  title: string
  /** `top` (default) holds views and mode buttons; `bottom` holds plugin management. */
  group?: 'top' | 'bottom'
  /** Sort key within the group before a saved user order applies. Default 100. */
  order?: number
  /** Opens this view (a local view id of the same plugin) when selected. */
  view?: string
  /** A mode button: drawn highlighted when true, clicking it does nothing. */
  active?: boolean
  /** Runs when selected, instead of or in addition to opening `view`. */
  onSelect?: () => void | Promise<void>
}

export type ViewContent =
  | { kind: 'react'; render: () => ReactNode }
  // Reserved for the sandboxed runtime loader; nothing renders it yet.
  | { kind: 'sandbox'; entry: string }

export interface ViewSpec {
  /** Unique within the plugin. */
  id: string
  title: string
  location: 'sidebar' | 'bottom'
  order?: number
  content: ViewContent
}

export interface CommandSpec {
  /** Unique within the plugin. */
  id: string
  title: string
  /** Accelerator in the app's own notation, e.g. `Ctrl+Shift+P`. */
  shortcut?: string
  run: () => void | Promise<void>
}

export interface SettingsSectionSpec {
  /** Unique within the plugin. */
  id: string
  title: string
  render: () => ReactNode
}

export type FileActionProvider = (target: FileActionTarget) => FileAction[]

/**
 * Key/value storage kept in the user's vault (encrypted in an encrypted vault) and shared across
 * their devices. Needs the `storage` permission and the `pluginData` capability. Values are JSON up
 * to 1 MiB; keys are file-name-safe (`A-Za-z0-9._-`, up to 80). Calls reject with
 * `PluginStorageError` (`lib/plugins/storage.ts`) — `locked` while an encrypted vault is locked,
 * `offline` with no connection, `unavailable` where the app has no plugin storage.
 */
export interface PluginStorage {
  /** `undefined` when the key was never set. */
  get<T = unknown>(key: string): Promise<T | undefined>
  set(key: string, value: unknown): Promise<void>
  /** Removing a key that does not exist succeeds. */
  delete(key: string): Promise<void>
  keys(): Promise<string[]>
}

/** The only thing a plugin receives. Every `add` returns a disposer; all are also run on deactivation. */
export interface PluginContext {
  readonly pluginId: string
  readonly env: PluginEnvironment
  ribbon: { add(spec: RibbonItemSpec): Disposable }
  views: {
    add(spec: ViewSpec): Disposable
    /** Shows one of this plugin's views (a sidebar view becomes the sidebar's; a bottom view opens the panel on it). */
    show(viewId: string): void
    /** Hides it if it is what its location is showing; otherwise does nothing. */
    hide(viewId: string): void
    isShown(viewId: string): boolean
  }
  commands: { add(spec: CommandSpec): Disposable }
  settings: { add(spec: SettingsSectionSpec): Disposable }
  fileActions: { add(provider: FileActionProvider): Disposable }
  /** Per-vault storage; every call rejects unless the manifest declares the `storage` permission. */
  storage: PluginStorage
}

export interface Plugin {
  manifest: PluginManifest
  /** Register contributions. A throw deactivates the plugin and records the error; the app carries on. */
  activate(ctx: PluginContext): void | Promise<void>
  deactivate?(): void | Promise<void>
}

// ── What the registry stores ───────────────────────────────────────────────

/** An id qualified by its plugin: `<pluginId>.<localId>`. */
export type QualifiedId = string

export interface RegisteredRibbonItem extends Omit<RibbonItemSpec, 'view'> {
  qualifiedId: QualifiedId
  pluginId: string
  group: 'top' | 'bottom'
  order: number
  /** Qualified id of the view this item opens. */
  view?: QualifiedId
}

export interface RegisteredView extends ViewSpec {
  qualifiedId: QualifiedId
  pluginId: string
  order: number
}

export interface RegisteredCommand extends CommandSpec {
  qualifiedId: QualifiedId
  pluginId: string
}

export interface RegisteredSettingsSection extends SettingsSectionSpec {
  qualifiedId: QualifiedId
  pluginId: string
}

export type PluginStatus =
  | 'active'
  | 'inactive' // available and enabled, not yet activated
  | 'disabled' // switched off by the user
  | 'unavailable' // `requires` not met here
  | 'error' // activate() threw

export interface PluginRecord {
  plugin: Plugin
  status: PluginStatus
  /** Why a plugin is `unavailable`, in words for the UI. */
  reason?: string
  /** The message of the error that put a plugin in `error`. */
  error?: string
}
