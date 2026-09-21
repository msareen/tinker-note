'use client'

import { useRef, useCallback, useEffect } from 'react'
import { useEditorStore } from '@/store/editorStore'
import { updateDocOnEdit, updateDocOnSave } from '@/lib/docCache'
import { upsertNoteOnEdit, updateNoteOnSave } from '@/lib/noteCache'
import { getFilenameFromContent } from '@/lib/appShellUtils'
import { offlineRenameFile } from '@/lib/offlineMutations'
import { encryptNote, isUnlocked } from '@/lib/crypto/keyring'

const NEW_NOTE_RE = /^new-note(-\d+)?$/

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
      const res = await fetch('/api/files', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, content: body }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const { mtime } = await res.json()
      markSaved(path, mtime)
      await updateDocOnSave(path, mtime)
      await updateNoteOnSave(path, mtime)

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
