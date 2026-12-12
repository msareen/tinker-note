import { create } from 'zustand'
import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import type { PluginContext } from '@/lib/plugins/types'

export interface TerminalTab {
  id: number
  /** e.g. `pwsh — Notes` */
  title: string
}

interface TerminalState {
  tabs: TerminalTab[]
  active: number | null
  error: string | null
  setActive: (id: number) => void
  clearError: () => void
}

/** Whether the panel is open and height live in the shared bottom panel; this store is only the shells. */
export const useTerminalStore = create<TerminalState>((set) => ({
  tabs: [],
  active: null,
  error: null,
  setActive: (active) => set({ active }),
  clearError: () => set({ error: null }),
}))

/**
 * The terminal's own view, as the plugin context lends it (`ctx.views`). Bound while the plugin is
 * active; before that (or after) nothing is shown and showing is a no-op.
 */
let views: PluginContext['views'] | null = null
export function bindTerminalViews(v: PluginContext['views'] | null): void {
  views = v
}
const PANEL = 'panel'
const showPanel = () => views?.show(PANEL)
const hidePanel = () => views?.hide(PANEL)
/** The terminal is what the bottom panel is showing. */
const terminalIsShown = () => views?.isShown(PANEL) ?? false
/** Hides the terminal panel (its own header button). */
export const hideTerminal = hidePanel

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
  const { tabs: before, active: wasActive } = useTerminalStore.getState()
  const tabs = before.filter((t) => t.id !== id)
  useTerminalStore.setState({ tabs, active: wasActive === id ? (tabs[tabs.length - 1]?.id ?? null) : wasActive })
  // Closing the last shell closes the panel (as in VS Code), when it is the terminal being shown.
  if (tabs.length === 0 && terminalIsShown()) hidePanel()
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
    useTerminalStore.setState({ error: res.error })
    showPanel()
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
  useTerminalStore.setState((st) => ({ tabs: [...st.tabs, { id, title: `${shell} — ${folder}` }], active: id, error: null }))
  showPanel()
}

export async function killTerminal(id: number | null = useTerminalStore.getState().active): Promise<void> {
  if (id === null) return
  await window.tinkerDesktop.terminal.kill(id)
  dispose(id)
}

/** Ctrl+`: show/hide the panel, starting a terminal if there is none (as in VS Code). */
export function toggleTerminal(): void {
  if (terminalIsShown()) return hidePanel()
  if (useTerminalStore.getState().tabs.length === 0) void newTerminal()
  else showPanel()
}

let starting = false
/**
 * Called when the terminal view appears (e.g. from its ribbon button, which only shows the view):
 * makes sure there is a shell to look at. A failed start leaves its error showing instead of retrying.
 */
export function ensureTerminal(): void {
  const { tabs, error } = useTerminalStore.getState()
  if (tabs.length > 0 || error || starting) return
  starting = true
  void newTerminal().finally(() => {
    starting = false
  })
}

/** Kills every shell (the plugin was switched off, or its requirements stopped holding). */
export async function killAllTerminals(): Promise<void> {
  await Promise.all(useTerminalStore.getState().tabs.map((t) => killTerminal(t.id)))
}
