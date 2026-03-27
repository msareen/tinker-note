'use client'

import { useLayoutEffect } from 'react'
import { useParams } from 'next/navigation'
import AppShell from '@/components/layout/AppShell'
import { useEditorStore } from '@/store/editorStore'

export default function EditorPage() {
  const params = useParams()
  const { openFile, setLoadingFile } = useEditorStore()

  // If URL has a path, load the file on mount
  useLayoutEffect(() => {
    const pathParts = params?.path as string[] | undefined
    if (pathParts && pathParts.length > 0) {
      const filePath = pathParts.join('/')
      setLoadingFile(true)
      fetch(`/api/files?path=${encodeURIComponent(filePath)}`)
        .then((r) => r.json())
        .then((data) => {
          if (data.content !== undefined) {
            openFile(filePath, data.content)
          } else {
            setLoadingFile(false)
          }
        })
        .catch(() => {
          setLoadingFile(false)
        })
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  return <AppShell />
}
