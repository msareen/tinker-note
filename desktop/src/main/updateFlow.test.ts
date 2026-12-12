import { describe, expect, test } from 'bun:test'
import { createUpdateFlow, type UpdateEngine, type UpdateUi } from './updateFlow'
import type { UpdateStatus } from './updater'

function setup(found: UpdateStatus, answers: number[] = [], opts: { downloadFails?: boolean } = {}) {
  const log: string[] = []
  const queue = [...answers]
  const engine: UpdateEngine = {
    check: async () => (log.push('check'), found),
    download: async (onProgress) => {
      log.push('download')
      onProgress?.(40)
      if (opts.downloadFails) throw new Error('network')
    },
    install: async () => void log.push('install'),
  }
  const ui: UpdateUi = {
    choose: async (o) => (log.push(`choose:${o.message}|${o.buttons.join('/')}`), queue.shift() ?? o.buttons.length - 1),
    notify: async (o) => void log.push(`notify:${o.error ? 'error:' : ''}${o.message}`),
    progress: (f) => void log.push(`progress:${f}`),
  }
  return { log, flow: createUpdateFlow({ engine, ui, currentVersion: '0.1.0' }) }
}

describe('update flow', () => {
  test('manual: says when you are up to date, and when the check failed or is unavailable', async () => {
    let t = setup({ status: 'up-to-date', version: '0.1.0' })
    await t.flow.run()
    expect(t.log).toEqual(['check', 'notify:You are up to date'])
    t = setup({ status: 'error' })
    await t.flow.run()
    expect(t.log).toEqual(['check', 'notify:error:Could not check for updates'])
    t = setup({ status: 'disabled' })
    await t.flow.run()
    expect(t.log).toEqual(['check', 'notify:Updates are not available in this build'])
  })

  test('auto (start-up): silent unless there is something to offer', async () => {
    for (const status of ['up-to-date', 'error', 'disabled'] as const) {
      const t = setup({ status })
      await t.flow.run('auto')
      expect(t.log).toEqual(['check'])
    }
    const t = setup({ status: 'available', version: '0.2.0' }, [1])
    await t.flow.run('auto')
    expect(t.log).toEqual(['check', 'choose:Tinker Note 0.2.0 is available|Download/Later'])
  })

  test('nothing is downloaded until the user agrees, and Later leaves it alone', async () => {
    const t = setup({ status: 'available', version: '0.2.0' }, [1])
    await t.flow.run()
    expect(t.log.includes('download')).toBe(false)
    expect(t.log.includes('install')).toBe(false)
  })

  test('download then restart: progress is shown and cleared, and install runs only on "Restart now"', async () => {
    const t = setup({ status: 'available', version: '0.2.0' }, [0, 0])
    await t.flow.run()
    expect(t.log).toEqual([
      'check', 'choose:Tinker Note 0.2.0 is available|Download/Later',
      'progress:0', 'download', 'progress:0.4', 'progress:null',
      'choose:Tinker Note 0.2.0 is ready to install|Restart now/Later', 'install',
    ])
  })

  test('downloaded but "Later": no install now (it installs on quit)', async () => {
    const t = setup({ status: 'available', version: '0.2.0' }, [0, 1])
    await t.flow.run()
    expect(t.log.includes('install')).toBe(false)
  })

  test('a failed download is reported, the progress bar is cleared and nothing installs', async () => {
    const t = setup({ status: 'available', version: '0.2.0' }, [0], { downloadFails: true })
    await t.flow.run()
    expect(t.log).toContain('progress:null')
    expect(t.log).toContain('notify:error:The update could not be downloaded')
    expect(t.log.includes('install')).toBe(false)
  })

  test('a second request while one is in progress does nothing', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    const log: string[] = []
    const flow = createUpdateFlow({
      currentVersion: '0.1.0',
      engine: { check: async () => (log.push('check'), await gate, { status: 'up-to-date' as const }), download: async () => {}, install: async () => {} },
      ui: { choose: async () => 1, notify: async () => {}, progress: () => {} },
    })
    const first = flow.run()
    await flow.run()
    release()
    await first
    expect(log).toEqual(['check'])
  })
})
