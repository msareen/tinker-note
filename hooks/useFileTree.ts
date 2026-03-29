'use client'

import { useState, useEffect, useCallback } from 'react'
import type { FileTreeNode } from '@/types'
import { clearAllDocs } from '@/lib/docCache'

export function useFileTree() {
  const [tree, setTree] = useState<FileTreeNode[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    await clearAllDocs()
    try {
      const res = await fetch('/api/files?invalidate=1', { cache: 'no-store' })
      if (res.status === 401) {
        const { signOut } = await import('next-auth/react')
        signOut({ callbackUrl: '/login?error=AccessDenied' })
        return
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = await res.json()
      setTree(data.tree ?? [])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load files')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh])

  return { tree, loading, error, refresh }
}
