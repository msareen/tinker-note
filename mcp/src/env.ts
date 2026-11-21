/**
 * Loads the MCP-related settings from the repo's `.env.local`, so the
 * standalone process can be configured next to the app. `bun run setup` does
 * not prompt for these; add them by hand only to change the defaults.
 * Only an allowlist of keys is read — the rest of that file (NEXTAUTH_SECRET,
 * OAuth credentials, …) never enters this process. Real environment variables
 * win, matching how Next.js treats `.env.local`.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnvFile } from '../../connected-lib/src/api.js'

const KEYS = ['MCP_PORT', 'MCP_HOST', 'TINKER_API_URL', 'MCP_ALLOW_INSECURE']

// src/env.ts and the bundled dist/server.js are both two levels below the repo root.
const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.env.local')
const fromFile = parseEnvFile(envFile)
for (const key of KEYS) {
  if (!process.env[key] && fromFile[key]) process.env[key] = fromFile[key]
}
