import path from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

const repoRoot = path.resolve(__dirname, '..')

// The web app's Tailwind config lists its `content` globs relative to the process's working directory, which is
// `desktop/` here, so they matched nothing and every utility class was dropped (an unstyled app). Make them
// absolute, and add the desktop screens' own classes.
const rootTailwind = require(path.join(repoRoot, 'tailwind.config.js'))
const tailwindConfig = {
  ...rootTailwind,
  content: [
    path.join(__dirname, 'src/renderer/**/*.{html,ts,tsx}'),
    path.join(repoRoot, 'index.html'),
    path.join(repoRoot, 'src/**/*.{ts,tsx}'),
    path.join(repoRoot, 'components/**/*.{ts,tsx}'),
  ],
}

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
    css: { postcss: { plugins: [require('tailwindcss')(tailwindConfig), require('autoprefixer')()] } },
    resolve: { alias: [{ find: /^@\//, replacement: `${repoRoot}/` }] },
    server: { fs: { allow: [repoRoot] } },
    define: { __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? '0.0.0') },
    build: { outDir: path.join(__dirname, 'out/renderer'), emptyOutDir: true, rollupOptions: { input: path.join(__dirname, 'src/renderer/index.html') } },
  },
})
