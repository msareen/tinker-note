/**
 * The plugin registry: which plugins exist, whether each is active, and everything they
 * contributed. A Zustand store so React can subscribe; every mutation goes through the functions
 * below, which keep the bookkeeping (disposers, per-plugin serialisation) in one place.
 *
 * Rules the rest of the app can rely on:
 *  - A throwing `activate()` never breaks the app: the plugin is marked `error`, whatever it had
 *    registered so far is removed, and every other plugin carries on.
 *  - Deactivating (disabling, or the environment no longer meeting `requires`) removes every
 *    contribution of the plugin, whether or not it kept its disposers.
 *  - Per plugin, activate/deactivate run one at a time, in the order they were asked for, so a
 *    quick enable/disable/enable can't leave contributions behind.
 */
import { create } from 'zustand'
import type { FileAction, FileActionTarget } from '@/src/host'
import { PluginError, checkAvailability, validateManifest } from './availability'
import { effectiveState, type PluginStates } from './catalog'
import { gateStorage } from './storage'
import { gateNotes } from './notes'
import type {
  CommandSpec,
  Disposable,
  FileActionProvider,
  Plugin,
  PluginContext,
  PluginEnvironment,
  PluginNotes,
  PluginRecord,
  PluginStorage,
  QualifiedId,
  RegisteredCommand,
  RegisteredRibbonItem,
  RegisteredSettingsSection,
  RegisteredView,
  RibbonItemHandle,
  RibbonItemSpec,
  SettingsSectionSpec,
  ViewSpec,
} from './types'

const DEFAULT_ORDER = 100

export interface FileActionEntry {
  pluginId: string
  provider: FileActionProvider
}

/** A top-level folder a plugin keeps out of the file explorer (`ctx.explorer.hide`). */
export interface HiddenFolderEntry {
  pluginId: string
  path: string
}

export interface PluginState {
  env: PluginEnvironment | null
  /** Ids the user switched off. Core plugins ignore this. */
  disabled: string[]
  /** The user's marketplace choices for this vault (`catalog.ts`). A plugin never chosen about uses its manifest default. */
  choices: PluginStates
  records: Record<string, PluginRecord>
  ribbon: RegisteredRibbonItem[]
  views: RegisteredView[]
  commands: RegisteredCommand[]
  settings: RegisteredSettingsSection[]
  fileActions: FileActionEntry[]
  hiddenFolders: HiddenFolderEntry[]
}

const EMPTY: PluginState = {
  env: null,
  disabled: [],
  choices: {},
  records: {},
  ribbon: [],
  views: [],
  commands: [],
  settings: [],
  fileActions: [],
  hiddenFolders: [],
}

export const usePluginStore = create<PluginState>(() => ({ ...EMPTY }))

const get = () => usePluginStore.getState()
const set = (partial: Partial<PluginState> | ((s: PluginState) => Partial<PluginState>)) => usePluginStore.setState(partial)

/** Disposers per active plugin, and a serial queue per plugin. */
const disposers = new Map<string, Disposable[]>()
const queues = new Map<string, Promise<void>>()

const qualify = (pluginId: string, localId: string): QualifiedId => `${pluginId}.${localId}`

function byOrder<T extends { order: number; qualifiedId: string }>(a: T, b: T): number {
  return a.order - b.order || a.qualifiedId.localeCompare(b.qualifiedId)
}

// ── Contributions ──────────────────────────────────────────────────────────

/** Removes everything `pluginId` contributed. Safe to call repeatedly. */
function removeContributions(pluginId: string): void {
  for (const d of disposers.get(pluginId) ?? []) {
    try {
      d.dispose()
    } catch {
      /* a disposer must not stop the rest */
    }
  }
  disposers.delete(pluginId)
  // Belt and braces: a plugin that lost its disposers still leaves nothing behind.
  set((s) => ({
    ribbon: s.ribbon.filter((i) => i.pluginId !== pluginId),
    views: s.views.filter((v) => v.pluginId !== pluginId),
    commands: s.commands.filter((c) => c.pluginId !== pluginId),
    settings: s.settings.filter((x) => x.pluginId !== pluginId),
    fileActions: s.fileActions.filter((f) => f.pluginId !== pluginId),
    hiddenFolders: s.hiddenFolders.filter((h) => h.pluginId !== pluginId),
  }))
}

/** Where views are shown and hidden. The registry stays pure; the host wires the real panels. */
export interface ViewController {
  show(view: RegisteredView): void
  hide(view: RegisteredView): void
  isShown(view: RegisteredView): boolean
}
let viewController: ViewController | null = null
export function setViewController(controller: ViewController | null): void {
  viewController = controller
}

let storageProvider: ((pluginId: string) => PluginStorage) | null = null

/**
 * Where plugin storage comes from. The registry stays pure (no backend, no crypto); the host wires
 * the real one in `components/plugins/startPlugins.ts`. Pass `null` to unwire (tests).
 */
export function setStorageProvider(provider: ((pluginId: string) => PluginStorage) | null): void {
  storageProvider = provider
}

let notesProvider: ((pluginId: string) => PluginNotes) | null = null

/** Where `ctx.notes` comes from (the host wires it, like storage). `null` unwires (tests). */
export function setNotesProvider(provider: ((pluginId: string) => PluginNotes) | null): void {
  notesProvider = provider
}

function createContext(plugin: Plugin, env: PluginEnvironment): { ctx: PluginContext; close: () => void } {
  const pluginId = plugin.manifest.id
  let closed = false
  const mine: Disposable[] = []
  disposers.set(pluginId, mine)

  /** Adds `item` to one of the store's lists, refusing duplicates and late calls. */
  function add<K extends 'ribbon' | 'views' | 'commands' | 'settings', T extends PluginState[K][number]>(
    key: K,
    item: T & { qualifiedId: QualifiedId },
  ): Disposable {
    if (closed) throw new PluginError(`Plugin "${pluginId}" is not active; it cannot register "${item.qualifiedId}"`)
    if ((get()[key] as Array<{ qualifiedId: string }>).some((x) => x.qualifiedId === item.qualifiedId)) {
      throw new PluginError(`"${item.qualifiedId}" is already registered`)
    }
    set((s) => ({ [key]: [...(s[key] as unknown[]), item] }) as Partial<PluginState>)
    // By id, not identity: a ribbon item is replaced when its badge changes.
    const disposable: Disposable = {
      dispose() {
        set((s) => ({ [key]: (s[key] as Array<{ qualifiedId: string }>).filter((x) => x.qualifiedId !== item.qualifiedId) }) as Partial<PluginState>)
      },
    }
    mine.push(disposable)
    return disposable
  }

  /** One of this plugin's own registered views, by local id. */
  const ownView = (viewId: string) => get().views.find((v) => v.qualifiedId === qualify(pluginId, viewId))

  const ctx: PluginContext = {
    pluginId,
    env,
    ribbon: {
      add(spec: RibbonItemSpec): RibbonItemHandle {
        const qualifiedId = qualify(pluginId, spec.id)
        const disposable = add('ribbon', {
          ...spec,
          qualifiedId,
          pluginId,
          group: spec.group ?? 'top',
          order: spec.order ?? DEFAULT_ORDER,
          view: spec.view ? qualify(pluginId, spec.view) : undefined,
        } as RegisteredRibbonItem)
        return {
          dispose: () => disposable.dispose(),
          setBadge(badge) {
            set((s) => ({
              ribbon: s.ribbon.map((i) => (i.qualifiedId === qualifiedId ? { ...i, badge: badge && badge.count > 0 ? badge : undefined } : i)),
            }))
          },
        }
      },
    },
    views: {
      add(spec: ViewSpec) {
        return add('views', { ...spec, qualifiedId: qualify(pluginId, spec.id), pluginId, order: spec.order ?? DEFAULT_ORDER })
      },
      show: (viewId) => ownView(viewId) && viewController?.show(ownView(viewId)!),
      hide: (viewId) => ownView(viewId) && viewController?.hide(ownView(viewId)!),
      isShown: (viewId) => {
        const view = ownView(viewId)
        return !!view && !!viewController?.isShown(view)
      },
    },
    commands: {
      add(spec: CommandSpec) {
        return add('commands', { ...spec, qualifiedId: qualify(pluginId, spec.id), pluginId })
      },
    },
    settings: {
      add(spec: SettingsSectionSpec) {
        return add('settings', { ...spec, qualifiedId: qualify(pluginId, spec.id), pluginId })
      },
    },
    storage: gateStorage(pluginId, plugin.manifest.permissions?.includes('storage') === true, () => storageProvider?.(pluginId) ?? null),
    notes: gateNotes(
      pluginId,
      {
        read: plugin.manifest.permissions?.includes('notes:read') === true,
        write: plugin.manifest.permissions?.includes('notes:write') === true,
        share: plugin.manifest.permissions?.includes('notes:share') === true,
      },
      () => notesProvider?.(pluginId) ?? null,
    ),
    explorer: {
      hide(folderPath: string) {
        if (closed) throw new PluginError(`Plugin "${pluginId}" is not active; it cannot hide folders`)
        const path = folderPath.trim().replace(/^\/+|\/+$/g, '')
        // A top-level folder, or one inside the plugin's home folder (a multi-folder workspace's first folder).
        const home = env.homeFolder
        const ok = !!path && (!path.includes('/') || (!!home && path.startsWith(`${home}/`) && !path.slice(home.length + 1).includes('/')))
        if (!ok) throw new PluginError(`Only a top-level folder (or one in the home folder) can be hidden, not "${folderPath}"`)
        const entry: HiddenFolderEntry = { pluginId, path }
        set((s) => ({ hiddenFolders: [...s.hiddenFolders, entry] }))
        const disposable: Disposable = {
          dispose: () => set((s) => ({ hiddenFolders: s.hiddenFolders.filter((h) => h !== entry) })),
        }
        mine.push(disposable)
        return disposable
      },
    },
    fileActions: {
      add(provider: FileActionProvider) {
        if (closed) throw new PluginError(`Plugin "${pluginId}" is not active; it cannot register file actions`)
        const entry: FileActionEntry = { pluginId, provider }
        set((s) => ({ fileActions: [...s.fileActions, entry] }))
        const disposable: Disposable = {
          dispose: () => set((s) => ({ fileActions: s.fileActions.filter((f) => f !== entry) })),
        }
        mine.push(disposable)
        return disposable
      },
    },
  }
  return { ctx, close: () => { closed = true } }
}

// ── Lifecycle ──────────────────────────────────────────────────────────────

function patchRecord(id: string, patch: Partial<PluginRecord>): void {
  set((s) => (s.records[id] ? { records: { ...s.records, [id]: { ...s.records[id], ...patch } } } : {}))
}

/** What a plugin should be doing right now, given the environment and the user's choices. */
function desiredStatus(id: string): { status: 'active' | 'disabled' | 'unavailable'; reason?: string } {
  const { env, records, disabled } = get()
  const plugin = records[id].plugin
  const avail = checkAvailability(plugin.manifest.requires, env!)
  if (!avail.ok) return { status: 'unavailable', reason: avail.reason }
  if (!plugin.manifest.core && (disabled.includes(id) || effectiveState(records[id], get().choices) !== 'enabled')) return { status: 'disabled' }
  return { status: 'active' }
}

const activeClosers = new Map<string, () => void>()

async function deactivate(id: string): Promise<void> {
  const record = get().records[id]
  activeClosers.get(id)?.()
  activeClosers.delete(id)
  if (record?.status === 'active') {
    try {
      await record.plugin.deactivate?.()
    } catch (e) {
      console.error(`[plugins] "${id}" threw in deactivate():`, e)
    }
  }
  removeContributions(id)
}

async function reconcile(id: string): Promise<void> {
  const record = get().records[id]
  if (!record || !get().env) return
  const want = desiredStatus(id)

  if (want.status !== 'active') {
    await deactivate(id)
    patchRecord(id, { status: want.status, reason: want.reason, error: undefined })
    return
  }
  if (record.status === 'active') return

  const { ctx, close } = createContext(record.plugin, get().env!)
  activeClosers.set(id, close)
  try {
    await record.plugin.activate(ctx)
    patchRecord(id, { status: 'active', reason: undefined, error: undefined })
  } catch (e) {
    console.error(`[plugins] "${id}" failed to activate:`, e)
    close()
    activeClosers.delete(id)
    removeContributions(id)
    patchRecord(id, { status: 'error', reason: undefined, error: e instanceof Error ? e.message : String(e) })
  }
}

/** Runs `reconcile` for `id` after any earlier one for the same plugin has finished. */
function schedule(id: string): Promise<void> {
  const next = (queues.get(id) ?? Promise.resolve()).then(() => reconcile(id))
  queues.set(id, next.catch(() => undefined))
  return next
}

function scheduleAll(): Promise<void> {
  return Promise.all(Object.keys(get().records).map(schedule)).then(() => undefined)
}

// ── Public API ─────────────────────────────────────────────────────────────

/**
 * Adds a plugin. Throws `PluginError` for an invalid manifest or a duplicate id. Once the
 * environment is known it is activated (when available and enabled); the promise resolves when
 * that attempt has finished.
 */
export function registerPlugin(plugin: Plugin): Promise<void> {
  validateManifest(plugin.manifest)
  const id = plugin.manifest.id
  if (get().records[id]) throw new PluginError(`Plugin "${id}" is already registered`)
  set((s) => ({ records: { ...s.records, [id]: { plugin, status: 'inactive' } } }))
  return schedule(id)
}

/** Declares where the app is running (and again whenever that changes, e.g. Local to Online). */
export function setPluginEnvironment(env: PluginEnvironment): Promise<void> {
  set({ env })
  return scheduleAll()
}

/** Replaces the set of plugins the user switched off. */
/** Applies the vault's marketplace choices (enabled / disabled / removed); activates and deactivates to match. */
export function setPluginChoices(choices: PluginStates): Promise<void> {
  set({ choices })
  return scheduleAll()
}

export function setDisabledPlugins(ids: string[]): Promise<void> {
  set({ disabled: [...new Set(ids)] })
  return scheduleAll()
}

export function setPluginEnabled(id: string, enabled: boolean): Promise<void> {
  const record = get().records[id]
  if (!record) throw new PluginError(`Unknown plugin "${id}"`)
  if (record.plugin.manifest.core && !enabled) throw new PluginError(`"${id}" is a core plugin and cannot be disabled`)
  const disabled = get().disabled.filter((x) => x !== id)
  if (!enabled) disabled.push(id)
  set({ disabled })
  return schedule(id)
}

/** Test helper: forget everything (a real app registers its plugins once at start-up). */
export async function resetPluginRegistry(): Promise<void> {
  await Promise.all([...queues.values()])
  for (const id of Object.keys(get().records)) await deactivate(id)
  disposers.clear()
  queues.clear()
  activeClosers.clear()
  usePluginStore.setState({ ...EMPTY }, true)
}

// ── Selectors ──────────────────────────────────────────────────────────────

export function selectRibbon(state: PluginState, group: 'top' | 'bottom'): RegisteredRibbonItem[] {
  return state.ribbon.filter((i) => i.group === group).sort(byOrder)
}

export function selectViews(state: PluginState, location: 'sidebar' | 'bottom' | 'page'): RegisteredView[] {
  return state.views.filter((v) => v.location === location).sort(byOrder)
}

export function selectView(state: PluginState, qualifiedId: QualifiedId): RegisteredView | undefined {
  return state.views.find((v) => v.qualifiedId === qualifiedId)
}

/** Every file/folder action the active plugins offer for `target`, in plugin registration order. */
export function selectFileActions(entries: FileActionEntry[], target: FileActionTarget): FileAction[] {
  return entries.flatMap((e) => e.provider(target))
}

export function selectCommands(state: PluginState): RegisteredCommand[] {
  return [...state.commands].sort((a, b) => a.qualifiedId.localeCompare(b.qualifiedId))
}

/** The top-level folder names the explorer should leave out. */
export function selectHiddenFolders(state: PluginState): string[] {
  return [...new Set(state.hiddenFolders.map((h) => h.path))]
}

/** Ribbon items offered in the phone's bottom bar: `mobile` items that open a sidebar or page view. */
export function selectMobileItems(state: PluginState): RegisteredRibbonItem[] {
  return state.ribbon
    .filter((i) => i.mobile && i.view && state.views.some((v) => v.qualifiedId === i.view && v.location !== 'bottom'))
    .sort(byOrder)
}
