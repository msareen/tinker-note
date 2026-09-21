'use client'

import { useLayoutEffect, useEffect } from 'react'
import AppShell from '@/components/layout/AppShell'
import UnlockGate from '@/components/vault/UnlockGate'
import { useOpenFile } from '@/hooks/useOpenFile'
import { useEditorStore } from '@/store/editorStore'

/**
 * Everything that used to live directly in `EditorPage`, moved into its own
 * component so its effects only fire once `UnlockGate` actually renders
 * `children` — i.e. once the vault is unlocked. A `useLayoutEffect` fires on
 * mount regardless of what JSX its owner returns, so nesting `<AppShell/>`
 * inside `<UnlockGate>` would not by itself have stopped this component's
 * own restore-on-mount effect from firing early; splitting it into a child
 * that `UnlockGate` chooses whether to mount does. This is what keeps
 * `useOpenFile`'s restore, and in turn `useFileTree`'s and `useSyncLoop`'s
 * own mount-time fetches inside `AppShell`, from running against an
 * encrypted vault with no key yet.
 */
function EditorContent() {
  const { openFile: openFileWithCache } = useOpenFile()
  const activeTabPath = useEditorStore((s) => s.activeTabPath)

  // On mount, restore the active tab from session storage
  useLayoutEffect(() => {
    const savedPath = localStorage.getItem('activeTabPath')
    if (savedPath) {
      openFileWithCache(savedPath)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Keep session storage in sync with the active tab
  useEffect(() => {
    if (activeTabPath) {
      localStorage.setItem('activeTabPath', activeTabPath)
    } else {
      localStorage.removeItem('activeTabPath')
    }
  }, [activeTabPath])

  return <AppShell />
}

export default function EditorPage() {
  return (
    <UnlockGate>
      <EditorContent />
    </UnlockGate>
  )
}
