'use client'

import { useEditorStore } from '@/store/editorStore'
import { putDoc } from '@/lib/docCache'

export function ConflictDialog() {
  const { conflict, setConflict, updateTabContent, markSaved } = useEditorStore()

  if (!conflict) return null

  const { path, serverContent, serverMtime, localContent } = conflict

  const handleKeepMine = () => {
    // Local stays as-is (still dirty); auto-save will push it to server
    setConflict(null)
  }

  const handleTakeServer = async () => {
    updateTabContent(path, serverContent, serverMtime)
    await putDoc({
      path,
      content: serverContent,
      serverMtime,
      localMtime: serverMtime,
      isDirty: false,
      editStartServerMtime: undefined,
    })
    markSaved(path, serverMtime)
    setConflict(null)
  }

  return (
    <div className="anim-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px]">
      <div className="anim-pop bg-[var(--bg)] border border-[var(--border)] rounded-xl shadow-2xl w-full max-w-md mx-4 p-5">
        <h2 className="text-base font-semibold text-[var(--fg)] mb-1">Edit conflict detected</h2>
        <p className="text-sm text-muted mb-4 break-all">{path}</p>

        <div className="flex gap-3 text-sm mb-5">
          <div className="flex-1 bg-[var(--tab-hover)] rounded-sm p-3">
            <div className="text-xs text-muted mb-1">Server version</div>
            <div className="font-mono text-[var(--fg)]">{serverContent.length.toLocaleString()} chars</div>
          </div>
          <div className="flex-1 bg-[var(--tab-hover)] rounded-sm p-3">
            <div className="text-xs text-muted mb-1">Your version</div>
            <div className="font-mono text-[var(--fg)]">{localContent.length.toLocaleString()} chars</div>
          </div>
        </div>

        <p className="text-xs text-muted mb-5">
          The server was updated while you were editing. Your version has more content.
          Choose which to keep — the other will be discarded.
        </p>

        <div className="flex gap-3 justify-end">
          <button
            onClick={handleTakeServer}
            className="px-4 py-2 text-sm rounded-sm border border-[var(--border)] text-[var(--fg)] hover:bg-[var(--tab-hover)] transition-colors"
          >
            Take server&apos;s
          </button>
          <button
            onClick={handleKeepMine}
            className="px-4 py-2 text-sm rounded-sm bg-accent hover:bg-accent/90 text-[var(--accent-fg)] transition-colors"
          >
            Keep mine
          </button>
        </div>
      </div>
    </div>
  )
}
