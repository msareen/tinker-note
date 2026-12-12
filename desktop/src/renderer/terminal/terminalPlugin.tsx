import type { Plugin } from '@/lib/plugins/types'
import TerminalPanel from './TerminalPanel'
import { bindTerminalViews, killAllTerminals, killTerminal, newTerminal, toggleTerminal } from './terminalStore'

let offMenu: (() => void) | null = null

/**
 * The integrated terminal as a plugin: a ribbon button and a bottom-panel view, with VS Code's keys
 * (Ctrl+` toggles, Ctrl+Shift+` adds a terminal) as commands. It needs a shell on this computer, so
 * it is offered only in the desktop app. In Local mode a shell starts inside the open folders; while
 * connected to a server it starts in the home folder, after the main process has asked the user to confirm.
 */
export const terminalPlugin: Plugin = {
  manifest: {
    id: 'terminal',
    name: 'Terminal',
    version: '1.0.0',
    apiVersion: 1,
    description: 'Integrated terminals in the folders of your local notes.',
    requires: { host: 'desktop' },
    permissions: ['host:terminal'],
  },
  activate(ctx) {
    bindTerminalViews(ctx.views)
    ctx.views.add({ id: 'panel', title: 'Terminal', location: 'bottom', content: { kind: 'react', render: () => <TerminalPanel /> } })
    ctx.ribbon.add({ id: 'toggle', icon: 'terminal', title: 'Terminal (Ctrl+`)', view: 'panel', order: 50 })
    ctx.commands.add({ id: 'toggle', title: 'Terminal: Toggle Panel', shortcut: 'Ctrl+`', run: toggleTerminal })
    ctx.commands.add({ id: 'new', title: 'Terminal: New Terminal', shortcut: 'Ctrl+Shift+`', run: () => newTerminal() })
    ctx.commands.add({ id: 'kill', title: 'Terminal: Kill Active Terminal', run: () => killTerminal() })
    // The system terminal opens in a local notes folder, so it exists only in Local mode.
    const local = ctx.env.mode === 'local'
    if (local) ctx.commands.add({ id: 'system', title: 'Terminal: Open System Terminal', run: () => void window.tinkerDesktop.local.openSystemTerminal('') })

    // The native Terminal menu sends these; they do the same as the commands above.
    offMenu = window.tinkerDesktop.onMenuCommand((id) => {
      if (id === 'terminal-new') void newTerminal()
      else if (id === 'terminal-toggle') toggleTerminal()
      else if (id === 'terminal-kill') void killTerminal()
      else if (id === 'terminal-system' && local) void window.tinkerDesktop.local.openSystemTerminal('')
    })
  },
  deactivate() {
    bindTerminalViews(null)
    offMenu?.()
    offMenu = null
    void killAllTerminals()
  },
}
