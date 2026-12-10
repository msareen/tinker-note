import { useEffect, useLayoutEffect, useRef } from 'react'
import { ChevronDown, Plus, SquareTerminal, Trash2, X } from 'lucide-react'
import '@xterm/xterm/css/xterm.css'
import { killTerminal, newTerminal, sessions, toggleTerminal, useTerminalStore } from './terminalStore'

const MIN_HEIGHT = 120

/** VS Code's terminal keys: Ctrl+` toggles the panel, Ctrl+Shift+` opens a new terminal (Ctrl on macOS too). */
function useTerminalKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.metaKey || e.code !== 'Backquote') return
      e.preventDefault()
      e.stopPropagation()
      if (e.shiftKey) void newTerminal()
      else toggleTerminal()
    }
    // Capture phase: the keys must work while a terminal (which eats keystrokes) has focus.
    window.addEventListener('keydown', onKey, true)
    const off = window.tinkerDesktop.onMenuCommand((id) => {
      if (id === 'terminal-new') void newTerminal()
      else if (id === 'terminal-toggle') toggleTerminal()
      else if (id === 'terminal-kill') void killTerminal()
      else if (id === 'terminal-system') void window.tinkerDesktop.local.openSystemTerminal('')
    })
    return () => {
      window.removeEventListener('keydown', onKey, true)
      off()
    }
  }, [])
}

/** The integrated terminals: a panel under the editor with one tab per shell. */
export default function TerminalPanel() {
  useTerminalKeys()
  const { open, tabs, active, height, error, setOpen, setActive, setHeight, clearError } = useTerminalStore()
  const body = useRef<HTMLDivElement>(null)

  // Show the active terminal: attach its element once, open xterm into it, then fit and focus.
  useLayoutEffect(() => {
    const host = body.current
    if (!open || !host || active === null) return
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
  }, [open, active, height, tabs.length])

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
  }, [active, open])

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault()
    const startY = e.clientY
    const startH = height
    const move = (ev: MouseEvent) => setHeight(Math.min(Math.round(window.innerHeight * 0.75), Math.max(MIN_HEIGHT, startH + (startY - ev.clientY))))
    const up = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', up)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  if (!open) return null
  const btn = 'p-1 rounded text-[var(--icon)] hover:text-[var(--fg)] hover:bg-[var(--tab-hover)]'
  return (
    <section
      data-testid="terminal-panel"
      aria-label="Terminal"
      className="relative flex flex-col shrink-0 border-t border-[var(--border)] bg-[var(--sidebar-bg)]"
      style={{ height }}
    >
      <div className="absolute -top-1 left-0 right-0 h-2 cursor-row-resize z-10" onMouseDown={startResize} />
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
    </section>
  )
}
