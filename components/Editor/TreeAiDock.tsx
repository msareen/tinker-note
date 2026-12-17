'use client'

import { Presence } from '@/lib/presence'
import { useState, useCallback, useEffect, useRef } from 'react'
import { backend } from '@/lib/activeBackend'
import { Plus, Loader2, X, Mic, Square, Camera } from 'lucide-react'
import { isSilentRecording, useVoiceRecorder } from '@/hooks/useVoiceRecorder'
import { useEditorStore } from '@/store/editorStore'
import { useToast } from '@/store/toastStore'
import { useMediaUpload, buildMarkdownRef } from '@/hooks/useMediaUpload'
import { putDoc } from '@/lib/docCache'
import { isEnvelope } from '@/lib/crypto/envelope'
import { decryptNote } from '@/lib/crypto/keyring'
import type { FileTreeNode } from '@/types'
import type { FileContent } from '@/types/api'
import {
  type Phase,
  confirmLargeRecording,
  recorderErrorMessage,
  transcribeAudio,
  transcribeImage,
  transformContent,
  createFileWithRetry,
  timestampStamp,
  dateStamp,
  MIN_RECORDING_MS,
} from '@/lib/aiDockShared'

type SummaryWindow = 'today' | '3days' | 'week'

interface SummaryPreset {
  key: SummaryWindow
  label: string
  hours: number
  slug: string
}

const SUMMARY_PRESETS: SummaryPreset[] = [
  { key: 'today', label: 'Summarize today', hours: 24, slug: 'today' },
  { key: '3days', label: 'Summarize last 3 days', hours: 72, slug: '3days' },
  { key: 'week', label: 'Summarize this week', hours: 24 * 7, slug: 'week' },
]

const SUMMARY_FILE_CAP = 30
const PER_FILE_CHAR_CAP = 4000
const TOTAL_CHAR_CAP = 45_000

interface Props {
  tree: FileTreeNode[]
  refreshTree: (silent?: boolean) => Promise<void>
}

function flattenFiles(nodes: FileTreeNode[]): FileTreeNode[] {
  const out: FileTreeNode[] = []
  const walk = (n: FileTreeNode) => {
    if (n.type === 'file') out.push(n)
    else if (n.children) for (const c of n.children) walk(c)
  }
  for (const n of nodes) walk(n)
  return out
}

export default function TreeAiDock({ tree, refreshTree }: Props) {
  const sidebarOpen = useEditorStore((s) => s.sidebarOpen)
  const openFile = useEditorStore((s) => s.openFile)
  const setSidebarOpen = useEditorStore((s) => s.setSidebarOpen)
  const toast = useToast()

  const [open, setOpen] = useState(false)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const treeRecorder = useVoiceRecorder()
  const { uploadFiles } = useMediaUpload()
  const photoInputRef = useRef<HTMLInputElement | null>(null)

  const treeRef = useRef(tree)
  useEffect(() => {
    treeRef.current = tree
  }, [tree])

  const isLoading = phase.kind === 'loading'
  const treeMicError = treeRecorder.error
  const handleDismiss = () => setPhase({ kind: 'idle' })

  const handleVoiceNoteClick = async () => {
    if (treeRecorder.recording) {
      const result = await treeRecorder.stop()
      if (!result) return
      if (result.durationMs < MIN_RECORDING_MS || !result.blob.size) {
        setPhase({ kind: 'error', message: 'Recording too short — discarded.' })
        return
      }
      if (isSilentRecording(result)) {
        setPhase({ kind: 'error', message: 'No voice detected — no file created.' })
        return
      }
      if (!confirmLargeRecording(result.durationMs)) return
      setPhase({ kind: 'loading', label: 'Transcribing' })
      try {
        const text = await transcribeAudio(result.blob)
        const cleaned = text.trim()
        if (cleaned.length < 2) {
          setPhase({ kind: 'error', message: 'No voice detected — no file created.' })
          return
        }
        const now = new Date()
        const stamp = timestampStamp(now)
        const titleSeed = cleaned.split(/[.\n!?]/)[0]?.trim().slice(0, 60) || 'Voice note'
        const body = `# ${titleSeed}\n\n${cleaned}\n`
        const filePath = `voice/voice-${stamp}.md`
        const created = await createFileWithRetry(filePath, body)
        await refreshTree(true)
        const nowSec = Math.floor(Date.now() / 1000)
        openFile(created.path, created.content ?? body, nowSec)
        await putDoc({
          path: created.path,
          content: created.content ?? body,
          serverMtime: nowSec,
          localMtime: nowSec,
          isDirty: false,
          editStartServerMtime: undefined,
        })
        if (window.innerWidth < 1024) setSidebarOpen(false)
        setPhase({ kind: 'idle' })
      } catch (e) {
        setPhase({
          kind: 'error',
          message: e instanceof Error ? e.message : 'Failed to save voice note',
        })
      }
    } else {
      await treeRecorder.start()
    }
  }

  const handlePhotoSelected = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? [])
      if (e.target) e.target.value = ''
      if (files.length === 0) return
      setPhase({ kind: 'loading', label: 'Uploading' })
      try {
        const entries = await uploadFiles(files)
        if (entries.length === 0) {
          setPhase({ kind: 'idle' })
          return
        }
        setPhase({ kind: 'loading', label: 'Transcribing' })
        const transcriptions = await Promise.all(
          entries.map((entry) =>
            entry.type.startsWith('image/') ? transcribeImage(entry.filename) : Promise.resolve(null),
          ),
        )
        const sections = entries.map((entry, i) => {
          const ref = buildMarkdownRef(entry)
          const text = transcriptions[i]
          return text ? `${ref}\n\n${text}` : ref
        })
        const now = new Date()
        const stamp = timestampStamp(now)
        const body = `# Photo note\n\n${sections.join('\n\n')}\n`
        const filePath = `photos/photo-${stamp}.md`
        const created = await createFileWithRetry(filePath, body)
        await refreshTree(true)
        const nowSec = Math.floor(Date.now() / 1000)
        openFile(created.path, created.content ?? body, nowSec)
        await putDoc({
          path: created.path,
          content: created.content ?? body,
          serverMtime: nowSec,
          localMtime: nowSec,
          isDirty: false,
          editStartServerMtime: undefined,
        })
        if (window.innerWidth < 1024) setSidebarOpen(false)
        setPhase({ kind: 'idle' })
      } catch (err) {
        setPhase({
          kind: 'error',
          message: err instanceof Error ? err.message : 'Failed to save photo note',
        })
      }
    },
    [uploadFiles, refreshTree, openFile, setSidebarOpen],
  )

  // Defense-in-depth: parent <aside> is already hidden when sidebar is closed.
  if (!sidebarOpen) return null

  const runSummary = async (preset: SummaryPreset) => {
    setOpen(false)
    const cutoff = Math.floor((Date.now() - preset.hours * 3600_000) / 1000)
    const all = flattenFiles(treeRef.current)
    const candidates = all
      .filter((f) => f.path.endsWith('.md'))
      .filter((f) => !f.path.startsWith('voice/'))
      .filter((f) => !f.path.startsWith('summaries/'))
      .filter((f) => typeof f.mtime === 'number' && f.mtime >= cutoff)
      .sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0))
      .slice(0, SUMMARY_FILE_CAP)

    if (candidates.length === 0) {
      toast.info('No notes modified in that window.')
      return
    }

    setPhase({ kind: 'loading', label: preset.label })
    try {
      const fetched = await Promise.all(
        candidates.map(async (f) => {
          const r = await backend().read(f.path, { noStore: true })
          if (!r.ok) return null
          const d = r.data
          const raw = d.content ?? ''
          const content = isEnvelope(raw) ? await decryptNote(raw, f.path) : raw
          return { path: f.path, content }
        }),
      )
      const sections: string[] = []
      let total = 0
      for (const item of fetched) {
        if (!item) continue
        let body = item.content
        if (body.length > PER_FILE_CHAR_CAP) {
          body = body.slice(0, PER_FILE_CHAR_CAP) + '\n\n…[truncated]'
        }
        const block = `## ${item.path}\n\n${body}\n`
        if (total + block.length > TOTAL_CHAR_CAP) break
        sections.push(block)
        total += block.length
      }
      const concatenated = sections.join('\n---\n\n')
      const windowLabel = preset.label.toLowerCase().replace(/^summarize /, '')
      const summaryPrompt =
        `Task: Summarize notes from ${windowLabel}.\n\n` +
        `Instructions:\n` +
        `- Combine content across all provided files into one unified summary\n` +
        `- Deduplicate overlapping points\n` +
        `- Group related items by theme using markdown headings (##) and bullet lists\n` +
        `- Target ~500 words; exceed only if content genuinely requires it\n` +
        `- Start directly with the first heading — no preamble, intros, or closing remarks`
      const result = await transformContent(concatenated, summaryPrompt)
      const now = new Date()
      const header = `---\nsource: ai-summary\nwindow: ${preset.slug}\ngenerated: ${now.toISOString()}\nfiles: ${sections.length}\n---\n\n# Summary — ${preset.label.replace(/^Summarize /, '')}\n\n`
      const fullBody = header + result + '\n'
      const basePath = `summaries/summary-${preset.slug}-${dateStamp(now)}.md`
      const created = await createFileWithRetry(basePath, fullBody)
      await refreshTree(true)
      const nowSec = Math.floor(Date.now() / 1000)
      openFile(created.path, created.content ?? fullBody, nowSec)
      await putDoc({
        path: created.path,
        content: created.content ?? fullBody,
        serverMtime: nowSec,
        localMtime: nowSec,
        isDirty: false,
        editStartServerMtime: undefined,
      })
      if (window.innerWidth < 1024) setSidebarOpen(false)
      setPhase({ kind: 'idle' })
    } catch (e) {
      setPhase({
        kind: 'error',
        message: e instanceof Error ? e.message : 'Summary failed',
      })
    }
  }

  const slotClass =
    'flex-1 flex items-center justify-center text-[var(--fg)] hover:text-[var(--accent)] hover:bg-[var(--tab-hover)] disabled:opacity-30 transition-colors'

  return (
    <div className="shrink-0">
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handlePhotoSelected}
      />

      {(phase.kind === 'error' || treeMicError) && (
        <div className="border-t border-danger/30 bg-danger/10 text-danger px-3 py-2 flex items-start gap-2 text-xs">
          <span className="flex-1">
            {phase.kind === 'error'
              ? phase.message
              : treeMicError
              ? recorderErrorMessage(treeMicError)
              : ''}
          </span>
          <button
            onClick={handleDismiss}
            className="text-danger hover:text-danger mt-0.5 shrink-0"
          >
            <X size={14} />
          </button>
        </div>
      )}

      <div className="flex items-stretch h-12 border-t border-[var(--border)] bg-[var(--bg)] relative">
        <div className="relative flex-1 flex">
          <button
            className={slotClass}
            onClick={() => !isLoading && setOpen((o) => !o)}
            disabled={isLoading}
            title="Create from recent notes (summary)"
          >
            {isLoading ? <Loader2 size={18} className="animate-spin" /> : <Plus size={18} />}
          </button>

          <Presence show={open && !isLoading}>{() => (
            <>
              <div className="fixed inset-0 z-[79]" onClick={() => setOpen(false)} />
              <div className="anim-menu-up absolute bottom-12 left-0 z-[81] bg-[var(--bg)] border border-[var(--border)] rounded-lg shadow-xl min-w-[220px] py-1 overflow-hidden">
                {SUMMARY_PRESETS.map((p) => (
                  <button
                    key={p.key}
                    onClick={() => runSummary(p)}
                    className="w-full text-left px-3 py-2 text-sm text-[var(--fg)] hover:bg-[var(--tab-hover)]"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </>
          )}</Presence>
        </div>

        <button
          className={slotClass}
          onClick={() => !isLoading && photoInputRef.current?.click()}
          disabled={isLoading}
          title="Photo note (camera or gallery)"
        >
          <Camera size={18} />
        </button>

        <button
          className={slotClass}
          onClick={handleVoiceNoteClick}
          disabled={isLoading}
          title={treeRecorder.recording ? 'Stop recording' : 'Quick voice note'}
        >
          {treeRecorder.recording ? (
            <Square size={14} className="fill-danger text-danger animate-pulse" />
          ) : (
            <Mic size={18} />
          )}
        </button>
      </div>
    </div>
  )
}
