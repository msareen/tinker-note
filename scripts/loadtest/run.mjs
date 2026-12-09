#!/usr/bin/env node
/**
 * Runs `bench.mjs` as several parallel client processes, adds up their results
 * and (optionally) samples the server process's CPU while they run.
 *
 *   node scripts/loadtest/run.mjs --creds <dir>/.loadtest-creds.json \
 *        --plan version:4,version:32,read:32,mixed:32 [--procs 4] [--secs 15] [--pid <server pid>]
 *   BASE=http://127.0.0.1:3097 (default)
 *
 * `--plan` is a list of `scenario:totalConcurrency`; the concurrency is split
 * evenly over the client processes. Several client processes are used because
 * one Node client can itself become the bottleneck. They run on the same
 * machine as the server unless BASE points elsewhere, so they take some CPU
 * from it: a separate load generator would measure slightly higher.
 *
 * `--pid` is the server's process id (the process listening on the port). The
 * CPU figure is its CPU time over the middle of each step as a percentage of
 * ONE core (so 150% is one and a half cores busy). Without --pid it is skipped.
 * Find the pid with: `netstat -ano | findstr :3097` (Windows),
 * `ss -ltnp | grep 3097` (Linux), `lsof -ti :3097` (macOS).
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

function flag(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

const credsPath = flag('creds')
const plan = flag('plan')
const procs = Number(flag('procs', '4'))
const secs = Number(flag('secs', '15'))
const pid = flag('pid') ? Number(flag('pid')) : null
if (!credsPath || !plan || !Number.isInteger(procs) || procs < 1 || !(secs >= 8)) {
  console.error('usage: node run.mjs --creds <creds.json> --plan <name:concurrency[,...]> [--procs 4] [--secs 15 (min 8)] [--pid N]')
  process.exit(2)
}

/** CPU seconds used so far by `pid`, or null if it can't be read on this platform. */
function cpuSeconds(pid) {
  try {
    if (process.platform === 'linux') {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf-8')
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ') // fields after "(comm) state"
      const ticks = Number(fields[11]) + Number(fields[12]) // utime + stime
      const hz = Number(spawnSync('getconf', ['CLK_TCK'], { encoding: 'utf-8' }).stdout) || 100
      return ticks / hz
    }
    if (process.platform === 'win32') {
      const r = spawnSync(
        'powershell',
        ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).TotalProcessorTime.TotalSeconds`],
        { encoding: 'utf-8' },
      )
      const v = Number(r.stdout.trim())
      return Number.isFinite(v) && r.stdout.trim() !== '' ? v : null
    }
    if (process.platform === 'darwin') {
      const out = spawnSync('ps', ['-o', 'cputime=', '-p', String(pid)], { encoding: 'utf-8' }).stdout.trim()
      const parts = out.split(':').map(Number) // [H:]M:SS.ss
      if (!out || parts.some((n) => !Number.isFinite(n))) return null
      return parts.reduce((total, n) => total * 60 + n, 0)
    }
  } catch {
    /* fall through */
  }
  return null
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function runClient(name, perProc) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [path.join(here, 'bench.mjs'), credsPath, `${name}:${perProc}:${secs}`, '--json'],
      { stdio: ['ignore', 'pipe', 'inherit'], env: process.env },
    )
    let out = ''
    child.stdout.on('data', (d) => (out += d))
    child.on('error', reject)
    child.on('close', (code) => {
      try {
        resolve(JSON.parse(out.trim().split('\n').pop()))
      } catch {
        reject(new Error(`client for ${name} exited ${code} without a result`))
      }
    })
  })
}

console.log(`${procs} client processes, ${secs}s per step${pid ? `, sampling server pid ${pid}` : ''}\n`)
for (const step of plan.split(',')) {
  const [name, total] = step.split(':')
  const perProc = Math.max(1, Math.floor(Number(total) / procs))
  const clients = Array.from({ length: procs }, () => runClient(name, perProc))

  // CPU over the middle of the step: after ramp-up, before the clients stop.
  let cpuPercent = null
  if (pid) {
    await sleep(3000)
    const t0 = Date.now()
    const c0 = cpuSeconds(pid)
    await sleep((secs - 5) * 1000)
    const c1 = cpuSeconds(pid)
    if (c0 !== null && c1 !== null) cpuPercent = ((c1 - c0) / ((Date.now() - t0) / 1000)) * 100
  }

  const results = await Promise.all(clients)
  const sum = (f) => results.reduce((a, r) => a + f(r), 0)
  const rps = sum((r) => r.rps)
  const p50 = sum((r) => r.p50) / results.length
  const p95 = Math.max(...results.map((r) => r.p95))
  const requests = sum((r) => r.requests)
  const okPercent = (sum((r) => (r.okPercent / 100) * r.requests) / requests) * 100
  console.log(
    `${name.padEnd(12)} c=${String(perProc * procs).padEnd(4)} rps=${rps.toFixed(0).padStart(6)}  ` +
      `p50~${p50.toFixed(1).padStart(7)}ms  p95(max)=${p95.toFixed(1).padStart(7)}ms  ` +
      `${cpuPercent === null ? '' : `server CPU=${cpuPercent.toFixed(0).padStart(4)}%  `}ok=${okPercent.toFixed(1)}%`,
  )
}
