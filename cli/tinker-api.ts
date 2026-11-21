/**
 * Public programmatic entry point (`@msareen/tinker-note-cli/api`).
 *
 * The implementation lives in `connected-lib/` (shared with the MCP server);
 * this file only re-exports it so the published subpath keeps its shape. The
 * build bundles the shared code into `dist/`, so the npm package still has no
 * runtime dependencies.
 */
export * from '../connected-lib/src/api.js'
