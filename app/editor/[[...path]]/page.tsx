'use client'

import { useLayoutEffect, useEffect } from 'react'
import { useParams, useRouter } from 'next/navigation'
import AppShell from '@/components/layout/AppShell'
import { useOpenFile } from '@/hooks/useOpenFile'
import { useEditorStore } from '@/store/editorStore'

export default function EditorPage() {
  const params = useParams()
  const router = useRouter()
  const { openFile: openFileWithCache } = useOpenFile()
  const activeTabPath = useEditorStore((s) => s.activeTabPath)

  // If URL has a path, load the file on mount
  useLayoutEffect(() => {
    const pathParts = params?.path as string[] | undefined
    if (pathParts && pathParts.length > 0) {
      const filePath = pathParts.join('/')
      openFileWithCache(filePath)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Keep URL in sync with the active tab (file open, rename, move, delete)
  useEffect(() => {
    if (activeTabPath) {
      router.replace(`/editor/${activeTabPath}`, { scroll: false })
    } else {
      router.replace('/editor', { scroll: false })
    }
  }, [activeTabPath]) // eslint-disable-line react-hooks/exhaustive-deps

  return <AppShell />
}
