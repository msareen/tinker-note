import { backend, subscribeBackend } from '@/lib/activeBackend'
import * as keyring from '@/lib/crypto/keyring'
import { renameRecordId } from '@/lib/crypto/recordIds'
import { getDoc, putDoc, renameDoc } from '@/lib/docCache'
import { deleteNote, getNote, putNote } from '@/lib/noteCache'
import { createPluginNotes, PluginNotesError, type NotesDeps } from '@/lib/plugins/notes'
import { shareableContent } from '@/lib/shareContent'
import type { PluginNotes } from '@/lib/plugins/types'
import { emitVaultChange, onVaultChange } from '@/lib/vaultEvents'
import { useEditorStore } from '@/store/editorStore'
import { useShareStore } from '@/store/shareStore'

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

/**
 * Makes or refreshes a note's share link from its plaintext (`POST /api/share`, like the note
 * menu's Share; a todo goes as its readable page, `lib/shareContent.ts`). Resolves to the URL.
 */
async function postShare(path: string, plaintext: string): Promise<string> {
  const res = await fetch('/api/share', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, ...shareableContent(path, plaintext) }),
  })
  const data = (await res.json().catch(() => ({}))) as { token?: string; error?: string }
  if (!res.ok || !data.token) {
    throw new PluginNotesError(res.status === 413 ? 'invalid' : 'server', data.error ?? `The link could not be made (${res.status}).`)
  }
  useShareStore.getState().setShared(path)
  return `${window.location.origin}/share/${data.token}`
}

const shares: NonNullable<NotesDeps['shares']> = {
  create: postShare,
  remove: async (path) => {
    const res = await fetch(`/api/share?path=${encodeURIComponent(path)}`, { method: 'DELETE' })
    if (!res.ok && res.status !== 404) {
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      throw new PluginNotesError('server', data.error ?? `The link could not be removed (${res.status}).`)
    }
    useShareStore.getState().setUnshared(path)
  },
  list: async () => {
    await useShareStore.getState().fetch()
    return [...useShareStore.getState().sharedPaths]
  },
}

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
    // A shared note's public copy follows its saves (as the editor's do, hooks/useEditor.ts).
    if (backend().capabilities.publish && useShareStore.getState().sharedPaths.has(path)) {
      void postShare(path, content).catch(() => {
        /* best effort: the next save retries */
      })
    }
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
  get shares() {
    return backend().capabilities.publish ? shares : undefined
  },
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
