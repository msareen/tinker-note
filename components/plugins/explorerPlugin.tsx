import ExplorerView from '@/components/Sidebar/ExplorerView'
import type { Plugin } from '@/lib/plugins/types'

/** The file explorer, as a core plugin: always on, first in the ribbon. */
export const EXPLORER_VIEW_ID = 'explorer.files'

export const explorerPlugin: Plugin = {
  manifest: {
    id: 'explorer',
    name: 'Explorer',
    version: '1.0.0',
    apiVersion: 1,
    description: 'Browse and organise your notes.',
    core: true,
  },
  activate(ctx) {
    ctx.views.add({
      id: 'files',
      title: 'Explorer',
      location: 'sidebar',
      order: 0,
      content: { kind: 'react', render: () => <ExplorerView /> },
    })
    ctx.ribbon.add({ id: 'files', icon: 'files', title: 'Explorer', shortTitle: 'Notes', view: 'files', order: 0, mobile: true })
  },
}
