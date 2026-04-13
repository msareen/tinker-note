'use client'

import { useState, useCallback } from 'react'
import type { Editor } from '@tiptap/react'
import { Sparkles, Loader2, X } from 'lucide-react'

type PromptKey = 'proofread' | 'format_and_proofread' | 'custom'

const PRESETS: { key: PromptKey; label: string }[] = [
  { key: 'proofread', label: 'Proofread' },
  { key: 'format_and_proofread', label: 'Format & Proofread' },
  { key: 'custom', label: 'Custom prompt...' },
]

type Phase =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'review'; result: string; promptLabel: string }
  | { kind: 'error'; message: string }

interface Props {
  editor: Editor
  onAccept: (resultMarkdown: string) => void
}

export default function AiAssistButton({ editor, onAccept }: Props) {
  const [open, setOpen] = useState(false)
  const [customPrompt, setCustomPrompt] = useState('')
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })

  const runTransform = useCallback(
    async (promptKey: PromptKey, label: string, customText?: string) => {
      setOpen(false)
      const body = editor.getMarkdown()
      if (!body.trim()) return

      const promptValue =
        promptKey === 'custom' ? (customText ?? customPrompt).trim() : promptKey
      if (!promptValue) return

      setPhase({ kind: 'loading' })

      try {
        const res = await fetch('/api/ai/transform', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: body, prompt: promptValue }),
        })
        const data = await res.json()
        if (!res.ok) {
          setPhase({ kind: 'error', message: data.error ?? 'Unknown error' })
          return
        }
        setPhase({ kind: 'review', result: data.result, promptLabel: label })
      } catch (e: unknown) {
        setPhase({
          kind: 'error',
          message: e instanceof Error ? e.message : 'Network error',
        })
      }
    },
    [editor, customPrompt],
  )

  const handleAccept = useCallback(() => {
    if (phase.kind !== 'review') return
    onAccept(phase.result)
    setPhase({ kind: 'idle' })
  }, [phase, onAccept])

  const handleDismiss = () => setPhase({ kind: 'idle' })

  const isLoading = phase.kind === 'loading'

  return (
    <>
      {/* Floating trigger button */}
      <div className="fixed bottom-6 right-6 z-[80]">
        <button
          className="flex items-center justify-center w-10 h-10 rounded-full bg-[var(--fg)] text-[var(--bg)] opacity-75 hover:opacity-95 disabled:opacity-30 shadow-md transition-opacity"
          onClick={() => !isLoading && setOpen((o) => !o)}
          disabled={isLoading}
          title="AI Assistant"
        >
          {isLoading ? (
            <Loader2 size={18} className="animate-spin" />
          ) : (
            <Sparkles size={18} />
          )}
        </button>

        {/* Prompt picker popover */}
        {open && !isLoading && (
          <>
            <div
              className="fixed inset-0 z-[79]"
              onClick={() => setOpen(false)}
            />
            <div className="absolute bottom-12 right-0 z-[81] bg-[var(--bg)] border border-[var(--border)] rounded-lg shadow-xl min-w-[220px] py-1 overflow-hidden">
              {PRESETS.map(({ key, label }) =>
                key === 'custom' ? (
                  <div
                    key={key}
                    className="px-3 py-2 border-t border-[var(--border)]"
                  >
                    <div className="text-xs text-[var(--icon-muted)] mb-1.5 font-medium uppercase tracking-wide">
                      {label}
                    </div>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={customPrompt}
                        onChange={(e) => setCustomPrompt(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && customPrompt.trim()) {
                            runTransform('custom', 'Custom', customPrompt.trim())
                          }
                        }}
                        placeholder="Enter your prompt…"
                        className="flex-1 text-sm px-2 py-1 rounded border border-[var(--border)] bg-[var(--bg)] text-[var(--fg)] outline-none focus:border-[var(--accent)] min-w-0"
                        autoFocus
                      />
                      <button
                        onClick={() =>
                          customPrompt.trim() &&
                          runTransform('custom', 'Custom', customPrompt.trim())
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
                    onClick={() => runTransform(key, label)}
                    className="w-full text-left px-3 py-2 text-sm text-[var(--fg)] hover:bg-[var(--tab-hover)]"
                  >
                    {label}
                  </button>
                ),
              )}
            </div>
          </>
        )}
      </div>

      {/* Error toast */}
      {phase.kind === 'error' && (
        <div className="fixed bottom-20 right-6 z-[300] bg-red-50 border border-red-200 text-red-700 rounded-lg shadow-lg px-4 py-3 max-w-sm flex items-start gap-2">
          <span className="flex-1 text-sm">{phase.message}</span>
          <button onClick={handleDismiss} className="text-red-400 hover:text-red-600 mt-0.5 shrink-0">
            <X size={14} />
          </button>
        </div>
      )}

      {/* Result review panel */}
      {phase.kind === 'review' && (
        <>
          <div
            className="fixed inset-0 z-[299] bg-black/20"
            onClick={handleDismiss}
          />
          <div className="fixed bottom-0 left-1/2 -translate-x-1/2 z-[300] w-full max-w-2xl bg-[var(--bg)] border border-[var(--border)] border-b-0 rounded-t-xl shadow-2xl flex flex-col max-h-[60vh]">
            {/* Header */}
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

            {/* Preview */}
            <div className="flex-1 overflow-y-auto min-h-0 px-4 py-3">
              <pre className="text-sm text-[var(--fg)] whitespace-pre-wrap font-mono leading-relaxed">
                {phase.result.length > 800
                  ? phase.result.slice(0, 800) + '\n…'
                  : phase.result}
              </pre>
            </div>

            {/* Actions */}
            <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-[var(--border)] shrink-0">
              <button
                onClick={handleDismiss}
                className="px-3 py-1.5 text-sm rounded border border-[var(--border)] text-[var(--fg)] hover:bg-[var(--tab-hover)]"
              >
                Dismiss
              </button>
              <button
                onClick={handleAccept}
                className="px-3 py-1.5 text-sm rounded bg-[var(--accent)] text-white hover:opacity-90"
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
