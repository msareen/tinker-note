'use client'

import { useRef, useCallback, useEffect } from 'react'
import { useEditorStore } from '@/store/editorStore'

export function useEditor() {
  const { activeTabPath, openTabs, markDirty, markSaved } = useEditorStore()
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const autoSaveDelay = 2000

  const save = useCallback(async (path: string, content: string) => {
    try {
      await fetch('/api/files', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path, content }),
      })
      markSaved(path)
    } catch (err) {
      console.error('Save failed:', err)
    }
  }, [markSaved])

  const handleChange = useCallback(
    (content: string) => {
      if (!activeTabPath) return
      markDirty(activeTabPath, content)

      if (debounceRef.current) clearTimeout(debounceRef.current)
      debounceRef.current = setTimeout(() => {
        save(activeTabPath, content)
      }, autoSaveDelay)
    },
    [activeTabPath, markDirty, save]
  )

  const saveNow = useCallback(() => {
    if (!activeTabPath) return
    if (debounceRef.current) clearTimeout(debounceRef.current)
    const tab = openTabs.find((t) => t.path === activeTabPath)
    if (tab) save(activeTabPath, tab.content)
  }, [activeTabPath, openTabs, save])

  // Interval-based save every 10s for any dirty tab
  useEffect(() => {
    const interval = setInterval(() => {
      const { activeTabPath: path, openTabs: tabs } = useEditorStore.getState()
      if (!path) return
      const tab = tabs.find((t) => t.path === path)
      if (tab?.isDirty) save(path, tab.content)
    }, 10000)
    return () => clearInterval(interval)
  }, [save])

  return { handleChange, saveNow }
}
