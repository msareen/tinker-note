'use client'

import { useState, useCallback, useEffect, useRef } from 'react'
import { Sparkles, Loader2, X, Mic, Square, Camera } from 'lucide-react'
import { useVoiceRecorder, type RecorderError } from '@/hooks/useVoiceRecorder'
import { useEditorStore } from '@/store/editorStore'
import { useToast } from '@/store/toastStore'
import { useMediaUpload, buildMarkdownRef } from '@/hooks/useMediaUpload'
import { putDoc } from '@/lib/docCache'
import {
  getActiveEditor,
  subscribeActiveEditor,
  type ActiveEditorHandle,
} from '@/lib/activeEditor'
import type {
  TranscribeResponse,
  AiTransformResponse,
  CreateFileResponse,
  FileContent,
} from '@/types/api'
import type { FileTreeNode } from '@/types'

type EditorPromptKey = 'proofread' | 'format_and_proofread' | 'custom'
type SummaryWindow = 'today' | '3days' | 'week'

interface EditorPreset {
  key: EditorPromptKey
  label: string
}

const EDITOR_PRESETS: EditorPreset[] = [
  { key: 'proofread', label: 'Proofread' },
  { key: 'format_and_proofread', label: 'Format & Proofread' },
  { key: 'custom', label: 'Custom prompt...' },
]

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

type Phase =
  | { kind: 'idle' }
  | { kind: 'loading'; label?: string }
  | { kind: 'review'; result: string; promptLabel: string }
  | { kind: 'error'; message: string }

interface Props {
  tree: FileTreeNode[]
  refreshTree: (silent?: boolean) => Promise<void>
}

function recorderErrorMessage(err: RecorderError): string {
  switch (err.kind) {
    case 'unsupported':
      return 'Voice recording is not supported in this browser.'
    case 'permission':
      return 'Microphone permission was denied.'
    case 'unknown':
      return err.message || 'Microphone error'
  }
}

const LARGE_RECORDING_MS = 5 * 60_000

function confirmLargeRecording(durationMs: number): boolean {
  if (durationMs <= LARGE_RECORDING_MS) return true
  const minutes = Math.round(durationMs / 60_000)
  return window.confirm(
    `This recording is ${minutes} minutes long. Send it for transcription?`,
  )
}

async function transcribeAudio(blob: Blob): Promise<string> {
  const form = new FormData()
  form.append('audio', blob, 'recording.webm')
  const res = await fetch('/api/ai/transcribe', { method: 'POST', body: form })
  const data = (await res.json()) as TranscribeResponse | { error: string }
  if (!res.ok) {
    throw new Error('error' in data ? data.error : `HTTP ${res.status}`)
  }
  return (data as TranscribeResponse).text
}

async function transformContent(content: string, prompt: string): Promise<string> {
  const res = await fetch('/api/ai/transform', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content, prompt }),
  })
  const data = (await res.json()) as AiTransformResponse | { error: string }
  if (!res.ok) throw new Error('error' in data ? data.error : `HTTP ${res.status}`)
  return (data as AiTransformResponse).result
}

function flattenFiles(nodes: FileTreeNode[]): FileTreeNode[] {
  const out: FileTreeNode[] = []
  const walk = (n: FileTreeNode) => {
    if (n.type === 'file') {
      out.push(n)
    } else if (n.children) {
      for (const c of n.children) walk(c)
    }
  }
  for (const n of nodes) walk(n)
  return out
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

function timestampStamp(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`
}

function dateStamp(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

async function createFileWithRetry(
  basePath: string,
  content: string,
): Promise<CreateFileResponse> {
  let filePath = basePath
  let attempt = 1
  while (true) {
    const res = await fetch('/api/files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: filePath, content }),
    })
    const data = await res.json()
    if (res.ok) return data as CreateFileResponse
    if (attempt < 20 && typeof data.error === 'string' && data.error.includes('already exists')) {
      const dot = basePath.lastIndexOf('.')
      const stem = dot > 0 ? basePath.slice(0, dot) : basePath
      const ext = dot > 0 ? basePath.slice(dot) : ''
      attempt++
      filePath = `${stem}-${attempt}${ext}`
      continue
    }
    throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`)
  }
}

export default function AiAssistDock({ tree, refreshTree }: Props) {
  const [active, setActive] = useState<ActiveEditorHandle | null>(getActiveEditor())
  const activeTabPath = useEditorStore((s) => s.activeTabPath)
  const sidebarOpen = useEditorStore((s) => s.sidebarOpen)
  const openFile = useEditorStore((s) => s.openFile)
  const setSidebarOpen = useEditorStore((s) => s.setSidebarOpen)
  const toast = useToast()

  // Mobile (< lg) breakpoint — when the sidebar is open here, the user is
  // browsing the tree even if a note is technically still active underneath.
  const [isMobile, setIsMobile] = useState(false)
  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth < 1024)
    check()
    window.addEventListener('resize', check)
    return () => window.removeEventListener('resize', check)
  }, [])

  const [open, setOpen] = useState(false)
  const [customPrompt, setCustomPrompt] = useState('')
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })

  const cursorRecorder = useVoiceRecorder()
  const promptRecorder = useVoiceRecorder()
  // Two recorders for the editor flow (cursor / prompt) plus one shared for tree mode.
  const treeRecorder = useVoiceRecorder()
  const { uploadFiles } = useMediaUpload()
  const photoInputRef = useRef<HTMLInputElement | null>(null)

  // Latest tree in a ref so summary handler doesn't need to be re-bound
  // (avoids stale-closure bugs while still letting users tap quickly).
  const treeRef = useRef(tree)
  useEffect(() => {
    treeRef.current = tree
  }, [tree])

  useEffect(() => {
    return subscribeActiveEditor(setActive)
  }, [])

  // On mobile the sidebar is a full overlay, so an open sidebar means the user
  // is in tree-view context even if a tab is active underneath. Force tree mode
  // there so the mic/✨ buttons act on the tree, not the buried editor.
  const treeViewContext = isMobile && sidebarOpen
  const inEditorMode = active !== null && !treeViewContext
  // In code (CodeMirror) view with a note open there is no TipTap editor to
  // insert into; without a tree-view context, hide the dock entirely (matching
  // prior behavior). When tree-view context is on, the dock stays visible in
  // tree mode.
  const hideDock = activeTabPath !== null && active === null && !treeViewContext

  const handleAccept = useCallback(() => {
    if (phase.kind !== 'review') return
    if (active) active.onAccept(phase.result)
    setPhase({ kind: 'idle' })
  }, [phase, active])

  const handleDismiss = () => setPhase({ kind: 'idle' })

  const runEditorTransform = useCallback(
    async (key: EditorPromptKey, label: string, customText?: string) => {
      if (!active) return
      setOpen(false)
      const body = active.editor.getMarkdown()
      if (!body.trim()) return
      const promptValue = key === 'custom' ? (customText ?? customPrompt).trim() : key
      if (!promptValue) return
      setPhase({ kind: 'loading', label })
      try {
        const result = await transformContent(body, promptValue)
        setPhase({ kind: 'review', result, promptLabel: label })
      } catch (e) {
        setPhase({
          kind: 'error',
          message: e instanceof Error ? e.message : 'Network error',
        })
      }
    },
    [active, customPrompt],
  )

  const handleCursorMicClick = useCallback(async () => {
    if (cursorRecorder.recording) {
      const result = await cursorRecorder.stop()
      if (!result) return
      if (!confirmLargeRecording(result.durationMs)) return
      setPhase({ kind: 'loading', label: 'Transcribing' })
      try {
        const text = await transcribeAudio(result.blob)
        if (!text.trim()) {
          setPhase({ kind: 'error', message: 'No voice detected' })
          return
        }
        if (active) {
          active.editor.chain().focus().insertContent(text).run()
        }
        setPhase({ kind: 'idle' })
      } catch (e) {
        setPhase({
          kind: 'error',
          message: e instanceof Error ? e.message : 'Transcription failed',
        })
      }
    } else {
      await cursorRecorder.start()
    }
  }, [cursorRecorder, active])

  const handlePromptMicClick = useCallback(async () => {
    if (promptRecorder.recording) {
      const result = await promptRecorder.stop()
      if (!result) return
      if (!confirmLargeRecording(result.durationMs)) return
      try {
        const text = await transcribeAudio(result.blob)
        if (!text.trim()) {
          setPhase({ kind: 'error', message: 'No voice detected' })
          return
        }
        setCustomPrompt((prev) => (prev ? `${prev} ${text}` : text))
      } catch (e) {
        setPhase({
          kind: 'error',
          message: e instanceof Error ? e.message : 'Transcription failed',
        })
      }
    } else {
      await promptRecorder.start()
    }
  }, [promptRecorder])

  const handleVoiceNoteClick = useCallback(async () => {
    if (treeRecorder.recording) {
      const result = await treeRecorder.stop()
      if (!result) return
      if (!confirmLargeRecording(result.durationMs)) return
      setPhase({ kind: 'loading', label: 'Transcribing' })
      try {
        const text = await transcribeAudio(result.blob)
        if (!text.trim()) {
          setPhase({ kind: 'error', message: 'No voice detected' })
          return
        }
        const now = new Date()
        const stamp = timestampStamp(now)
        const titleSeed = text.split(/[.\n!?]/)[0]?.trim().slice(0, 60) || 'Voice note'
        const body = `# ${titleSeed}\n\n${text.trim()}\n`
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
  }, [treeRecorder, refreshTree, openFile, setSidebarOpen])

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
        const refs = entries.map((entry) => buildMarkdownRef(entry)).join('\n\n')
        const now = new Date()
        const stamp = timestampStamp(now)
        const body = `# Photo note\n\n${refs}\n`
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

  const runSummary = useCallback(
    async (preset: SummaryPreset) => {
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
            const r = await fetch(`/api/files?path=${encodeURIComponent(f.path)}`, {
              cache: 'no-store',
            })
            if (!r.ok) return null
            const d = (await r.json()) as FileContent
            return { path: f.path, content: d.content ?? '' }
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
    },
    [refreshTree, openFile, setSidebarOpen, toast],
  )

  const isLoading = phase.kind === 'loading'
  const cursorMicError = cursorRecorder.error
  const promptMicError = promptRecorder.error
  const treeMicError = treeRecorder.error
  const recording = inEditorMode ? cursorRecorder.recording : treeRecorder.recording

  const onMicClick = inEditorMode ? handleCursorMicClick : handleVoiceNoteClick

  if (hideDock) return null

  return (
    <>
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handlePhotoSelected}
      />
      <div className="fixed bottom-6 right-6 z-[80] flex flex-col items-end gap-2">
        {!inEditorMode && (
          <button
            className="flex items-center justify-center w-10 h-10 rounded-full bg-[var(--fg)] text-[var(--bg)] opacity-75 hover:opacity-95 disabled:opacity-30 shadow-md transition-opacity"
            onClick={() => !isLoading && photoInputRef.current?.click()}
            disabled={isLoading}
            title="Photo note (camera or gallery)"
          >
            <Camera size={18} />
          </button>
        )}

        <button
          className="flex items-center justify-center w-10 h-10 rounded-full bg-[var(--fg)] text-[var(--bg)] opacity-75 hover:opacity-95 disabled:opacity-30 shadow-md transition-opacity"
          onClick={onMicClick}
          disabled={isLoading}
          title={
            recording
              ? 'Stop recording'
              : inEditorMode
              ? 'Voice to text (insert at cursor)'
              : 'Quick voice note'
          }
        >
          {recording ? (
            <Square size={14} className="fill-red-500 text-red-500 animate-pulse" />
          ) : (
            <Mic size={18} />
          )}
        </button>

        <div className="relative">
          <button
            className="flex items-center justify-center w-10 h-10 rounded-full bg-[var(--fg)] text-[var(--bg)] opacity-75 hover:opacity-95 disabled:opacity-30 shadow-md transition-opacity"
            onClick={() => !isLoading && setOpen((o) => !o)}
            disabled={isLoading}
            title={inEditorMode ? 'AI Assistant' : 'Summarize recent notes'}
          >
            {isLoading ? (
              <Loader2 size={18} className="animate-spin" />
            ) : (
              <Sparkles size={18} />
            )}
          </button>

          {open && !isLoading && (
            <>
              <div
                className="fixed inset-0 z-[79]"
                onClick={() => setOpen(false)}
              />
              <div className="absolute bottom-12 right-0 z-[81] bg-[var(--bg)] border border-[var(--border)] rounded-lg shadow-xl min-w-[260px] py-1 overflow-hidden">
                {inEditorMode
                  ? EDITOR_PRESETS.map(({ key, label }) =>
                      key === 'custom' ? (
                        <div
                          key={key}
                          className="px-3 py-2 border-t border-[var(--border)]"
                        >
                          <div className="text-xs text-[var(--icon-muted)] mb-1.5 font-medium uppercase tracking-wide">
                            {label}
                          </div>
                          <div className="flex gap-1.5 items-center">
                            <input
                              type="text"
                              value={customPrompt}
                              onChange={(e) => setCustomPrompt(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && customPrompt.trim()) {
                                  runEditorTransform('custom', 'Custom', customPrompt.trim())
                                }
                              }}
                              placeholder="Enter your prompt…"
                              className="flex-1 text-sm px-2 py-1 rounded border border-[var(--border)] bg-[var(--bg)] text-[var(--fg)] outline-none focus:border-[var(--accent)] min-w-0"
                              autoFocus
                            />
                            <button
                              onClick={handlePromptMicClick}
                              className="flex items-center justify-center w-7 h-7 rounded border border-[var(--border)] text-[var(--icon-muted)] hover:text-[var(--fg)] hover:border-[var(--accent)] shrink-0"
                              title={
                                promptRecorder.recording
                                  ? 'Stop recording'
                                  : 'Voice to prompt'
                              }
                            >
                              {promptRecorder.recording ? (
                                <Square size={11} className="fill-red-500 text-red-500 animate-pulse" />
                              ) : (
                                <Mic size={13} />
                              )}
                            </button>
                            <button
                              onClick={() =>
                                customPrompt.trim() &&
                                runEditorTransform('custom', 'Custom', customPrompt.trim())
                              }
                              disabled={!customPrompt.trim()}
                              className="text-sm px-2.5 py-1 rounded bg-[var(--accent)] text-white disabled:opacity-40 hover:opacity-90"
                            >
                              Ask
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          key={key}
                          onClick={() => runEditorTransform(key, label)}
                          className="w-full text-left px-3 py-2 text-sm text-[var(--fg)] hover:bg-[var(--tab-hover)]"
                        >
                          {label}
                        </button>
                      ),
                    )
                  : SUMMARY_PRESETS.map((p) => (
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
          )}
        </div>
      </div>

      {(phase.kind === 'error' || cursorMicError || promptMicError || treeMicError) && (
        <div className="fixed bottom-20 right-6 z-[300] bg-red-50 border border-red-200 text-red-700 rounded-lg shadow-lg px-4 py-3 max-w-sm flex items-start gap-2">
          <span className="flex-1 text-sm">
            {phase.kind === 'error'
              ? phase.message
              : cursorMicError
              ? recorderErrorMessage(cursorMicError)
              : promptMicError
              ? recorderErrorMessage(promptMicError)
              : treeMicError
              ? recorderErrorMessage(treeMicError)
              : ''}
          </span>
          <button
            onClick={handleDismiss}
            className="text-red-400 hover:text-red-600 mt-0.5 shrink-0"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {phase.kind === 'review' && (
        <>
          <div
            className="fixed inset-0 z-[299] bg-black/20"
            onClick={handleDismiss}
          />
          <div className="fixed bottom-0 left-1/2 -translate-x-1/2 z-[300] w-full max-w-2xl bg-[var(--bg)] border border-[var(--border)] border-b-0 rounded-t-xl shadow-2xl flex flex-col max-h-[60vh]">
            <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)] shrink-0">
              <div className="flex items-center gap-2">
                <Sparkles size={14} className="text-[var(--accent)]" />
                <span className="text-sm font-medium text-[var(--fg)]">AI Suggestion</span>
                <span className="text-xs text-[var(--icon-muted)] bg-[var(--tab-hover)] px-2 py-0.5 rounded-full">
                  {phase.promptLabel}
                </span>
              </div>
              <button
                onClick={handleDismiss}
                className="text-[var(--icon-muted)] hover:text-[var(--fg)]"
              >
                <X size={16} />
              </button>
            </div>
            <div
              className="overflow-y-auto px-4 py-3"
              style={{ maxHeight: 'calc(60vh - 108px)' }}
            >
              <pre className="text-sm text-[var(--fg)] whitespace-pre-wrap font-mono leading-relaxed">
                {phase.result}
              </pre>
            </div>
            <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-[var(--border)] shrink-0">
              <button
                onClick={handleDismiss}
                className="px-3 py-1.5 text-sm rounded border border-[var(--border)] text-[var(--fg)] hover:bg-[var(--tab-hover)]"
              >
                Dismiss
              </button>
              <button
                onClick={handleAccept}
                disabled={!active}
                className="px-3 py-1.5 text-sm rounded bg-[var(--accent)] text-white hover:opacity-90 disabled:opacity-40"
              >
                Accept changes
              </button>
            </div>
          </div>
        </>
      )}
    </>
  )
}
