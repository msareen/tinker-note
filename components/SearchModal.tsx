'use client'

import { useEffect, useRef, useState } from 'react'
import { useSearch } from '@/hooks/useSearch'
import { useOpenFile } from '@/hooks/useOpenFile'
import type { FileTreeNode, SearchResult } from '@/types'

interface Props {
  tree: FileTreeNode[]
  onClose: () => void
  initialMode?: 'filename' | 'content'
}

function highlightMatch(text: string, query: string): React.ReactNode {
  if (!query) return text
  const lowerText = text.toLowerCase()
  const lowerQuery = query.toLowerCase()
  const parts: React.ReactNode[] = []
  let i = 0
  let idx = lowerText.indexOf(lowerQuery)
  if (idx === -1) return text
  while (idx !== -1) {
    parts.push(text.slice(i, idx))
    parts.push(
      <mark key={idx} className="bg-accent/30 text-inherit rounded-xs">
        {text.slice(idx, idx + query.length)}
      </mark>
    )
    i = idx + query.length
    idx = lowerText.indexOf(lowerQuery, i)
  }
  parts.push(text.slice(i))
  return parts
}

export default function SearchModal({ tree, onClose, initialMode = 'filename' }: Props) {
  const { query, setQuery, mode, setMode, results, loading } = useSearch(tree, initialMode)
  const { openFile: openFileWithCache } = useOpenFile()
  const [selectedIdx, setSelectedIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    setSelectedIdx(0)
  }, [results])

  const isFilenameMode = mode === 'filename'
  const filenameResults = isFilenameMode ? (results as FileTreeNode[]) : []
  const contentResults = !isFilenameMode ? (results as SearchResult[]) : []
  const totalCount = isFilenameMode ? filenameResults.length : contentResults.length

  const openResult = async (filePath: string) => {
    await openFileWithCache(filePath)
    onClose()
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelectedIdx((i) => Math.min(i + 1, totalCount - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelectedIdx((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      if (isFilenameMode && filenameResults[selectedIdx]) {
        openResult(filenameResults[selectedIdx].path)
      } else if (!isFilenameMode && contentResults[selectedIdx]) {
        openResult(contentResults[selectedIdx].path)
      }
    } else if (e.key === 'Escape') {
      onClose()
    }
  }

  const handleQueryChange = (value: string) => {
    if (value.startsWith(':') && mode === 'filename') {
      setMode('content')
      setQuery(value.slice(1))
    } else {
      setQuery(value)
    }
  }

  return (
    <div
      className="anim-backdrop fixed inset-0 z-50 flex items-start justify-center pt-20 bg-black/50 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="anim-pop w-full max-w-xl bg-[var(--bg)] border border-[var(--border)] rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center border-b border-[var(--border)]">
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => handleQueryChange(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={isFilenameMode ? 'Search files… (: for content search)' : 'Search content…'}
            className="flex-1 px-4 py-3 bg-transparent text-[var(--fg)] placeholder-muted outline-hidden text-sm"
          />
          <button
            className={`px-3 py-1 mx-2 text-xs rounded-sm border ${
              !isFilenameMode
                ? 'border-[var(--accent)] text-[var(--accent)]'
                : 'border-[var(--border)] text-muted'
            }`}
            onClick={() => setMode(isFilenameMode ? 'content' : 'filename')}
          >
            {isFilenameMode ? 'filename' : 'content'}
          </button>
        </div>

        <div className="max-h-80 overflow-y-auto">
          {loading && (
            <div className="px-4 py-3 text-sm text-muted">Searching…</div>
          )}

          {!loading && query && totalCount === 0 && (
            <div className="px-4 py-3 text-sm text-muted">No results</div>
          )}

          {isFilenameMode &&
            filenameResults.map((node, i) => (
              <button
                key={node.path}
                className={`w-full text-left px-4 py-2 text-sm hover:bg-[var(--tab-hover)] ${
                  i === selectedIdx ? 'bg-[var(--tab-hover)]' : ''
                }`}
                onClick={() => openResult(node.path)}
              >
                <span className="text-muted mr-2">📄</span>
                {highlightMatch(node.path, query)}
              </button>
            ))}

          {!isFilenameMode &&
            contentResults.map((result, i) => (
              <button
                key={result.path}
                className={`w-full text-left px-4 py-2 text-sm hover:bg-[var(--tab-hover)] ${
                  i === selectedIdx ? 'bg-[var(--tab-hover)]' : ''
                }`}
                onClick={() => openResult(result.path)}
              >
                <div className="font-medium text-[var(--fg)]">{highlightMatch(result.path, query)}</div>
                {result.matches.slice(0, 2).map((m, j) => (
                  <div key={j} className="text-muted text-xs truncate mt-0.5">
                    {m.line > 0 && <span className="mr-1">L{m.line}:</span>}
                    {highlightMatch(m.text, query)}
                  </div>
                ))}
                {result.matches.length > 2 && (
                  <div className="text-muted text-[10px] mt-0.5">+{result.matches.length - 2} more</div>
                )}
              </button>
            ))}
        </div>
      </div>
    </div>
  )
}
