import type { Logger } from './logger'

export type UpdateStatus = { status: 'disabled' | 'up-to-date' | 'available' | 'error'; version?: string }

/**
 * Auto-update from GitHub Releases (`electron-builder.yml` → `publish`).
 * Never forced: a download starts only when the user asks, install happens on
 * quit, and a downgrade is refused. Disabled in an unpackaged (dev) app.
 */
export function createUpdater(opts: { packaged: boolean; logger: Logger }) {
  let ready: Promise<typeof import('electron-updater').autoUpdater | null> | null = null
  const load = () =>
    (ready ??= (async () => {
      if (!opts.packaged) return null
      // electron-updater is CommonJS with lazy getters, so depending on how the bundle
      // interops the named export can be missing; fall back to the default export.
      const mod = (await import('electron-updater')) as typeof import('electron-updater') & { default?: typeof import('electron-updater') }
      const autoUpdater = mod.autoUpdater ?? mod.default?.autoUpdater
      if (!autoUpdater) throw new Error('electron-updater did not load')
      autoUpdater.autoDownload = false
      autoUpdater.autoInstallOnAppQuit = true
      autoUpdater.allowDowngrade = false
      autoUpdater.channel = 'latest'
      autoUpdater.logger = { info: (m: unknown) => opts.logger.info(String(m)), warn: (m: unknown) => opts.logger.warn(String(m)), error: (m: unknown) => opts.logger.error(String(m)), debug: () => {} } as never
      return autoUpdater
    })())

  return {
    async check(): Promise<UpdateStatus> {
      const u = await load()
      if (!u) return { status: 'disabled' }
      try {
        const r = await u.checkForUpdates()
        const v = r?.updateInfo?.version
        return r?.isUpdateAvailable ? { status: 'available', version: v } : { status: 'up-to-date', version: v }
      } catch (e) {
        opts.logger.warn(`update check failed: ${(e as Error).message}`)
        return { status: 'error' }
      }
    },
    /** Downloads the update found by `check()`; `onProgress` gets 0–100. Installing is a separate, explicit step. */
    async download(onProgress?: (percent: number) => void): Promise<void> {
      const u = await load()
      if (!u) return
      const listener = (p: { percent: number }) => onProgress?.(p.percent)
      u.on('download-progress', listener)
      try {
        await u.downloadUpdate()
      } finally {
        u.removeListener('download-progress', listener)
      }
    },
    /** Quits, installs the downloaded update and starts the new version. */
    async install(): Promise<void> {
      const u = await load()
      u?.quitAndInstall(false, true)
    },
  }
}
