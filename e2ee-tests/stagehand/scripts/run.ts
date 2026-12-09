/**
 * Runner: one throwaway server for the whole run, suites in order (smoke first), then merge reports.
 *
 *   bun run e2e                       all suites, all tags except @manual
 *   bun run e2e --tags @smoke         smoke of every suite, first
 *   bun run e2e --suite 01,10         only these suites
 *   bun run e2e --no-ai               deterministic only (no GEMINI_API_KEY needed)
 *   bun run e2e --headless            (also E2E_HEADLESS=1 / CI=1)
 *   bun run e2e --keep-server         leave :3097 running afterwards
 */
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { RUN_DIR, RUN_ID, STAGEHAND_DIR } from '../lib/config.ts'
import { runtime } from '../lib/runtime.ts'
import { TestServer } from '../lib/server.ts'

const args = process.argv.slice(2)
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const flag = (name: string) => args.includes(name)

const env: Record<string, string> = { ...(process.env as Record<string, string>), E2E_RUN_ID: RUN_ID }
if (opt('--tags')) env.E2E_TAGS = opt('--tags')!
if (flag('--no-ai')) env.E2E_AI = '0'
if (flag('--headless')) env.E2E_HEADLESS = '1'
env.E2E_REUSE_SERVER = '1' // suites adopt the server this runner starts

const only = opt('--suite')?.split(',')
const files = [
  'smoke.e2e.ts',
  ...readdirSync(join(STAGEHAND_DIR, 'suites')).filter((f) => f.endsWith('.e2e.ts')).sort().map((f) => `suites/${f}`),
].filter((f) => !only || only.some((id) => f.includes(`/${id}-`) || f.startsWith(id)))

const server = new TestServer()
await server.start()
runtime.server = server
let code = 0
try {
  for (const f of files) {
    console.log(`\n=== ${f} ===`)
    const r = spawnSync('bun', ['test', '--timeout', '300000', './' + f], { stdio: 'inherit', env, cwd: STAGEHAND_DIR })
    if (r.status) code = r.status
  }
} finally {
  if (!flag('--keep-server')) await server.stop()
}
const merge = spawnSync('bun', ['run', 'scripts/merge-reports.ts', RUN_DIR], { stdio: 'inherit', env, cwd: STAGEHAND_DIR })
process.exit(code || merge.status || 0)
