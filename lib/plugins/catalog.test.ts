import { describe, expect, test } from 'bun:test'
import {
  actionsFor, effectiveState, filterCatalog, listCatalog, needsPermissionConfirm, normalizePluginStates,
  type CatalogEntry,
} from './catalog'
import type { Plugin, PluginManifest, PluginRecord } from './types'

const rec = (m: Partial<PluginManifest> & { id: string }, status: PluginRecord['status'] = 'active', reason?: string): PluginRecord => ({
  plugin: { manifest: { name: m.id, version: '1.0.0', apiVersion: 1, ...m }, activate() {} } as Plugin,
  status,
  reason,
})
const records = (...rs: PluginRecord[]) => Object.fromEntries(rs.map((r) => [r.plugin.manifest.id, r]))

describe('effectiveState', () => {
  test('a core plugin is always enabled, whatever is stored', () => {
    expect(effectiveState(rec({ id: 'explorer', core: true }), { explorer: 'removed' })).toBe('enabled')
  })
  test('the user’s choice wins; otherwise the manifest default (on unless defaultEnabled is false)', () => {
    expect(effectiveState(rec({ id: 'terminal' }), {})).toBe('enabled')
    expect(effectiveState(rec({ id: 'terminal' }), { terminal: 'disabled' })).toBe('disabled')
    expect(effectiveState(rec({ id: 'tasks', defaultEnabled: false }), {})).toBe('removed')
    expect(effectiveState(rec({ id: 'tasks', defaultEnabled: false }), { tasks: 'enabled' })).toBe('enabled')
  })
})

describe('normalizePluginStates', () => {
  test('keeps well-formed pairs and drops everything else', () => {
    expect(normalizePluginStates({ 'a-b': 'enabled', Bad: 'enabled', 'c-d': 'nope', 'e-f': 'removed', 'g-h': 5 })).toEqual({ 'a-b': 'enabled', 'e-f': 'removed' })
    for (const junk of [null, undefined, 'x', 3, [], ['enabled']]) expect(normalizePluginStates(junk)).toEqual({})
  })
})

describe('listCatalog / filterCatalog', () => {
  const rs = records(
    rec({ id: 'terminal', name: 'Terminal', description: 'Shells in your notes', permissions: ['host:terminal'] }),
    rec({ id: 'explorer', name: 'Explorer', core: true }),
    rec({ id: 'tasks', name: 'Tasks', author: 'Someone', defaultEnabled: false }, 'unavailable', 'Needs the desktop app'),
  )
  const list = listCatalog(rs, {})

  test('core first, then by name; manifest fields carried over with defaults', () => {
    expect(list.map((e) => e.id)).toEqual(['explorer', 'tasks', 'terminal'])
    expect(list.find((e) => e.id === 'terminal')).toMatchObject({ author: 'Tinker Note', source: 'builtin', state: 'enabled', permissions: ['host:terminal'] })
    expect(list.find((e) => e.id === 'tasks')).toMatchObject({ author: 'Someone', state: 'removed', note: 'Needs the desktop app' })
  })

  test('search matches name, description and id, ignoring case', () => {
    expect(filterCatalog(list, 'SHELLS').map((e) => e.id)).toEqual(['terminal'])
    expect(filterCatalog(list, 'task').map((e) => e.id)).toEqual(['tasks'])
    expect(filterCatalog(list, '  ').length).toBe(3)
    expect(filterCatalog(list, 'zzz')).toEqual([])
  })
})

describe('actions', () => {
  const entry = (over: Partial<CatalogEntry>): CatalogEntry => ({
    id: 'x-plugin', name: 'X', description: '', version: '1', author: 'a', permissions: [], source: 'builtin', core: false, state: 'enabled', status: 'active', ...over,
  })
  test('what a card offers depends on its state', () => {
    expect(actionsFor(entry({ state: 'removed', status: 'disabled' }))).toEqual(['install'])
    expect(actionsFor(entry({ state: 'disabled', status: 'disabled' }))).toEqual(['enable', 'remove'])
    expect(actionsFor(entry({ state: 'enabled' }))).toEqual(['disable', 'remove'])
  })
  test('a core plugin offers nothing; an unavailable one can only be removed (if installed)', () => {
    expect(actionsFor(entry({ core: true }))).toEqual([])
    expect(actionsFor(entry({ state: 'enabled', status: 'unavailable' }))).toEqual(['remove'])
    expect(actionsFor(entry({ state: 'removed', status: 'unavailable' }))).toEqual([])
  })
  test('only installing a plugin that asks for permissions needs the confirmation', () => {
    expect(needsPermissionConfirm('install', entry({ permissions: ['storage'] }))).toBe(true)
    expect(needsPermissionConfirm('install', entry({ permissions: [] }))).toBe(false)
    expect(needsPermissionConfirm('enable', entry({ permissions: ['storage'] }))).toBe(false)
  })
})
