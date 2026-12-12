import path from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

const repoRoot = path.resolve(__dirname, '..')

// Tailwind 4 finds class names by scanning from `base`, and the process's working directory is `desktop/` here,
// so point it at the repository root (the shared components live there; desktop/src is inside it).
const tailwind = require('@tailwindcss/postcss')({ base: repoRoot })

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: [{ find: /^@\//, replacement: `${repoRoot}/` }] },
    build: { outDir: 'out/main', rollupOptions: { input: path.join(__dirname, 'src/main/index.ts') } },
  },
  // The sandboxed preload can only require 'electron', so everything else is bundled in.
  preload: {
    build: { outDir: 'out/preload', rollupOptions: { input: path.join(__dirname, 'src/preload/index.ts'), output: { format: 'cjs', entryFileNames: 'index.js' } } },
  },
  renderer: {
    root: path.join(__dirname, 'src/renderer'),
    // The web app's static assets (icons, favicon) are the same files.
    publicDir: path.join(repoRoot, 'public'),
    plugins: [react()],
    css: { postcss: { plugins: [tailwind] } },
    resolve: { alias: [{ find: /^@\//, replacement: `${repoRoot}/` }] },
    server: { fs: { allow: [repoRoot] } },
    define: { __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? '0.0.0') },
    build: { outDir: path.join(__dirname, 'out/renderer'), emptyOutDir: true, rollupOptions: { input: path.join(__dirname, 'src/renderer/index.html') } },
  },
})
