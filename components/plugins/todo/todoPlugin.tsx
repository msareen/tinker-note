import { useEffect, useState } from 'react'
import { dueSoon } from '@/connected-lib/src/todo'
import type { Disposable, Plugin, PluginContext, RibbonBadge, RibbonItemHandle } from '@/lib/plugins/types'
import TodoBoard from './TodoBoard'
import { createTodoModel } from './todoModel'
import { todoFolders } from './todoView'

/**
 * Todos: a board of post-it cards over notes kept in the vault's `Todos/` folder (`type: todo`
 * frontmatter). The same notes are what `tinkernote todo` and the MCP todo tools read and write
 * (`connected-lib/src/todo.ts`), and in an encrypted vault they are encrypted like any note.
 *
 * The folder is hidden from the file explorer while the plugin is on, unless the user asks to see it.
 */

const SETTINGS_KEY = 'settings'
interface TodoSettings {
  showFolderInExplorer?: boolean
}

/** The saved settings, or none. Asks for the key list first: a key never saved is a 404, which the browser logs. */
async function readSettings(ctx: PluginContext): Promise<TodoSettings> {
  if (!(await ctx.storage.keys()).includes(SETTINGS_KEY)) return {}
  return (await ctx.storage.get<TodoSettings>(SETTINGS_KEY)) ?? {}
}

/** The ribbon badge: open todos that are late or due within a day; red when any is late. */
export function dueBadge(todos: Parameters<typeof dueSoon>[0], now: Date): RibbonBadge | null {
  const { count, overdue } = dueSoon(todos, now)
  if (count === 0) return null
  const what = `${count} ${count === 1 ? 'todo' : 'todos'} due within a day`
  return { count, tone: overdue > 0 ? 'danger' : 'accent', label: overdue > 0 ? `${what}, ${overdue} late` : what }
}

/** What the plugin started that its contributions don't cover (they are disposed by the registry). */
let stopBadge: (() => void) | null = null

/**
 * Keeps the ribbon badge current from app start, not only while the board is open: loads the
 * todos once, follows note changes, and re-counts every minute (a todo becomes "due within a day"
 * by time passing, with no change to any note).
 */
function startBadge(ctx: PluginContext, model: ReturnType<typeof createTodoModel>, item: RibbonItemHandle): () => void {
  let last = ''
  const update = () => {
    const { todos, now, loaded } = model.get()
    if (!loaded) return
    const badge = dueBadge(todos, new Date(now))
    const key = JSON.stringify(badge)
    if (key === last) return
    last = key
    item.setBadge(badge)
  }
  const offModel = model.subscribe(update)
  const offNotes = ctx.notes.onChange((c) => {
    if (!c.path || c.path.startsWith(`${model.folder}/`)) model.reloadSoon()
  })
  const timer = setInterval(() => model.tick(), 60_000)
  void model.load()
  return () => {
    clearInterval(timer)
    offModel()
    offNotes.dispose()
  }
}

function SettingsSection({ ctx, apply }: { ctx: PluginContext; apply: (s: TodoSettings) => void }) {
  const folder = todoFolders(ctx.env).folder
  const [settings, setSettings] = useState<TodoSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    readSettings(ctx).then(setSettings, (e) => setError(String(e?.message ?? e)))
  }, [ctx])
  const save = async (next: TodoSettings) => {
    setSettings(next)
    apply(next)
    try {
      await ctx.storage.set(SETTINGS_KEY, next)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  return (
    <div className="flex flex-col gap-2 text-sm">
      <label className="flex items-center gap-2 cursor-pointer">
        <input
          type="checkbox"
          disabled={!settings}
          checked={!!settings?.showFolderInExplorer}
          onChange={(e) => void save({ ...settings, showFolderInExplorer: e.target.checked })}
          data-testid="todo-setting-show-folder"
        />
        Show the {folder} folder in the file explorer
      </label>
      <p className="text-xs text-[var(--icon-muted)]">Todos are notes in {folder}/. The board shows them; the explorer can too.</p>
      {error && <p className="text-xs text-[var(--color-danger,#ef4444)]">{error}</p>}
    </div>
  )
}

export const todoPlugin: Plugin = {
  manifest: {
    id: 'todo',
    name: 'Todos',
    version: '1.0.0',
    apiVersion: 1,
    description: 'A board of post-it todos with due dates, priorities, repeats and tag filters. Todos are notes in the Todos folder, so the CLI and AI agents (MCP) can use them too.',
    author: 'tinker-note',
    permissions: ['notes:read', 'notes:write', 'notes:share', 'storage'],
    // On by default: on a phone there is no marketplace to switch it on from.
    defaultEnabled: true,
  },
  activate(ctx) {
    const model = createTodoModel(ctx)
    const subscribe = (listener: (c: { path?: string }) => void) => {
      const d = ctx.notes.onChange(listener)
      return () => d.dispose()
    }

    ctx.views.add({
      id: 'board',
      title: 'Todos',
      location: 'page',
      content: { kind: 'react', render: () => <TodoBoard model={model} subscribe={subscribe} onClose={() => ctx.views.hide('board')} /> },
    })
    const ribbonItem = ctx.ribbon.add({ id: 'board', icon: 'tasks', title: 'Todos', view: 'board', order: 10, mobile: true })
    stopBadge?.()
    stopBadge = startBadge(ctx, model, ribbonItem)

    ctx.commands.add({ id: 'open', title: 'Todos: Open', run: () => ctx.views.show('board') })
    ctx.commands.add({
      id: 'new',
      title: 'Todos: New todo',
      shortcut: 'Ctrl+Alt+T',
      run: () => {
        ctx.views.show('board')
        // The board focuses its quick-add on "n"; after it mounts, focus it directly.
        setTimeout(() => (document.querySelector('[data-testid="todo-quick-add"]') as HTMLInputElement | null)?.focus(), 50)
      },
    })
    ctx.commands.add({
      id: 'clear-completed',
      title: 'Todos: Clear completed',
      run: async () => {
        await model.load()
        await model.archiveDone()
      },
    })

    // Keep Todos/ out of the explorer unless the user wants it there.
    let hidden: Disposable | null = null
    const apply = (s: TodoSettings) => {
      try {
        if (s.showFolderInExplorer) {
          hidden?.dispose()
          hidden = null
        } else if (!hidden) {
          hidden = ctx.explorer.hide(model.folder)
        }
      } catch {
        /* the plugin was switched off meanwhile: its contributions are already gone */
      }
    }
    apply({})
    readSettings(ctx).then(apply, () => undefined)
    ctx.settings.add({ id: 'settings', title: 'Todos', render: () => <SettingsSection ctx={ctx} apply={apply} /> })

    // "Open in Todos" on a todo note (seen when the folder is shown, or from search).
    ctx.fileActions.add((target) =>
      target.type === 'file' && target.path.startsWith(`${model.folder}/`) && target.path.endsWith('.md')
        ? [{ id: 'todo.open-board', label: 'Open in Todos', run: () => ctx.views.show('board') }]
        : [],
    )
  },
  deactivate() {
    stopBadge?.()
    stopBadge = null
  },
}
