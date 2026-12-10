'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { checkEditEligibility } from '@/lib/html/eligibility'
import { buildRenderCopy } from '@/lib/html/renderCopy'
import { domToEdited, patchSource, type DomLike } from '@/lib/html/patch'
import { resolveMediaForRender, type MediaResolution } from '@/lib/html/mediaResolve'

/** Ctrl/Cmd combinations the frame keeps for itself: they edit text. */
const EDITING_KEYS = new Set(['a', 'b', 'c', 'i', 'u', 'v', 'x', 'y', 'z'])

interface Props {
  content: string
  /** `rendered` is read-only; `edit` makes the page editable in place. Source mode is `EditorPane`. */
  mode: 'rendered' | 'edit'
  onChange: (content: string) => void
  /** Called when edit mode is wanted but refused, with the reasons to show. */
  onEditRefused?: (reasons: string[]) => void
  darkMode?: boolean
}

/**
 * Shows an HTML note in a sandboxed frame. The frame has no `allow-scripts`, so
 * nothing in the document can run; the render copy also carries a CSP and has
 * its hazards removed (`lib/html/renderCopy.ts`). In `edit` mode the frame is
 * `allow-same-origin` (still without scripts) so the app can make the body
 * editable and read it back; edits are written into the original source by
 * `patchSource`, which leaves everything untouched byte-identical.
 */
export default function HtmlPane({ content, mode, onChange, onEditRefused, darkMode = false }: Props) {
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const sourceRef = useRef(content)
  const lastEmitted = useRef<string | null>(null)
  const [media, setMedia] = useState<MediaResolution | null>(null)
  const [error, setError] = useState<string | null>(null)

  const eligibility = useMemo(() => (mode === 'edit' ? checkEditEligibility(content) : null), [mode, content])
  const editing = mode === 'edit' && eligibility?.eligible === true

  useEffect(() => {
    if (mode === 'edit' && eligibility && !eligibility.eligible) onEditRefused?.(eligibility.reasons.map((r) => r.message))
  }, [mode, eligibility, onEditRefused])

  // Our own edits come back through `content`; the frame must not be rebuilt for them (it would
  // reload under the caret). `renderedSource` only moves when the content changed from outside.
  const renderedSource = useRef(content)
  if (content !== lastEmitted.current) renderedSource.current = content
  sourceRef.current = content

  useEffect(() => {
    let cancelled = false
    let current: MediaResolution | null = null
    resolveMediaForRender(content).then((m) => {
      if (cancelled) return m.dispose()
      current = m
      setMedia(m)
    })
    return () => {
      cancelled = true
      current?.dispose()
    }
    // Re-resolve only when the set of references changes, not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content.match(/media:\/\/[^\s"'()<>,]+|\/api\/media\?path=[^\s"'()<>,]+/g)?.join('|') ?? ''])

  const frameSource = renderedSource.current
  const srcDoc = useMemo(
    () => buildRenderCopy(frameSource, { mode: editing ? 'edit' : 'view', resolveUrl: media?.resolve, forceLight: !darkMode }),
    [frameSource, editing, media, darkMode],
  )

  useEffect(() => {
    if (!editing) return
    const frame = iframeRef.current
    if (!frame) return
    const attach = () => {
      const doc = frame.contentDocument
      if (!doc?.body) return
      // designMode, not a contenteditable attribute: an attribute on <body> would show up as an
      // edit and make the patcher rewrite the whole body instead of just the changed text.
      doc.designMode = 'on'
      const onInput = () => {
        const result = patchSource(sourceRef.current, domToEdited(doc.body as unknown as DomLike))
        if (!result.ok) {
          setError(result.reason)
          return
        }
        setError(null)
        if (result.source !== sourceRef.current) {
          lastEmitted.current = result.source
          onChange(result.source)
        }
      }
      // On the document, not the body: under designMode the editing host is the root, so the
      // input event is not guaranteed to target (or pass through) <body>.
      doc.addEventListener('input', onInput)
      // The frame is its own document, so the app's global shortcuts (Ctrl+S, Ctrl+P, …) never see
      // keystrokes typed in it. Forward the ones that aren't editing commands to the app.
      doc.addEventListener('keydown', (e) => {
        if (!(e.ctrlKey || e.metaKey) || EDITING_KEYS.has(e.key.toLowerCase())) return
        e.preventDefault()
        window.dispatchEvent(new KeyboardEvent('keydown', { key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey, bubbles: true, cancelable: true }))
      })
      // Links must not navigate the editing frame.
      doc.addEventListener('click', (e) => {
        if ((e.target as HTMLElement | null)?.closest?.('a')) e.preventDefault()
      })
    }
    frame.addEventListener('load', attach)
    if (frame.contentDocument?.readyState === 'complete') attach()
    return () => frame.removeEventListener('load', attach)
  }, [editing, srcDoc, onChange])

  return (
    <div className="flex flex-col flex-1 overflow-hidden">
      {mode === 'edit' && eligibility && !eligibility.eligible && (
        <div role="status" data-testid="html-edit-refused" className="px-4 py-2 text-xs border-b border-[var(--border)] bg-[var(--tab-hover)] text-[var(--fg)]">
          {eligibility.reasons.map((r) => r.message).join(' ')}
        </div>
      )}
      {error && (
        <div role="alert" data-testid="html-edit-error" className="px-4 py-2 text-xs border-b border-[var(--border)] text-red-500">
          {error}
        </div>
      )}
      <iframe
        ref={iframeRef}
        title="HTML note"
        data-testid="html-frame"
        // No allow-scripts, ever. Same-origin is added only while editing, to reach the body.
        // Rendered mode allows popups so the render copy's external links (target=_blank,
        // noopener) open as ordinary tabs; nothing in the frame can script a popup.
        sandbox={editing ? 'allow-same-origin' : 'allow-popups allow-popups-to-escape-sandbox'}
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
        className="flex-1 w-full border-0 bg-white"
      />
    </div>
  )
}
