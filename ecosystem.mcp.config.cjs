// pm2 process definition for the standalone MCP server (mcp/dist/server.js).
// Used by `bun run mcp:pm2` (and therefore `bun run pm2:update`):
// `pm2 startOrRestart` starts it the first time and restarts it afterwards.
module.exports = {
  apps: [
    {
      name: 'tinker-note-mcp',
      script: 'mcp/dist/server.js',
      // pm2 resolves `script` against cwd, which defaults to wherever pm2 was invoked.
      cwd: __dirname,
      interpreter: 'node',
      // Don't spin forever if it can't start (e.g. a bad MCP_HOST refuses to bind).
      max_restarts: 10,
      restart_delay: 2000,
    },
  ],
}
