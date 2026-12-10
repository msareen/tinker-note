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

/**
 * One button of the activity ribbon, the narrow icon strip at the window's left edge
 * (as in VS Code). The desktop shell uses it to show which mode the app is in.
 */
export interface ActivityItem {
  id: string
  /** Which built-in icon to draw; shared code owns the icon set. */
  icon: 'cloud' | 'disk'
  /** Tooltip and accessible name. */
  title: string
  /** The item for the mode the app is in now: drawn highlighted, clicking it does nothing. */
  active: boolean
  onSelect: () => void | Promise<void>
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
  sidebarPanes: SidebarPane[]
  menuCommands: MenuCommand[]
  fileOpenHandlers: FileOpenHandler[]
  settingsSections: SettingsSection[]
  /** Activity ribbon items; empty or undefined draws no ribbon (the web app). */
  activityItems?: ActivityItem[]
  /**
   * A full-width row at the top of the file explorer, above its toolbar: the desktop app's
   * Local mode shows the open folder there, with a menu to open another. Undefined draws nothing.
   */
  explorerHeader?: () => ReactNode
  /** Extra actions for a file or folder, e.g. "Show in File Explorer" on desktop. */
  fileActions?: (target: FileActionTarget) => FileAction[]
  /**
   * Where a new note or folder goes when the user didn't pick a folder (`''` = the top). A desktop
   * workspace of several folders has no top-level files, so it names its first folder.
   */
  newItemParent?: () => string
  /** A panel under the editor (the desktop's integrated terminals). */
  bottomPanel?: () => ReactNode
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

/** The folder a new note/folder goes in when none was chosen. */
export function defaultNewParent(): string {
  return current.newItemParent?.() ?? ''
}

/** `name` inside the default folder for new items. */
export function inDefaultFolder(name: string): string {
  const parent = defaultNewParent()
  return parent ? `${parent}/${name}` : name
}
