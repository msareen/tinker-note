'use client'

import { useCallback } from 'react'
import { useEditorStore } from '@/store/editorStore'
import {
  getDoc,
  putDoc,
  resolveSync,
} from '@/lib/docCache'
import type { FileContent } from '@/types'

export function useOpenFile() {
  const {
    openFile,
    setLoadingFile,
    setRevalidating,
    setConflict,
    updateTabContent,
    markSaved,
  } = useEditorStore()

  const open = useCallback(async (path: string) => {
    const cached = await getDoc(path)

    if (cached) {
      // IDB hit — show immediately, revalidate in background
      openFile(path, cached.content, cached.serverMtime, cached.isDirty)
      setRevalidating(true)

      try {
        const res = await fetch(`/api/files?path=${encodeURIComponent(path)}`)
        if (res.status === 401) {
          const { signOut } = await import('next-auth/react')
          signOut({ callbackUrl: '/login?error=AccessDenied' })
          return
        }
        if (!res.ok) return
        const { content: serverContent, mtime: serverMtime }: FileContent = await res.json()

        const { openTabs } = useEditorStore.getState()
        const currentTab = openTabs.find((t) => t.path === path)

        const decision = resolveSync(
          cached,
          serverContent,
          serverMtime,
          currentTab?.content ?? cached.content,
          currentTab?.isDirty ?? cached.isDirty,
        )

        switch (decision.action) {
          case 'server-wins':
            updateTabContent(path, decision.content, decision.mtime)
            await putDoc({
              path,
              content: decision.content,
              serverMtime: decision.mtime,
              localMtime: decision.mtime,
              isDirty: false,
              editStartServerMtime: undefined,
            })
            break

          case 'clear-dirty':
            markSaved(path, decision.mtime)
            await putDoc({
              ...cached,
              serverMtime: decision.mtime,
              localMtime: decision.mtime,
              isDirty: false,
              editStartServerMtime: undefined,
            })
            break

          case 'local-wins':
            // Update serverMtime reference so the next revalidation baseline is correct
            await putDoc({ ...cached, serverMtime })
            break

          case 'conflict-prompt':
            setConflict({
              path,
              serverContent: decision.serverContent,
              serverMtime: decision.serverMtime,
              localContent: currentTab?.content ?? cached.content,
            })
            // IDB serverMtime reference updated so we don't re-prompt on next revalidation
            await putDoc({ ...cached, serverMtime: decision.serverMtime })
            break

          case 'noop':
            break
        }
      } catch (err) {
        console.error('[useOpenFile] background revalidation failed:', err)
      } finally {
        setRevalidating(false)
      }

    } else {
      // No IDB record — first visit, blocking load
      setLoadingFile(true)
      try {
        const res = await fetch(`/api/files?path=${encodeURIComponent(path)}`)
        if (res.status === 401) {
          const { signOut } = await import('next-auth/react')
          signOut({ callbackUrl: '/login?error=AccessDenied' })
          return
        }
        if (!res.ok) { setLoadingFile(false); return }
        const { content, mtime }: FileContent = await res.json()
        await putDoc({
          path,
          content,
          serverMtime: mtime,
          localMtime: mtime,
          isDirty: false,
          editStartServerMtime: undefined,
        })
        openFile(path, content, mtime, false)
      } catch (err) {
        console.error('[useOpenFile] initial load failed:', err)
        setLoadingFile(false)
      }
    }
  }, [openFile, setLoadingFile, setRevalidating, setConflict, updateTabContent, markSaved])

  return { openFile: open }
}
