'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { backend, reportUnauthorized } from '@/lib/activeBackend'
import type { FileTreeNode } from '@/types'
import { clearAllDocs } from '@/lib/docCache'
import { getAllNotes, buildTreeFromNotes } from '@/lib/noteCache'
import { emitVaultChange, onVaultChange } from '@/lib/vaultEvents'
import {
  reorderInTree,
  moveInTree,
  reorderInOrdering,
  moveInOrdering,
  rewritePinnedForMove,
  orderingsEqual,
} from '@/lib/treeOrdering'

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
  const orderingRef = useRef<Record<string, string[]>>({})
  const pinnedRef = useRef<string[]>([])

  const updateTree = useCallback((newTree: FileTreeNode[]): boolean => {
    if (fileTreeCompare(newTree, treeRef.current)) return false
    treeRef.current = newTree
    setTree(newTree)
    return true
  }, [])

  const updatePinned = useCallback((next: string[]) => {
    const prev = pinnedRef.current
    if (prev.length === next.length && prev.every((p, i) => p === next[i])) return
    pinnedRef.current = next
    setPinned(next)
  }, [])

  const refresh = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    setError(null)
    try {
      const res = await backend().tree({ invalidate: true })
      if (res.status === 401) {
        reportUnauthorized()
        return
      }
      if (res.status === 403) {
        // Signed in but not an approved member (signup pending/rejected).
        // /pending's server gate routes them to the right page — without this
        // a 403 falls into the catch below and reads as "offline".
        window.location.href = '/pending'
        return
      }
      if (res.ok) {
        const data = res.data
        const nextTree = data.tree ?? []
        const changed = updateTree(nextTree)
        // Only invalidate the conflict-cache when the structure actually changed.
        // Auto-save bumps mtime but leaves the tree shape untouched, so wiping
        // the doc cache on every refresh causes a visible flash for no reason.
        if (changed) await clearAllDocs()
        // Plugins showing notes (the Todo board) re-read on any refresh: mtimes may have moved even
        // when the shape didn't (a sync pull, another device's edit).
        emitVaultChange({ source: 'tree' })
        updatePinned(Array.isArray(data.pinned) ? data.pinned : [])
        orderingRef.current =
          data.ordering && typeof data.ordering === 'object' ? data.ordering : {}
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
  }, [updateTree])

  const applyReorderLocal = useCallback(
    (folderPath: string, order: string[]) => {
      const next = reorderInTree(treeRef.current, folderPath, order)
      treeRef.current = next
      setTree(next)
      orderingRef.current = reorderInOrdering(orderingRef.current, folderPath, order)
    },
    [],
  )

  const applyMoveLocal = useCallback(
    (oldPath: string, newPath: string, targetOrder: string[]) => {
      const next = moveInTree(treeRef.current, oldPath, newPath, targetOrder)
      treeRef.current = next
      setTree(next)
      orderingRef.current = moveInOrdering(orderingRef.current, oldPath, newPath, targetOrder)
      const prev = pinnedRef.current
      const rewritten = rewritePinnedForMove(prev, oldPath, newPath)
      updatePinned(rewritten)
    },
    [updatePinned],
  )

  // Cheap divergence check: reading the saved order and only run a full /api/files refetch
  // if the server's app-state ordering disagrees with our local shadow. This skips the
  // tree re-render flicker after drag operations that we've already applied locally.
  const verifyOrSync = useCallback(async () => {
    try {
      const res = await backend().order.get()
      if (!res.ok) {
        await refresh(true)
        return
      }
      const data = res.data
      const serverOrdering: Record<string, string[]> =
        data?.ordering && typeof data.ordering === 'object' ? data.ordering : {}
      if (!orderingsEqual(orderingRef.current, serverOrdering)) {
        await refresh(true)
      }
    } catch {
      await refresh(true)
    }
  }, [refresh])

  useEffect(() => {
    refresh()
  }, [refresh])

  // A shell whose files can change outside the app (Local mode's watcher) asks for a refresh.
  useEffect(() => {
    const onInvalidated = () => void refresh(true)
    window.addEventListener('tinker:tree-invalidated', onInvalidated)
    return () => window.removeEventListener('tinker:tree-invalidated', onInvalidated)
  }, [refresh])

  // A plugin changed notes (`ctx.notes`): show it in the explorer too.
  useEffect(() => onVaultChange((c) => { if (c.source === 'plugin') void refresh(true) }), [refresh])

  return {
    tree,
    pinned,
    loading,
    error,
    refresh,
    applyReorderLocal,
    applyMoveLocal,
    verifyOrSync,
  }
}
