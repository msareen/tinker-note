import { useEffect, useLayoutEffect, useRef } from 'react'
import { ChevronDown, Plus, SquareTerminal, Trash2, X } from 'lucide-react'
import '@xterm/xterm/css/xterm.css'
import { useBottomPanelStore } from '@/store/bottomPanelStore'
import { ensureTerminal, killTerminal, newTerminal, sessions, useTerminalStore } from './terminalStore'

/** The integrated terminals: a panel under the editor with one tab per shell. */
export default function TerminalPanel() {
  const { tabs, active, error, setActive, clearError } = useTerminalStore()
  const height = useBottomPanelStore((s) => s.height)
  const setOpen = useBottomPanelStore((s) => s.setOpen)
  const body = useRef<HTMLDivElement>(null)

  // The view may be shown by something that only opens the panel (the ribbon button): start a shell.
  useEffect(() => {
    ensureTerminal()
  }, [])

  // Show the active terminal: attach its element once, open xterm into it, then fit and focus.
  useLayoutEffect(() => {
    const host = body.current
    if (!host || active === null) return
    const s = sessions.get(active)
    if (!s) return
    for (const other of sessions.values()) other.el.style.display = other === s ? '' : 'none'
    if (!s.el.parentElement) host.appendChild(s.el)
    if (!s.opened) {
      s.term.open(s.el)
      s.opened = true
    }
    requestAnimationFrame(() => {
      try {
        s.fit.fit()
      } catch {
        /* not laid out yet */
      }
      s.term.focus()
    })
  }, [active, height, tabs.length])

  // Keep the active terminal sized to the panel (window resizes, sidebar drags).
  useEffect(() => {
    const host = body.current
    if (!host) return
    const ro = new ResizeObserver(() => {
      const s = active !== null ? sessions.get(active) : undefined
      if (s?.opened && host.clientHeight > 0) {
        try {
          s.fit.fit()
        } catch {
          /* hidden */
        }
      }
    })
    ro.observe(host)
    return () => ro.disconnect()
  }, [active])

  const btn = 'p-1 rounded text-[var(--icon)] hover:text-[var(--fg)] hover:bg-[var(--tab-hover)]'
  return (
    <div data-testid="terminal-panel" aria-label="Terminal" className="flex flex-col flex-1 min-h-0">
      <div className="flex items-center gap-1 px-2 h-9 shrink-0 border-b border-[var(--border)]">
        <span className="text-[10px] font-semibold uppercase tracking-widest text-[var(--muted)] mr-2">Terminal</span>
        <div role="tablist" className="flex items-center gap-0.5 min-w-0 flex-1 overflow-x-auto">
          {tabs.map((t) => (
            <div
              key={t.id}
              role="tab"
              aria-selected={t.id === active}
              data-testid="terminal-tab"
              onClick={() => setActive(t.id)}
              className={`group flex items-center gap-1.5 shrink-0 pl-2 pr-1 h-7 rounded-md text-xs cursor-pointer ${
                t.id === active ? 'bg-[var(--bg)] text-[var(--fg)] ring-1 ring-[var(--border)]' : 'text-[var(--icon)] hover:bg-[var(--tab-hover)]'
              }`}
            >
              <SquareTerminal size={13} className="shrink-0" />
              <span className="truncate max-w-[180px]">{t.title}</span>
              <button
                type="button"
                title="Kill terminal"
                aria-label={`Kill ${t.title}`}
                onClick={(e) => {
                  e.stopPropagation()
                  void killTerminal(t.id)
                }}
                className="p-0.5 rounded opacity-50 group-hover:opacity-100 hover:bg-[var(--tab-hover)]"
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
        <button type="button" className={btn} title="New Terminal (Ctrl+Shift+`)" data-testid="terminal-new" onClick={() => void newTerminal()}>
          <Plus size={15} />
        </button>
        <button type="button" className={btn} title="Kill Terminal" onClick={() => void killTerminal()} disabled={active === null}>
          <Trash2 size={14} />
        </button>
        <button type="button" className={btn} title="Hide Panel (Ctrl+`)" onClick={() => setOpen(false)}>
          <ChevronDown size={15} />
        </button>
      </div>
      {error && (
        <div className="flex items-center gap-2 px-3 py-1.5 text-xs text-danger border-b border-[var(--border)]" role="alert">
          <span className="flex-1">{error}</span>
          <button type="button" className={btn} onClick={clearError} aria-label="Dismiss">
            <X size={12} />
          </button>
        </div>
      )}
      <div ref={body} data-testid="terminal-body" className="flex-1 min-h-0 px-2 pt-1 pb-1 overflow-hidden" />
    </div>
  )
}
