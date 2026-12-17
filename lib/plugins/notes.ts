import { isEnvelope } from '@/lib/crypto/envelope'
import { isOfflineError, type BackendFailure, type NotesBackend } from '@/lib/backend/types'
import type { VaultChange } from '@/lib/vaultEvents'
import type { FileTreeNode } from '@/types'
import type { Disposable, PluginNoteEntry, PluginNotes } from './types'

/**
 * `ctx.notes`: a plugin's door to the vault's notes. Plaintext in and out; in an encrypted vault the
 * note is encrypted before it leaves and decrypted after it arrives, exactly as the editor does, so
 * the server only ever holds envelopes and the plugin never touches a key.
 *
 * Pure over {@link NotesDeps} (backend, keyring, editor hooks), so it runs under `bun test` with the
 * in-memory backend. `components/plugins/notesHost.ts` supplies the real dependencies, and the
 * registry hands each plugin a {@link gateNotes}d instance that enforces `notes:read`/`notes:write`.
 *
 * Reads are cached in memory (never on disk) per path, keyed on the mtime and size the last `list`
 * saw, so a board that lists a folder and reads every note only fetches what changed.
 */

export type PluginNotesErrorCode =
  | 'permission'
  | 'unavailable'
  | 'locked'
  | 'vault-changed'
  | 'offline'
  | 'not-found'
  | 'exists'
  /** The note has unsaved edits in the editor (or the offline cache); the plugin must not overwrite them. */
  | 'conflict'
  | 'invalid'
  | 'server'

export class PluginNotesError extends Error {
  constructor(
    readonly code: PluginNotesErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'PluginNotesError'
  }
}

export interface NotesDeps {
  backend(): NotesBackend
  isUnlocked(): boolean
  encrypt(plaintext: string, path: string): Promise<string>
  decrypt(envelope: string, path: string): Promise<string>
  /** The editor's tab for `path`, when it is open. */
  openTab(path: string): { dirty: boolean } | undefined
  /** Shows new content in an open, unedited tab. */
  refreshTab(path: string, content: string, mtime: number): void
  closeTab(path: string): void
  /** True when a local copy (the offline cache) holds edits not yet saved to the server. */
  hasUnsavedLocalEdits(path: string): Promise<boolean>
  /** Keeps local caches in step after a write. */
  afterWrite(path: string, content: string, mtime: number): Promise<void>
  /** Keeps tabs, caches and envelope ids in step after a move. */
  afterMove(from: string, to: string): Promise<void>
  afterRemove(path: string): Promise<void>
  openNote(path: string): void
  emit(change: VaultChange): void
  subscribe(listener: (change: VaultChange) => void): () => void
  /** Share links; absent where the app can't make them (no server, e.g. desktop Local mode). */
  shares?: {
    /** Makes or refreshes the link for a note from its plaintext; resolves to the URL. */
    create(path: string, plaintext: string): Promise<string>
    remove(path: string): Promise<void>
    list(): Promise<string[]>
  }
}

function describe(failure: BackendFailure, path: string): PluginNotesError {
  switch (failure.code) {
    case 'not-found':
      return new PluginNotesError('not-found', `No note at "${path}"`)
    case 'exists':
      return new PluginNotesError('exists', `"${path}" already exists`)
    case 'vault-encrypted':
      return new PluginNotesError('locked', 'The vault is encrypted and locked. Unlock it first.')
    case 'stale-vault':
    case 'no-vault':
      return new PluginNotesError('vault-changed', 'The vault changed on another device. Reload and unlock again.')
    case 'invalid':
      return new PluginNotesError('invalid', failure.error)
    case 'unsupported':
      return new PluginNotesError('unavailable', 'This is not available here.')
    default:
      return new PluginNotesError('server', failure.error)
  }
}

async function guard<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof PluginNotesError) throw err
    if (isOfflineError(err)) throw new PluginNotesError('offline', 'The server cannot be reached.')
    throw err
  }
}

function checkPath(path: string): string {
  const p = typeof path === 'string' ? path.trim().replace(/^\/+/, '') : ''
  if (!p || p.split('/').some((seg) => !seg || seg.startsWith('.'))) throw new PluginNotesError('invalid', `Not a note path: "${path}"`)
  return p
}

function findFolder(tree: FileTreeNode[], folder: string): FileTreeNode[] | null {
  if (folder === '') return tree
  for (const n of tree) {
    if (n.type !== 'folder') continue
    if (n.path === folder) return n.children ?? []
    if (folder.startsWith(n.path + '/')) {
      const found = findFolder(n.children ?? [], folder)
      if (found) return found
    }
  }
  return null
}

export function createPluginNotes(deps: NotesDeps): PluginNotes {
  /** What the last listing said about each file, and what we read for it. */
  const listed = new Map<string, string>()
  const cache = new Map<string, { key: string; content: string; mtime?: number }>()
  const keyOf = (n: { mtime?: number; size?: number }) => `${n.mtime ?? '?'}:${n.size ?? '?'}`

  async function refuseIfEdited(path: string): Promise<void> {
    if (deps.openTab(path)?.dirty || (await deps.hasUnsavedLocalEdits(path))) {
      throw new PluginNotesError('conflict', 'This note has unsaved edits in the editor. Save or discard them first.')
    }
  }

  const encode = async (path: string, content: string) => (deps.isUnlocked() ? deps.encrypt(content, path) : content)
  const shares = () => {
    if (!deps.shares) throw new PluginNotesError('unavailable', 'Share links need a server.')
    return deps.shares
  }

  const notes: PluginNotes = {
    list: (folder) =>
      guard(async () => {
        const f = folder === '' ? '' : checkPath(folder)
        const res = await deps.backend().tree()
        if (!res.ok) throw describe(res, f)
        const children = findFolder(res.data.tree ?? [], f) ?? []
        return children.map((n): PluginNoteEntry => {
          if (n.type === 'file') listed.set(n.path, keyOf(n))
          return { name: n.name, path: n.path, type: n.type, ...(n.mtime !== undefined ? { mtime: n.mtime } : {}) }
        })
      }),

    read: (path) =>
      guard(async () => {
        const p = checkPath(path)
        const key = listed.get(p)
        const hit = cache.get(p)
        if (key && hit && hit.key === key && !key.includes('?')) return { content: hit.content, ...(hit.mtime !== undefined ? { mtime: hit.mtime } : {}) }
        const res = await deps.backend().read(p, { noStore: true })
        if (!res.ok) throw describe(res, p)
        let content = res.data.content
        if (isEnvelope(content)) {
          if (!deps.isUnlocked()) throw new PluginNotesError('locked', 'The vault is locked. Unlock it to read notes.')
          content = await deps.decrypt(content, p)
        }
        const mtime = (res.data as { mtime?: number }).mtime
        if (key) cache.set(p, { key, content, mtime })
        return { content, ...(mtime !== undefined ? { mtime } : {}) }
      }),

    create: (path, content, opts) =>
      guard(async () => {
        const p = checkPath(path)
        const res = await deps.backend().create(p, await encode(p, content), opts?.placeAtTop ? { placeAtTop: true } : undefined)
        if (!res.ok) throw describe(res, p)
        deps.emit({ source: 'plugin', path: p })
      }),

    write: (path, content) =>
      guard(async () => {
        const p = checkPath(path)
        await refuseIfEdited(p)
        const res = await deps.backend().update(p, await encode(p, content))
        if (!res.ok) throw describe(res, p)
        const mtime = res.data.mtime
        cache.delete(p)
        if (deps.openTab(p)) deps.refreshTab(p, content, mtime)
        await deps.afterWrite(p, content, mtime)
        deps.emit({ source: 'plugin', path: p })
      }),

    remove: (path) =>
      guard(async () => {
        const p = checkPath(path)
        await refuseIfEdited(p)
        const res = await deps.backend().remove(p)
        if (!res.ok) throw describe(res, p)
        cache.delete(p)
        listed.delete(p)
        if (deps.openTab(p)) deps.closeTab(p)
        await deps.afterRemove(p)
        deps.emit({ source: 'plugin', path: p })
      }),

    move: (from, to) =>
      guard(async () => {
        const a = checkPath(from)
        const b = checkPath(to)
        await refuseIfEdited(a)
        const res = await deps.backend().rename(a, b)
        if (!res.ok) throw describe(res, res.code === 'exists' ? b : a)
        cache.delete(a)
        listed.delete(a)
        await deps.afterMove(a, b)
        deps.emit({ source: 'plugin', path: b })
      }),

    setOrder: (folder, names) =>
      guard(async () => {
        const f = folder === '' ? '' : checkPath(folder)
        if (!Array.isArray(names) || names.some((n) => typeof n !== 'string' || !n || n.includes('/'))) throw new PluginNotesError('invalid', 'An order is a list of names in the folder')
        const res = await deps.backend().order.set(f, names)
        if (!res.ok) throw describe(res, f)
        deps.emit({ source: 'plugin' })
      }),

    open: (path) => deps.openNote(checkPath(path)),

    // The saved note is what is shared (a later save refreshes the copy).
    share: (path) =>
      guard(async () => {
        const p = checkPath(path)
        const s = shares()
        const { content } = await notes.read(p)
        return s.create(p, content)
      }),

    unshare: (path) => guard(async () => shares().remove(checkPath(path))),

    sharedPaths: () => guard(async () => shares().list()),

    onChange: (listener) => {
      const off = deps.subscribe((c) => listener(c.path ? { path: c.path } : {}))
      return { dispose: off }
    },
  }
  return notes
}

/** What a plugin without the permission, or with nothing wired up, is handed. */
function refusing(code: PluginNotesErrorCode, message: string): (...args: unknown[]) => Promise<never> {
  return () => Promise.reject(new PluginNotesError(code, message))
}

/**
 * The `ctx.notes` a plugin actually receives: reads need `notes:read`, changes `notes:write`.
 * Resolved per call, so a late-bound host or a backend switch is picked up without re-activating.
 */
export function gateNotes(pluginId: string, perms: { read: boolean; write: boolean; share?: boolean }, resolve: () => PluginNotes | null): PluginNotes {
  const need = (perm: 'read' | 'write' | 'share') =>
    refusing('permission', `Plugin "${pluginId}" must declare the "notes:${perm}" permission to use ctx.notes.`)
  const unavailable = refusing('unavailable', 'Notes are not available here.')
  const real = () => resolve()
  const readOp = <K extends 'list' | 'read'>(k: K) =>
    (perms.read ? (...a: Parameters<PluginNotes[K]>) => ((real()?.[k] as (...x: unknown[]) => unknown) ?? unavailable)(...a) : need('read')) as PluginNotes[K]
  const writeOp = <K extends 'create' | 'write' | 'remove' | 'move' | 'setOrder'>(k: K) =>
    (perms.write ? (...a: Parameters<PluginNotes[K]>) => ((real()?.[k] as (...x: unknown[]) => unknown) ?? unavailable)(...a) : need('write')) as PluginNotes[K]
  const shareOp = <K extends 'share' | 'unshare' | 'sharedPaths'>(k: K) =>
    (perms.share ? (...a: Parameters<PluginNotes[K]>) => ((real()?.[k] as (...x: unknown[]) => unknown) ?? unavailable)(...a) : need('share')) as PluginNotes[K]
  return {
    list: readOp('list'),
    read: readOp('read'),
    create: writeOp('create'),
    write: writeOp('write'),
    remove: writeOp('remove'),
    move: writeOp('move'),
    setOrder: writeOp('setOrder'),
    share: shareOp('share'),
    unshare: shareOp('unshare'),
    sharedPaths: shareOp('sharedPaths'),
    open: (path) => {
      if (!perms.read) throw new PluginNotesError('permission', `Plugin "${pluginId}" must declare the "notes:read" permission to open notes.`)
      real()?.open(path)
    },
    onChange: (listener): Disposable => {
      if (!perms.read) throw new PluginNotesError('permission', `Plugin "${pluginId}" must declare the "notes:read" permission to watch notes.`)
      const r = real()
      return r ? r.onChange(listener) : { dispose() {} }
    },
  }
}
