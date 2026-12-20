'use client'

import { useEffect } from 'react'
import { X } from 'lucide-react'

interface Props {
  onClose: () => void
}

const SHORTCUTS = [
  { keys: 'Ctrl + S', description: 'Save current note' },
  { keys: 'Ctrl + P', description: 'Quick open / search files' },
  { keys: 'Ctrl + Shift + F', description: 'Search note content (full-text)' },
  { keys: 'Ctrl + \\', description: 'Toggle sidebar' },
  { keys: 'Escape', description: 'Close dialogs / search' },
]

const FEATURES = [
  { name: 'Two view modes', detail: 'Toggle between WYSIWYG (View) and raw Markdown (Code) in the note header' },
  { name: 'Click title to rename', detail: 'Click the note title at the top to rename the file inline' },
  { name: 'Auto-save', detail: 'Notes are auto-saved 30 seconds after your last keystroke, and every 60 seconds if unsaved' },
  { name: 'AI Assist', detail: 'Click the sparkle (✦) button in the bottom-right to proofread or reformat the note with AI' },
  { name: 'Drag-to-resize images', detail: 'Hover an image in View mode and drag the bottom-right handle to resize it' },
  { name: 'Drag-and-drop files', detail: 'Drag a file in the sidebar onto a folder to move it' },
  { name: 'Right-click context menu', detail: 'Right-click any file or folder in the sidebar to rename, delete, or create new items' },
  { name: 'Publish to blog', detail: 'Open the ⋯ note menu and choose Publish to make the note appear on the public blog' },
  { name: 'Share (unlisted)', detail: 'Open the ⋯ note menu and choose Share to generate a private link — not listed on the blog' },
  { name: 'Media uploads', detail: 'Drag images, audio, or video into the editor or use the media panel to embed files' },
  { name: 'YAML frontmatter', detail: 'Frontmatter (---) is hidden in View mode but preserved on save; visible in Code mode' },
  { name: 'Full-text search', detail: 'Ctrl+P searches filenames (type : for content); Ctrl+Shift+F jumps straight to full-text content search' },
  { name: 'Print and PDF', detail: 'Open the ⋯ note menu and choose Print… (Ctrl+Shift+P) for an A4 printout of the note, or Export to PDF to download it as a PDF' },
]

export default function HelpModal({ onClose }: Props) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [onClose])

  return (
    <div
      className="anim-backdrop fixed inset-0 z-[400] flex items-center justify-center bg-black/60 backdrop-blur-[2px]"
      onClick={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div className="anim-pop bg-[var(--sidebar-bg)] border border-[var(--border)] rounded-xl shadow-2xl w-full max-w-lg mx-4 max-h-[80vh] flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)] shrink-0">
          <h2 className="font-semibold text-base">Keyboard Shortcuts &amp; Features</h2>
          <button
            className="p-1 rounded-sm hover:bg-[var(--tab-hover)] text-[var(--icon-muted)]"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="overflow-y-auto px-5 py-4 flex flex-col gap-5">
          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--icon-muted)] mb-2">Keyboard Shortcuts</h3>
            <div className="flex flex-col gap-1.5">
              {SHORTCUTS.map(({ keys, description }) => (
                <div key={keys} className="flex items-center justify-between gap-4">
                  <span className="text-sm text-[var(--fg)]">{description}</span>
                  <kbd className="text-xs bg-[var(--tab-hover)] border border-[var(--border)] rounded-sm px-2 py-0.5 font-mono shrink-0">{keys}</kbd>
                </div>
              ))}
            </div>
          </section>

          <section>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--icon-muted)] mb-2">Features</h3>
            <div className="flex flex-col gap-2">
              {FEATURES.map(({ name, detail }) => (
                <div key={name}>
                  <span className="text-sm font-medium text-[var(--fg)]">{name}</span>
                  <p className="text-xs text-[var(--icon-muted)] mt-0.5">{detail}</p>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
