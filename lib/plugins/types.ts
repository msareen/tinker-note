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
export type Permission = 'notes:read' | 'notes:write' | 'notes:share' | 'storage' | 'host:terminal'

/** Where the app is running, as plugins see it. */
export interface PluginEnvironment {
  host: 'web' | 'desktop'
  /** `local` = notes on this computer (desktop Local mode); `connected` = a tinker-note server. */
  mode: 'local' | 'connected'
  capabilities: CapabilityName[]
  /**
   * Where a plugin keeps folders of its own (the Todo plugin's `Todos/`): absent for the vault's
   * root. In a desktop workspace of several folders every path must start with one of them, so it
   * is the first folder's name there.
   */
  homeFolder?: string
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
  /**
   * Also offer it on phones, in the bottom navigation bar (needs a `view`). Default false: the
   * mobile layout has room for a few entries only.
   */
  mobile?: boolean
  /** A shorter label where space is tight (the phone's bottom bar). Defaults to `title`. */
  shortTitle?: string
  /** A count drawn on the icon (and on its phone bar entry); change it with `setBadge`. */
  badge?: RibbonBadge
}

/** A count on a ribbon icon. A count of 0 draws nothing. */
export interface RibbonBadge {
  count: number
  /** `danger` for something late; default `accent`. */
  tone?: 'accent' | 'danger'
  /** Read by screen readers and shown on hover, e.g. "3 todos due within a day". */
  label?: string
}

/** A registered ribbon item: dispose to remove it. */
export interface RibbonItemHandle extends Disposable {
  /** Replaces the item's badge (`null` removes it). Does nothing once disposed. */
  setBadge(badge: RibbonBadge | null): void
}

export type ViewContent =
  | { kind: 'react'; render: () => ReactNode }
  // Reserved for the sandboxed runtime loader; nothing renders it yet.
  | { kind: 'sandbox'; entry: string }

export interface ViewSpec {
  /** Unique within the plugin. */
  id: string
  title: string
  /**
   * `sidebar` and `bottom` are panels beside the editor; `page` fills the editor area (on a phone,
   * the whole screen) until it is closed or a note is opened, like the marketplace.
   */
  location: 'sidebar' | 'bottom' | 'page'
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

/** One entry of a folder, as `ctx.notes.list` returns it. */
export interface PluginNoteEntry {
  name: string
  /** Vault path, e.g. `Todos/t-7f3k9q.md`. */
  path: string
  type: 'file' | 'folder'
  /** Seconds. Files only. */
  mtime?: number
}

/**
 * The vault's notes, as the editor sees them: plaintext in, plaintext out, with an encrypted vault
 * encrypted and decrypted for the plugin (it never sees a key). Reading needs the `notes:read`
 * permission, changing needs `notes:write`; without it a call rejects with `PluginNotesError`
 * (`lib/plugins/notes.ts`) code `permission`. Other codes: `locked` (encrypted vault locked),
 * `offline`, `not-found`, `exists`, `conflict` (the note has unsaved edits in the editor),
 * `invalid`, `unavailable`, `server`. Writes go through the normal save path, so the activity log,
 * caches and the vault's write guards all apply.
 */
export interface PluginNotes {
  /** A folder's direct children in its saved (sidebar) order; `[]` when the folder doesn't exist. `''` is the vault root. */
  list(folder: string): Promise<PluginNoteEntry[]>
  read(path: string): Promise<{ content: string; mtime?: number }>
  /** Creates a note (and its folders). Fails with `exists`. `placeAtTop` puts it first in its folder. */
  create(path: string, content: string, opts?: { placeAtTop?: boolean }): Promise<void>
  /** Replaces an existing note's content. An open, unedited editor tab shows the new content. */
  write(path: string, content: string): Promise<void>
  /** Moves the note to the recycle bin. */
  remove(path: string): Promise<void>
  /** Renames or moves a note (folders are created). Fails with `exists`. */
  move(from: string, to: string): Promise<void>
  /** Replaces a folder's saved order (names; names left out fall to the end). */
  setOrder(folder: string, names: string[]): Promise<void>
  /** Opens the note in the editor (closing any page). */
  open(path: string): void
  /**
   * A share link to the note (needs `notes:share`; `unavailable` without a server that can share).
   * Anyone with the link can read the copy behind it, which is NOT end-to-end encrypted, so a
   * plugin should ask first. Makes the link, or refreshes the copy of one that exists (same link).
   * A todo is shared as a readable page (`lib/shareContent.ts`); the copy is refreshed after every
   * later save, from the editor or a plugin. Resolves to the link's URL.
   */
  share(path: string): Promise<string>
  /** Removes the note's link and the copy behind it (needs `notes:share`). */
  unshare(path: string): Promise<void>
  /** The paths of every note that has a link (needs `notes:share`). */
  sharedPaths(): Promise<string[]>
  /**
   * Called after notes change: a plugin write, a save in the editor, a sync, a tree refresh. `path`
   * is set when one note changed (absent means "anything may have changed").
   */
  onChange(listener: (change: { path?: string }) => void): Disposable
}

/** The only thing a plugin receives. Every `add` returns a disposer; all are also run on deactivation. */
export interface PluginContext {
  readonly pluginId: string
  readonly env: PluginEnvironment
  ribbon: { add(spec: RibbonItemSpec): RibbonItemHandle }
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
  /** The vault's notes; see {@link PluginNotes} for the permissions it needs. */
  notes: PluginNotes
  explorer: {
    /** Leaves a top-level folder out of the file explorer while the disposable lives (the files stay; nothing else changes). */
    hide(folderPath: string): Disposable
  }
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
