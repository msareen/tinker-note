import { defineConfig } from 'tsup'

/**
 * Bundles the CLI and its public `./api` entry together with the shared
 * `../connected-lib` sources, so the published package still has no runtime
 * dependencies and keeps the `dist/tinker-note-cli.js` + `dist/tinker-api.js`
 * layout that `bin`/`exports` and `readVersion()`/`findSkillFile()` rely on.
 * `splitting: false` keeps each entry a standalone file (no shared chunks).
 *
 * The stdio MCP server is a third entry, `dist/tinker-mcp.js`, with the MCP SDK
 * and zod bundled in (`noExternal`; they're devDependencies). The CLI imports
 * it by a computed path, so it is only loaded by `tinkernote mcp`.
 */
export default defineConfig({
  entry: {
    'tinker-note-cli': 'tinker-note-cli.ts',
    'tinker-api': 'tinker-api.ts',
    'tinker-mcp': 'mcp/server.ts',
  },
  format: ['esm'],
  platform: 'node',
  target: 'node18',
  outDir: 'dist',
  clean: true,
  splitting: false,
  noExternal: ['@modelcontextprotocol/sdk', 'zod'],
  dts: { entry: { 'tinker-note-cli': 'tinker-note-cli.ts', 'tinker-api': 'tinker-api.ts' } },
  sourcemap: false,
})
