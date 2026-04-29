'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import type { FileTreeNode } from '@/types'
import { clearAllDocs } from '@/lib/docCache'
import { getAllNotes, buildTreeFromNotes } from '@/lib/noteCache'

// Structural equality ignoring mtime: the sidebar doesn't render mtime,
// so mtime-only deltas (from auto-save) shouldn't trigger a re-render.
function fileTreeCompare(a: FileTreeNode[], b: FileTreeNode[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (x.name !== y.name) return false
    if (x.type !== y.type) return false
    if (x.path !== y.path) return false
    const xc = x.children
    const yc = y.children
    if (xc === undefined && yc === undefined) continue
    if (xc === undefined || yc === undefined) return false
    if (!fileTreeCompare(xc, yc)) return false
  }
  return true
}

export function useFileTree() {
  const [tree, setTree] = useState<FileTreeNode[]>([])
  const [pinned, setPinned] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const treeRef = useRef<FileTreeNode[]>([])

  const updateTree = useCallback((newTree: FileTreeNode[]) => {
    if (!fileTreeCompare(newTree, treeRef.current)) {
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
        setPinned(Array.isArray(data.pinned) ? data.pinned : [])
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

  return { tree, pinned, loading, error, refresh }
}
