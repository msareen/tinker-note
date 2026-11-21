# tinker-note MCP server

Standalone MCP server (Streamable HTTP at `/mcp`) for a tinker-note vault. Each request authenticates with the caller's own `tnk_…` API key as `Authorization: Bearer`.

```bash
npm ci && npm run build          # bundles ../connected-lib into dist/server.js (needs the full repo checkout)
node dist/server.js
```

Env (also read from the repo-root `.env.local`; real environment variables win): `MCP_PORT` (3100), `MCP_HOST` (127.0.0.1), `TINKER_API_URL` (http://127.0.0.1:3000), and `MCP_ALLOW_INSECURE=1` — required to bind a non-loopback `MCP_HOST` (the server refuses to start there otherwise) and it disables the HTTPS check.

From the repo root: `bun run mcp` (dev, runs the TypeScript directly — needs Bun), `bun run mcp:build`, `bun run mcp:start`, `bun run mcp:pm2`.

Full documentation — tools, auth model, security notes, deployment and client setup: [`docs/mcp-server.md`](../docs/mcp-server.md).
