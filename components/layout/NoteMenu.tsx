'use client'

import { useEffect, useRef } from 'react'
import type { HtmlMode, ViewMode } from '@/types'
import HostFileActions from '@/components/ui/HostFileActions'
import { usePluginStore } from '@/lib/plugins/registry'

interface Props {
  /** The open note's path, for the host's file actions (Show in File Explorer …). */
  path?: string
  onClose: () => void
  onCopy: () => void
  onDownload: () => void
  /** Markdown notes only: an A4 printout / PDF of the note. */
  onPrint?: () => void
  onExportPdf?: () => void
  onCloseTab: () => void
  onDelete: () => void
  viewMode: ViewMode
  onSetViewMode: (m: ViewMode) => void
  /** Present only for an HTML note: replaces the View/Code choice. */
  htmlMode?: HtmlMode
  onSetHtmlMode?: (m: HtmlMode) => void
  isPublished?: boolean
  onPublish?: () => void
  onUnpublish?: () => void
  isShared?: boolean
  onShare?: () => void
  onUnshare?: () => void
}

export default function NoteMenu({ path, onClose, onCopy, onDownload, onPrint, onExportPdf, onCloseTab, onDelete, viewMode, onSetViewMode, htmlMode, onSetHtmlMode, isPublished, onPublish, onUnpublish, isShared, onShare, onUnshare }: Props) {
  const hasFileActions = usePluginStore((s) => s.fileActions.length > 0)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose()
      }
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
  }, [onClose])

  return (
    <div
      ref={ref}
      className="anim-menu absolute right-0 top-full mt-1 z-50 bg-[var(--bg)] border border-[var(--border)] rounded-lg shadow-lg p-1 min-w-[170px] text-sm"
    >
      {htmlMode && onSetHtmlMode
        ? (['rendered', 'edit', 'source'] as HtmlMode[]).map((m) => (
            <button
              key={m}
              data-testid={`html-mode-${m}`}
              className={`w-full text-left px-3 py-2 rounded-md hover:bg-[var(--tab-hover)] flex items-center justify-between ${htmlMode === m ? 'text-[var(--accent)]' : ''}`}
              onClick={() => { onSetHtmlMode(m); onClose() }}
            >
              <span className="capitalize">{m}</span>
              {htmlMode === m && <span>✓</span>}
            </button>
          ))
        : (['view', 'code'] as ViewMode[]).map((m) => (
        <button
          key={m}
          className={`w-full text-left px-3 py-2 rounded-md hover:bg-[var(--tab-hover)] flex items-center justify-between ${viewMode === m ? 'text-[var(--accent)]' : ''}`}
          onClick={() => { onSetViewMode(m); onClose() }}
        >
          <span className="capitalize">{m}</span>
          {viewMode === m && <span>✓</span>}
        </button>
      ))}
      <hr className="border-[var(--border)] my-1" />
      <button
        className="w-full text-left px-3 py-2 rounded-md hover:bg-[var(--tab-hover)]"
        onClick={() => { onCloseTab(); onClose() }}
      >
        Close
      </button>
      <button
        className="w-full text-left px-3 py-2 rounded-md hover:bg-[var(--tab-hover)]"
        onClick={() => { onCopy(); onClose() }}
      >
        Copy
      </button>
      <button
        className="w-full text-left px-3 py-2 rounded-md hover:bg-[var(--tab-hover)]"
        onClick={() => { onDownload(); onClose() }}
      >
        Download
      </button>
      {onPrint && (
        <button
          data-testid="note-print"
          className="w-full text-left px-3 py-2 rounded-md hover:bg-[var(--tab-hover)] flex items-center justify-between gap-3"
          onClick={() => { onPrint(); onClose() }}
        >
          <span>Print…</span>
          <span className="text-xs text-muted">Ctrl+Shift+P</span>
        </button>
      )}
      {onExportPdf && (
        <button
          data-testid="note-export-pdf"
          className="w-full text-left px-3 py-2 rounded-md hover:bg-[var(--tab-hover)]"
          onClick={() => { onExportPdf(); onClose() }}
        >
          Export to PDF
        </button>
      )}
      {onShare && (
        <button
          className="w-full text-left px-3 py-2 rounded-md hover:bg-[var(--tab-hover)]"
          onClick={() => { onShare(); onClose() }}
        >
          Share link
        </button>
      )}
      {isShared && onUnshare && (
        <button
          className="w-full text-left px-3 py-2 rounded-md hover:bg-[var(--tab-hover)]"
          onClick={() => { onUnshare(); onClose() }}
        >
          Unshare
        </button>
      )}
      {(onPublish || onUnpublish) && (
        <button
          className="w-full text-left px-3 py-2 rounded-md hover:bg-[var(--tab-hover)]"
          onClick={() => { isPublished ? onUnpublish?.() : onPublish?.(); onClose() }}
        >
          {isPublished ? 'Unpublish' : 'Publish'}
        </button>
      )}
      <hr className="border-[var(--border)] my-1" />
      {path && <HostFileActions target={{ path, type: 'file' }} onDone={onClose} className="w-full text-left px-3 py-2 rounded-md hover:bg-[var(--tab-hover)]" />}
      {path && hasFileActions && <hr className="border-[var(--border)] my-1" />}
      <button
        className="w-full text-left px-3 py-2 rounded-md text-danger hover:bg-danger/10"
        onClick={() => { onDelete(); onClose() }}
      >
        Delete
      </button>
    </div>
  )
}
