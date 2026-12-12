import { describe, expect, test } from 'bun:test'
import { environmentFor } from './environment'

const caps = { search: 'server', media: true, publish: true, recycle: true, sync: true, vault: true, ordering: true, pluginData: true } as const

describe('environmentFor', () => {
  test('desktop and a local backend mean desktop + local mode', () => {
    expect(environmentFor('desktop', 'local', { ...caps, vault: false, sync: false, pluginData: false })).toEqual({
      host: 'desktop',
      mode: 'local',
      capabilities: ['search', 'media', 'publish', 'recycle', 'ordering'],
    })
  })

  test('anything else is the web host talking to a server', () => {
    expect(environmentFor('web', 'http', caps)).toEqual({
      host: 'web',
      mode: 'connected',
      capabilities: ['search', 'media', 'publish', 'recycle', 'sync', 'vault', 'ordering', 'pluginData'],
    })
  })

  test('the desktop app connected to a server is desktop + connected', () => {
    expect(environmentFor('desktop', 'http', caps)).toMatchObject({ host: 'desktop', mode: 'connected' })
  })
})
