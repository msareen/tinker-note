'use client'

import { useCallback, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import {
  Bold, Italic, Underline, Strikethrough,
  Heading1, Heading2, Heading3, Heading4,
  AlignLeft, AlignCenter, AlignRight, AlignJustify,
  List, ListOrdered, ListChecks,
  Quote, Code, Code2, Minus,
  Link2, Image, Undo2, Redo2,
  ChevronDown, Highlighter, Palette, MoreHorizontal,
  Table2,
} from 'lucide-react'
import type { MediaEntry } from '@/types/api'
import { useMediaUpload } from '@/hooks/useMediaUpload'
import { Presence } from '@/lib/presence'

interface Props {
  editor: Editor
  onMediaInsert: (entry: MediaEntry) => void
}

// ── Separator ──────────────────────────────────────────────────────────────
function Sep() {
  return <div className="w-px h-5 bg-[var(--border)] mx-1 shrink-0" />
}

// ── Icon button ────────────────────────────────────────────────────────────
function Btn({
  onClick,
  active,
  disabled,
  title,
  children,
}: {
  onClick: () => void
  active?: boolean
  disabled?: boolean
  title: string
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()} // prevent editor blur
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={[
        'flex items-center justify-center w-7 h-7 rounded-sm shrink-0',
        'transition-colors duration-75',
        active
          ? 'bg-accent/15 text-[var(--accent)]'
          : 'text-[var(--icon)] hover:bg-[var(--tab-hover)] hover:text-[var(--fg)]',
        disabled ? 'opacity-30 cursor-not-allowed' : 'cursor-pointer',
      ].join(' ')}
    >
      {children}
    </button>
  )
}

// ── Heading dropdown ───────────────────────────────────────────────────────
function HeadingDropdown({ editor }: { editor: Editor }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({ top: 0, left: 0 })
  const btnRef = useRef<HTMLButtonElement>(null)

  const levels = [
    { label: 'Paragraph', level: 0 },
    { label: 'Heading 1', level: 1, icon: <Heading1 size={15} /> },
    { label: 'Heading 2', level: 2, icon: <Heading2 size={15} /> },
    { label: 'Heading 3', level: 3, icon: <Heading3 size={15} /> },
    { label: 'Heading 4', level: 4, icon: <Heading4 size={15} /> },
  ]

  const currentLabel = levels.find(
    l => l.level > 0 && editor.isActive('heading', { level: l.level })
  )?.label ?? 'Paragraph'

  const apply = (level: number) => {
    if (level === 0) {
      editor.chain().focus().setParagraph().run()
    } else {
      editor.chain().focus().toggleHeading({ level: level as 1 | 2 | 3 | 4 }).run()
    }
    setOpen(false)
  }

  const toggle = () => {
    if (!open && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect()
      setPos({ top: r.bottom + 4, left: r.left })
    }
    setOpen(v => !v)
  }

  return (
    <div className="shrink-0">
      <button
        ref={btnRef}
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggle}
        className="flex items-center gap-1 px-2 h-7 rounded-sm text-xs font-medium text-[var(--fg)] hover:bg-[var(--tab-hover)] border border-transparent hover:border-[var(--border)]"
        title="Heading level"
      >
        <span className="min-w-[70px] text-left">{currentLabel}</span>
        <ChevronDown size={12} />
      </button>
      <Presence value={open}>{(open) => (
        <>
          <div
            className="anim-menu fixed z-[200] bg-[var(--bg)] border border-[var(--border)] rounded-md shadow-lg py-1 min-w-[140px]"
            style={{ top: pos.top, left: pos.left }}
          >
            {levels.map(l => (
              <button
                key={l.level}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => apply(l.level)}
                className={[
                  'w-full flex items-center gap-2 px-3 py-1.5 text-sm hover:bg-[var(--tab-hover)]',
                  (l.level === 0 && !levels.some(ll => ll.level > 0 && editor.isActive('heading', { level: ll.level }))) ||
                  (l.level > 0 && editor.isActive('heading', { level: l.level }))
                    ? 'text-[var(--accent)] font-semibold'
                    : 'text-[var(--fg)]',
                ].join(' ')}
              >
                {l.icon ?? <span className="w-[15px]" />}
                {l.label}
              </button>
            ))}
          </div>
          <div className="fixed inset-0 z-[199]" onMouseDown={() => setOpen(false)} />
        </>
      )}</Presence>
    </div>
  )
}

// ── Color picker ───────────────────────────────────────────────────────────
const TEXT_COLORS = [
  '#111111', '#ef4444', '#f97316', '#eab308',
  '#22c55e', '#3b82f6', '#8b5cf6', '#ec4899',
  '#6b7280', '#ffffff',
]

const HIGHLIGHT_COLORS = [
  '#fef08a', '#bbf7d0', '#bfdbfe', '#fecaca',
  '#fed7aa', '#e9d5ff', '#fbcfe8', '#f0fdf4',
]

function ColorPicker({
  editor,
}: {
  editor: Editor
}) {
  const [open, setOpen] = useState<'color' | 'highlight' | null>(null)
  const [pos, setPos] = useState({ top: 0, left: 0 })
  const colorBtnRef = useRef<HTMLButtonElement>(null)
  const highlightBtnRef = useRef<HTMLButtonElement>(null)

  const openPanel = (panel: 'color' | 'highlight') => {
    const ref = panel === 'color' ? colorBtnRef : highlightBtnRef
    if (ref.current) {
      const r = ref.current.getBoundingClientRect()
      setPos({ top: r.bottom + 4, left: r.left })
    }
    setOpen(v => v === panel ? null : panel)
  }

  return (
    <div className="flex items-center gap-0.5 shrink-0">
      {/* Text color */}
      <button
        ref={colorBtnRef}
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => openPanel('color')}
        title="Text color"
        className={[
          'flex items-center justify-center w-7 h-7 rounded-sm shrink-0 transition-colors duration-75',
          'text-[var(--icon)] hover:bg-[var(--tab-hover)] hover:text-[var(--fg)] cursor-pointer',
        ].join(' ')}
      >
        <Palette size={14} />
      </button>

      {/* Highlight */}
      <button
        ref={highlightBtnRef}
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => openPanel('highlight')}
        title="Highlight"
        className={[
          'flex items-center justify-center w-7 h-7 rounded-sm shrink-0 transition-colors duration-75',
          editor.isActive('highlight')
            ? 'bg-accent/15 text-[var(--accent)]'
            : 'text-[var(--icon)] hover:bg-[var(--tab-hover)] hover:text-[var(--fg)] cursor-pointer',
        ].join(' ')}
      >
        <Highlighter size={14} />
      </button>

      <Presence value={open}>{(open) => (
        <>
          <div
            className="anim-menu fixed z-[200] bg-[var(--bg)] border border-[var(--border)] rounded-md shadow-lg p-2"
            style={{ top: pos.top, left: pos.left }}
          >
            {open === 'color' ? (
              <div className="grid grid-cols-5 gap-1">
                {TEXT_COLORS.map(color => (
                  <button
                    key={color}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      editor.chain().focus().setColor(color).run()
                      setOpen(null)
                    }}
                    className="w-6 h-6 rounded-sm border border-[var(--border)] hover:scale-110 transition-transform"
                    style={{ backgroundColor: color }}
                    title={color}
                  />
                ))}
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    editor.chain().focus().unsetColor().run()
                    setOpen(null)
                  }}
                  className="w-6 h-6 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)] text-[9px] text-[var(--fg)] flex items-center justify-center"
                  title="Remove color"
                >
                  ✕
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-4 gap-1">
                {HIGHLIGHT_COLORS.map(color => (
                  <button
                    key={color}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      editor.chain().focus().toggleHighlight({ color }).run()
                      setOpen(null)
                    }}
                    className="w-6 h-6 rounded-sm border border-[var(--border)] hover:scale-110 transition-transform"
                    style={{ backgroundColor: color }}
                    title={color}
                  />
                ))}
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    editor.chain().focus().unsetHighlight().run()
                    setOpen(null)
                  }}
                  className="w-6 h-6 rounded-sm border border-[var(--border)] hover:bg-[var(--tab-hover)] text-[9px] text-[var(--fg)] flex items-center justify-center"
                  title="Remove highlight"
                >
                  ✕
                </button>
              </div>
            )}
          </div>
          <div className="fixed inset-0 z-[199]" onMouseDown={() => setOpen(null)} />
        </>
      )}</Presence>
    </div>
  )
}

// ── Link button ────────────────────────────────────────────────────────────
function LinkBtn({ editor }: { editor: Editor }) {
  const [open, setOpen] = useState(false)
  const [url, setUrl] = useState('')
  const [pos, setPos] = useState({ top: 0, left: 0 })
  const inputRef = useRef<HTMLInputElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)

  const openPopover = () => {
    if (btnRef.current) {
      const r = btnRef.current.getBoundingClientRect()
      setPos({ top: r.bottom + 4, left: r.left })
    }
    const existing = editor.getAttributes('link').href ?? ''
    setUrl(existing)
    setOpen(true)
    setTimeout(() => inputRef.current?.select(), 50)
  }

  const apply = () => {
    if (!url.trim()) {
      editor.chain().focus().unsetLink().run()
    } else {
      editor.chain().focus().setLink({ href: url.trim(), target: '_blank' }).run()
    }
    setOpen(false)
  }

  return (
    <div className="shrink-0">
      <button
        ref={btnRef}
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={openPopover}
        title="Link (Ctrl+K)"
        className={[
          'flex items-center justify-center w-7 h-7 rounded-sm shrink-0 transition-colors duration-75',
          editor.isActive('link')
            ? 'bg-accent/15 text-[var(--accent)]'
            : 'text-[var(--icon)] hover:bg-[var(--tab-hover)] hover:text-[var(--fg)] cursor-pointer',
        ].join(' ')}
      >
        <Link2 size={14} />
      </button>
      <Presence value={open}>{(open) => (
        <>
          <div
            className="anim-menu fixed z-[200] bg-[var(--bg)] border border-[var(--border)] rounded-md shadow-lg p-2 flex gap-1 min-w-[240px]"
            style={{ top: pos.top, left: pos.left }}
          >
            <input
              ref={inputRef}
              type="url"
              value={url}
              onChange={e => setUrl(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') apply(); if (e.key === 'Escape') setOpen(false) }}
              placeholder="https://..."
              className="flex-1 text-xs px-2 py-1 rounded-sm border border-[var(--border)] bg-[var(--bg)] text-[var(--fg)] outline-hidden focus:border-[var(--accent)]"
            />
            <button
              type="button"
              onClick={apply}
              className="px-2 py-1 text-xs rounded-sm bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90"
            >
              {url ? 'Set' : 'Remove'}
            </button>
          </div>
          <div className="fixed inset-0 z-[199]" onMouseDown={() => setOpen(false)} />
        </>
      )}</Presence>
    </div>
  )
}

// ── Table button ──────────────────────────────────────────────────────────
function TableBtn({ editor }: { editor: Editor }) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({ top: 0, left: 0 })
  const btnRef = useRef<HTMLButtonElement>(null)

  const inTable = editor.isActive('table')

  const toggle = () => {
    if (!inTable) {
      editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
      return
    }
    if (!open && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect()
      setPos({ top: r.bottom + 4, left: r.left })
    }
    setOpen(v => !v)
  }

  const run = (cmd: () => void) => { cmd(); setOpen(false) }

  return (
    <div className="shrink-0">
      <button
        ref={btnRef}
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggle}
        title={inTable ? 'Table options' : 'Insert table'}
        className={[
          'flex items-center justify-center w-7 h-7 rounded-sm shrink-0 transition-colors duration-75',
          inTable
            ? 'bg-accent/15 text-[var(--accent)]'
            : 'text-[var(--icon)] hover:bg-[var(--tab-hover)] hover:text-[var(--fg)] cursor-pointer',
        ].join(' ')}
      >
        <Table2 size={14} />
      </button>
      <Presence show={open && inTable}>{() => (
        <>
          <div
            className="anim-menu fixed z-[200] bg-[var(--bg)] border border-[var(--border)] rounded-md shadow-lg py-1 min-w-[160px] text-sm"
            style={{ top: pos.top, left: pos.left }}
          >
            {[
              { label: 'Add row above', action: () => editor.chain().focus().addRowBefore().run() },
              { label: 'Add row below', action: () => editor.chain().focus().addRowAfter().run() },
              { label: 'Delete row', action: () => editor.chain().focus().deleteRow().run() },
              null,
              { label: 'Add column before', action: () => editor.chain().focus().addColumnBefore().run() },
              { label: 'Add column after', action: () => editor.chain().focus().addColumnAfter().run() },
              { label: 'Delete column', action: () => editor.chain().focus().deleteColumn().run() },
              null,
              { label: 'Delete table', action: () => editor.chain().focus().deleteTable().run(), danger: true },
            ].map((item, i) =>
              item === null
                ? <div key={i} className="my-1 border-t border-[var(--border)]" />
                : (
                  <button
                    key={item.label}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => run(item.action)}
                    className={[
                      'w-full text-left px-3 py-1.5 hover:bg-[var(--tab-hover)]',
                      item.danger ? 'text-danger' : 'text-[var(--fg)]',
                    ].join(' ')}
                  >
                    {item.label}
                  </button>
                )
            )}
          </div>
          <div className="fixed inset-0 z-[199]" onMouseDown={() => setOpen(false)} />
        </>
      )}</Presence>
    </div>
  )
}

// ── Main toolbar ───────────────────────────────────────────────────────────
export default function WysiwygToolbar({ editor, onMediaInsert }: Props) {
  const uploadInputRef = useRef<HTMLInputElement>(null)
  const { uploadFiles } = useMediaUpload()
  const [showMore, setShowMore] = useState(false)

  const handleUploadSelect = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    if (!files.length) return
    await uploadFiles(files, (entry) => onMediaInsert(entry))
    if (uploadInputRef.current) uploadInputRef.current.value = ''
  }, [uploadFiles, onMediaInsert])

  return (
    <div className="flex flex-col border-b border-[var(--border)] bg-[var(--sidebar-bg)]">

      {/* Main row — desktop shows everything; mobile shows only primary buttons */}
      <div className="flex items-center gap-0.5 px-2 py-1.5 overflow-x-auto">

        {/* History — desktop only */}
        <div className="hidden md:flex items-center gap-0.5">
          <Btn onClick={() => editor.chain().focus().undo().run()} disabled={!editor.can().undo()} title="Undo (Ctrl+Z)">
            <Undo2 size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().redo().run()} disabled={!editor.can().redo()} title="Redo (Ctrl+Y)">
            <Redo2 size={14} />
          </Btn>
          <Sep />
        </div>

        {/* Heading — always */}
        <HeadingDropdown editor={editor} />
        <Sep />

        {/* Bold, Italic — always */}
        <Btn onClick={() => editor.chain().focus().toggleBold().run()} active={editor.isActive('bold')} title="Bold (Ctrl+B)">
          <Bold size={14} />
        </Btn>
        <Btn onClick={() => editor.chain().focus().toggleItalic().run()} active={editor.isActive('italic')} title="Italic (Ctrl+I)">
          <Italic size={14} />
        </Btn>

        {/* Underline, Strike — desktop only */}
        <div className="hidden md:flex items-center gap-0.5">
          <Btn onClick={() => editor.chain().focus().toggleUnderline().run()} active={editor.isActive('underline')} title="Underline (Ctrl+U)">
            <Underline size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().toggleStrike().run()} active={editor.isActive('strike')} title="Strikethrough">
            <Strikethrough size={14} />
          </Btn>
        </div>

        <Sep />

        {/* Color / Highlight — desktop only */}
        <div className="hidden md:flex items-center gap-0.5">
          <ColorPicker editor={editor} />
          <Sep />
        </div>

        {/* Alignment — desktop only */}
        <div className="hidden md:flex items-center gap-0.5">
          <Btn onClick={() => editor.chain().focus().setTextAlign('left').run()} active={editor.isActive({ textAlign: 'left' })} title="Align left">
            <AlignLeft size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().setTextAlign('center').run()} active={editor.isActive({ textAlign: 'center' })} title="Align center">
            <AlignCenter size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().setTextAlign('right').run()} active={editor.isActive({ textAlign: 'right' })} title="Align right">
            <AlignRight size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().setTextAlign('justify').run()} active={editor.isActive({ textAlign: 'justify' })} title="Justify">
            <AlignJustify size={14} />
          </Btn>
          <Sep />
        </div>

        {/* Bullet list, Task list — always */}
        <Btn onClick={() => editor.chain().focus().toggleBulletList().run()} active={editor.isActive('bulletList')} title="Bullet list">
          <List size={14} />
        </Btn>
        <Btn onClick={() => editor.chain().focus().toggleTaskList().run()} active={editor.isActive('taskList')} title="Task list">
          <ListChecks size={14} />
        </Btn>

        {/* Numbered list — desktop only */}
        <div className="hidden md:flex items-center gap-0.5">
          <Btn onClick={() => editor.chain().focus().toggleOrderedList().run()} active={editor.isActive('orderedList')} title="Numbered list">
            <ListOrdered size={14} />
          </Btn>
        </div>

        <Sep />

        {/* Blocks — desktop only */}
        <div className="hidden md:flex items-center gap-0.5">
          <Btn onClick={() => editor.chain().focus().toggleBlockquote().run()} active={editor.isActive('blockquote')} title="Blockquote">
            <Quote size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().toggleCode().run()} active={editor.isActive('code')} title="Inline code">
            <Code size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().toggleCodeBlock().run()} active={editor.isActive('codeBlock')} title="Code block">
            <Code2 size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().setHorizontalRule().run()} title="Horizontal rule">
            <Minus size={14} />
          </Btn>
          <Sep />
        </div>

        {/* Table — desktop only */}
        <div className="hidden md:flex items-center gap-0.5">
          <TableBtn editor={editor} />
          <Sep />
        </div>

        {/* Link + Image — always */}
        <LinkBtn editor={editor} />
        <Btn onClick={() => uploadInputRef.current?.click()} title="Insert image / media">
          <Image size={14} />
        </Btn>

        {/* More button — mobile only */}
        <div className="flex md:hidden items-center gap-0.5">
          <Sep />
          <Btn onClick={() => setShowMore(v => !v)} active={showMore} title="More options">
            <MoreHorizontal size={14} />
          </Btn>
        </div>

        <input
          ref={uploadInputRef}
          type="file"
          accept="image/*,audio/*,video/*,.heic,.heif"
          multiple
          className="hidden"
          onChange={handleUploadSelect}
        />
      </div>

      {/* Mobile overflow row — hidden on desktop, toggled by More button */}
      {showMore && (
        <div className="flex md:hidden items-center flex-wrap gap-0.5 px-2 py-1.5 border-t border-[var(--border)]">
          <Btn onClick={() => editor.chain().focus().undo().run()} disabled={!editor.can().undo()} title="Undo (Ctrl+Z)">
            <Undo2 size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().redo().run()} disabled={!editor.can().redo()} title="Redo (Ctrl+Y)">
            <Redo2 size={14} />
          </Btn>
          <Sep />
          <Btn onClick={() => editor.chain().focus().toggleUnderline().run()} active={editor.isActive('underline')} title="Underline (Ctrl+U)">
            <Underline size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().toggleStrike().run()} active={editor.isActive('strike')} title="Strikethrough">
            <Strikethrough size={14} />
          </Btn>
          <Sep />
          <ColorPicker editor={editor} />
          <Sep />
          <Btn onClick={() => editor.chain().focus().setTextAlign('left').run()} active={editor.isActive({ textAlign: 'left' })} title="Align left">
            <AlignLeft size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().setTextAlign('center').run()} active={editor.isActive({ textAlign: 'center' })} title="Align center">
            <AlignCenter size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().setTextAlign('right').run()} active={editor.isActive({ textAlign: 'right' })} title="Align right">
            <AlignRight size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().setTextAlign('justify').run()} active={editor.isActive({ textAlign: 'justify' })} title="Justify">
            <AlignJustify size={14} />
          </Btn>
          <Sep />
          <Btn onClick={() => editor.chain().focus().toggleOrderedList().run()} active={editor.isActive('orderedList')} title="Numbered list">
            <ListOrdered size={14} />
          </Btn>
          <Sep />
          <Btn onClick={() => editor.chain().focus().toggleBlockquote().run()} active={editor.isActive('blockquote')} title="Blockquote">
            <Quote size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().toggleCode().run()} active={editor.isActive('code')} title="Inline code">
            <Code size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().toggleCodeBlock().run()} active={editor.isActive('codeBlock')} title="Code block">
            <Code2 size={14} />
          </Btn>
          <Btn onClick={() => editor.chain().focus().setHorizontalRule().run()} title="Horizontal rule">
            <Minus size={14} />
          </Btn>
          <Sep />
          <TableBtn editor={editor} />
        </div>
      )}
    </div>
  )
}
