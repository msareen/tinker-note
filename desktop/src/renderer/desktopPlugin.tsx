import type { ComponentProps } from 'react'
import type { FileAction, FileActionTarget } from '@/src/host'
import type { Plugin } from '@/lib/plugins/types'
import type { LocalWorkspaceInfo } from '../shared/ipc'
import DesktopSection from './DesktopSection'
import LocalSection from './local/LocalSection'
import { newTerminal } from './terminal/terminalStore'

/** The Local-mode actions on a file or folder (tree right-click, the note's ⋯ menu). */
function localFileActions(ws: LocalWorkspaceInfo, platform: string) {
  const reveal = platform === 'darwin' ? 'Reveal in Finder' : platform === 'win32' ? 'Show in File Explorer' : 'Show in File Manager'
  const local = window.tinkerDesktop.local
  return (t: FileActionTarget): FileAction[] => {
    const actions: FileAction[] = [
      { id: 'reveal', label: reveal, run: () => local.reveal(t.path) },
      { id: 'copy-path', label: 'Copy Path', run: () => void local.copyPath(t.path) },
      { id: 'terminal', label: 'Open in Integrated Terminal', run: () => newTerminal(t.path) },
      { id: 'system-terminal', label: 'Open in System Terminal', run: () => void local.openSystemTerminal(t.path) },
    ]
    // A top-level folder of a workspace of several folders can be taken out of it (its files stay on disk).
    if (ws.kind === 'workspace' && t.type === 'folder' && ws.folders?.some((f) => f.label === t.path)) {
      actions.push({ id: 'remove-folder', label: 'Remove Folder from Workspace', run: () => void local.removeFolder(t.path) })
    }
    return actions
  }
}

export interface DesktopShellOptions {
  /** The open Local workspace, or null when connected to a server. */
  ws: LocalWorkspaceInfo | null
  /** Host part of the configured server URL, when there is one. */
  serverHost: string | null
  platform: string
  local: ComponentProps<typeof LocalSection>['state']
}

/**
 * Everything the desktop shell adds to the app, as one core plugin (always on):
 * the Online/Local mode buttons, the Desktop and Local-files settings, and the file actions.
 *
 * Switching mode goes through the main process, which navigates the window (and lets an
 * unsaved-changes guard veto it), so the buttons never need to change in place.
 */
export function desktopShellPlugin({ ws, serverHost, platform, local }: DesktopShellOptions): Plugin {
  return {
    manifest: { id: 'desktop', name: 'Desktop', version: '1.0.0', apiVersion: 1, core: true, requires: { host: 'desktop' } },
    activate(ctx) {
      ctx.ribbon.add({
        id: 'online',
        icon: 'cloud',
        active: !ws,
        title: ws
          ? (serverHost ? `Online: switch to ${serverHost}` : 'Online: connect to a server…')
          : `Online: ${serverHost ?? 'server'}`,
        onSelect: async () => { await window.tinkerDesktop.local.close() },
      })
      ctx.ribbon.add({
        id: 'local',
        icon: 'disk',
        active: !!ws,
        title: ws ? `Local: ${ws.name}` : 'Local: switch to the notes on this computer',
        onSelect: async () => { await window.tinkerDesktop.local.openDefault() },
      })
      if (ws) {
        ctx.settings.add({ id: 'local', title: 'Local files', render: () => <LocalSection state={local} /> })
        // Where a file lives, and terminals there: every file and folder of the local notes.
        ctx.fileActions.add(localFileActions(ws, platform))
      }
      ctx.settings.add({ id: 'desktop', title: 'Desktop', render: () => <DesktopSection /> })
    },
  }
}
