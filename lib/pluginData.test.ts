import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import {
  deletePluginData,
  isValidPluginId,
  isValidPluginKey,
  listPluginData,
  PluginDataNameError,
  PluginDataNotFoundError,
  pluginDataPath,
  readPluginData,
  scanPluginData,
  writePluginData,
} from '@/lib/pluginData'
import { scanVault } from '@/lib/vaultScan'

const ENVELOPE = '---\ntnk: 1\nid: abc\n---\nciphertext'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tn-plugindata-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('names', () => {
  test('plugin ids follow the manifest rule, keys cannot escape or hide', () => {
    expect(isValidPluginId('tasks')).toBe(true)
    expect(isValidPluginId('my-plugin-2')).toBe(true)
    for (const bad of ['', 'a', 'Tasks', '../x', 'a/b', '.hidden', '-x', 'x'.repeat(41)]) expect(isValidPluginId(bad)).toBe(false)
    expect(isValidPluginKey('list.v1')).toBe(true)
    for (const bad of ['', '.env', '../x', 'a/b', 'a\\b', 'x'.repeat(81), 'a b']) expect(isValidPluginKey(bad)).toBe(false)
  })

  test('an invalid name never reaches the file system', async () => {
    await expect(writePluginData(dir, 'tasks', '../escape', 'x')).rejects.toBeInstanceOf(PluginDataNameError)
    await expect(writePluginData(dir, '../tasks', 'k', 'x')).rejects.toBeInstanceOf(PluginDataNameError)
    await expect(readPluginData(dir, 'tasks', 'a/b')).rejects.toBeInstanceOf(PluginDataNameError)
    await expect(deletePluginData(dir, '..')).rejects.toBeInstanceOf(PluginDataNameError)
    expect(await fs.readdir(dir)).toEqual([])
  })
})

describe('values', () => {
  test('write, read, list and delete round-trip', async () => {
    await writePluginData(dir, 'tasks', 'list', '{"a":1}')
    await writePluginData(dir, 'tasks', 'prefs', '{}')
    await writePluginData(dir, 'reminders', 'due', '[]')
    expect((await readPluginData(dir, 'tasks', 'list')).content).toBe('{"a":1}')
    expect((await listPluginData(dir)).map((e) => `${e.plugin}/${e.key}`)).toEqual(['reminders/due', 'tasks/list', 'tasks/prefs'])
    expect((await listPluginData(dir, 'tasks')).length).toBe(2)
    await deletePluginData(dir, 'tasks', 'list')
    await expect(readPluginData(dir, 'tasks', 'list')).rejects.toBeInstanceOf(PluginDataNotFoundError)
    await deletePluginData(dir, 'tasks') // all of a plugin's data
    expect((await listPluginData(dir)).map((e) => e.plugin)).toEqual(['reminders'])
    await deletePluginData(dir, 'tasks', 'never-existed') // idempotent
  })

  test('the value lives at the path its envelope is bound to', async () => {
    await writePluginData(dir, 'tasks', 'list', 'x')
    expect(await fs.readFile(path.join(dir, pluginDataPath('tasks', 'list')), 'utf-8')).toBe('x')
  })

  test('a given mtime is kept', async () => {
    const mtime = 1_700_000_000
    expect(await writePluginData(dir, 'tasks', 'list', 'x', mtime)).toBe(mtime)
    expect((await readPluginData(dir, 'tasks', 'list')).mtime).toBe(mtime)
  })

  test('an in-flight temp file and foreign entries are not listed', async () => {
    await writePluginData(dir, 'tasks', 'list', 'x')
    await fs.writeFile(path.join(dir, '.plugin-data', 'tasks', 'list.json.123.tmp'), 'half')
    await fs.writeFile(path.join(dir, '.plugin-data', 'tasks', 'notes.txt'), 'stray')
    await fs.mkdir(path.join(dir, '.plugin-data', 'Not_A_Plugin'), { recursive: true })
    await fs.writeFile(path.join(dir, '.plugin-data', 'Not_A_Plugin', 'k.json'), '{}')
    expect((await listPluginData(dir)).map((e) => `${e.plugin}/${e.key}`)).toEqual(['tasks/list'])
  })
})

describe('scanning', () => {
  test('plugin data is counted by shape, and the whole-vault scan includes it', async () => {
    await writePluginData(dir, 'tasks', 'a', '{"plain":true}')
    await writePluginData(dir, 'tasks', 'b', ENVELOPE)
    await writePluginData(dir, 'reminders', 'c', ENVELOPE)
    expect(await scanPluginData(dir)).toEqual({ plaintext: 1, envelope: 2 })
    const scan = await scanVault(dir)
    expect(scan.plaintextPluginData).toBe(1)
    expect(scan.envelopePluginData).toBe(2)
    expect(scan.plaintextNotes).toBe(0) // hidden folder: not mistaken for notes
  })

  test('an empty vault has none', async () => {
    expect(await scanPluginData(dir)).toEqual({ plaintext: 0, envelope: 0 })
  })
})
