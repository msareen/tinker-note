# Performance report

Load test of a single tinker-note server on a development machine, 2026-12-09. It answers one question: **how many requests per second can one `next start` process serve before latency degrades, and what limits it?**

These numbers describe this machine and this setup only (see [Conditions](#conditions)). Treat them as a baseline to compare against, not as a promise for other hardware.

## Summary

| | |
|---|---|
| **Realistic mixed traffic** (reads, tree, sync polls, saves, a little search) | **~120–140 requests/s** |
| Plain note reads, file tree, manifest | ~225–240 requests/s |
| Saving a note (`PUT /api/files`) | ~175 requests/s |
| Lightest authenticated call (`/api/version`) | ~300–340 requests/s |
| Server-side search | **~25–28 requests/s** |
| Success rate in every final run | 100% (no errors or timeouts) |

- **The limit is one Node process, not the hardware.** Throughput stops rising at about 4 concurrent requests. More load only lengthens the queue, so latency grows in step with concurrency. The server process used about 125–150% of one core and ~225 MB of memory while the machine's other cores sat mostly idle.
- **Search is the one expensive operation.** It reads every note in the vault one after another, so it costs about 35 ms of server time per search for a 300-note vault, and that grows with vault size. A few searches among many cheap requests are what produce the multi-second slow tail in the mixed workload.
- **The load test found a real bug**, now fixed: under concurrent API-key requests the key file could be read half-written and a valid key rejected with `401` ([details](#bug-found-and-fixed)).

## Conditions

| | |
|---|---|
| Machine | AMD Ryzen 7 5800H (8 cores / 16 threads), 39.4 GB RAM, Windows 11 Pro, on mains power, "Balanced" power mode |
| Server | `next start` of a production build (`bun run build`), Next.js 16.5.1, Node 22.18.0, started with `NODE_ENV=production` on port 3097 |
| Code | The working tree that became commits `eab68a6`–`855b8e5` on `master` |
| Data | A scratch vault: 4 users × 300 notes (10 folders × 30 notes, about 2 KB each). No encryption: plaintext vaults |
| Authentication | Ed25519 API-key bearer assertions, one key per user (the CLI/MCP path), with a fresh signed assertion minted at the start of each step |
| Clients | 4 Node processes on the **same machine**, adding up their throughput. Each step ran 15 s, with the first 3 s of each step excluded from the CPU sample |
| Network | Plain HTTP over localhost. No TLS, no Cloudflare Tunnel or Tailscale in front |

The same machine runs both the clients and the server, so the clients took some CPU away from the server. A separate load generator would measure slightly higher.

## Results

All columns are summed or aggregated across the 4 client processes. **p50** is the average of the clients' medians and **p95** the worst client's 95th percentile. **Server CPU** is the server process's CPU use as a percentage of one core, sampled mid-step.

### Concurrency sweep: `GET /api/version`

The lightest authenticated route, which shows the server's ceiling.

| Concurrent requests | Requests/s | p50 | p95 | Server CPU |
|---:|---:|---:|---:|---:|
| 4 | 338 | 11.5 ms | 15.2 ms | 125% |
| 16 | 310 | 50.5 ms | 72.8 ms | 122% |
| 32 | 298 | 106.2 ms | 133.9 ms | 128% |
| 64 | 302 | 208.5 ms | 260.4 ms | 125% |
| 128 | 328 | 377.8 ms | 529.3 ms | 129% |

Throughput is flat from 4 to 128 concurrent requests, so the server is saturated from the first step. Latency is then just the queue: p50 ≈ concurrency ÷ throughput.

### By endpoint

| Workload | Concurrent | Requests/s | p50 | p95 | Server CPU |
|---|---:|---:|---:|---:|---:|
| Login page | 32 | 967 | 31.1 ms | 49.6 ms | 125% |
| Read a note (`GET /api/files?path=`) | 32 | 239 | 117.1 ms | 219.5 ms | 131% |
| Manifest (`GET /api/manifest`, the sync poll) | 32 | 238 | 130.6 ms | 162.1 ms | 131% |
| File tree (`GET /api/files`) | 32 | 224 | 137.8 ms | 204.7 ms | 129% |
| Save a note (`PUT /api/files`) | 16 | 177 | 85.3 ms | 136.9 ms | 149% |
| Search, rare term (few matches) | 8 | 28 | 285.5 ms | 365.0 ms | 205% |
| Search, rare term | 32 | 28 | 1,079.8 ms | 1,352.2 ms | 210% |
| Search, term in every note (~4,800 matches) | 16 | 25 | 599.9 ms | 958.8 ms | 207% |

### Mixed workload

60% note reads, 15% file tree, 10% manifest, 10% saves, 5% search. The search in this mix uses the heavy term that matches every note, so its slow tail is a pessimistic case.

| Concurrent | Requests/s | p50 | p95 (worst client) | Server CPU |
|---:|---:|---:|---:|---:|
| 16 | 139 | 31.2 ms | 1,009.6 ms | 176% |
| 32 | 120 | 62.1 ms | 2,085.5 ms | 158% |
| 64 | 123 | 148.1 ms | 2,783.0 ms | 152% |

The median stays low, but the slowest 5% of requests wait behind searches (seconds, not milliseconds), because a search keeps the one process busy for tens of milliseconds at a time.

### Where the time goes

Measured separately, one request at a time, inside the server code:

| Step | Time |
|---|---:|
| Verify an API-key assertion (total) | ~0.27 ms |
| of which: read and parse `.api-keys.json` | ~0.19 ms |
| of which: Ed25519 signature check | ~0.05 ms |
| Read and parse `.users.json` | ~0.13 ms |

At about 330 requests/s the server spends roughly 3 ms of one core per request. Authentication is under a tenth of that. The rest is Next.js request handling, the per-request user and vault lookups, and logging. I did not profile it further.

## Bug found and fixed

The first runs returned `401` for nearly every request, even though the keys were valid.

- **Cause:** `.api-keys.json` was rewritten in place each time a key was used, to record "last used". A concurrent request could read the file while it was truncated, parse it as empty, and reject a valid key.
- **Impact in real use:** the CLI and the MCP clients would see random authentication failures whenever several requests overlapped.
- **Fix** (`eab68a6`): writes to `.api-keys.json` and `.users.json` are now atomic (temp file plus rename, with a short retry for Windows file locks, in `lib/atomicWrite.ts`). Changes to the key store are processed one at a time, "last used" is stamped at most once a minute per key, and a damaged key file now raises an error instead of being treated as empty and overwritten.
- **Tests:** `lib/apiKeyStore.test.ts` (concurrent lookups during writes, no lost updates, the once-a-minute limit, and the corrupt-file guard).
- **After the fix:** every request in every run succeeded, and the key file stayed valid.

## What this means for capacity

This part is an **estimate**, not a measurement. An editor open in a browser issues roughly one request every 5–10 seconds (a manifest poll every 30 seconds, autosave, opening notes). On that basis, about 120 requests/s of mixed traffic corresponds to somewhere around 600–1,000 people active at the same moment on a machine like this one. That is more than a personal or small-team deployment needs.

A Raspberry Pi, which the project documentation mentions as a target, would be far slower than this machine. Measure on the real host before relying on any figure here.

## Possible improvements

None of these have been implemented or measured. They are ordered by likely benefit.

1. **Search.** Read files with bounded concurrency instead of strictly one at a time, and cache or index the text. Search is the only operation that blocks the process for long.
2. **Authentication.** Cache the parsed `.api-keys.json` and `.users.json` and re-read them only when the file changes. Together they cost about 0.3 ms per request, around a tenth of the request cost.
3. **More server processes.** This should raise the ceiling, because the machine has many idle cores. But the app keeps its file-tree and manifest caches in memory inside each process, so several processes would need a shared or invalidated cache before it is safe.

## Limits of this test

- **One machine, localhost, no TLS.** Real traffic goes through a tunnel and TLS, which adds latency and CPU.
- **Plaintext vaults only.** End-to-end vaults decrypt in the browser, so the server does the same file reads and writes as for plaintext and should cost about the same (not measured). Server-managed vaults decrypt on the server for search and AI features, so their search should be slower than the plaintext search measured here (also not measured).
- **Small notes (about 2 KB) and 300 notes per user.** Larger notes and bigger vaults increase read and search costs.
- **No attachments, blog pages, share links or AI calls** in the mix.
- **Not a long-run test.** Each step lasted 15 seconds, so this says nothing about memory growth or behaviour over hours.
- **The load generator ran on the same machine.** Bun's own HTTP client stalled during long runs (not investigated), so the final runs used Node 22 clients instead.

## How the test was run

The test is repeatable with the scripts in [`scripts/loadtest/`](../scripts/loadtest/README.md):

1. `bun run loadtest:setup --dir <scratch>` creates the 4 users and their notes, registers one Ed25519 API key per user, and writes the keys to a credentials file. It refuses any directory it did not create itself.
2. `scripts/loadtest/bench.mjs` is one client process. It signs a short-lived assertion per request, then runs closed-loop workers for a fixed time, with each worker sending its next request when the previous one finishes. It records status codes and latencies.
3. `bun run loadtest` (`run.mjs`) starts 4 copies of the client in parallel, samples the server's CPU while they run, and sums the results.

The server was started against the scratch vault with `ORGANIZER_DIR` set on the command line, never against a real vault.

The numbers above came from an earlier, Windows-only version of these scripts. Re-running the committed scripts on the same machine gave the same picture: about 140–150 requests/s mixed, 200–210 saves, 290 note reads and 29 searches (rare term), with every request succeeding. The committed version fixed one flaw in the original harness, where parallel clients wrote to the same note paths.
