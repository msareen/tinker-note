import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { PluginError, checkAvailability, validateManifest } from './availability'
import {
  registerPlugin,
  resetPluginRegistry,
  selectCommands,
  selectFileActions,
  selectRibbon,
  selectView,
  selectViews,
  setDisabledPlugins,
  setPluginEnabled,
  setPluginEnvironment,
  usePluginStore,
} from './registry'
import type { RibbonItemHandle, Plugin, PluginContext, PluginEnvironment, PluginManifest } from './types'

const web: PluginEnvironment = { host: 'web', mode: 'connected', capabilities: ['search', 'vault'] }
const desktopLocal: PluginEnvironment = { host: 'desktop', mode: 'local', capabilities: [] }

function manifest(id: string, extra: Partial<PluginManifest> = {}): PluginManifest {
  return { id, name: id, version: '1.0.0', apiVersion: 1, ...extra }
}

function plugin(id: string, activate: (ctx: PluginContext) => void | Promise<void> = () => {}, extra: Partial<PluginManifest> = {}): Plugin {
  return { manifest: manifest(id, extra), activate }
}

const state = () => usePluginStore.getState()
const status = (id: string) => state().records[id]?.status

let errors: ReturnType<typeof spyOn>
beforeEach(() => {
  errors = spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  await resetPluginRegistry()
  errors.mockRestore()
})

describe('manifest validation', () => {
  test('accepts a well-formed manifest', () => {
    expect(() => validateManifest(manifest('tasks'))).not.toThrow()
  })

  test.each(['', 'A', 'a', '1tasks', 'has space', 'under_score', 'x'.repeat(41)])('rejects id %p', (id) => {
    expect(() => validateManifest(manifest(id))).toThrow(PluginError)
  })

  test('rejects a missing name/version and an unsupported api version', () => {
    expect(() => validateManifest(manifest('tasks', { name: ' ' }))).toThrow(/no name/)
    expect(() => validateManifest(manifest('tasks', { version: '' }))).toThrow(/no version/)
    expect(() => validateManifest({ ...manifest('tasks'), apiVersion: 2 as 1 })).toThrow(/API version/)
  })
})

describe('availability', () => {
  test('no requirements is always available', () => {
    expect(checkAvailability(undefined, web)).toEqual({ ok: true })
  })

  test('host, mode and capabilities each gate, with a readable reason', () => {
    expect(checkAvailability({ host: 'desktop' }, web)).toEqual({ ok: false, reason: 'Needs the desktop app' })
    expect(checkAvailability({ mode: 'local' }, web)).toMatchObject({ ok: false })
    expect(checkAvailability({ capabilities: ['recycle'] }, web)).toMatchObject({ ok: false })
    expect(checkAvailability({ host: 'desktop', mode: 'local' }, desktopLocal)).toEqual({ ok: true })
    expect(checkAvailability({ capabilities: ['vault'] }, web)).toEqual({ ok: true })
  })
})

describe('registration and activation', () => {
  test('a plugin waits for the environment, then activates', async () => {
    let activated = 0
    await registerPlugin(plugin('tasks', () => void activated++))
    expect(status('tasks')).toBe('inactive')
    expect(activated).toBe(0)

    await setPluginEnvironment(web)
    expect(status('tasks')).toBe('active')
    expect(activated).toBe(1)
  })

  test('a duplicate id and an invalid manifest are refused', async () => {
    await registerPlugin(plugin('tasks'))
    expect(() => registerPlugin(plugin('tasks'))).toThrow(/already registered/)
    expect(() => registerPlugin(plugin('Bad Id'))).toThrow(PluginError)
  })

  test('contributions are qualified by plugin id, so two plugins can use the same local id', async () => {
    await setPluginEnvironment(web)
    const add = (ctx: PluginContext) => {
      ctx.views.add({ id: 'main', title: 'Main', location: 'sidebar', content: { kind: 'react', render: () => null } })
      ctx.commands.add({ id: 'open', title: 'Open', run: () => {} })
    }
    await registerPlugin(plugin('alpha', add))
    await registerPlugin(plugin('beta', add))
    expect(state().views.map((v) => v.qualifiedId).sort()).toEqual(['alpha.main', 'beta.main'])
    expect(selectCommands(state()).map((c) => c.qualifiedId)).toEqual(['alpha.open', 'beta.open'])
  })

  test('a ribbon item resolves its view to the same plugin', async () => {
    await setPluginEnvironment(web)
    await registerPlugin(
      plugin('tasks', (ctx) => {
        ctx.views.add({ id: 'list', title: 'Tasks', location: 'sidebar', content: { kind: 'react', render: () => null } })
        ctx.ribbon.add({ id: 'btn', icon: 'check', title: 'Tasks', view: 'list' })
      }),
    )
    const item = selectRibbon(state(), 'top')[0]
    expect(item.qualifiedId).toBe('tasks.btn')
    expect(item.view).toBe('tasks.list')
    expect(selectView(state(), item.view!)?.title).toBe('Tasks')
  })

  test('a ribbon badge is set, replaced and cleared, and goes with the item', async () => {
    await setPluginEnvironment(web)
    let handle: RibbonItemHandle | null = null
    await registerPlugin(
      plugin('badged', (ctx) => {
        handle = ctx.ribbon.add({ id: 'btn', icon: 'check', title: 'Badged' })
      }),
    )
    const badge = () => selectRibbon(state(), 'top').find((i) => i.qualifiedId === 'badged.btn')?.badge
    expect(badge()).toBeUndefined()
    handle!.setBadge({ count: 3, tone: 'danger', label: '3 late' })
    expect(badge()).toEqual({ count: 3, tone: 'danger', label: '3 late' })
    handle!.setBadge({ count: 0 })
    expect(badge()).toBeUndefined()
    handle!.setBadge({ count: 1 })
    handle!.dispose() // removed by id, though the badge replaced the stored item
    expect(selectRibbon(state(), 'top').some((i) => i.qualifiedId === 'badged.btn')).toBe(false)
    handle!.setBadge({ count: 2 }) // after dispose: nothing comes back
    expect(selectRibbon(state(), 'top').some((i) => i.qualifiedId === 'badged.btn')).toBe(false)
  })

  test('registering the same local id twice in one plugin is an error that fails activation', async () => {
    await setPluginEnvironment(web)
    await registerPlugin(
      plugin('dupe', (ctx) => {
        ctx.commands.add({ id: 'x', title: 'X', run: () => {} })
        ctx.commands.add({ id: 'x', title: 'X again', run: () => {} })
      }),
    )
    expect(status('dupe')).toBe('error')
    expect(state().records.dupe.error).toMatch(/already registered/)
    expect(state().commands).toHaveLength(0) // the first one was rolled back too
  })
})

describe('ordering', () => {
  test('ribbon items sort by group, then order, then id', async () => {
    await setPluginEnvironment(web)
    await registerPlugin(
      plugin('multi', (ctx) => {
        ctx.ribbon.add({ id: 'c', icon: 'i', title: 'C', order: 20 })
        ctx.ribbon.add({ id: 'a', icon: 'i', title: 'A', order: 10 })
        ctx.ribbon.add({ id: 'b', icon: 'i', title: 'B' }) // default order 100
        ctx.ribbon.add({ id: 'z', icon: 'i', title: 'Z', group: 'bottom' })
        ctx.ribbon.add({ id: 'a2', icon: 'i', title: 'A2', order: 10 })
      }),
    )
    expect(selectRibbon(state(), 'top').map((i) => i.id)).toEqual(['a', 'a2', 'c', 'b'])
    expect(selectRibbon(state(), 'bottom').map((i) => i.id)).toEqual(['z'])
  })

  test('views are listed per location', async () => {
    await setPluginEnvironment(web)
    await registerPlugin(
      plugin('views-plugin', (ctx) => {
        ctx.views.add({ id: 's', title: 'S', location: 'sidebar', content: { kind: 'react', render: () => null } })
        ctx.views.add({ id: 'b', title: 'B', location: 'bottom', content: { kind: 'react', render: () => null } })
      }),
    )
    expect(selectViews(state(), 'sidebar').map((v) => v.id)).toEqual(['s'])
    expect(selectViews(state(), 'bottom').map((v) => v.id)).toEqual(['b'])
  })
})

describe('requires gating', () => {
  test('an unavailable plugin is listed with a reason and contributes nothing', async () => {
    await setPluginEnvironment(web)
    let activated = false
    await registerPlugin(
      plugin('terminal', (ctx) => {
        activated = true
        ctx.commands.add({ id: 'toggle', title: 'Toggle', run: () => {} })
      }, { requires: { host: 'desktop' } }),
    )
    expect(activated).toBe(false)
    expect(status('terminal')).toBe('unavailable')
    expect(state().records.terminal.reason).toBe('Needs the desktop app')
    expect(state().commands).toHaveLength(0)
  })

  test('changing the environment activates and deactivates plugins', async () => {
    let deactivated = 0
    const p = plugin('terminal', (ctx) => void ctx.commands.add({ id: 'toggle', title: 'T', run: () => {} }), {
      requires: { host: 'desktop', mode: 'local' },
    })
    p.deactivate = () => void deactivated++
    await setPluginEnvironment(desktopLocal)
    await registerPlugin(p)
    expect(status('terminal')).toBe('active')
    expect(state().commands).toHaveLength(1)

    // Switching to Online mode: the plugin's requirement no longer holds.
    await setPluginEnvironment({ host: 'desktop', mode: 'connected', capabilities: ['vault'] })
    expect(status('terminal')).toBe('unavailable')
    expect(state().commands).toHaveLength(0)
    expect(deactivated).toBe(1)

    await setPluginEnvironment(desktopLocal)
    expect(status('terminal')).toBe('active')
    expect(state().commands).toHaveLength(1)
  })
})

describe('disable and enable', () => {
  test('disabling removes contributions at once; enabling restores them', async () => {
    await setPluginEnvironment(web)
    await registerPlugin(
      plugin('tasks', (ctx) => {
        ctx.ribbon.add({ id: 'btn', icon: 'i', title: 'Tasks' })
        ctx.settings.add({ id: 's', title: 'Tasks', render: () => null })
        ctx.fileActions.add(() => [])
      }),
    )
    expect(state().ribbon).toHaveLength(1)
    expect(state().settings).toHaveLength(1)
    expect(state().fileActions).toHaveLength(1)

    await setPluginEnabled('tasks', false)
    expect(status('tasks')).toBe('disabled')
    expect(state().ribbon).toHaveLength(0)
    expect(state().settings).toHaveLength(0)
    expect(state().fileActions).toHaveLength(0)

    await setPluginEnabled('tasks', true)
    expect(status('tasks')).toBe('active')
    expect(state().ribbon).toHaveLength(1)
  })

  test('the saved disabled list applies to plugins registered later', async () => {
    await setPluginEnvironment(web)
    await setDisabledPlugins(['tasks'])
    await registerPlugin(plugin('tasks'))
    expect(status('tasks')).toBe('disabled')
    await setDisabledPlugins([])
    expect(status('tasks')).toBe('active')
  })

  test('a core plugin cannot be disabled, even from a saved list', async () => {
    await setPluginEnvironment(web)
    await registerPlugin(plugin('explorer', () => {}, { core: true }))
    expect(() => setPluginEnabled('explorer', false)).toThrow(/core plugin/)
    await setDisabledPlugins(['explorer'])
    expect(status('explorer')).toBe('active')
  })

  test('rapid enable/disable/enable ends active with exactly one set of contributions', async () => {
    await setPluginEnvironment(web)
    await registerPlugin(plugin('tasks', async (ctx) => {
      await Promise.resolve()
      ctx.ribbon.add({ id: 'btn', icon: 'i', title: 'Tasks' })
    }))
    const a = setPluginEnabled('tasks', false)
    const b = setPluginEnabled('tasks', true)
    const c = setPluginEnabled('tasks', false)
    const d = setPluginEnabled('tasks', true)
    await Promise.all([a, b, c, d])
    expect(status('tasks')).toBe('active')
    expect(state().ribbon).toHaveLength(1)
  })

  test('an unknown id is an error', () => {
    expect(() => setPluginEnabled('nope', true)).toThrow(/Unknown plugin/)
  })
})

describe('file actions', () => {
  test('providers from every active plugin are asked for the target, and vanish when disabled', async () => {
    await setPluginEnvironment(web)
    await registerPlugin(plugin('first', (ctx) => void ctx.fileActions.add((t) => [{ id: 'a', label: `A ${t.path}`, run: () => {} }])))
    await registerPlugin(plugin('second', (ctx) => void ctx.fileActions.add((t) => (t.type === 'file' ? [{ id: 'b', label: 'B', run: () => {} }] : []))))

    const file = selectFileActions(state().fileActions, { path: 'x.md', type: 'file' })
    expect(file.map((a) => a.id)).toEqual(['a', 'b'])
    expect(file[0].label).toBe('A x.md')
    expect(selectFileActions(state().fileActions, { path: 'dir', type: 'folder' }).map((a) => a.id)).toEqual(['a'])

    await setPluginEnabled('first', false)
    expect(selectFileActions(state().fileActions, { path: 'x.md', type: 'file' }).map((a) => a.id)).toEqual(['b'])
  })
})

describe('failure isolation', () => {
  test('a throwing activate marks only that plugin as errored and removes what it registered', async () => {
    await setPluginEnvironment(web)
    await registerPlugin(plugin('good', (ctx) => void ctx.ribbon.add({ id: 'btn', icon: 'i', title: 'Good' })))
    await registerPlugin(
      plugin('bad', (ctx) => {
        ctx.ribbon.add({ id: 'btn', icon: 'i', title: 'Bad' })
        throw new Error('boom')
      }),
    )
    expect(status('good')).toBe('active')
    expect(status('bad')).toBe('error')
    expect(state().records.bad.error).toBe('boom')
    expect(state().ribbon.map((i) => i.pluginId)).toEqual(['good'])
  })

  test('an async rejection is handled the same way', async () => {
    await setPluginEnvironment(web)
    await registerPlugin(plugin('late', async () => { throw new Error('later') }))
    expect(status('late')).toBe('error')
  })

  test('a throwing deactivate does not stop removal', async () => {
    await setPluginEnvironment(web)
    const p = plugin('fragile', (ctx) => void ctx.ribbon.add({ id: 'btn', icon: 'i', title: 'X' }))
    p.deactivate = () => { throw new Error('nope') }
    await registerPlugin(p)
    await setPluginEnabled('fragile', false)
    expect(state().ribbon).toHaveLength(0)
    expect(status('fragile')).toBe('disabled')
  })

  test('a contribution disposer removes just that contribution', async () => {
    await setPluginEnvironment(web)
    let handle: { dispose(): void } | undefined
    await registerPlugin(
      plugin('disposer', (ctx) => {
        handle = ctx.commands.add({ id: 'one', title: 'One', run: () => {} })
        ctx.commands.add({ id: 'two', title: 'Two', run: () => {} })
      }),
    )
    handle!.dispose()
    expect(state().commands.map((c) => c.id)).toEqual(['two'])
    handle!.dispose() // idempotent
    expect(state().commands).toHaveLength(1)
  })

  test('registering after deactivation is refused', async () => {
    await setPluginEnvironment(web)
    let saved: PluginContext | undefined
    await registerPlugin(plugin('late', (ctx) => void (saved = ctx)))
    await setPluginEnabled('late', false)
    expect(() => saved!.commands.add({ id: 'x', title: 'X', run: () => {} })).toThrow(/not active/)
    expect(() => saved!.fileActions.add(() => [])).toThrow(/not active/)
    expect(state().commands).toHaveLength(0)
  })
})

describe('ctx.views show / hide / isShown', () => {
  test('a plugin controls only its own views, through the host’s controller', async () => {
    const { setViewController } = await import('./registry')
    const shown = new Set<string>()
    setViewController({
      show: (v) => void shown.add(v.qualifiedId),
      hide: (v) => void shown.delete(v.qualifiedId),
      isShown: (v) => shown.has(v.qualifiedId),
    })
    try {
      let views!: import('./types').PluginContext['views']
      await setPluginEnvironment({ host: 'web', mode: 'connected', capabilities: [] })
      await registerPlugin({
        manifest: { id: 'view-control', name: 'v', version: '1.0.0', apiVersion: 1 },
        activate(ctx) {
          views = ctx.views
          ctx.views.add({ id: 'panel', title: 'P', location: 'bottom', content: { kind: 'react', render: () => null } })
        },
      })
      expect(views.isShown('panel')).toBe(false)
      views.show('panel')
      expect(views.isShown('panel')).toBe(true)
      expect([...shown]).toEqual(['view-control.panel'])
      views.hide('panel')
      expect(views.isShown('panel')).toBe(false)
      // An id that is not this plugin's view is ignored rather than reaching another plugin's.
      views.show('someone.else')
      views.show('nope')
      expect([...shown]).toEqual([])
    } finally {
      setViewController(null)
    }
  })

  test('without a host controller nothing is shown and nothing throws', async () => {
    let views!: import('./types').PluginContext['views']
    await setPluginEnvironment({ host: 'web', mode: 'connected', capabilities: [] })
    await registerPlugin({
      manifest: { id: 'view-uncontrolled', name: 'v', version: '1.0.0', apiVersion: 1 },
      activate(ctx) {
        views = ctx.views
        ctx.views.add({ id: 'panel', title: 'P', location: 'sidebar', content: { kind: 'react', render: () => null } })
      },
    })
    views.show('panel')
    expect(views.isShown('panel')).toBe(false)
  })
})

describe('marketplace choices', () => {
  const mk = (id: string, extra: Partial<Plugin['manifest']> = {}): { plugin: Plugin; activations: () => number } => {
    let n = 0
    return {
      plugin: { manifest: { id, name: id, version: '1.0.0', apiVersion: 1, ...extra }, activate() { n++ } },
      activations: () => n,
    }
  }
  const env = { host: 'web', mode: 'connected', capabilities: [] } as const

  test('a plugin that defaults to off stays inactive until installed, and installing starts it', async () => {
    const { setPluginChoices } = await import('./registry')
    await setPluginEnvironment({ ...env, capabilities: [] })
    const a = mk('opt-in-plugin', { defaultEnabled: false })
    await registerPlugin(a.plugin)
    expect(usePluginStore.getState().records['opt-in-plugin'].status).toBe('disabled')
    expect(a.activations()).toBe(0)
    await setPluginChoices({ 'opt-in-plugin': 'enabled' })
    expect(usePluginStore.getState().records['opt-in-plugin'].status).toBe('active')
    expect(a.activations()).toBe(1)
  })

  test('disabled and removed both stop a running plugin and take its contributions away', async () => {
    const { setPluginChoices } = await import('./registry')
    await setPluginEnvironment({ ...env, capabilities: [] })
    await registerPlugin({
      manifest: { id: 'default-on-plugin', name: 'x', version: '1.0.0', apiVersion: 1 },
      activate(ctx) { ctx.commands.add({ id: 'hi', title: 'Hi', run() {} }) },
    })
    expect(usePluginStore.getState().commands.some((c) => c.qualifiedId === 'default-on-plugin.hi')).toBe(true)
    await setPluginChoices({ 'default-on-plugin': 'disabled' })
    expect(usePluginStore.getState().records['default-on-plugin'].status).toBe('disabled')
    expect(usePluginStore.getState().commands.some((c) => c.qualifiedId === 'default-on-plugin.hi')).toBe(false)
    await setPluginChoices({ 'default-on-plugin': 'enabled' })
    expect(usePluginStore.getState().commands.some((c) => c.qualifiedId === 'default-on-plugin.hi')).toBe(true)
    await setPluginChoices({ 'default-on-plugin': 'removed' })
    expect(usePluginStore.getState().records['default-on-plugin'].status).toBe('disabled')
  })

  test('a core plugin ignores a stored choice', async () => {
    const { setPluginChoices } = await import('./registry')
    await setPluginEnvironment({ ...env, capabilities: [] })
    await registerPlugin(mk('core-always', { core: true }).plugin)
    await setPluginChoices({ 'core-always': 'removed' })
    expect(usePluginStore.getState().records['core-always'].status).toBe('active')
  })
})
