/** Failure evidence capture. Everything written is passed through redact(). */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { RUN_DIR } from './config.ts'
import type { Client } from './client.ts'
import { redact } from './recovery/provider.ts'
import type { Evidence } from './recovery/types.ts'
import { runtime } from './runtime.ts'

export async function captureEvidence(c: Client, err: unknown, stepName: string, dir: string, attempt: number): Promise<Evidence> {
  mkdirSync(dir, { recursive: true })
  const e = err as Error
  const hooks = await c.hooks()
  const probe = await c.probe()
  const body = (await c.text()).replace(/\n{3,}/g, '\n\n')
  let url = ''
  let title = ''
  try { url = await c.page.url(); title = await c.page.title() } catch {}
  const files: Record<string, string> = {}
  const put = (name: string, data: string | Uint8Array) => {
    const p = join(dir, name)
    writeFileSync(p, typeof data === 'string' ? redact(data) : data)
    files[name] = relative(RUN_DIR, p).replace(/\\/g, '/')
  }
  let screenshotPath: string | undefined
  try {
    const png = await c.page.screenshot({ fullPage: false })
    put(`attempt-${attempt}.png`, png)
    screenshotPath = files[`attempt-${attempt}.png`]
  } catch {}
  let snapshot: string | undefined
  try { snapshot = (await c.page.snapshot()).formattedTree; put(`attempt-${attempt}.a11y.txt`, snapshot) } catch {}
  put(`attempt-${attempt}.body.txt`, body)

  // 5xx seen by Stagehand's response listener, de-duplicated against the in-page fetch log.
  const net = [...(hooks?.net ?? [])]
  for (const f of c.httpFailures) if (!net.some((n) => n.url.endsWith(f.url) && n.status === f.status)) net.push(f)

  const ev: Evidence = {
    stepName,
    error: { name: e?.name ?? 'Error', message: redact(String(e?.message ?? e)) },
    url,
    title,
    probe,
    bodyText: body.slice(0, 4000),
    snapshot: snapshot?.slice(0, 6000),
    consoleErrors: [...c.consoleErrors].slice(-20),
    pageErrors: hooks?.errors ?? [],
    network: net.filter((n) => n.status === 0 || n.status >= 400),
    dialogs: hooks?.dialogs ?? [],
    serverLog: runtime.server?.tail(25).map((l) => redact(l)) ?? [],
    screenshotPath,
    files,
  }
  put(`attempt-${attempt}.evidence.json`, JSON.stringify({ ...ev, bodyText: undefined, snapshot: undefined }, null, 2))
  return ev
}
