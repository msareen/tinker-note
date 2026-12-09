# Load test

The harness behind [`docs/performance-report.md`](../../docs/performance-report.md). It measures how many
requests per second one tinker-note server can serve, per endpoint and for a mixed workload.

**Only ever run it against a scratch vault.** The `write` and `mixed` scenarios create notes, and the setup
script refuses any directory it did not create itself.

## Steps

```bash
# 1. Create a scratch vault: 4 users x 300 notes, one API key each.
bun run loadtest:setup --dir /tmp/tn-loadtest          # --users --folders --notes to change the size

# 2. Build and start the server against it (production build, as deployed). The env prefix matters:
#    a real ORGANIZER_DIR in your shell would otherwise win over any .env.local.
bun run build
env ORGANIZER_DIR=/tmp/tn-loadtest NODE_ENV=production bun run start --port 3097

# 3. Find the server's process id (optional, only for the CPU column), then run a plan.
#    Linux: ss -ltnp | grep 3097     macOS: lsof -ti :3097     Windows: netstat -ano | findstr :3097
bun run loadtest --creds /tmp/tn-loadtest/.loadtest-creds.json --pid <server pid> \
  --plan version:4,version:32,read:32,tree:32,manifest:32,write:16,search_rare:8,mixed:32 --secs 15
```

The driver is plain Node and needs no install. `BASE=http://host:port` points it at another address
(default `http://127.0.0.1:3097`).

## Scenarios

| Name | Request |
|---|---|
| `version` | `GET /api/version`, the lightest authenticated call |
| `read` | `GET /api/files?path=` for a random note |
| `tree` | `GET /api/files`, the file tree |
| `manifest` | `GET /api/manifest`, the sync poll |
| `write` | `PUT /api/files`, saving a note |
| `search` | `GET /api/search?q=roadmap`, a term in every note (worst case) |
| `search_rare` | `GET /api/search`, a term in one note (cost of the scan itself) |
| `login_page` | `GET /login`, no credential |
| `mixed` | 60% read, 15% tree, 10% manifest, 10% write, 5% search |

A plan step is `scenario:totalConcurrency`, split over `--procs` client processes (default 4).

## Reading the output

```
version      c=32   rps=   298  p50~  106.2ms  p95(max)=  133.9ms  server CPU= 128%  ok=100.0%
```

`rps` is summed over the clients, `p50` averaged and `p95` the worst client's. `server CPU` is a percentage of
**one** core. `ok` below 100% means errors or timeouts, so check that before trusting the throughput.

If throughput stays flat as concurrency rises while latency grows, the server (one Node process) is saturated.
The clients run on the same machine as the server unless `BASE` points elsewhere, so they take some of its CPU.

## Notes

- Run the client under Node, not Bun (`run.mjs` already does): Bun's `fetch` stalled during long runs.
- Compare runs only on the same machine, power mode and build.
- The first step of a run includes warm-up (caches, JIT) and reads low. Put a throwaway step first, for example `mixed:16`.
- Plaintext vaults only. Encrypted vaults need a Vault Key in the client, which this harness does not have.
