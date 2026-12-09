# Phase 5 — Cutover & cleanup

**Goal:** Next.js is gone. One process serves the SPA, the API and the public pages. Released as `app-v1.0.0`.

## Tasks
1. Server serves the built SPA (`dist/`) with SPA fallback for app routes only (not for `/api`, `/blog`, `/share`, `/mcp`), long-cache hashed assets, no-cache `index.html` and `sw.js`.
2. `/mcp` runtime reverse proxy when `MCP_PORT` is set (D6); health route; header handling unchanged. Update `scripts/setup-cloudflare-tunnel.sh` docs only if the listening port convention changes (it should not).
3. Delete `app/` (pages) and move the handlers to their final home (`server/api/**` or keep the path with a rename PR; one mechanical move, no behaviour change), `next.config.js`, `next-env.d.ts`, `proxy.ts`, `@ducanh2912/next-pwa`, `next`, `next-auth`, generated `public/sw.js`/`workbox-*.js` gitignores.
4. Scripts: `build` (Vite + server bundle, then `customization/customization.js`), `start`, `start:80`, `dev` (drop `dev:next`), `pm2:start`, `pm2:start:80`, `pm2:update`, `pm2:mcp:*`, `mcp:build`, `setup` (`setup-env.js` env names kept), `migrate-schema`, `loadtest*`, `reset-password`, `server-key` all keep their names (D7). Check `scripts/` and `customization/` for paths into `.next/` or Next's runtime config. Fix `tsconfig` (`cli/` still excluded; add `desktop/` later).
5. Docs: rewrite the AGENTS.md sections that mention Next (Architecture/API Layer, Authentication, PWA, "This is NOT the Next.js you know" block removed, Commands), `README.md`, `docs/setup-cloudflair-tunnel.md`, `code-structure.md`, e2ee-tests README/conventions (the commands are unchanged; the "how to run" notes are re-verified).
6. **Run the full parity gate** and the loadtest. Compare resident memory and cold-start with the baseline.
7. Release: `app-v1.0.0` via the `git-release` skill; release notes call out the one-time re-login, the new runtime `/mcp` proxy, unchanged API/CLI.
8. Migration for existing deployments: `bun run pm2:update` must work as-is; document `.env.local` compatibility.

## Acceptance
- Exit criteria 1, 2, 4 and 5 of `testing.md` §9 hold on `web-prod`; contract diff clean; on-disk format cross-open test (vault made by `next` opens in `web-prod` and back); old CLI vs new server and new CLI vs old server green.
- `grep -r "from 'next" --include=*.ts --include=*.tsx .` (excluding `node_modules`) is empty; `next` not in `package.json`.
- Parity gate fully green against the baseline; CLI login, `sync`, `mcp` and remote MCP verified against the new server.
- A fresh clone → `bun install && bun run setup && bun run dev` works.

## Rollback
`pre-react-migration` tag / `app-v0.x`; data formats unchanged so no data migration to undo.
