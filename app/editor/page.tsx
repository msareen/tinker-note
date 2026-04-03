'use client'

import { useLayoutEffect, useEffect } from 'react'
import AppShell from '@/components/layout/AppShell'
import { useOpenFile } from '@/hooks/useOpenFile'
import { useEditorStore } from '@/store/editorStore'

export default function EditorPage() {
  const { openFile: openFileWithCache } = useOpenFile()
  const activeTabPath = useEditorStore((s) => s.activeTabPath)

  // On mount, restore the active tab from session storage
  useLayoutEffect(() => {
    const savedPath = sessionStorage.getItem('activeTabPath')
    if (savedPath) {
      openFileWithCache(savedPath)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Keep session storage in sync with the active tab
  useEffect(() => {
    if (activeTabPath) {
      sessionStorage.setItem('activeTabPath', activeTabPath)
    } else {
      sessionStorage.removeItem('activeTabPath')
    }
  }, [activeTabPath])

  return <AppShell />
}
