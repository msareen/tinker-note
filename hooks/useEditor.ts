'use client'

import { useRef, useCallback, useEffect } from 'react'
import { useEditorStore } from '@/store/editorStore'
import { updateDocOnEdit, updateDocOnSave } from '@/lib/docCache'
import { upsertNoteOnEdit, updateNoteOnSave } from '@/lib/noteCache'

export function useEditor() {
  const { activeTabPath, openTabs, markDirty, markSaved } = useEditorStore()
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isSavingRef = useRef<Set<string>>(new Set())
  const autoSaveDelay = 30000

  const save = useCallback(async (path: string, content: string) => {
    if (isSavingRef.current.has(path)) return
    isSavingRef.current.add(path)

    try {
      const res = await fetch('/api/files', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, content }),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const { mtime } = await res.json()
      markSaved(path, mtime)
      await updateDocOnSave(path, mtime)
      await updateNoteOnSave(path, mtime)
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
