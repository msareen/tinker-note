import fs from 'fs/promises'
import path from 'path'
import { atomicWriteFile } from '@/lib/atomicWrite'
import { isEnvelope } from '@/lib/crypto/envelope'
import { PLUGIN_DATA_DIR, MAX_PLUGIN_VALUE_BYTES, isValidPluginId, isValidPluginKey, pluginDataPath } from '@/lib/pluginDataPath'
import type { PluginDataEntry } from '@/types/api'

/**
 * Server-side storage for plugin data: `.plugin-data/<pluginId>/<key>.json`, one file per key.
 *
 * Dot-prefixed on purpose, so the file tree, search, the sync manifest and the CLI's `sync` all
 * ignore it like any other hidden vault file. A plugin's data is **opaque text** to the server:
 * for an encrypted vault the client writes an envelope (the same format as a note, under the same
 * keys), for a plaintext vault it writes JSON. The server never parses either, which is what keeps
 * an encrypted vault zero-knowledge when a plugin stores something.
 *
 * This is the fourth class of vault content next to notes, recycled notes and attachments, so
 * `lib/vaultScan.ts` counts it and `lib/vaultWriteGuard.ts` judges its writes like a note's.
 */

// The naming rules are shared with the browser, so they live in a module without `fs`.
export { MAX_PLUGIN_VALUE_BYTES, PLUGIN_DATA_DIR, isValidPluginId, isValidPluginKey, pluginDataPath }

export class PluginDataNameError extends Error {
  constructor(what: 'plugin' | 'key', value: string) {
    super(`Invalid ${what} name: ${JSON.stringify(value).slice(0, 60)}`)
    this.name = 'PluginDataNameError'
  }
}

export class PluginDataNotFoundError extends Error {
  constructor(plugin: string, key: string) {
    super(`No stored value ${plugin}/${key}`)
    this.name = 'PluginDataNotFoundError'
  }
}

function pluginDir(baseDir: string, plugin: string): string {
  if (!isValidPluginId(plugin)) throw new PluginDataNameError('plugin', plugin)
  return path.join(baseDir, PLUGIN_DATA_DIR, plugin)
}

function valueFile(baseDir: string, plugin: string, key: string): string {
  if (!isValidPluginKey(key)) throw new PluginDataNameError('key', key)
  return path.join(pluginDir(baseDir, plugin), `${key}.json`)
}

const seconds = (ms: number) => Math.floor(ms / 1000)

async function readDirOrEmpty(dir: string) {
  try {
    return await fs.readdir(dir, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
}

/** Every stored value (optionally one plugin's), without contents. */
export async function listPluginData(baseDir: string, plugin?: string): Promise<PluginDataEntry[]> {
  const plugins = plugin
    ? [plugin]
    : (await readDirOrEmpty(path.join(baseDir, PLUGIN_DATA_DIR))).filter((e) => e.isDirectory()).map((e) => e.name)
  const out: PluginDataEntry[] = []
  for (const id of plugins) {
    if (!isValidPluginId(id)) continue // not ours; leave it alone
    for (const entry of await readDirOrEmpty(pluginDir(baseDir, id))) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue // also skips an in-flight `.tmp`
      const key = entry.name.slice(0, -'.json'.length)
      if (!isValidPluginKey(key)) continue
      const stat = await fs.stat(path.join(pluginDir(baseDir, id), entry.name))
      out.push({ plugin: id, key, mtime: seconds(stat.mtimeMs), size: stat.size })
    }
  }
  return out.sort((a, b) => (a.plugin === b.plugin ? a.key.localeCompare(b.key) : a.plugin.localeCompare(b.plugin)))
}

export async function readPluginData(
  baseDir: string,
  plugin: string,
  key: string,
): Promise<{ content: string; mtime: number }> {
  const file = valueFile(baseDir, plugin, key)
  try {
    const [content, stat] = await Promise.all([fs.readFile(file, 'utf-8'), fs.stat(file)])
    return { content, mtime: seconds(stat.mtimeMs) }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new PluginDataNotFoundError(plugin, key)
    throw err
  }
}

/** Writes one value atomically; `mtime` (seconds) is kept when given, so a conversion doesn't reshuffle times. */
export async function writePluginData(
  baseDir: string,
  plugin: string,
  key: string,
  content: string,
  mtime?: number,
): Promise<number> {
  const file = valueFile(baseDir, plugin, key)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await atomicWriteFile(file, content)
  if (typeof mtime === 'number' && Number.isFinite(mtime) && mtime > 0) {
    const date = new Date(mtime * 1000)
    await fs.utimes(file, date, date)
  }
  return seconds((await fs.stat(file)).mtimeMs)
}

/** Deletes one value, or (no `key`) all of a plugin's data. A value that isn't there is not an error. */
export async function deletePluginData(baseDir: string, plugin: string, key?: string): Promise<void> {
  if (key === undefined) {
    await fs.rm(pluginDir(baseDir, plugin), { recursive: true, force: true })
    return
  }
  await fs.rm(valueFile(baseDir, plugin, key), { force: true })
}

const HEADER_BYTES = 128

/** Counts stored values by on-disk shape (header only, like `vaultScan`). */
export async function scanPluginData(baseDir: string): Promise<{ plaintext: number; envelope: number }> {
  const out = { plaintext: 0, envelope: 0 }
  for (const entry of await listPluginData(baseDir)) {
    const handle = await fs.open(valueFile(baseDir, entry.plugin, entry.key), 'r')
    try {
      const buf = Buffer.alloc(HEADER_BYTES)
      const { bytesRead } = await handle.read(buf, 0, HEADER_BYTES, 0)
      if (isEnvelope(buf.subarray(0, bytesRead).toString('utf-8'))) out.envelope++
      else out.plaintext++
    } finally {
      await handle.close()
    }
  }
  return out
}
