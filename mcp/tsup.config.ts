import { defineConfig } from 'tsup'

/** Bundles the server plus `../connected-lib` into one file; the MCP SDK and zod stay external runtime deps. */
export default defineConfig({
  entry: ['src/server.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node18',
  outDir: 'dist',
  clean: true,
  splitting: false,
  dts: false,
})
