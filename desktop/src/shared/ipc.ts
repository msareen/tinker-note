/**
 * The IPC contract between the main process, the preload script and the
 * desktop renderer. Used by those three only; shared (web) code never imports
 * this file. Every payload is validated with zod on the receiving side, and a
 * handler also checks which frame sent it (`isTrustedSender`).
 */
import { z } from 'zod'

/** The privileged origin the app is served from. */
export const APP_HOST = 'tinker'
export const APP_ORIGIN = `app://${APP_HOST}`
export const APP_SCHEME = 'app'

export { Channels } from './channels'

/** `https://host[:port]` (http only for loopback), nothing else: no path, query or credentials. */
export const ServerUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .transform((s, ctx) => {
    let u: URL
    try {
      u = new URL(s)
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Enter a full URL such as https://notes.example.com' })
      return z.NEVER
    }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) {
      ctx.addIssue({ code: 'custom', message: 'The server must use https (http is allowed only for localhost).' })
      return z.NEVER
    }
    if (u.username || u.password) {
      ctx.addIssue({ code: 'custom', message: 'Do not put credentials in the URL.' })
      return z.NEVER
    }
    return u.origin
  })

/** The address the Connect screen offers: the hosted service, unless the user runs their own. */
export const DEFAULT_SERVER_URL = 'https://tinkernote.in'

/** `''` (use Documents/Tinker Notes) or an absolute local path; network (UNC) paths are not accepted. */
export const NotesDirSchema = z
  .string()
  .trim()
  .max(4096)
  .refine((v) => v === '' || ((/^[A-Za-z]:[\\/]/.test(v) || v.startsWith('/')) && !v.startsWith('//')), 'Enter an absolute folder path, or leave it empty for the default.')

export const SettingsSchema = z.object({
  /** The server this app is connected to. Empty string means "no server": Local mode only. */
  serverUrl: z.union([z.literal(''), ServerUrlSchema]).default(''),
  /** What the Connect screen prefills. Change it to point at a self-hosted server. */
  defaultServerUrl: ServerUrlSchema.default(DEFAULT_SERVER_URL),
  /** Folder Local mode opens when nothing else was asked for. Empty = Documents/Tinker Notes. Applies from the next start. */
  notesDir: NotesDirSchema.default(''),
  /**
   * The user ticked "Always allow" in the native terminal prompt, so terminals open without asking
   * while connected to a server. Granted only by that dialog in the main process; the page can
   * revoke it (set `false`) but never grant it (see `SettingsPatchSchema`).
   */
  terminalTrusted: z.boolean().default(false),
})
export type DesktopSettings = z.infer<typeof SettingsSchema>

export const SettingsPatchSchema = SettingsSchema.omit({ terminalTrusted: true })
  .extend({ terminalTrusted: z.literal(false) })
  .partial()
  .strict()
export type DesktopSettingsPatch = z.infer<typeof SettingsPatchSchema>

export const OpenExternalSchema = z.object({
  url: z
    .string()
    .max(4096)
    .refine((v) => {
      try {
        return new URL(v).protocol === 'https:'
      } catch {
        return false
      }
    }, 'Only https links can be opened'),
})

/** Biggest PDF or print document accepted from the page (images are inline). */
const MAX_PDF_BYTES = 60 * 1024 * 1024

/**
 * `pdf:save`: a note's PDF to save where the user chooses — `bytes` the server made, or `html`, the
 * self-contained A4 print document, which main renders itself (`main/pdf.ts`). Exactly one.
 */
export const SavePdfSchema = z
  .object({
    fileName: z.string().min(1).max(200),
    bytes: z.instanceof(Uint8Array).refine((b) => b.byteLength <= MAX_PDF_BYTES, 'PDF too large').optional(),
    html: z.string().max(MAX_PDF_BYTES).optional(),
  })
  .strict()
  .refine((v) => (v.bytes ? 1 : 0) + (v.html !== undefined ? 1 : 0) === 1, 'Give either bytes or html')
export type SavePdfRequest = z.infer<typeof SavePdfSchema>

export const AppInfoSchema = z.object({
  version: z.string(),
  platform: z.enum(['win32', 'darwin', 'linux']),
  packaged: z.boolean(),
})
export type AppInfo = z.infer<typeof AppInfoSchema>

const rel = z.string().max(4096)
const MAX_NOTE = 50 * 1024 * 1024
/** One validated envelope for every file operation of Local mode (`local:call`). */
export const LocalCallSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('tree') }),
  z.object({ op: z.literal('manifest') }),
  z.object({ op: z.literal('read'), path: rel }),
  z.object({ op: z.literal('create'), path: rel, content: z.string().max(MAX_NOTE) }),
  z.object({ op: z.literal('update'), path: rel, content: z.string().max(MAX_NOTE), mtime: z.number().finite().optional() }),
  z.object({ op: z.literal('remove'), path: rel }),
  z.object({ op: z.literal('rename'), oldPath: rel, newPath: rel }),
  z.object({ op: z.literal('mkdir'), path: rel }),
  z.object({ op: z.literal('rmdir'), path: rel }),
  z.object({ op: z.literal('copy'), items: z.array(z.object({ path: rel, type: z.enum(['file', 'folder']) })).max(500), destFolder: rel }),
  z.object({ op: z.literal('orderGet') }),
  z.object({ op: z.literal('orderSet'), folders: z.array(z.object({ folderPath: rel, order: z.array(z.string().max(1024)).max(10000) })).max(5000) }),
  z.object({ op: z.literal('pin'), path: rel, pinned: z.boolean() }),
])
export type LocalCall = z.infer<typeof LocalCallSchema>

export type LocalCallResult = { ok: true; data: unknown } | { ok: false; code: 'not-found' | 'exists' | 'conflict' | 'invalid' | 'forbidden' | 'io' | 'no-workspace'; error: string }

export interface LocalWorkspaceFolder {
  /** The folder's name in the tree (unique within the workspace). */
  label: string
  path: string
}
export interface LocalWorkspaceInfo {
  /** `folder`: one folder; `workspace`: several folders (tree paths start with a folder's label); `file`: one file. */
  kind: 'folder' | 'file' | 'workspace'
  name: string
  root: string
  file?: string
  id: string
  folders?: LocalWorkspaceFolder[]
}
export interface LocalStateInfo {
  workspace: LocalWorkspaceInfo | null
}
export interface RecentInfo {
  kind: 'folder' | 'file' | 'workspace'
  path: string
  openedAt: number
  /** For a workspace: its folders. */
  folders?: string[]
}

/** One integrated terminal, as the renderer knows it. */
export interface TerminalInfo {
  id: number
  /** Shell name, e.g. `pwsh`, `zsh`. */
  shell: string
  /** Absolute working directory it started in. */
  cwd: string
}
export type TerminalCreateResult = { ok: true; terminal: TerminalInfo } | { ok: false; error: string }

export interface AuthStateInfo {
  /** Signed in with the browser flow (an API credential held by the main process). */
  credential: { email: string } | null
  serverUrl: string
  /** Secrets survive a restart (the OS keychain is available). */
  keychain: boolean
}
export type AuthLoginResult = { ok: true; email: string; vault: boolean } | { ok: false; error: string }

/** What the preload exposes on `window.tinkerDesktop`. */
export interface TinkerDesktopApi {
  getAppInfo(): Promise<AppInfo>
  getSettings(): Promise<DesktopSettings>
  setSettings(patch: DesktopSettingsPatch): Promise<DesktopSettings>
  /** Opens the system folder picker (starting at `current` when it exists); resolves the chosen folder, or `null` if cancelled. */
  pickNotesFolder(current: string): Promise<string | null>
  openExternal(url: string): Promise<void>
  /** Runs the whole interactive update check (native dialogs: up to date / download / restart). Resolves when the user is done with it. */
  runUpdateCheck(): Promise<void>
  checkForUpdates(): Promise<{ status: 'disabled' | 'up-to-date' | 'available' | 'error'; version?: string }>
  auth: {
    getState(): Promise<AuthStateInfo>
    /** Opens the system browser; resolves when the user approved (or it failed). The page's code is delivered through `onCode`. */
    login(): Promise<AuthLoginResult>
    cancel(): Promise<void>
    logout(): Promise<{ ok: boolean; error?: string }>
    onCode(cb: (code: string) => void): () => void
  }
  local: {
    call(call: LocalCall): Promise<LocalCallResult>
    getState(): Promise<LocalStateInfo>
    /** Native pickers; resolve with the new state (workspace null when the user cancels). */
    openFolder(): Promise<LocalStateInfo>
    openFile(): Promise<LocalStateInfo>
    openRecent(index: number): Promise<LocalStateInfo>
    recents(): Promise<RecentInfo[]>
    clearRecents(): Promise<void>
    close(): Promise<LocalStateInfo>
    /** Opens the last-used folder, or the default notes folder. */
    openDefault(): Promise<LocalStateInfo>
    /** Shows a tree path (`''` = the first folder) in Explorer/Finder. */
    reveal(path: string): Promise<void>
    /** Copies a tree path's absolute location to the clipboard. */
    copyPath(path: string): Promise<boolean>
    /** Opens the operating system's terminal in a tree path's folder. */
    openSystemTerminal(path: string): Promise<boolean>
    /** Native picker: adds a folder to the workspace (the window then reloads onto it). */
    addFolder(): Promise<LocalStateInfo>
    /** Removes a folder (by its label) from a workspace of several folders. */
    removeFolder(label: string): Promise<LocalStateInfo>
    /** Subscriptions return an unsubscribe function. */
    onChanged(cb: (changed: string[]) => void): () => void
    onStateChanged(cb: (state: LocalStateInfo) => void): () => void
  }
  /** Integrated terminals (Local mode only; each runs a shell in a folder of the open location). */
  terminal: {
    /** `cwd` is a tree path (`''` = the first folder); a file means its folder. */
    create(opts: { cwd: string; cols: number; rows: number }): Promise<TerminalCreateResult>
    write(id: number, data: string): void
    resize(id: number, cols: number, rows: number): void
    kill(id: number): Promise<void>
    onData(cb: (e: { id: number; data: string }) => void): () => void
    onExit(cb: (e: { id: number; code: number }) => void): () => void
  }
  /** Asks where to save a note's PDF and writes it; resolves false when the user cancels. */
  savePdf(req: SavePdfRequest): Promise<boolean>
  onMenuCommand(cb: (id: string) => void): () => void
}

/**
 * True for a URL on the app's own origin. Compares scheme and host rather than
 * `URL#origin`: Node's WHATWG URL reports the origin of a non-special scheme
 * such as `app:` as the string "null", so `origin === APP_ORIGIN` is never true
 * in the main process.
 */
export function isAppUrl(url: string | undefined | null): boolean {
  if (!url) return false
  try {
    const u = new URL(url)
    return u.protocol === `${APP_SCHEME}:` && u.hostname === APP_HOST && !u.username && !u.password && u.port === ''
  } catch {
    return false
  }
}

/** A frame may use the IPC only if it is the app's own page. */
export function isTrustedSender(frameUrl: string | undefined | null): boolean {
  return isAppUrl(frameUrl)
}
