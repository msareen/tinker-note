import { defineConfig } from 'tsup'

/**
 * Bundles the CLI and its public `./api` entry together with the shared
 * `../connected-lib` sources, so the published package still has no runtime
 * dependencies and keeps the `dist/tinker-note-cli.js` + `dist/tinker-api.js`
 * layout that `bin`/`exports` and `readVersion()`/`findSkillFile()` rely on.
 * `splitting: false` keeps each entry a standalone file (no shared chunks).
 */
export default defineConfig({
  entry: ['tinker-note-cli.ts', 'tinker-api.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node18',
  outDir: 'dist',
  clean: true,
  splitting: false,
  dts: true,
  sourcemap: false,
})
