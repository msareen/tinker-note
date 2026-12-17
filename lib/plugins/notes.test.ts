import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as keyring from '@/lib/crypto/keyring'
import { isEnvelope } from '@/lib/crypto/envelope'
import { _resetForTests as resetRecordIds } from '@/lib/crypto/recordIds'
import { MemoryBackend } from '@/lib/backend/MemoryBackend'
import { OfflineError, type NotesBackend } from '@/lib/backend/types'
import type { VaultChange } from '@/lib/vaultEvents'
import { createPluginNotes, gateNotes, PluginNotesError, type NotesDeps } from './notes'
import { registerPlugin, resetPluginRegistry, selectHiddenFolders, selectMobileItems, setNotesProvider, setPluginEnvironment, usePluginStore } from './registry'
import type { Plugin, PluginContext } from './types'

beforeEach(() => {
  keyring.lock()
  resetRecordIds()
})
afterEach(async () => {
  keyring.lock()
  resetRecordIds()
  setNotesProvider(null)
  await resetPluginRegistry()
})

interface Harness {
  deps: NotesDeps
  tabs: Map<string, { dirty: boolean; content?: string }>
  events: VaultChange[]
  opened: string[]
  unsaved: Set<string>
}

function harness(backend: NotesBackend): Harness {
  const tabs = new Map<string, { dirty: boolean; content?: string }>()
  const events: VaultChange[] = []
  const opened: string[] = []
  const unsaved = new Set<string>()
  const listeners = new Set<(c: VaultChange) => void>()
  const deps: NotesDeps = {
    backend: () => backend,
    isUnlocked: () => keyring.isUnlocked(),
    encrypt: (p, path) => keyring.encryptNote(p, path),
    decrypt: (e, path) => keyring.decryptNote(e, path),
    openTab: (path) => tabs.get(path),
    refreshTab: (path, content) => tabs.set(path, { dirty: false, content }),
    closeTab: (path) => tabs.delete(path),
    hasUnsavedLocalEdits: async (path) => unsaved.has(path),
    afterWrite: async () => {},
    afterMove: async (from, to) => {
      const t = tabs.get(from)
      if (t) {
        tabs.delete(from)
        tabs.set(to, t)
      }
    },
    afterRemove: async () => {},
    openNote: (path) => opened.push(path),
    emit: (c) => {
      events.push(c)
      for (const l of listeners) l(c)
    },
    subscribe: (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
  }
  return { deps, tabs, events, opened, unsaved }
}

const raw = async (b: MemoryBackend, path: string) => {
  const res = await b.read(path)
  return res.ok ? res.data.content : null
}

describe('plaintext vault', () => {
  test('create, list in saved order, read, write, move, remove', async () => {
    const b = new MemoryBackend()
    const h = harness(b)
    const notes = createPluginNotes(h.deps)
    await notes.create('Todos/b.md', 'B')
    await notes.create('Todos/a.md', 'A')
    await notes.create('Todos/c.md', 'C', { placeAtTop: true })
    await notes.setOrder('Todos', ['a.md', 'b.md', 'c.md'])
    expect((await notes.list('Todos')).map((e) => e.name)).toEqual(['a.md', 'b.md', 'c.md'])
    expect((await notes.read('Todos/a.md')).content).toBe('A')
    await notes.write('Todos/a.md', 'A2')
    expect(await raw(b, 'Todos/a.md')).toBe('A2')
    await notes.move('Todos/a.md', 'Todos/Archive/a.md')
    expect(await raw(b, 'Todos/Archive/a.md')).toBe('A2')
    await notes.remove('Todos/b.md')
    expect(await raw(b, 'Todos/b.md')).toBeNull()
    expect(h.events.every((e) => e.source === 'plugin')).toBe(true)
    expect(h.events.length).toBe(7)
  })

  test('a missing folder lists as empty; the root is ""', async () => {
    const b = new MemoryBackend()
    const notes = createPluginNotes(harness(b).deps)
    expect(await notes.list('Nope')).toEqual([])
    await notes.create('top.md', 'x')
    expect((await notes.list('')).map((e) => e.path)).toContain('top.md')
  })

  test('errors carry codes', async () => {
    const b = new MemoryBackend()
    const notes = createPluginNotes(harness(b).deps)
    await notes.create('Todos/a.md', 'A')
    await expect(notes.create('Todos/a.md', 'again')).rejects.toMatchObject({ code: 'exists' })
    await expect(notes.read('Todos/zzz.md')).rejects.toMatchObject({ code: 'not-found' })
    await expect(notes.read('.vault.json')).rejects.toMatchObject({ code: 'invalid' })
    await expect(notes.write('Todos/../x.md', 'x')).rejects.toMatchObject({ code: 'invalid' })
    await expect(notes.setOrder('Todos', ['a/b'])).rejects.toMatchObject({ code: 'invalid' })
  })

  test('offline is reported as offline', async () => {
    const b = new MemoryBackend()
    b.read = async () => {
      throw new OfflineError()
    }
    await expect(createPluginNotes(harness(b).deps).read('x.md')).rejects.toMatchObject({ code: 'offline' })
  })
})

describe('the editor and caches', () => {
  test('a write refreshes a clean open tab, and refuses over unsaved edits', async () => {
    const b = new MemoryBackend()
    const h = harness(b)
    const notes = createPluginNotes(h.deps)
    await notes.create('Todos/a.md', 'A')
    h.tabs.set('Todos/a.md', { dirty: false })
    await notes.write('Todos/a.md', 'A2')
    expect(h.tabs.get('Todos/a.md')).toEqual({ dirty: false, content: 'A2' })

    h.tabs.set('Todos/a.md', { dirty: true })
    await expect(notes.write('Todos/a.md', 'A3')).rejects.toMatchObject({ code: 'conflict' })
    await expect(notes.remove('Todos/a.md')).rejects.toMatchObject({ code: 'conflict' })
    expect(await raw(b, 'Todos/a.md')).toBe('A2')

    h.tabs.clear()
    h.unsaved.add('Todos/a.md')
    await expect(notes.write('Todos/a.md', 'A3')).rejects.toMatchObject({ code: 'conflict' })
  })

  test('removing closes its clean tab; moving carries it', async () => {
    const b = new MemoryBackend()
    const h = harness(b)
    const notes = createPluginNotes(h.deps)
    await notes.create('a.md', 'A')
    await notes.create('b.md', 'B')
    h.tabs.set('a.md', { dirty: false })
    h.tabs.set('b.md', { dirty: false })
    await notes.remove('a.md')
    await notes.move('b.md', 'c.md')
    expect([...h.tabs.keys()]).toEqual(['c.md'])
  })

  test('reads are cached until the listing shows a change', async () => {
    const b = new MemoryBackend()
    const notes = createPluginNotes(harness(b).deps)
    await notes.create('Todos/a.md', 'A')
    let reads = 0
    const realRead = b.read.bind(b)
    b.read = async (...args) => {
      reads++
      return realRead(...args)
    }
    await notes.list('Todos')
    await notes.read('Todos/a.md')
    await notes.read('Todos/a.md')
    expect(reads).toBe(1)
    // Changed by someone else: a new listing sees another size, so the next read fetches.
    await b.update('Todos/a.md', 'changed elsewhere')
    await notes.list('Todos')
    expect((await notes.read('Todos/a.md')).content).toBe('changed elsewhere')
    expect(reads).toBe(2)
    // Our own write drops the cached copy.
    await notes.write('Todos/a.md', 'mine')
    expect((await notes.read('Todos/a.md')).content).toBe('mine')
  })

  test('onChange passes the path; open goes to the host', async () => {
    const b = new MemoryBackend()
    const h = harness(b)
    const notes = createPluginNotes(h.deps)
    const seen: { path?: string }[] = []
    const sub = notes.onChange((c) => seen.push(c))
    await notes.create('Todos/a.md', 'A')
    sub.dispose()
    await notes.create('Todos/b.md', 'B')
    expect(seen).toEqual([{ path: 'Todos/a.md' }])
    notes.open('Todos/a.md')
    expect(h.opened).toEqual(['Todos/a.md'])
  })
})

describe('encrypted vault', () => {
  test('the server holds envelopes; the plugin sees plaintext', async () => {
    await keyring.createVault('a long enough vault password')
    const b = new MemoryBackend()
    const notes = createPluginNotes(harness(b).deps)
    await notes.create('Todos/a.md', '---\ntype: todo\ntitle: buy the ring\n---\n')
    const stored = (await raw(b, 'Todos/a.md'))!
    expect(isEnvelope(stored)).toBe(true)
    expect(stored).not.toContain('ring')
    expect((await notes.read('Todos/a.md')).content).toContain('buy the ring')
    await notes.write('Todos/a.md', 'v2')
    expect(isEnvelope((await raw(b, 'Todos/a.md'))!)).toBe(true)
  })

  test('reading while locked says so', async () => {
    await keyring.createVault('a long enough vault password')
    const b = new MemoryBackend()
    await createPluginNotes(harness(b).deps).create('a.md', 'secret')
    keyring.lock()
    await expect(createPluginNotes(harness(b).deps).read('a.md')).rejects.toMatchObject({ code: 'locked' })
  })
})

describe('permissions and the registry', () => {
  test('gateNotes refuses without notes:read / notes:write', async () => {
    const b = new MemoryBackend()
    const real = createPluginNotes(harness(b).deps)
    const readOnly = gateNotes('p', { read: true, write: false }, () => real)
    await expect(readOnly.create('a.md', 'x')).rejects.toBeInstanceOf(PluginNotesError)
    await expect(readOnly.create('a.md', 'x')).rejects.toMatchObject({ code: 'permission' })
    expect(await readOnly.list('')).toEqual([])
    const none = gateNotes('p', { read: false, write: false }, () => real)
    await expect(none.list('')).rejects.toMatchObject({ code: 'permission' })
    expect(() => none.onChange(() => {})).toThrow('notes:read')
    const unwired = gateNotes('p', { read: true, write: true }, () => null)
    await expect(unwired.read('a.md')).rejects.toMatchObject({ code: 'unavailable' })
  })

  test('share needs notes:share and a server; it shares the plaintext of the saved note', async () => {
    const b = new MemoryBackend()
    await b.create('Todos/t-aaaaaa.md', '---\ntype: todo\ntitle: Pay rent\n---\n')
    const sent: [string, string][] = []
    const links = new Set<string>()
    const h = harness(b)
    const withShares = createPluginNotes({
      ...h.deps,
      shares: {
        create: async (path, plaintext) => {
          sent.push([path, plaintext])
          links.add(path)
          return 'https://example.test/share/1'
        },
        remove: async (path) => void links.delete(path),
        list: async () => [...links],
      },
    })
    const noShare = gateNotes('p', { read: true, write: true }, () => withShares)
    await expect(noShare.share('Todos/t-aaaaaa.md')).rejects.toMatchObject({ code: 'permission' })
    await expect(noShare.sharedPaths()).rejects.toMatchObject({ code: 'permission' })
    const sharing = gateNotes('p', { read: true, write: true, share: true }, () => withShares)
    expect(await sharing.share('Todos/t-aaaaaa.md')).toBe('https://example.test/share/1')
    expect(sent).toEqual([['Todos/t-aaaaaa.md', '---\ntype: todo\ntitle: Pay rent\n---\n']])
    expect(await sharing.sharedPaths()).toEqual(['Todos/t-aaaaaa.md'])
    await sharing.unshare('Todos/t-aaaaaa.md')
    expect(await sharing.sharedPaths()).toEqual([])
    await expect(sharing.share('Todos/missing.md')).rejects.toMatchObject({ code: 'not-found' })
    // No server that shares (desktop Local mode): unavailable, not a crash.
    const local = gateNotes('p', { read: true, write: true, share: true }, () => createPluginNotes(h.deps))
    await expect(local.share('Todos/t-aaaaaa.md')).rejects.toMatchObject({ code: 'unavailable' })
  })

  test('ctx.notes, explorer.hide, page views and mobile items through the registry', async () => {
    const b = new MemoryBackend()
    const real = createPluginNotes(harness(b).deps)
    setNotesProvider(() => real)
    let captured: PluginContext | null = null
    const plugin: Plugin = {
      manifest: { id: 'todo-test', name: 'T', version: '1.0.0', apiVersion: 1, permissions: ['notes:read', 'notes:write'] },
      activate(ctx) {
        captured = ctx
        ctx.views.add({ id: 'board', title: 'Board', location: 'page', content: { kind: 'react', render: () => null } })
        ctx.ribbon.add({ id: 'board', icon: 'tasks', title: 'Board', view: 'board', mobile: true })
        ctx.ribbon.add({ id: 'plain', icon: 'tasks', title: 'Plain', onSelect: () => {} })
        ctx.explorer.hide('Todos')
      },
    }
    await registerPlugin(plugin)
    await setPluginEnvironment({ host: 'web', mode: 'connected', capabilities: ['ordering'] })
    await captured!.notes.create('Todos/x.md', 'X')
    expect(await raw(b, 'Todos/x.md')).toBe('X')
    const state = usePluginStore.getState()
    expect(selectHiddenFolders(state)).toEqual(['Todos'])
    expect(selectMobileItems(state).map((i) => i.qualifiedId)).toEqual(['todo-test.board'])
    expect(state.views.find((v) => v.qualifiedId === 'todo-test.board')?.location).toBe('page')
    expect(() => captured!.explorer.hide('Todos/Archive')).toThrow('top-level')

    // Deactivating takes the hidden folder with it.
    await resetPluginRegistry()
    expect(selectHiddenFolders(usePluginStore.getState())).toEqual([])
  })

  test('with a home folder (a multi-folder workspace), a folder inside it can be hidden too', async () => {
    let captured: PluginContext | null = null
    await registerPlugin({ manifest: { id: 'home-test', name: 'H', version: '1.0.0', apiVersion: 1 }, activate: (ctx) => void (captured = ctx) })
    await setPluginEnvironment({ host: 'desktop', mode: 'local', capabilities: [], homeFolder: 'Work' })
    captured!.explorer.hide('Work/Todos')
    expect(selectHiddenFolders(usePluginStore.getState())).toEqual(['Work/Todos'])
    expect(() => captured!.explorer.hide('Work/Todos/Archive')).toThrow('top-level')
    expect(() => captured!.explorer.hide('Other/Todos')).toThrow('top-level')
    await resetPluginRegistry()
  })
})
