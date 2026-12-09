#!/usr/bin/env node
/**
 * One load-generating client process (plain Node, no dependencies).
 *
 *   node scripts/loadtest/bench.mjs <creds.json> <name:concurrency:seconds[,...]> [--json]
 *   BASE=http://127.0.0.1:3097 (default)
 *
 * Closed loop: each of `concurrency` workers sends its next request when the
 * previous one finishes, for `seconds`. Each request carries a freshly signed
 * API-key assertion (the CLI/MCP credential), rotating over the users in the
 * credentials file written by `loadtest:setup`. Prints one line per step, or
 * one JSON object per step with --json (what `run.mjs` reads).
 *
 * Run it under Node, not Bun: Bun's fetch client stalled during long runs.
 * Never point it at a vault you care about: the `write` scenario creates notes.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'

const BASE = (process.env.BASE ?? 'http://127.0.0.1:3097').replace(/\/+$/, '')
const REQUEST_TIMEOUT_MS = 15_000

const args = process.argv.slice(2)
const asJson = args.includes('--json')
const [credsPath, plan] = args.filter((a) => !a.startsWith('--'))
if (!credsPath || !plan) {
  console.error('usage: node bench.mjs <creds.json> <name:concurrency:seconds[,...]> [--json]')
  process.exit(2)
}
const { folders, notes, keys } = JSON.parse(fs.readFileSync(credsPath, 'utf-8'))

const b64 = (s) => Buffer.from(s).toString('base64url')
function assertion(key) {
  const now = Math.floor(Date.now() / 1000)
  const input = `${b64(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: key.keyId }))}.${b64(
    JSON.stringify({ sub: key.email, iat: now, exp: now + 120, aud: 'tinkernote' }),
  )}`
  return `${input}.${b64(crypto.sign(null, Buffer.from(input), key.privateKey))}`
}

const rnd = (n) => Math.floor(Math.random() * n)
const notePath = () => `folder${rnd(folders)}/note${rnd(notes)}.md`

/** Scenario name → request for worker `w`. `auth: false` sends no credential. */
const scenarios = {
  version: () => ({ url: '/api/version' }),
  tree: () => ({ url: '/api/files' }),
  read: () => ({ url: `/api/files?path=${encodeURIComponent(notePath())}` }),
  manifest: () => ({ url: '/api/manifest' }),
  // Matches every generated note (~16 hits each): the worst case for search.
  search: () => ({ url: '/api/search?q=roadmap' }),
  // Matches exactly one generated note: the cost of the scan itself.
  search_rare: () => ({ url: `/api/search?q=${encodeURIComponent('Note 7-13')}` }),
  write: (w) => ({
    method: 'PUT',
    url: '/api/files',
    body: JSON.stringify({
      // Unique per client process and worker, so parallel clients never write the same file.
      path: `bench/w${process.pid}-${w}.md`,
      content: `---\ndate: '2026-12-08T00:00:00.000Z'\nsource: web\n---\n\n# w${w}\n\n${'edit '.repeat(200)}${Date.now()}\n`,
    }),
  }),
  login_page: () => ({ url: '/login', auth: false }),
  // 60% read, 15% tree, 10% manifest, 10% write, 5% search (the heavy term).
  mixed: (w) => {
    const r = Math.random()
    if (r < 0.6) return scenarios.read(w)
    if (r < 0.75) return scenarios.tree(w)
    if (r < 0.85) return scenarios.manifest(w)
    if (r < 0.95) return scenarios.write(w)
    return scenarios.search(w)
  },
}

async function runStep(name, concurrency, seconds) {
  const latencies = []
  const codes = {}
  const end = Date.now() + seconds * 1000
  await Promise.all(
    Array.from({ length: concurrency }, async (_, w) => {
      const key = keys[w % keys.length]
      while (Date.now() < end) {
        const req = scenarios[name](w)
        const started = performance.now()
        try {
          const res = await fetch(BASE + req.url, {
            method: req.method ?? 'GET',
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            headers: {
              ...(req.auth === false ? {} : { Authorization: `Bearer ${assertion(key)}` }),
              ...(req.body ? { 'Content-Type': 'application/json' } : {}),
            },
            body: req.body,
          })
          await res.arrayBuffer()
          codes[res.status] = (codes[res.status] ?? 0) + 1
        } catch {
          codes.error = (codes.error ?? 0) + 1
        }
        latencies.push(performance.now() - started)
      }
    }),
  )
  latencies.sort((a, b) => a - b)
  const pct = (q) => latencies[Math.min(latencies.length - 1, Math.floor(q * latencies.length))] ?? 0
  const ok = Object.entries(codes).filter(([k]) => /^2/.test(k)).reduce((sum, [, v]) => sum + v, 0)
  return {
    name,
    concurrency,
    seconds,
    requests: latencies.length,
    rps: latencies.length / seconds,
    p50: pct(0.5),
    p95: pct(0.95),
    p99: pct(0.99),
    okPercent: latencies.length ? (ok / latencies.length) * 100 : 0,
    codes,
  }
}

for (const step of plan.split(',')) {
  const [name, concurrency, seconds = '15'] = step.split(':')
  if (!scenarios[name]) {
    console.error(`unknown scenario "${name}". Available: ${Object.keys(scenarios).join(', ')}`)
    process.exit(2)
  }
  const result = await runStep(name, Number(concurrency), Number(seconds))
  if (asJson) console.log(JSON.stringify(result))
  else {
    console.log(
      `${name.padEnd(12)} c=${String(result.concurrency).padEnd(4)} rps=${result.rps.toFixed(0).padStart(6)}  ` +
        `p50=${result.p50.toFixed(1).padStart(7)}ms p95=${result.p95.toFixed(1).padStart(7)}ms p99=${result.p99.toFixed(1).padStart(7)}ms  ` +
        `ok=${result.okPercent.toFixed(1)}% ${JSON.stringify(result.codes)}`,
    )
  }
}
