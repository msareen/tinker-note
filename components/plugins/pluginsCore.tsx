import type { Plugin } from '@/lib/plugins/types'
import { usePageStore } from '@/store/pageStore'

/**
 * The marketplace's own entry points, as a core plugin: the Plugins button at the bottom of the
 * ribbon and a command to open the page. Unlike the plugins in the marketplace it is host-owned
 * (it opens a host page through `store/pageStore`), so it is not on the plugin boundary list
 * (`lib/plugins/boundary.test.ts`), and it never appears in the marketplace as something to remove.
 */
export const pluginsCorePlugin: Plugin = {
  manifest: {
    id: 'plugins',
    name: 'Plugins',
    version: '1.0.0',
    apiVersion: 1,
    core: true,
    description: 'Browse and manage plugins.',
  },
  activate(ctx) {
    const open = () => usePageStore.getState().toggle('marketplace')
    ctx.ribbon.add({ id: 'marketplace', icon: 'puzzle', title: 'Plugins', group: 'bottom', order: 10, onSelect: open })
    ctx.commands.add({ id: 'open-marketplace', title: 'Plugins: Open Marketplace', run: () => usePageStore.getState().open('marketplace') })
  },
}
