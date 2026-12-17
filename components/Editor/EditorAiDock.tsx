'use client'

import { useState, useCallback, useEffect } from 'react'
import { backend } from '@/lib/activeBackend'
import { Sparkles, Loader2, X, Mic, Square } from 'lucide-react'
import { isSilentRecording, useVoiceRecorder } from '@/hooks/useVoiceRecorder'
import { useEditorStore } from '@/store/editorStore'
import {
  getActiveEditor,
  subscribeActiveEditor,
  type ActiveEditorHandle,
} from '@/lib/activeEditor'
import {
  type Phase,
  confirmLargeRecording,
  recorderErrorMessage,
  transcribeAudio,
  transformContent,
  MIN_RECORDING_MS,
} from '@/lib/aiDockShared'
import { getFilenameFromContent } from '@/lib/appShellUtils'
import { renameDoc } from '@/lib/docCache'
import { Presence } from '@/lib/presence'

type EditorPromptKey = 'proofread' | 'format_and_proofread' | 'auto_rename' | 'custom'

interface EditorPreset {
  key: EditorPromptKey
  label: string
}

const EDITOR_PRESETS: EditorPreset[] = [
  { key: 'proofread', label: 'Proofread' },
  { key: 'format_and_proofread', label: 'Format & Proofread' },
  { key: 'auto_rename', label: 'Auto Rename' },
  { key: 'custom', label: 'Custom prompt...' },
]

interface Props {
  onTreeRefresh?: () => void
  saveNow: () => Promise<void>
}

export default function EditorAiDock({ onTreeRefresh, saveNow }: Props) {
  const [active, setActive] = useState<ActiveEditorHandle | null>(getActiveEditor())
  const activeTabPath = useEditorStore((s) => s.activeTabPath)
  const sidebarOpen = useEditorStore((s) => s.sidebarOpen)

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

  useEffect(() => subscribeActiveEditor(setActive), [])

  // Hide on mobile when sidebar overlay covers the editor, and when no TipTap
  // editor is mounted (e.g., code view, no tab open).
  const hidden = active === null || activeTabPath === null || (isMobile && sidebarOpen)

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

  const runAutoRename = useCallback(async () => {
    if (!active || !activeTabPath) return
    setOpen(false)

    const content = active.editor.getMarkdown()
    if (!content.trim()) {
      setPhase({ kind: 'error', message: 'Not enough content to generate a filename.' })
      return
    }

    const parts = activeTabPath.split('/')
    const dir = parts.length > 1 ? parts.slice(0, -1).join('/') : ''

    setPhase({ kind: 'loading', label: 'Generating name' })

    // Flush any pending debounced save so the old path can't ghost-resurrect after rename
    await saveNow()

    // Send first 100 words to Gemini — enough context, avoids large payloads
    const first100Words = content.trim().split(/\s+/).slice(0, 100).join(' ')
    let base: string
    try {
      const suggestion = await transformContent(first100Words, 'generate_filename')
      base = suggestion
        .trim()
        .replace(/\.md$/i, '')
        .toLowerCase()
        .replace(/\s+/g, '-')
        .replace(/[^a-z0-9-]/g, '')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 40)
    } catch {
      // AI unavailable — fall back to first-5-words slug
      base = getFilenameFromContent(content)
    }

    if (!base || base === 'untitled') {
      setPhase({ kind: 'error', message: 'Not enough content to generate a filename.' })
      return
    }

    const oldPath = activeTabPath
    let attempt = 0
    while (true) {
      const suffix = attempt === 0 ? '' : `-${attempt + 1}`
      const newPath = dir ? `${dir}/${base}${suffix}.md` : `${base}${suffix}.md`

      if (newPath === oldPath) {
        setPhase({ kind: 'idle' })
        return
      }

      try {
        const res = await backend().rename(oldPath, newPath)
        if (!res.ok) {
          const msg: string = res.error
          if (attempt < 9 && msg.toLowerCase().includes('already exists')) {
            attempt++
            continue
          }
          throw new Error(msg)
        }
        await renameDoc(oldPath, newPath)
        useEditorStore.getState().renameTab(oldPath, newPath)
        onTreeRefresh?.()
        setPhase({ kind: 'idle' })
        return
      } catch (e) {
        setPhase({ kind: 'error', message: e instanceof Error ? e.message : 'Rename failed' })
        return
      }
    }
  }, [active, activeTabPath, onTreeRefresh, saveNow])

  const handleCursorMicClick = useCallback(async () => {
    if (cursorRecorder.recording) {
      const result = await cursorRecorder.stop()
      if (!result) return
      if (result.durationMs < MIN_RECORDING_MS || !result.blob.size) {
        setPhase({ kind: 'error', message: 'Recording too short — discarded.' })
        return
      }
      if (isSilentRecording(result)) {
        setPhase({ kind: 'error', message: 'No voice detected.' })
        return
      }
      if (!confirmLargeRecording(result.durationMs)) return
      setPhase({ kind: 'loading', label: 'Transcribing' })
      try {
        const text = await transcribeAudio(result.blob)
        const cleaned = text.trim()
        if (cleaned.length < 2) {
          setPhase({ kind: 'error', message: 'No voice detected.' })
          return
        }
        if (active) {
          active.editor.chain().focus().insertContent(cleaned).run()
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
      if (result.durationMs < MIN_RECORDING_MS || !result.blob.size) {
        setPhase({ kind: 'error', message: 'Recording too short — discarded.' })
        return
      }
      if (isSilentRecording(result)) {
        setPhase({ kind: 'error', message: 'No voice detected.' })
        return
      }
      if (!confirmLargeRecording(result.durationMs)) return
      try {
        const text = await transcribeAudio(result.blob)
        const cleaned = text.trim()
        if (cleaned.length < 2) {
          setPhase({ kind: 'error', message: 'No voice detected.' })
          return
        }
        setCustomPrompt((prev) => (prev ? `${prev} ${cleaned}` : cleaned))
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

  if (hidden) return null

  const isLoading = phase.kind === 'loading'
  const cursorMicError = cursorRecorder.error
  const promptMicError = promptRecorder.error

  return (
    <>
      <div className="fixed bottom-6 right-6 z-[80] flex flex-col items-end gap-2">
        <button
          className="flex items-center justify-center w-10 h-10 rounded-full bg-[var(--fg)] text-[var(--bg)] opacity-75 hover:opacity-95 disabled:opacity-30 shadow-md transition-opacity"
          onClick={handleCursorMicClick}
          disabled={isLoading}
          title={cursorRecorder.recording ? 'Stop recording' : 'Voice to text (insert at cursor)'}
        >
          {cursorRecorder.recording ? (
            <Square size={14} className="fill-danger text-danger animate-pulse" />
          ) : (
            <Mic size={18} />
          )}
        </button>

        <div className="relative">
          <button
            className="flex items-center justify-center w-10 h-10 rounded-full bg-[var(--fg)] text-[var(--bg)] opacity-75 hover:opacity-95 disabled:opacity-30 shadow-md transition-opacity"
            onClick={() => !isLoading && setOpen((o) => !o)}
            disabled={isLoading}
            title="AI Assistant"
          >
            {isLoading ? <Loader2 size={18} className="animate-spin" /> : <Sparkles size={18} />}
          </button>

          <Presence show={open && !isLoading}>{() => (
            <>
              <div className="fixed inset-0 z-[79]" onClick={() => setOpen(false)} />
              <div className="anim-menu-up absolute bottom-12 right-0 z-[81] bg-[var(--bg)] border border-[var(--border)] rounded-lg shadow-xl min-w-[260px] py-1 overflow-hidden">
                {EDITOR_PRESETS.map(({ key, label }) =>
                  key === 'custom' ? (
                    <div key={key} className="px-3 py-2 border-t border-[var(--border)]">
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
                          className="flex-1 text-sm px-2 py-1 rounded-sm border border-[var(--border)] bg-[var(--bg)] text-[var(--fg)] outline-hidden focus:border-[var(--accent)] min-w-0"
                          autoFocus
                        />
                        <button
                          onClick={handlePromptMicClick}
                          className="flex items-center justify-center w-7 h-7 rounded-sm border border-[var(--border)] text-[var(--icon-muted)] hover:text-[var(--fg)] hover:border-[var(--accent)] shrink-0"
                          title={promptRecorder.recording ? 'Stop recording' : 'Voice to prompt'}
                        >
                          {promptRecorder.recording ? (
                            <Square size={11} className="fill-danger text-danger animate-pulse" />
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
                          className="text-sm px-2.5 py-1 rounded-sm bg-[var(--accent)] text-[var(--accent-fg)] disabled:opacity-40 hover:opacity-90"
                        >
                          Ask
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      key={key}
                      onClick={() => key === 'auto_rename' ? runAutoRename() : runEditorTransform(key, label)}
                      className="w-full text-left px-3 py-2 text-sm text-[var(--fg)] hover:bg-[var(--tab-hover)]"
                    >
                      {label}
                    </button>
                  ),
                )}
              </div>
            </>
          )}</Presence>
        </div>
      </div>

      <Presence show={phase.kind === 'error' || !!cursorMicError || !!promptMicError}>{() => (
        <div className="anim-rise fixed bottom-20 right-6 z-[300] bg-danger/10 border border-danger/30 text-danger rounded-lg shadow-lg px-4 py-3 max-w-sm flex items-start gap-2">
          <span className="flex-1 text-sm">
            {phase.kind === 'error'
              ? phase.message
              : cursorMicError
              ? recorderErrorMessage(cursorMicError)
              : promptMicError
              ? recorderErrorMessage(promptMicError)
              : ''}
          </span>
          <button
            onClick={handleDismiss}
            className="text-danger hover:text-danger mt-0.5 shrink-0"
          >
            <X size={14} />
          </button>
        </div>
      )}</Presence>

      <Presence value={phase.kind === 'review' && phase}>{(phase) => (
        <>
          <div className="anim-backdrop fixed inset-0 z-[299] bg-black/20" onClick={handleDismiss} />
          <div className="anim-sheet fixed bottom-0 left-1/2 -translate-x-1/2 z-[300] w-full max-w-2xl bg-[var(--bg)] border border-[var(--border)] border-b-0 rounded-t-xl shadow-2xl flex flex-col max-h-[60vh]">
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
                className="px-3 py-1.5 text-sm rounded-sm border border-[var(--border)] text-[var(--fg)] hover:bg-[var(--tab-hover)]"
              >
                Dismiss
              </button>
              <button
                onClick={handleAccept}
                disabled={!active}
                className="px-3 py-1.5 text-sm rounded-sm bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 disabled:opacity-40"
              >
                Accept changes
              </button>
            </div>
          </div>
        </>
      )}</Presence>
    </>
  )
}
