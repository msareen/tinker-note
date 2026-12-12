import type { UpdateStatus } from './updater'

/** What the flow needs from the operating system's UI; main wires it to native dialogs, tests to a script. */
export interface UpdateUi {
  /** A message with buttons; resolves the index of the one pressed (the last one if the dialog is dismissed). */
  choose(o: { message: string; detail?: string; buttons: string[] }): Promise<number>
  notify(o: { message: string; detail?: string; error?: boolean }): Promise<void>
  /** Taskbar/dock progress while downloading, 0–1; `null` clears it. */
  progress(fraction: number | null): void
}

export interface UpdateEngine {
  check(): Promise<UpdateStatus>
  download(onProgress?: (percent: number) => void): Promise<void>
  install(): Promise<void>
}

/**
 * The user-facing update sequence: check, tell the user what was found, download only when they
 * agree, install only when they agree. Nothing is forced; an update they postpone still installs
 * when they next quit (electron-updater's `autoInstallOnAppQuit`).
 *
 * `manual` (menu, Settings) always answers, including "up to date" and errors. `auto` (the check at
 * start-up) stays silent unless there is something to offer.
 */
export function createUpdateFlow(d: { engine: UpdateEngine; ui: UpdateUi; currentVersion: string }) {
  let running = false
  return {
    async run(mode: 'manual' | 'auto' = 'manual'): Promise<void> {
      if (running) return // one conversation at a time; a second click while a dialog is open does nothing
      running = true
      try {
        const found = await d.engine.check()
        if (found.status === 'disabled') {
          if (mode === 'manual') await d.ui.notify({ message: 'Updates are not available in this build', detail: 'Only the installed app checks for updates; a development build does not.' })
          return
        }
        if (found.status === 'error') {
          if (mode === 'manual') await d.ui.notify({ message: 'Could not check for updates', detail: 'Check your internet connection and try again.', error: true })
          return
        }
        if (found.status === 'up-to-date') {
          if (mode === 'manual') await d.ui.notify({ message: 'You are up to date', detail: `Tinker Note ${d.currentVersion} is the latest version.` })
          return
        }
        const version = found.version ?? 'a new version'
        const choice = await d.ui.choose({
          message: `Tinker Note ${version} is available`,
          detail: `You have ${d.currentVersion}. It downloads in the background and nothing restarts until you say so.`,
          buttons: ['Download', 'Later'],
        })
        if (choice !== 0) return
        try {
          d.ui.progress(0)
          await d.engine.download((percent) => d.ui.progress(Math.max(0, Math.min(1, percent / 100))))
        } catch {
          await d.ui.notify({ message: 'The update could not be downloaded', detail: 'Check your internet connection and try again.', error: true })
          return
        } finally {
          d.ui.progress(null)
        }
        const restart = await d.ui.choose({
          message: `Tinker Note ${version} is ready to install`,
          detail: 'Restart now to finish, or keep working: it installs the next time you quit.',
          buttons: ['Restart now', 'Later'],
        })
        if (restart === 0) await d.engine.install()
      } finally {
        running = false
      }
    },
  }
}
