'use client'

import { handleVaultChanged, vaultRefusalCode } from '@/lib/vaultChange'
import { backend } from '@/lib/activeBackend'
import { useRef, useCallback, useEffect } from 'react'
import { useEditorStore } from '@/store/editorStore'
import { useBlogStore } from '@/store/blogStore'
import { useShareStore } from '@/store/shareStore'
import { updateDocOnEdit, updateDocOnSave } from '@/lib/docCache'
import { upsertNoteOnEdit, updateNoteOnSave } from '@/lib/noteCache'
import { emitVaultChange } from '@/lib/vaultEvents'
import { getFilenameFromContent } from '@/lib/appShellUtils'
import { offlineRenameFile } from '@/lib/backend/sync/offlineMutations'
import { parseContent } from '@/lib/editorMarkdown'
import { encryptNote, isUnlocked } from '@/lib/crypto/keyring'
import { stripNoteExtension } from '@/lib/fileTypes'

const NEW_NOTE_RE = /^new-note(-\d+)?$/

/**
 * If `path` is currently published or shared, re-pushes the fresh plaintext
 * `content` to `.published/`/`.shared/` so the public copy doesn't go stale
 * (design.md §3l: "editing a published note must re-push the plaintext
 * copy, or the world reads an old version"). Both `/api/blog/publish` and
 * `/api/share` always overwrite their declassified copy on every call (see
 * `lib/blog.ts#publishFile`/`lib/shares.ts#createShare`), so calling them
 * again here is exactly the same operation Publish/Share already do — this
 * is not a special "update" endpoint.
 *
 * Deliberately fire-and-forget and gated by a cheap `Set.has()` first: the
 * overwhelming majority of saves are for a note that's never been published
 * or shared, and this must not add latency to that common case.
 */
function redeclassifyIfNeeded(path: string, content: string): void {
  const isPublished = useBlogStore.getState().publishedPaths.has(path)
  const isShared = useShareStore.getState().sharedPaths.has(path)
  if (!isPublished && !isShared) return

  const { data } = parseContent(content)
  const title = typeof data.title === 'string' ? data.title : undefined

  if (isPublished) {
    fetch('/api/blog/publish', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, title, content }),
    }).catch(() => {
      // Best-effort — the next save (or a manual re-publish) will retry.
    })
  }
  if (isShared) {
    const filename = stripNoteExtension(path.split('/').at(-1) ?? path)
    fetch('/api/share', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, title: filename, content }),
    }).catch(() => {
      // Best-effort — the next save (or re-sharing) will retry.
    })
  }
}

export function useEditor(refreshTree?: (silent?: boolean) => void) {
  const { activeTabPath, openTabs, markDirty, markSaved } = useEditorStore()
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isSavingRef = useRef<Set<string>>(new Set())
  const refreshTreeRef = useRef(refreshTree)
  useEffect(() => { refreshTreeRef.current = refreshTree }, [refreshTree])
  const autoSaveDelay = 30000

  const save = useCallback(async (path: string, content: string) => {
    if (isSavingRef.current.has(path)) return
    isSavingRef.current.add(path)

    try {
      // A fresh Record Key wraps this envelope every save (see
      // lib/crypto/records.ts), so this is a second, independent encryption
      // of the same plaintext from the one updateDocOnEdit/upsertNoteOnEdit
      // already produced for the local cache moments ago — deliberately not
      // shared with it, since the request body and the local cache mirror
      // are allowed to diverge in timing (a debounced save can fire well
      // after the keystroke that triggered the local-cache write).
      const body = isUnlocked() ? await encryptNote(content, path) : content
      const res = await backend().update(path, body)
      if (!res.ok) {
        // The vault changed on another device: re-check it (rescuing unsynced
        // edits) instead of failing every autosave against a replaced key.
        if (vaultRefusalCode(res)) void handleVaultChanged()
        throw new Error(`HTTP ${res.status}`)
      }
      const { mtime } = res.data
      markSaved(path, mtime)
      await updateDocOnSave(path, mtime)
      await updateNoteOnSave(path, mtime)
      emitVaultChange({ source: 'save', path })
      redeclassifyIfNeeded(path, content)

      // Auto-rename new-note / new-note-* files using first-line content.
      // Use the same offlineRenameFile path the breadcrumb uses so recents,
      // noteCache, and offline queue stay consistent.
      const parts = path.split('/')
      const basename = (parts.at(-1) ?? '').replace(/\.md$/i, '')
      if (NEW_NOTE_RE.test(basename) && content.trim()) {
        const base = getFilenameFromContent(content)
        if (base && base !== 'untitled' && base !== basename) {
          const dir = parts.length > 1 ? parts.slice(0, -1).join('/') : ''
          for (let attempt = 0; attempt < 10; attempt++) {
            const suffix = attempt === 0 ? '' : `-${attempt + 1}`
            const newPath = dir ? `${dir}/${base}${suffix}.md` : `${base}${suffix}.md`
            try {
              await offlineRenameFile(path, newPath)
              useEditorStore.getState().renameTab(path, newPath)
              refreshTreeRef.current?.(true)
              break
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e)
              if (msg.toLowerCase().includes('exists')) continue
              break
            }
          }
        }
      }
    } catch (err) {
      console.error('Save failed:', err)
      // IDB already has latest localMtime from updateDocOnEdit; isDirty stays true
    } finally {
      isSavingRef.current.delete(path)
    }
  }, [markSaved])

  const handleChange = useCallback(
    (content: string) => {
      if (!activeTabPath) return
      markDirty(activeTabPath, content)
      updateDocOnEdit(activeTabPath, content)
      upsertNoteOnEdit(activeTabPath, content)

      if (debounceRef.current) clearTimeout(debounceRef.current)
      debounceRef.current = setTimeout(() => {
        save(activeTabPath, content)
      }, autoSaveDelay)
    },
    [activeTabPath, markDirty, save]
  )

  const saveNow = useCallback(async () => {
    if (!activeTabPath) return
    if (debounceRef.current) clearTimeout(debounceRef.current)
    const tab = openTabs.find((t) => t.path === activeTabPath)
    if (tab) await save(activeTabPath, tab.content)
  }, [activeTabPath, openTabs, save])

  // Interval-based save every 15s for any dirty tab
  useEffect(() => {
    const interval = setInterval(() => {
      const { activeTabPath: path, openTabs: tabs } = useEditorStore.getState()
      if (!path) return
      const tab = tabs.find((t) => t.path === path)
      if (tab?.isDirty) save(path, tab.content)
    }, 60000)
    return () => clearInterval(interval)
  }, [save])

  return { handleChange, saveNow }
}
