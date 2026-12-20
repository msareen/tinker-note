/**
 * `AppHost`: the seam a shell (the web build today, the Electron desktop app
 * later) plugs into. Shared code asks the host for anything that is shell
 * specific; it never imports a shell, and a shell never forks shared code.
 *
 * The default host does nothing extra, so the web app behaves exactly as it
 * always has. A shell registers its own with `setHost()` before the app mounts.
 */
import type { ReactNode } from 'react'
import type { MediaEntry } from '@/types/api'
import type { NotesBackend } from '@/lib/backend/types'
import type { Plugin } from '@/lib/plugins/types'

export interface FileOpenHandler {
  /** Return true when this handler took the file (the app then skips its default). */
  handle: (path: string) => boolean | Promise<boolean>
}

export interface ImagePasteDefaults {
  /** Today's behaviour: upload through the active backend and insert each result at the cursor. */
  upload: (files: File[]) => Promise<MediaEntry[]>
  /** Inserts an already-stored attachment at the cursor (for a handler that stores files itself). */
  insert: (entry: MediaEntry) => void
}

/** An extra action on a file or folder (right-click in the tree, the note's ⋯ menu). */
export interface FileAction {
  id: string
  label: string
  run: () => void | Promise<void>
}

/** What a file action applies to: a tree path (`''` = the top of the tree). */
export interface FileActionTarget {
  path: string
  type: 'file' | 'folder'
}

export interface AppHost {
  name: string
  /** Extra backends this host offers (e.g. a local folder), beyond the default HTTP one. */
  backends: NotesBackend[]
  /**
   * Plugins this shell adds on top of the built-in ones: ribbon buttons, settings sections,
   * file actions and commands all go through the plugin registry (`lib/plugins/`).
   */
  plugins?: Plugin[]
  fileOpenHandlers: FileOpenHandler[]
  /**
   * A full-width row at the top of the file explorer, above its toolbar: the desktop app's
   * Local mode shows the open folder there, with a menu to open another. Undefined draws nothing.
   */
  explorerHeader?: () => ReactNode
  /**
   * Where a new note or folder goes when the user didn't pick a folder (`''` = the top). A desktop
   * workspace of several folders has no top-level files, so it names its first folder.
   */
  newItemParent?: () => string
  /** Window/tab title for the open note; undefined keeps the app's own. */
  titleProvider?: (state: { path: string | null; dirty: boolean }) => string | undefined
  /**
   * Handles pasted images/audio/video. Undefined means "upload and insert",
   * exactly what the web app has always done.
   */
  imagePasteHandler?: (files: File[], defaults: ImagePasteDefaults) => void | Promise<void>
  /**
   * Asks the user for a line of text (rename, link URL). Undefined uses the browser's
   * `prompt()`, which some shells (Electron) do not implement. Resolves null on cancel.
   */
  promptText?: (message: string, defaultValue?: string) => Promise<string | null>
  /**
   * Saves a PDF of a note where the user chooses (a native Save dialog): `bytes` the server already
   * made, or `html`, the self-contained A4 print document, for the shell to render itself (an
   * end-to-end vault, Local mode, a server without Chromium). Resolves false when cancelled.
   * Undefined (the web): the server's PDF is downloaded, and without one the print dialog opens.
   */
  savePdf?: (req: { fileName: string; bytes?: Uint8Array<ArrayBuffer>; html?: string }) => Promise<boolean>
}

export const webHost: AppHost = {
  name: 'web',
  backends: [],
  fileOpenHandlers: [],
}

let current: AppHost = webHost

export function getHost(): AppHost {
  return current
}

export function setHost(host: AppHost): void {
  current = host
}

/** A text prompt that works in every shell. */
export async function promptText(message: string, defaultValue?: string): Promise<string | null> {
  const custom = current.promptText
  if (custom) return custom(message, defaultValue)
  return prompt(message, defaultValue)
}

/** Pastes go to the host's handler when it has one, otherwise to the default upload. */
export async function handlePastedFiles(files: File[], defaults: ImagePasteDefaults): Promise<void> {
  const custom = current.imagePasteHandler
  if (custom) {
    await custom(files, defaults)
    return
  }
  await defaults.upload(files)
}

/** The folder a new note/folder goes in when none was chosen. */
export function defaultNewParent(): string {
  return current.newItemParent?.() ?? ''
}

/** `name` inside the default folder for new items. */
export function inDefaultFolder(name: string): string {
  const parent = defaultNewParent()
  return parent ? `${parent}/${name}` : name
}
