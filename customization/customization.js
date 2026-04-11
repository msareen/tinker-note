#!/usr/bin/env node
/**
 * Post-build customization script.
 *
 * Patches public/manifest.json and copies custom icons from
 * customization/icons/ to public/icons/. App strings (name, blog title,
 * Telegram bot info, etc.) are read directly from this config at runtime
 * by the Next.js server — no bundle patching needed.
 *
 * Usage:
 *   node customization/customization.js
 *
 * Config file: customization/customization-config.json
 * Icons:       customization/icons/192x192.png, 512x512.png
 */

const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')

// ---------------------------------------------------------------------------
// 1. Load config (merge user values over defaults)
// ---------------------------------------------------------------------------

const DEFAULTS = {
  appName: 'Tinker Note',
  appShortName: 'Tinker Note',
  appDescription: 'Markdown notes reader and editor',
  manifestId: 'com.tinkernote.app',
}

const configPath = path.join(ROOT, 'public/customization-config.json')
let userConfig = {}
if (fs.existsSync(configPath)) {
  try {
    userConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    console.log('  loaded customization/customization-config.json')
  } catch (e) {
    console.error('  ERROR: failed to parse customization/customization-config.json:', e.message)
    process.exit(1)
  }
} else {
  console.log('  no customization-config.json found — using defaults')
}

const config = { ...DEFAULTS, ...userConfig }

// ---------------------------------------------------------------------------
// 2. Patch public/manifest.json
// ---------------------------------------------------------------------------

const manifestPath = path.join(ROOT, 'public/manifest.json')
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
manifest.id = config.manifestId
manifest.name = config.appName
manifest.short_name = config.appShortName
manifest.description = config.appDescription
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
console.log('  patched: public/manifest.json')

// ---------------------------------------------------------------------------
// 3. Copy custom icons (if any)
// ---------------------------------------------------------------------------

const iconSrc = path.join(__dirname, 'icons')
const iconDst = path.join(ROOT, 'public/icons')
if (fs.existsSync(iconSrc)) {
  for (const f of fs.readdirSync(iconSrc)) {
    const src = path.join(iconSrc, f)
    const dst = path.join(iconDst, f)
    if (fs.statSync(src).isFile()) {
      fs.copyFileSync(src, dst)
      console.log(`  copied icon: ${f}`)
    }
  }
}

// ---------------------------------------------------------------------------
// Done
// ---------------------------------------------------------------------------

console.log('\u2713 customization applied')
