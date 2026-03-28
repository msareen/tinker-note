'use client'

import { useLayoutEffect } from 'react'
import { useParams } from 'next/navigation'
import AppShell from '@/components/layout/AppShell'
import { useOpenFile } from '@/hooks/useOpenFile'

export default function EditorPage() {
  const params = useParams()
  const { openFile: openFileWithCache } = useOpenFile()

  // If URL has a path, load the file on mount
  useLayoutEffect(() => {
    const pathParts = params?.path as string[] | undefined
    if (pathParts && pathParts.length > 0) {
      const filePath = pathParts.join('/')
      openFileWithCache(filePath)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  return <AppShell />
}
