import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const here = path.dirname(fileURLToPath(import.meta.url))
export const desktopDir = path.resolve(here, '..')

/**
 * Where a test app writes the URLs it would have opened in the system browser
 * (`TINKER_E2E_OPEN_FILE`): every launch sets it, so a test run never opens the developer's browser.
 */
export const openedUrlsFile = (userData) => path.join(userData, 'opened-urls.txt')

/** Launches the built app (run `bun run desktop:build` first) with a throwaway profile. */
export async function launch(extraEnv = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-desktop-e2e-'))
  const app = await electron.launch({
    args: [desktopDir],
    cwd: desktopDir,
    env: { ...process.env, TINKER_E2E: '1', TINKER_USER_DATA: userData, TINKER_E2E_OPEN_FILE: openedUrlsFile(userData), ELECTRON_ENABLE_LOGGING: '', ...extraEnv },
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  return { app, page, userData, close: async () => { await app.close().catch(() => {}); fs.rmSync(userData, { recursive: true, force: true }) } }
}

/** The app starts in Local mode; leave it for the server screen the way a user does (File → Connect to a Server…). */
export async function toSetup(page) {
  await page.waitForSelector('.ProseMirror, [data-testid=desktop-setup]', { timeout: 30000 })
  if (await page.locator('[data-testid=desktop-setup]').count()) return
  await page.evaluate(() => window.tinkerDesktop.local.close()).catch(() => {}) // the page navigates away mid-call
  await page.waitForSelector('[data-testid=desktop-setup]', { timeout: 20000 })
}

let failures = 0
export function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  -> ${detail}`}`)
  if (!ok) failures++
}
export function finish() {
  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed')
  process.exit(failures ? 1 : 0)
}
