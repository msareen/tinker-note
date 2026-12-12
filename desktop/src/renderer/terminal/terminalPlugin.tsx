import type { Plugin } from '@/lib/plugins/types'
import TerminalPanel from './TerminalPanel'
import { killAllTerminals, killTerminal, newTerminal, toggleTerminal } from './terminalStore'

let offMenu: (() => void) | null = null

/**
 * The integrated terminal as a plugin: a ribbon button and a bottom-panel view, with VS Code's keys
 * (Ctrl+` toggles, Ctrl+Shift+` adds a terminal) as commands. It needs a shell on this computer, so
 * it is offered only in the desktop app's Local mode, where every shell starts inside the open folders.
 */
export const terminalPlugin: Plugin = {
  manifest: {
    id: 'terminal',
    name: 'Terminal',
    version: '1.0.0',
    apiVersion: 1,
    description: 'Integrated terminals in the folders of your local notes.',
    requires: { host: 'desktop', mode: 'local' },
    permissions: ['host:terminal'],
  },
  activate(ctx) {
    ctx.views.add({ id: 'panel', title: 'Terminal', location: 'bottom', content: { kind: 'react', render: () => <TerminalPanel /> } })
    ctx.ribbon.add({ id: 'toggle', icon: 'terminal', title: 'Terminal (Ctrl+`)', view: 'panel', order: 50 })
    ctx.commands.add({ id: 'toggle', title: 'Terminal: Toggle Panel', shortcut: 'Ctrl+`', run: toggleTerminal })
    ctx.commands.add({ id: 'new', title: 'Terminal: New Terminal', shortcut: 'Ctrl+Shift+`', run: () => newTerminal() })
    ctx.commands.add({ id: 'kill', title: 'Terminal: Kill Active Terminal', run: () => killTerminal() })
    ctx.commands.add({ id: 'system', title: 'Terminal: Open System Terminal', run: () => void window.tinkerDesktop.local.openSystemTerminal('') })

    // The native Terminal menu sends these; they do the same as the commands above.
    offMenu = window.tinkerDesktop.onMenuCommand((id) => {
      if (id === 'terminal-new') void newTerminal()
      else if (id === 'terminal-toggle') toggleTerminal()
      else if (id === 'terminal-kill') void killTerminal()
      else if (id === 'terminal-system') void window.tinkerDesktop.local.openSystemTerminal('')
    })
  },
  deactivate() {
    offMenu?.()
    offMenu = null
    void killAllTerminals()
  },
}
