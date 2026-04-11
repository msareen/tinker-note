#!/usr/bin/env node
/**
 * Post-build customization script.
 *
 * Patches the compiled Next.js output in .next/ with values from
 * customization/config.json (gitignored). Run after `next build`,
 * before starting the server.
 *
 * Usage:
 *   node scripts/customize.js
 *
 * Config file: customization/config.json
 * Icons:       customization/icons/192x192.png, 512x512.png
 *
 * All config fields are optional — defaults match the built-in values
 * so the script is always safe to run even without a config file.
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
  loginTagline: 'Private markdown notes',
  blogTitle: 'Blog',
  blogSubtitle: 'Published notes',
  telegramBotName: 'TinkerNoteBot',
  telegramBotUrl: 'https://t.me/TinkerNoteBot',
}

const configPath = path.join(ROOT, 'customization/config.json')
let userConfig = {}
if (fs.existsSync(configPath)) {
  try {
    userConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    console.log('  loaded customization/config.json')
  } catch (e) {
    console.error('  ERROR: failed to parse customization/config.json:', e.message)
    process.exit(1)
  }
} else {
  console.log('  no customization/config.json found — using defaults')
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

const iconSrc = path.join(ROOT, 'customization/icons')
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
// 4. Helpers
// ---------------------------------------------------------------------------

/** Recursively collect all .js files under dir */
function walkJs(dir) {
  const results = []
  if (!fs.existsSync(dir)) return results
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...walkJs(full))
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      results.push(full)
    }
  }
  return results
}

/**
 * Apply an array of [from, to] string replacements to every .js file
 * in the given directory.
 *
 * @param {string} dir
 * @param {[string, string][]} replacements
 * @param {{ recursive?: boolean }} opts
 */
function patchFiles(dir, replacements, opts = {}) {
  if (!fs.existsSync(dir)) return

  const files = opts.recursive
    ? walkJs(dir)
    : fs.readdirSync(dir)
        .filter((f) => f.endsWith('.js'))
        .map((f) => path.join(dir, f))

  for (const file of files) {
    let src = fs.readFileSync(file, 'utf8')
    let changed = false
    for (const [from, to] of replacements) {
      if (src.includes(from)) {
        src = src.split(from).join(to) // replaceAll without regex
        changed = true
      }
    }
    if (changed) {
      fs.writeFileSync(file, src)
      console.log(`  patched: ${path.relative(ROOT, file)}`)
    }
  }
}

// ---------------------------------------------------------------------------
// 5. Server component bundles — .next/server/app/**
//    (server components compile to readable JS; string literals survive)
// ---------------------------------------------------------------------------

// Order matters: replace "Tinker Not" before "Tinker Note" so "Note" isn't
// left dangling after the first replacement, then replace any remaining
// "Tinker Note" occurrences (footer text etc.)
const serverReplacements = [
  ['Tinker Not', config.appName],
  ['Tinker Note', config.appName],
  ['Markdown notes reader and editor', config.appDescription],
  ['Published notes', config.blogSubtitle],
  ['Private markdown notes', config.loginTagline],
]
patchFiles(path.join(ROOT, '.next/server/app'), serverReplacements, { recursive: true })

// ---------------------------------------------------------------------------
// 6. Blog title — targeted replacement only in blog page bundles
//    "Blog" is too short for a global replace; patch specific files only.
// ---------------------------------------------------------------------------

if (config.blogTitle !== DEFAULTS.blogTitle) {
  const blogDir = path.join(ROOT, '.next/server/app/blog')
  const blogReplacements = [
    // RSC element children (both quote styles, minified)
    [`children:"Blog"`, `children:"${config.blogTitle}"`],
    [`children:'Blog'`, `children:'${config.blogTitle}'`],
    // Back-link text on the post page
    [`\u2190 Blog`, `\u2190 ${config.blogTitle}`],
  ]
  patchFiles(blogDir, blogReplacements, { recursive: true })
}

// ---------------------------------------------------------------------------
// 7. Client chunk bundles — .next/static/chunks/
//    Login page is 'use client'; its compiled JS lives here.
// ---------------------------------------------------------------------------

// Derive display host from telegramBotUrl for the QR caption
let tgDisplayHost = 't.me/TinkerNoteBot'
try {
  const u = new URL(config.telegramBotUrl)
  tgDisplayHost = u.hostname + u.pathname // e.g. "t.me/TinkerNoteBot"
} catch {
  // leave as default if URL is malformed
}

const clientReplacements = [
  // Replace full URL first, then shorter substrings
  ['https://t.me/TinkerNoteBot', config.telegramBotUrl],
  ['t.me/TinkerNoteBot', tgDisplayHost],
  // Button / caption text
  ['Open @TinkerNoteBot', `Open @${config.telegramBotName}`],
  ['@TinkerNoteBot', `@${config.telegramBotName}`],
  // App name (same order: partial first to avoid "Note" leftovers)
  ['Tinker Not', config.appName],
  ['Tinker Note', config.appName],
  ['Private markdown notes', config.loginTagline],
]
patchFiles(path.join(ROOT, '.next/static/chunks'), clientReplacements, { recursive: false })

// ---------------------------------------------------------------------------
// Done
// ---------------------------------------------------------------------------

console.log('\u2713 customization applied')
