'use client'

import { useState, useEffect, useRef } from 'react'
import type { FileTreeNode, SearchResult } from '@/types'
import { searchNotes } from '@/lib/noteCache'

function fuzzyMatch(path: string, query: string): boolean {
  const lowerPath = path.toLowerCase()
  const lowerQuery = query.toLowerCase()
  let qi = 0
  for (let i = 0; i < lowerPath.length && qi < lowerQuery.length; i++) {
    if (lowerPath[i] === lowerQuery[qi]) qi++
  }
  return qi === lowerQuery.length
}

function flattenTree(nodes: FileTreeNode[]): FileTreeNode[] {
  const result: FileTreeNode[] = []
  for (const node of nodes) {
    if (node.type === 'file') result.push(node)
    if (node.children) result.push(...flattenTree(node.children))
  }
  return result
}

export function useSearch(tree: FileTreeNode[], initialMode: 'filename' | 'content' = 'filename') {
  const [query, setQuery] = useState('')
  const [mode, setMode] = useState<'filename' | 'content'>(initialMode)
  const [results, setResults] = useState<FileTreeNode[] | SearchResult[]>([])
  const [loading, setLoading] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)

    if (!query.trim()) {
      setResults([])
      return
    }

    debounceRef.current = setTimeout(async () => {
      if (mode === 'filename') {
        const files = flattenTree(tree)
        setResults(files.filter((f) => fuzzyMatch(f.path, query)))
      } else {
        setLoading(true)
        try {
          setResults(await searchNotes(query))
        } catch {
          setResults([])
        } finally {
          setLoading(false)
        }
      }
    }, 300)

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [query, mode, tree])

  return { query, setQuery, mode, setMode, results, loading }
}
