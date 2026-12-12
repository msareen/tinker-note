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

/** xterm's own ANSI colours assume a dark background; yellow, white and cyan are unreadable on a light one. */
const ANSI_DARK = {
  black: '#3b3846', red: '#f2777a', green: '#8fd18f', yellow: '#e6c875', blue: '#7aa7f2', magenta: '#c9a0f2', cyan: '#6fd0d6', white: '#d9d6e4',
  brightBlack: '#6f6a86', brightRed: '#ff9a9c', brightGreen: '#a9e6a9', brightYellow: '#f5dc95', brightBlue: '#9bbdf8', brightMagenta: '#dcbcf8', brightCyan: '#92e2e7', brightWhite: '#ffffff',
}
/** At least 4.5:1 contrast on the app's light backgrounds (white, lavender, sepia). */
const ANSI_LIGHT = {
  black: '#2b2838', red: '#a01c15', green: '#145f28', yellow: '#7a4f00', blue: '#1b4aa8', magenta: '#7a3399', cyan: '#0a5e69', white: '#4a4560',
  brightBlack: '#504b63', brightRed: '#a8231d', brightGreen: '#17692f', brightYellow: '#7d5200', brightBlue: '#1f50b0', brightMagenta: '#7f3a9f', brightCyan: '#0a626d', brightWhite: '#2e2b3a',
}

/** Relative luminance of a `#rgb` / `#rrggbb` colour (0 = black, 1 = white); unknown formats count as dark. */
export function luminance(color: string): number {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (!m) return 0
  const hex = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1]
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function terminalTheme(bg: string, fg: string, accent: string): ITheme {
  const light = luminance(bg) > 0.4
  return {
    ...(light ? ANSI_LIGHT : ANSI_DARK),
    background: bg,
    foreground: fg,
    cursor: accent,
    cursorAccent: bg,
    selectionBackground: `${accent}${light ? '33' : '55'}`,
  }
}

function theme(): ITheme {
  return terminalTheme(css('--sidebar-bg', '#1b1723'), css('--fg', '#e8e6f0'), css('--accent', '#8b74f9'))
}

let watchingTheme = false
/** The app theme is a class on <html>; follow it so open terminals change with it. */
function watchTheme() {
  if (watchingTheme) return
  watchingTheme = true
  new MutationObserver(() => {
    const t = theme()
    for (const s of sessions.values()) s.term.options.theme = t
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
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
    // A safety net for colours a program picks itself (256-colour/truecolour output): nudge unreadable ones.
    minimumContrastRatio: 4.5,
  })
  watchTheme()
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
