import { backend, subscribeBackend } from '@/lib/activeBackend'
import * as keyring from '@/lib/crypto/keyring'
import { renameRecordId } from '@/lib/crypto/recordIds'
import { getDoc, putDoc, renameDoc } from '@/lib/docCache'
import { deleteNote, getNote, putNote } from '@/lib/noteCache'
import { createPluginNotes, type NotesDeps } from '@/lib/plugins/notes'
import type { PluginNotes } from '@/lib/plugins/types'
import { emitVaultChange, onVaultChange } from '@/lib/vaultEvents'
import { useEditorStore } from '@/store/editorStore'

/**
 * The real dependencies behind `ctx.notes`: the active backend, the vault keyring, the editor's
 * tab and the local caches. Kept out of `lib/plugins/` so that module stays free of the app's
 * singletons and testable without them (the same split as `pluginStorageHost.ts`).
 */

let opener: ((path: string) => void | Promise<void>) | null = null

/** The app shell registers how a note is opened (it owns `useOpenFile`); returns an unregister. */
export function setNoteOpener(fn: ((path: string) => void | Promise<void>) | null): () => void {
  opener = fn
  return () => {
    if (opener === fn) opener = null
  }
}

const withCache = () => backend().capabilities.sync

const deps: NotesDeps = {
  backend: () => backend(),
  isUnlocked: () => keyring.isUnlocked(),
  encrypt: (plaintext, path) => keyring.encryptNote(plaintext, path),
  decrypt: (envelope, path) => keyring.decryptNote(envelope, path),
  openTab: (path) => {
    const tab = useEditorStore.getState().openTabs.find((t) => t.path === path)
    return tab ? { dirty: tab.isDirty } : undefined
  },
  refreshTab: (path, content, mtime) => useEditorStore.getState().updateTabContent(path, content, mtime),
  closeTab: (path) => useEditorStore.getState().closeTab(path),
  hasUnsavedLocalEdits: async (path) => {
    if (!withCache()) return false
    const [doc, note] = await Promise.all([getDoc(path), getNote(path)])
    return !!doc?.isDirty || !!note?.dirty
  },
  afterWrite: async (path, content, mtime) => {
    if (!withCache()) return
    // Only refresh copies that exist and hold no edits (checked before the write).
    const doc = await getDoc(path)
    if (doc && !doc.isDirty) await putDoc({ path, content, serverMtime: mtime, localMtime: mtime, isDirty: false })
    const note = await getNote(path)
    if (note && !note.dirty) await putNote({ path, content, mtime, syncedAt: Math.floor(Date.now() / 1000), dirty: false })
  },
  afterMove: async (from, to) => {
    useEditorStore.getState().renameTab(from, to)
    renameRecordId(from, to)
    if (withCache()) {
      await renameDoc(from, to)
      await deleteNote(from) // the next sync pass caches it under its new path
    }
  },
  afterRemove: async (path) => {
    if (withCache()) await deleteNote(path)
  },
  openNote: (path) => {
    void opener?.(path)
  },
  emit: (change) => emitVaultChange(change),
  subscribe: (listener) => onVaultChange(listener),
}

/** One instance per plugin, so its read cache survives between calls; dropped when the backend changes. */
const instances = new Map<string, PluginNotes>()
let watching = false

export function notesFor(pluginId: string): PluginNotes {
  if (!watching) {
    watching = true
    subscribeBackend(() => instances.clear())
  }
  let notes = instances.get(pluginId)
  if (!notes) {
    notes = createPluginNotes(deps)
    instances.set(pluginId, notes)
  }
  return notes
}
