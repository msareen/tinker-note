/**
 * Step of `bun run pm2:update`: if the remote MCP service (`tinkernote-mcp`,
 * set up by `bun run pm2:mcp:install`) is registered with pm2, rebuild the CLI
 * and restart it, so a deploy updates the app and the MCP service together.
 * A host without the service is skipped with a note, not failed.
 *
 * `pm2 save` is left to the caller (`pm2:update` saves once at the end).
 * Usage: `bun scripts/pm2-mcp-update.ts`
 */
import { $ } from 'bun'

const SERVICE = 'tinkernote-mcp' // cli/mcp/service.ts SERVICE_NAME

async function isRegistered(): Promise<boolean> {
  const r = await $`pm2 jlist`.quiet().nothrow()
  if (r.exitCode !== 0) return false
  // pm2 can print notices before the JSON list.
  const text = r.stdout.toString()
  const start = text.indexOf('[')
  if (start === -1) return false
  try {
    return (JSON.parse(text.slice(start)) as { name?: string }[]).some((p) => p.name === SERVICE)
  } catch {
    return false
  }
}

if (!(await isRegistered())) {
  console.log(`pm2 has no "${SERVICE}" process: skipping the MCP update (set it up with \`bun run pm2:mcp:install\`).`)
  process.exit(0)
}

console.log(`Updating "${SERVICE}": rebuilding the CLI, then restarting it.`)
await $`bun run mcp:build`
await $`pm2 restart ${SERVICE} --update-env`
