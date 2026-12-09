/**
 * bun:test glue. A suite file looks like:
 *
 *   e2eSuite({ id: '01', title: '...', gherkin: '01-vault-creation-and-unlock.feature' }, (s) => {
 *     s.test('01-S1', 'Create a vault ...', ['@smoke', '@ui'], async (t) => { ... })
 *   })
 *
 * The harness owns: server lifecycle, tag selection, quarantine, per-test budget + artifact dir,
 * report rows, and the strict-mode gate for flagged recoveries.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RUN_DIR, STAGEHAND_DIR, STRICT_RECOVERY, TAGS_EXCLUDE, TAGS_INCLUDE } from './config.ts'
import { Client } from './client.ts'
import { decideQuarantine, selectByTags, type QuarantineFile } from './quarantine.ts'
import { current, runtime, writeReport, aiStatusLine } from './runtime.ts'
import { TestServer, type ServerOptions } from './server.ts'

export interface SuiteMeta {
  id: string
  title: string
  gherkin: string
  /** Fresh server (wiped dir, reset in-memory state) for this suite. Default false: share the run's server, isolate by account. */
  freshServer?: boolean
  serverOptions?: ServerOptions
}

export interface TestHandle {
  /** Open a browser. Closed automatically after the test. Call twice with different names for @two-clients. */
  client(name?: string): Promise<Client>
  server: TestServer
}

function loadQuarantine(): QuarantineFile {
  const f = join(STAGEHAND_DIR, 'quarantine.json')
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as QuarantineFile) : {}
}

export function e2eSuite(meta: SuiteMeta, body: (s: { test: (id: string, title: string, tags: string[], fn: (t: TestHandle) => Promise<void>, opts?: { quarantine?: string; timeoutMs?: number }) => void }) => void): void {
  const quarantine = loadQuarantine()
  let server: TestServer
  let ownServer = false

  describe(`${meta.id} ${meta.title}`, () => {
    beforeAll(async () => {
      console.log(`[e2e] ${aiStatusLine()}`)
      mkdirSync(RUN_DIR, { recursive: true })
      if (runtime.server && !meta.freshServer) {
        server = runtime.server
        return
      }
      server = new TestServer(meta.serverOptions)
      ownServer = true
      await server.start()
      runtime.server = server
    }, 240_000)

    afterAll(async () => {
      writeReport(meta.id)
      if (ownServer && process.env.E2E_KEEP_SERVER !== '1') {
        await server.stop()
        runtime.server = null
      }
      const r = runtime.builder.build()
      if (STRICT_RECOVERY && r.totals.flaggedRecoveries > 0) {
        throw new Error(`${r.totals.flaggedRecoveries} flagged recovery(ies): AI recovery may have hidden an app bug. See report.${meta.id}.md`)
      }
    })

    body({
      test(id, title, tags, fn, opts = {}) {
        const label = `${id} ${title}`
        const sel = selectByTags(tags, TAGS_INCLUDE, TAGS_EXCLUDE)
        const q = decideQuarantine(id, tags, quarantine, opts.quarantine)
        const base = { id, title, suite: meta.id, tags, gherkin: meta.gherkin }
        if (!sel.run) {
          runtime.builder.skipTest(base, sel.reason!)
          test.skip(label, () => {})
          return
        }
        if (q.kind === 'quarantined' && q.mode === 'skip') {
          runtime.builder.skipTest(base, `quarantined (skip): ${q.reason}`)
          test.skip(label, () => {})
          return
        }
        test(label, async () => {
          const t0 = Date.now()
          const dir = join(RUN_DIR, id)
          mkdirSync(dir, { recursive: true })
          const clients: Client[] = []
          current.test = { id, dir, budget: runtime.runBudget.nextTest(), stepCount: 0 }
          runtime.builder.startTest({ ...base, quarantine: q.kind === 'quarantined' ? q.reason : undefined })
          let failure: unknown = null
          try {
            if (q.kind === 'expired') throw new Error(`quarantine for ${id} expired on ${q.expires} (${q.reason}): fix the test or renew the entry`)
            const budgetMs = (opts.timeoutMs ?? 240_000) - 15_000
            await withTimeout(`test ${id}`, budgetMs, fn({
              server,
              async client(name = `c${clients.length + 1}`) {
                const c = await Client.open(name)
                c.testDir = dir
                clients.push(c)
                return c
              },
            }))
          } catch (e) {
            failure = e
          } finally {
            for (const c of clients) await withTimeout('close client', 10_000, c.close()).catch(() => undefined)
            current.test = null
          }
          runtime.builder.endTest({ failed: !!failure, durationMs: Date.now() - t0, error: failure ? String((failure as Error).stack ?? failure) : undefined })
          writeReport(meta.id)
          // Quarantined (non-expired) tests report but never fail the run.
          if (failure && q.kind !== 'quarantined') throw failure
          if (failure) console.warn(`[e2e] quarantined test ${id} failed: ${(failure as Error).message}`)
        }, opts.timeoutMs ?? 240_000)
      },
    })
  })
}

/** A hung browser call must still produce a report row, so the harness times out before bun does. */
function withTimeout<T>(what: string, ms: number, p: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} exceeded ${ms}ms (hung browser call or step)`)), ms)
    p.then((v) => { clearTimeout(t); resolve(v) }, (e) => { clearTimeout(t); reject(e) })
  })
}

export { expect }
