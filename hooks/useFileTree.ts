'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import type { FileTreeNode } from '@/types'
import { clearAllDocs } from '@/lib/docCache'
import { getAllNotes, buildTreeFromNotes } from '@/lib/noteCache'

export function useFileTree() {
  const [tree, setTree] = useState<FileTreeNode[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const treeRef = useRef<FileTreeNode[]>([])

  const updateTree = useCallback((newTree: FileTreeNode[]) => {
    if (JSON.stringify(newTree) !== JSON.stringify(treeRef.current)) {
      treeRef.current = newTree
      setTree(newTree)
    }
  }, [])

  const refresh = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/files?invalidate=1', { cache: 'no-store' })
      if (res.status === 401) {
        const { signOut } = await import('next-auth/react')
        signOut({ callbackUrl: '/login?error=AccessDenied' })
        return
      }
      if (res.ok) {
        // Online — clear conflict cache and use fresh server tree
        await clearAllDocs()
        const data = await res.json()
        updateTree(data.tree ?? [])
        setError(null)
        return
      }
      throw new Error(`HTTP ${res.status}`)
    } catch {
      // Pi unreachable — fall back to offline notes cache
      const notes = await getAllNotes()
      if (notes.length > 0) {
        updateTree(buildTreeFromNotes(notes))
        setError(null)
      } else {
        setError('Offline — no cached files available')
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  return { tree, loading, error, refresh }
}
