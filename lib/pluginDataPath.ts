/**
 * The naming rules for plugin storage, shared by the server (`lib/pluginData.ts`), the client
 * (`lib/plugins/storage.ts`) and the conversion engine. Pure: no `fs`, so it is safe in the browser.
 */

export const PLUGIN_DATA_DIR = '.plugin-data'

/** Matches the manifest rule for a plugin id (`lib/plugins/types.ts`): kebab-case, 2-40 chars. */
const PLUGIN_ID = /^[a-z][a-z0-9-]{1,39}$/
/** A key becomes a file name: no separators, no leading dot, bounded. */
const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/

/** One value's size cap (UTF-8 bytes). A plugin that needs more belongs in notes or attachments. */
export const MAX_PLUGIN_VALUE_BYTES = 1024 * 1024

export function isValidPluginId(id: string): boolean {
  return PLUGIN_ID.test(id)
}

export function isValidPluginKey(key: string): boolean {
  return KEY.test(key)
}

/**
 * The vault-relative path of a value. It is also the path its envelope's record id is bound to
 * (`lib/crypto/recordIds.ts`), so every place that encrypts or decrypts a value must use this one.
 */
export function pluginDataPath(plugin: string, key: string): string {
  return `${PLUGIN_DATA_DIR}/${plugin}/${key}.json`
}
