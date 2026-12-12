import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as keyring from '@/lib/crypto/keyring'
import { isEnvelope } from '@/lib/crypto/envelope'
import { _resetForTests as resetRecordIds } from '@/lib/crypto/recordIds'
import { MemoryBackend } from '@/lib/backend/MemoryBackend'
import { OfflineError, type BackendFailure, type NotesBackend } from '@/lib/backend/types'
import { pluginDataPath } from '@/lib/pluginDataPath'
import { createPluginStorage, deleteAllPluginData, gateStorage, PluginStorageError, type StorageDeps } from './storage'
import { registerPlugin, setPluginEnvironment, setStorageProvider, usePluginStore } from './registry'
import type { Plugin } from './types'

beforeEach(() => {
  keyring.lock()
  resetRecordIds()
})
afterEach(() => {
  keyring.lock()
  resetRecordIds()
  setStorageProvider(null)
})

function depsFor(backend: NotesBackend): StorageDeps {
  return {
    backend: () => backend,
    isUnlocked: () => keyring.isUnlocked(),
    encrypt: (p, path) => keyring.encryptNote(p, path),
    decrypt: (e, path) => keyring.decryptNote(e, path),
  }
}

const rawContent = async (b: MemoryBackend, plugin: string, key: string) => {
  const res = await b.pluginData.read(plugin, key)
  return res.ok ? res.data.content : null
}

describe('plaintext vault', () => {
  test('values round-trip as JSON', async () => {
    const b = new MemoryBackend()
    const s = createPluginStorage('tasks', depsFor(b))
    await s.set('list', { items: ['a', 'b'], n: 2 })
    expect(await s.get('list')).toEqual({ items: ['a', 'b'], n: 2 })
    expect(await rawContent(b, 'tasks', 'list')).toBe('{"items":["a","b"],"n":2}')
  })

  test('a key that was never set is undefined; delete is idempotent; keys lists this plugin only', async () => {
    const b = new MemoryBackend()
    const s = createPluginStorage('tasks', depsFor(b))
    const other = createPluginStorage('reminders', depsFor(b))
    expect(await s.get('nope')).toBeUndefined()
    await s.set('b', 1)
    await s.set('a', 2)
    await other.set('z', 3)
    expect(await s.keys()).toEqual(['a', 'b'])
    await s.delete('a')
    await s.delete('a')
    expect(await s.keys()).toEqual(['b'])
    expect(await other.get('z')).toBe(3) // another plugin's data is untouched
  })

  test('plugins cannot see each other through the same key', async () => {
    const b = new MemoryBackend()
    await createPluginStorage('tasks', depsFor(b)).set('k', 'mine')
    expect(await createPluginStorage('reminders', depsFor(b)).get('k')).toBeUndefined()
  })

  test('removing a plugin takes all its data and no one else’s', async () => {
    const b = new MemoryBackend()
    await createPluginStorage('tasks', depsFor(b)).set('k', 1)
    await createPluginStorage('tasks', depsFor(b)).set('k2', 2)
    await createPluginStorage('reminders', depsFor(b)).set('k', 3)
    await deleteAllPluginData('tasks', b)
    expect(await createPluginStorage('tasks', depsFor(b)).keys()).toEqual([])
    expect(await createPluginStorage('reminders', depsFor(b)).get('k')).toBe(3)
  })
})

describe('encrypted vault', () => {
  test('what reaches the backend is an envelope that does not contain the value', async () => {
    await keyring.createVault('a long enough vault password')
    const b = new MemoryBackend()
    const s = createPluginStorage('tasks', depsFor(b))
    await s.set('list', { secret: 'buy the ring' })
    const stored = (await rawContent(b, 'tasks', 'list'))!
    expect(isEnvelope(stored)).toBe(true)
    expect(stored).not.toContain('ring')
    expect(await s.get('list')).toEqual({ secret: 'buy the ring' })
    // Bound to the path the conversion/rotation code will use.
    expect(await keyring.decryptNote(stored, pluginDataPath('tasks', 'list'))).toBe('{"secret":"buy the ring"}')
  })

  test('a value in the old (plaintext) form is still readable while a vault is being enrolled', async () => {
    await keyring.createVault('a long enough vault password')
    const b = new MemoryBackend()
    await b.pluginData.write('tasks', 'old', '{"legacy":true}')
    expect(await createPluginStorage('tasks', depsFor(b)).get('old')).toEqual({ legacy: true })
  })

  test('reading an envelope while locked says so, rather than returning ciphertext', async () => {
    await keyring.createVault('a long enough vault password')
    const b = new MemoryBackend()
    await createPluginStorage('tasks', depsFor(b)).set('list', [1])
    keyring.lock()
    await expect(createPluginStorage('tasks', depsFor(b)).get('list')).rejects.toMatchObject({ code: 'locked' })
  })

  test('the server refusing plaintext (vault is encrypted, we are locked) reads as "locked"', async () => {
    const refuse: BackendFailure = { ok: false, status: 409, code: 'vault-encrypted', error: 'vault-encrypted', body: {} }
    const b = new MemoryBackend()
    b.pluginData.write = async () => refuse
    await expect(createPluginStorage('tasks', depsFor(b)).set('k', 1)).rejects.toMatchObject({ code: 'locked' })
  })

  test('a replaced key reads as "vault-changed"', async () => {
    const stale: BackendFailure = { ok: false, status: 409, code: 'stale-vault', error: 'stale', body: {} }
    const b = new MemoryBackend()
    b.pluginData.write = async () => stale
    await expect(createPluginStorage('tasks', depsFor(b)).set('k', 1)).rejects.toMatchObject({ code: 'vault-changed' })
  })
})

describe('refusals', () => {
  test('bad keys and unstorable or oversized values are rejected before any request', async () => {
    const b = new MemoryBackend()
    const s = createPluginStorage('tasks', depsFor(b))
    for (const key of ['', '../x', 'a/b', '.hidden', 'x'.repeat(81)]) {
      await expect(s.set(key, 1)).rejects.toMatchObject({ code: 'invalid' })
      await expect(s.get(key)).rejects.toMatchObject({ code: 'invalid' })
    }
    await expect(s.set('k', undefined)).rejects.toMatchObject({ code: 'invalid' })
    await expect(s.set('k', 'x'.repeat(1024 * 1024 + 1))).rejects.toMatchObject({ code: 'invalid' })
    expect(await s.keys()).toEqual([])
  })

  test('no connection is reported as "offline"', async () => {
    const b = new MemoryBackend()
    b.pluginData.read = async () => {
      throw new OfflineError()
    }
    await expect(createPluginStorage('tasks', depsFor(b)).get('k')).rejects.toMatchObject({ code: 'offline' })
  })

  test('a backend without plugin storage reads as "unavailable"', async () => {
    const b = new MemoryBackend()
    const unsupported: BackendFailure = { ok: false, status: 501, code: 'unsupported', error: 'nope', body: {} }
    b.pluginData.read = async () => unsupported
    b.pluginData.write = async () => unsupported
    const s = createPluginStorage('tasks', depsFor(b))
    await expect(s.get('k')).rejects.toMatchObject({ code: 'unavailable' })
    await expect(s.set('k', 1)).rejects.toMatchObject({ code: 'unavailable' })
  })
})

describe('permission and wiring', () => {
  const manifest = (id: string, permissions?: Plugin['manifest']['permissions']) =>
    ({ id, name: id, version: '1.0.0', apiVersion: 1, permissions }) as Plugin['manifest']

  test('gateStorage refuses without the permission and when nothing is wired', async () => {
    const denied = gateStorage('tasks', false, () => null)
    await expect(denied.get('k')).rejects.toMatchObject({ code: 'permission' })
    await expect(denied.set('k', 1)).rejects.toBeInstanceOf(PluginStorageError)
    const unwired = gateStorage('tasks', true, () => null)
    await expect(unwired.get('k')).rejects.toMatchObject({ code: 'unavailable' })
  })

  test('a plugin gets working storage only if its manifest asks for it', async () => {
    const b = new MemoryBackend()
    setStorageProvider((id) => createPluginStorage(id, depsFor(b)))
    const results: Record<string, unknown> = {}
    const make = (id: string, permissions?: Plugin['manifest']['permissions']): Plugin => ({
      manifest: manifest(id, permissions),
      async activate(ctx) {
        results[id] = await ctx.storage.set('k', id).then(
          () => 'stored',
          (e: PluginStorageError) => e.code,
        )
      },
    })
    await setPluginEnvironment({ host: 'web', mode: 'connected', capabilities: ['pluginData'] })
    await registerPlugin(make('with-storage', ['storage']))
    await registerPlugin(make('without-storage'))
    expect(results).toEqual({ 'with-storage': 'stored', 'without-storage': 'permission' })
    expect(await rawContent(b, 'with-storage', 'k')).toBe('"with-storage"')
    expect(await rawContent(b, 'without-storage', 'k')).toBeNull()
    expect(usePluginStore.getState().records['with-storage'].status).toBe('active')
  })
})
