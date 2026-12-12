import { afterEach, describe, expect, test } from 'bun:test'
import type { AppHost } from '@/src/host'
import { webHost } from '@/src/host'
import { environmentFor, hostBridgePlugin } from './hostBridge'
import { registerPlugin, resetPluginRegistry, setPluginEnvironment, usePluginStore } from './registry'

afterEach(() => resetPluginRegistry())

const caps = { search: 'server', media: true, publish: true, recycle: true, sync: true, vault: true, ordering: true } as const

describe('hostBridgePlugin', () => {
  test('a host with no activity items needs no bridge', () => {
    expect(hostBridgePlugin(webHost)).toBeNull()
    expect(hostBridgePlugin({ ...webHost, activityItems: [] })).toBeNull()
  })

  test('activity items become top-group ribbon items that keep their ids, state and callbacks', async () => {
    let selected = 0
    const host: AppHost = {
      ...webHost,
      name: 'desktop',
      activityItems: [
        { id: 'online', icon: 'cloud', title: 'Online', active: false, onSelect: () => void selected++ },
        { id: 'local', icon: 'disk', title: 'Local', active: true, onSelect: () => {} },
      ],
    }
    await setPluginEnvironment(environmentFor('desktop', 'local', caps))
    await registerPlugin(hostBridgePlugin(host)!)

    const items = usePluginStore.getState().ribbon
    expect(items.map((i) => i.id)).toEqual(['online', 'local'])
    expect(items.map((i) => i.active)).toEqual([false, true])
    expect(items.every((i) => i.group === 'top')).toBe(true)
    await items[0].onSelect?.()
    expect(selected).toBe(1)
  })
})

describe('environmentFor', () => {
  test('desktop and a local backend mean desktop + local mode', () => {
    expect(environmentFor('desktop', 'local', { ...caps, vault: false, sync: false })).toEqual({
      host: 'desktop',
      mode: 'local',
      capabilities: ['search', 'media', 'publish', 'recycle', 'ordering'],
    })
  })

  test('anything else is the web host talking to a server', () => {
    expect(environmentFor('web', 'http', caps)).toEqual({
      host: 'web',
      mode: 'connected',
      capabilities: ['search', 'media', 'publish', 'recycle', 'sync', 'vault', 'ordering'],
    })
  })

  test('the desktop app connected to a server is desktop + connected', () => {
    expect(environmentFor('desktop', 'http', caps)).toMatchObject({ host: 'desktop', mode: 'connected' })
  })
})
