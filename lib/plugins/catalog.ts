import type { Permission, PluginRecord } from './types'

/**
 * The marketplace's rules, pure so they are testable without the registry, a backend or React.
 *
 * **The catalog is the set of plugins the app itself registers** (the registry's records), each
 * described by its own manifest, so there is no second list to keep in step. It is fixed: only
 * plugins published with the app appear, and nothing is downloaded. `source` is always `'builtin'`
 * today; the type leaves room for `'user'` and `'remote'` sources later (`feature/plugins/design.md`).
 *
 * A plugin is in one of three **states** per vault:
 *  - `enabled`  — installed and running;
 *  - `disabled` — installed but switched off (its data is kept);
 *  - `removed`  — not installed (nothing runs; whether its data was kept is the user's choice).
 * The vault stores only what the user chose (`PluginStates`); a plugin never chosen about falls back
 * to its manifest's `defaultEnabled` (on unless it says otherwise).
 */

export type PluginState = 'enabled' | 'disabled' | 'removed'
export const PLUGIN_STATES: readonly PluginState[] = ['enabled', 'disabled', 'removed']

/** What the vault remembers: plugin id → the user's choice. */
export type PluginStates = Record<string, PluginState>

export function isPluginState(v: unknown): v is PluginState {
  return typeof v === 'string' && (PLUGIN_STATES as readonly string[]).includes(v)
}

/** Keeps only well-formed `id → state` pairs (the server and the client both run this on what they read). */
export function normalizePluginStates(raw: unknown): PluginStates {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: PluginStates = {}
  for (const [id, state] of Object.entries(raw)) {
    if (/^[a-z][a-z0-9-]{1,39}$/.test(id) && isPluginState(state)) out[id] = state
  }
  return out
}

/** A core plugin is always on; otherwise the user's choice, else the manifest's default. */
export function effectiveState(record: Pick<PluginRecord, 'plugin'>, states: PluginStates): PluginState {
  const { id, core, defaultEnabled } = record.plugin.manifest
  if (core) return 'enabled'
  return states[id] ?? (defaultEnabled === false ? 'removed' : 'enabled')
}

export interface CatalogEntry {
  id: string
  name: string
  description: string
  version: string
  author: string
  permissions: Permission[]
  source: 'builtin'
  core: boolean
  state: PluginState
  /** Running now, switched off, not installed, unavailable here, or failed. */
  status: PluginRecord['status']
  /** Why it is unavailable here ("Needs the desktop app"), or what error it hit. */
  note?: string
}

export const DEFAULT_AUTHOR = 'Tinker Note'

/** Every plugin the app offers, core ones first, then by name. */
export function listCatalog(records: Record<string, PluginRecord>, states: PluginStates): CatalogEntry[] {
  return Object.values(records)
    .map((r): CatalogEntry => {
      const m = r.plugin.manifest
      return {
        id: m.id,
        name: m.name,
        description: m.description ?? '',
        version: m.version,
        author: m.author ?? DEFAULT_AUTHOR,
        permissions: m.permissions ?? [],
        source: 'builtin',
        core: m.core === true,
        state: effectiveState(r, states),
        status: r.status,
        note: r.status === 'unavailable' ? r.reason : r.status === 'error' ? r.error : undefined,
      }
    })
    .sort((a, b) => Number(b.core) - Number(a.core) || a.name.localeCompare(b.name))
}

/** Case-insensitive match on name, description and id. An empty query keeps everything. */
export function filterCatalog(entries: CatalogEntry[], query: string): CatalogEntry[] {
  const q = query.trim().toLowerCase()
  if (!q) return entries
  return entries.filter((e) => `${e.name} ${e.description} ${e.id}`.toLowerCase().includes(q))
}

/** What each permission means, in words an install dialog can show. */
export const PERMISSION_TEXT: Record<Permission, string> = {
  'notes:read': 'Read your notes',
  'notes:write': 'Create and change your notes',
  'notes:share': 'Make share links to your notes (anyone with a link can read that note; the copy behind it is not end-to-end encrypted)',
  storage: 'Keep its own data in your vault (encrypted when your vault is)',
  'host:terminal': 'Open a terminal on this computer and run commands as you',
}

export function describePermission(p: Permission): string {
  return PERMISSION_TEXT[p] ?? p
}

export type CatalogAction = 'install' | 'enable' | 'disable' | 'remove'

/** The state a user action leads to. */
export const ACTION_RESULT: Record<CatalogAction, PluginState> = {
  install: 'enabled',
  enable: 'enabled',
  disable: 'disabled',
  remove: 'removed',
}

/** Which buttons a card offers: none for a core plugin, none while unavailable (a failed one may be removed). */
export function actionsFor(entry: CatalogEntry): CatalogAction[] {
  if (entry.core) return []
  if (entry.status === 'unavailable') return entry.state === 'removed' ? [] : ['remove']
  switch (entry.state) {
    case 'removed':
      return ['install']
    case 'disabled':
      return ['enable', 'remove']
    case 'enabled':
      return ['disable', 'remove']
  }
}

/** Whether acting needs the user to read and confirm the permission list first. */
export function needsPermissionConfirm(action: CatalogAction, entry: CatalogEntry): boolean {
  return action === 'install' && entry.permissions.length > 0
}
