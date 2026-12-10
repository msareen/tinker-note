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

export interface SidebarPane {
  id: string
  title: string
  render: () => ReactNode
}

export interface MenuCommand {
  id: string
  label: string
  /** Accelerator in the app's own notation, e.g. `Ctrl+Shift+O`. */
  shortcut?: string
  run: () => void | Promise<void>
}

export interface FileOpenHandler {
  /** Return true when this handler took the file (the app then skips its default). */
  handle: (path: string) => boolean | Promise<boolean>
}

export interface SettingsSection {
  id: string
  title: string
  render: () => ReactNode
}

export interface ImagePasteDefaults {
  /** Today's behaviour: upload through the active backend and insert each result at the cursor. */
  upload: (files: File[]) => Promise<MediaEntry[]>
  /** Inserts an already-stored attachment at the cursor (for a handler that stores files itself). */
  insert: (entry: MediaEntry) => void
}

export interface AppHost {
  name: string
  /** Extra backends this host offers (e.g. a local folder), beyond the default HTTP one. */
  backends: NotesBackend[]
  sidebarPanes: SidebarPane[]
  menuCommands: MenuCommand[]
  fileOpenHandlers: FileOpenHandler[]
  settingsSections: SettingsSection[]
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
}

export const webHost: AppHost = {
  name: 'web',
  backends: [],
  sidebarPanes: [],
  menuCommands: [],
  fileOpenHandlers: [],
  settingsSections: [],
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
