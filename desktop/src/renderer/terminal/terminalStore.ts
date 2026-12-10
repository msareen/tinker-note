import { create } from 'zustand'
import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'

export interface TerminalTab {
  id: number
  /** e.g. `pwsh — Notes` */
  title: string
}

interface TerminalState {
  open: boolean
  tabs: TerminalTab[]
  active: number | null
  height: number
  error: string | null
  setOpen: (open: boolean) => void
  setActive: (id: number) => void
  setHeight: (h: number) => void
  clearError: () => void
}

const HEIGHT_KEY = 'terminal-panel-height'

export const useTerminalStore = create<TerminalState>((set) => ({
  open: false,
  tabs: [],
  active: null,
  height: Number(localStorage.getItem(HEIGHT_KEY)) || 260,
  error: null,
  setOpen: (open) => set({ open }),
  setActive: (active) => set({ active, open: true }),
  setHeight: (height) => {
    localStorage.setItem(HEIGHT_KEY, String(Math.round(height)))
    set({ height })
  },
  clearError: () => set({ error: null }),
}))

/** The live xterm instances, outside React so switching tabs or re-rendering never loses scrollback. */
export interface TerminalSession {
  term: Terminal
  fit: FitAddon
  el: HTMLDivElement
  opened: boolean
}
export const sessions = new Map<number, TerminalSession>()

const css = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback

function theme(): ITheme {
  const bg = css('--sidebar-bg', '#1b1723')
  const fg = css('--fg', '#e8e6f0')
  const accent = css('--accent', '#8b74f9')
  return { background: bg, foreground: fg, cursor: accent, cursorAccent: bg, selectionBackground: `${accent}55` }
}

/**
 * Text in the platform's code font; prompt icons (oh-my-posh, Starship, Powerlevel10k) from whichever
 * Nerd Font is installed, since the browser falls back font by font for each glyph it can't draw.
 */
const FONT_FAMILY = [
  '"Cascadia Mono"', 'Consolas', '"SF Mono"', 'Menlo', '"DejaVu Sans Mono"',
  '"CaskaydiaCove Nerd Font Mono"', '"CaskaydiaMono Nerd Font Mono"', '"MesloLGS NF"', '"MesloLGM Nerd Font Mono"',
  '"JetBrainsMono Nerd Font Mono"', '"FiraCode Nerd Font Mono"', '"Hack Nerd Font Mono"', '"0xProto Nerd Font Mono"',
  '"CodeNewRoman Nerd Font Mono"', '"Symbols Nerd Font Mono"', 'monospace',
].join(', ')

let wired = false
/** One subscription for all terminals: output goes to its xterm; an exited shell closes its tab, as in VS Code. */
function wire() {
  if (wired) return
  wired = true
  window.tinkerDesktop.terminal.onData(({ id, data }) => sessions.get(id)?.term.write(data))
  window.tinkerDesktop.terminal.onExit(({ id }) => dispose(id))
}

function dispose(id: number) {
  const s = sessions.get(id)
  sessions.delete(id)
  s?.term.dispose()
  s?.el.remove()
  useTerminalStore.setState((st) => {
    const tabs = st.tabs.filter((t) => t.id !== id)
    const active = st.active === id ? (tabs[tabs.length - 1]?.id ?? null) : st.active
    return { tabs, active, open: tabs.length > 0 && st.open }
  })
}

/** Opens a new terminal tab in a tree path's folder (`''` = the first folder of the location). */
export async function newTerminal(cwd = ''): Promise<void> {
  wire()
  const term = new Terminal({
    fontFamily: FONT_FAMILY,
    fontSize: 13,
    cursorBlink: true,
    scrollback: 5000,
    theme: theme(),
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  const res = await window.tinkerDesktop.terminal.create({ cwd, cols: 80, rows: 24 })
  if (!res.ok) {
    term.dispose()
    useTerminalStore.setState({ error: res.error, open: true })
    return
  }
  const { id, shell, cwd: dir } = res.terminal
  const el = document.createElement('div')
  el.className = 'h-full w-full'
  el.dataset.terminalId = String(id)
  sessions.set(id, { term, fit, el, opened: false })
  term.onData((d) => window.tinkerDesktop.terminal.write(id, d))
  term.onResize(({ cols, rows }) => window.tinkerDesktop.terminal.resize(id, cols, rows))
  const folder = dir.split(/[\\/]/).filter(Boolean).pop() ?? dir
  useTerminalStore.setState((st) => ({ tabs: [...st.tabs, { id, title: `${shell} — ${folder}` }], active: id, open: true, error: null }))
}

export async function killTerminal(id: number | null = useTerminalStore.getState().active): Promise<void> {
  if (id === null) return
  await window.tinkerDesktop.terminal.kill(id)
  dispose(id)
}

/** Ctrl+`: show/hide the panel, starting a terminal if there is none (as in VS Code). */
export function toggleTerminal(): void {
  const st = useTerminalStore.getState()
  if (st.open) return st.setOpen(false)
  if (st.tabs.length === 0) void newTerminal()
  else st.setOpen(true)
}
