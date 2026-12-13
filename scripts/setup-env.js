#!/usr/bin/env node
// Interactive first-time setup wizard for .env.local — Windows, macOS, Linux.
// Usage: bun run setup-env  (or: node scripts/setup-env.js)

const fs = require('fs')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const readline = require('readline')
const { spawnSync } = require('child_process')

const TARGET_ENV = path.join(process.cwd(), '.env.local')
const MARKER_START = '# >>> tinker-note env (scripts/setup-env.js) >>>'
const MARKER_END = '# <<< tinker-note env (scripts/setup-env.js) <<<'

// ---------------------------------------------------------------------------
// Minimal ANSI styling — no dependencies. Falls back to plain text when not
// running in a color-capable TTY (CI, piped output, NO_COLOR set).
// ---------------------------------------------------------------------------
const supportsColor = process.stdout.isTTY && !process.env.NO_COLOR
const c = (code) => (str) => (supportsColor ? `\x1b[${code}m${str}\x1b[0m` : str)
const style = {
  bold: c('1'),
  dim: c('2'),
  cyan: c('36'),
  green: c('32'),
  yellow: c('33'),
  red: c('31'),
  magenta: c('35'),
}

const icon = {
  info: style.cyan('i'),
  ok: style.green('✓'),
  warn: style.yellow('⚠'),
  arrow: style.cyan('→'),
}

function hr(char = '─', len = 60) {
  console.log(style.dim(char.repeat(len)))
}

function header(title) {
  console.log('')
  hr('═')
  console.log(style.bold(style.magenta(`  ${title}`)))
  hr('═')
}

function step(n, total, title) {
  console.log('')
  console.log(style.bold(`${style.cyan(`[${n}/${total}]`)} ${title}`))
}

function info(text) {
  console.log(`  ${icon.info} ${style.dim(text)}`)
}

function warn(text) {
  console.log(`  ${icon.warn}  ${style.yellow(text)}`)
}

function ok(text) {
  console.log(`  ${icon.ok} ${style.green(text)}`)
}

// ---------------------------------------------------------------------------
// Load existing .env.local so re-running the wizard offers current values
// as defaults instead of forcing you to retype everything.
// ---------------------------------------------------------------------------
function loadExisting() {
  const existing = {}
  if (fs.existsSync(TARGET_ENV)) {
    const lines = fs.readFileSync(TARGET_ENV, 'utf-8').split('\n')
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const idx = trimmed.indexOf('=')
      if (idx === -1) continue
      existing[trimmed.slice(0, idx)] = trimmed.slice(idx + 1)
    }
  }
  return existing
}

const rl = readline.createInterface({ input: process.stdin, output: process.stdout })

function ask(question) {
  return new Promise((resolve) => rl.question(question, resolve))
}

async function prompt(varName, defaultValue, isCurrent = false) {
  const label = isCurrent ? `current: ${defaultValue}` : defaultValue
  const shown = defaultValue ? style.green(label) : style.dim('required')
  const answer = await ask(`  ${style.bold(varName)} ${style.dim('[')}${shown}${style.dim(']')}: `)
  return answer.trim() || defaultValue || ''
}

function mask(value) {
  if (!value) return style.dim('(empty)')
  if (value.length <= 8) return '*'.repeat(value.length)
  return value.slice(0, 4) + '*'.repeat(Math.min(value.length - 4, 20))
}

// ---------------------------------------------------------------------------
// Global (OS-level) persistence — as an alternative to writing .env.local.
// ---------------------------------------------------------------------------
function unixProfilePath() {
  const shell = (process.env.SHELL || '').toLowerCase()
  const home = os.homedir()
  if (shell.includes('zsh')) return path.join(home, '.zshrc')
  if (fs.existsSync(path.join(home, '.bash_profile'))) return path.join(home, '.bash_profile')
  return path.join(home, '.bashrc')
}

function applyGlobalEnvWindows(vars) {
  for (const [key, value] of vars) {
    const result = spawnSync('setx', [key, value], { stdio: 'ignore' })
    if (result.status !== 0) {
      warn(`Failed to set ${key} via setx (exit ${result.status}).`)
    }
  }
  ok('Set via Windows user environment variables (setx).')
  warn('setx only affects NEW terminal windows — restart your terminal/IDE before running the app.')
}

function applyGlobalEnvUnix(vars) {
  const profile = unixProfilePath()
  let contents = fs.existsSync(profile) ? fs.readFileSync(profile, 'utf-8') : ''

  // Strip any previous block this script wrote, so re-running replaces it
  // instead of stacking duplicate exports.
  const startIdx = contents.indexOf(MARKER_START)
  const endIdx = contents.indexOf(MARKER_END)
  if (startIdx !== -1 && endIdx !== -1) {
    contents = contents.slice(0, startIdx) + contents.slice(endIdx + MARKER_END.length)
  }

  const block = [
    MARKER_START,
    ...vars.map(([key, value]) => `export ${key}="${value.replace(/"/g, '\\"')}"`),
    MARKER_END,
    '',
  ].join('\n')

  contents = contents.replace(/\s*$/, '\n') + '\n' + block
  fs.writeFileSync(profile, contents, 'utf-8')
  ok(`Wrote environment variables to ${profile}`)
  warn(`Run "source ${profile}" or open a new terminal for the change to take effect.`)
}

function applyGlobalEnv(varsObj) {
  const vars = Object.entries(varsObj).filter(([, value]) => value)
  if (process.platform === 'win32') {
    applyGlobalEnvWindows(vars)
  } else {
    applyGlobalEnvUnix(vars)
  }
}

const TOTAL_STEPS = 10

async function main() {
  const existing = loadExisting()

  header('tinker-note — first-time environment setup')
  info('Press Enter to accept the value shown in [brackets].')
  if (Object.keys(existing).length > 0) {
    info(`Existing ${style.bold('.env.local')} found — its values are pre-filled as defaults.`)
  }
  warn('If a variable is already set as a GLOBAL/OS environment variable, it overrides .env.local — check there first if a value doesn\'t seem to take effect.')

  // Step 0 — scope -------------------------------------------------------------
  step(0, TOTAL_STEPS, 'Setup scope')
  info('Local: writes .env.local in this project (default, only affects this checkout).')
  info(
    process.platform === 'win32'
      ? 'Global: saves as Windows user environment variables (setx) — available to any terminal/app.'
      : 'Global: appends export lines to your shell profile (~/.bashrc, ~/.bash_profile, or ~/.zshrc).'
  )
  const scopeAnswer = (await ask(`  ${style.bold('Scope')} ${style.dim('[local/global] [')}${style.green('local')}${style.dim(']')}: `))
    .trim()
    .toLowerCase()
  const scope = scopeAnswer === 'global' || scopeAnswer === 'g' ? 'global' : 'local'
  ok(`Using ${style.bold(scope)} scope.`)

  // Step 1 — ORGANIZER_DIR ---------------------------------------------------
  step(1, TOTAL_STEPS, 'Notes storage location')
  info('Absolute path to the directory where notes/vaults will be stored.')
  if (existing.ORGANIZER_DIR) {
    info('Leaving this blank keeps the current value unchanged.')
    info(
      fs.existsSync(existing.ORGANIZER_DIR)
        ? `Path exists: ${existing.ORGANIZER_DIR}`
        : `Path does not exist yet: ${existing.ORGANIZER_DIR} (will be created if kept)`
    )
  }
  const organizerDefault = existing.ORGANIZER_DIR || path.join(process.cwd(), '.dev-notes')
  const ORGANIZER_DIR = await prompt('ORGANIZER_DIR', organizerDefault, !!existing.ORGANIZER_DIR)
  if (!fs.existsSync(ORGANIZER_DIR)) {
    fs.mkdirSync(ORGANIZER_DIR, { recursive: true })
    ok(`Created ${ORGANIZER_DIR}`)
  } else {
    ok(`Path exists: ${ORGANIZER_DIR}`)
  }

  // Step 2 — NEXTAUTH_URL -----------------------------------------------------
  step(2, TOTAL_STEPS, 'App base URL')
  info('Where this app is served from (e.g. http://localhost:3000, or your Tailscale/public URL).')
  const NEXTAUTH_URL = await prompt('NEXTAUTH_URL', existing.NEXTAUTH_URL || 'http://localhost:3000')

  // Step 3 — NEXTAUTH_SECRET ---------------------------------------------------
  step(3, TOTAL_STEPS, 'Session secret')
  info('Signs NextAuth session cookies. Leave blank to auto-generate a strong random one.')
  const secretAnswer = (await ask(`  ${style.bold('NEXTAUTH_SECRET')} ${style.dim('[blank = auto-generate]')}: `)).trim()
  let NEXTAUTH_SECRET = secretAnswer
  if (!NEXTAUTH_SECRET) {
    NEXTAUTH_SECRET = crypto.randomBytes(32).toString('base64')
    ok('Generated a random NEXTAUTH_SECRET.')
  }

  // Step 4 — Google OAuth -------------------------------------------------------
  step(4, TOTAL_STEPS, 'Google OAuth (optional)')
  info('From Google Cloud Console -> APIs & Services -> Credentials.')
  info('Leave both blank to use email/password accounts only (register at /register).')
  const GOOGLE_CLIENT_ID = await prompt('GOOGLE_CLIENT_ID', existing.GOOGLE_CLIENT_ID || '')
  const GOOGLE_CLIENT_SECRET = await prompt('GOOGLE_CLIENT_SECRET', existing.GOOGLE_CLIENT_SECRET || '')

  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
    info('No Google credentials — sign in with an email/password account created at /register.')
  } else {
    ok('Google sign-in enabled (email/password accounts also work).')
  }

  // Step 5 — Admin -----------------------------------------------------------
  step(5, TOTAL_STEPS, 'Admin account')
  info("Email you'll sign in with — gets the admin UI to approve/reject other sign-ups.")
  const ADMIN_EMAIL = await prompt('ADMIN_EMAIL', existing.ADMIN_EMAIL || '', !!existing.ADMIN_EMAIL)
  if (!ADMIN_EMAIL) {
    warn('No ADMIN_EMAIL set — the admin/user-management UI will be disabled.')
  }

  // Step 6 — Gemini (optional) ------------------------------------------------
  step(6, TOTAL_STEPS, 'Gemini API key (optional)')
  info('Enables AI text transformation, voice transcription, and photo-note transcription.')
  const GEMINI_API_KEY = await prompt('GEMINI_API_KEY', existing.GEMINI_API_KEY || '')

  // Step 7 — Audit retention ---------------------------------------------------
  step(7, TOTAL_STEPS, 'Activity retention')
  info('How many days of vault activity (and of revoked/expired API keys) to keep.')
  info('Older entries are deleted automatically. Leave blank for the 15-day default.')
  let AUDIT_RETENTION_DAYS = await prompt(
    'AUDIT_RETENTION_DAYS',
    existing.AUDIT_RETENTION_DAYS || '15'
  )
  if (!(Number(AUDIT_RETENTION_DAYS) > 0)) {
    warn(`"${AUDIT_RETENTION_DAYS}" is not a positive number — falling back to 15.`)
    AUDIT_RETENTION_DAYS = '15'
  }

  // Step 8 — Server-managed vaults (optional) ----------------------------------
  step(8, TOTAL_STEPS, 'Server-managed vaults (optional)')
  info('Lets users choose to have the server unlock their encrypted vault (no password on new')
  info('devices, server search, admin password reset, remote MCP). End-to-end vaults are unaffected.')
  info('Store the key outside ORGANIZER_DIR and its backups: with both, server-managed vaults can be read.')
  let SERVER_VAULT_KEY = existing.SERVER_VAULT_KEY || ''
  const serverAnswer = (
    await ask(
      `  ${style.bold('Enable server-managed vaults?')} ${style.dim(SERVER_VAULT_KEY ? '[Y/n, a key is already set]' : '[y/N]')}: `
    )
  )
    .trim()
    .toLowerCase()
  const enableServer = SERVER_VAULT_KEY ? serverAnswer !== 'n' : serverAnswer === 'y'
  if (!enableServer) {
    if (SERVER_VAULT_KEY) {
      warn('Removing SERVER_VAULT_KEY: every server-managed vault will need its password again, and admin reset stops working.')
    }
    SERVER_VAULT_KEY = ''
  } else if (!SERVER_VAULT_KEY) {
    SERVER_VAULT_KEY = crypto.randomBytes(32).toString('base64url')
    ok('Generated a SERVER_VAULT_KEY. Back it up somewhere safe: losing it locks the server out (users keep their passwords).')
  }
  let MCP_PORT = ''
  if (enableServer) {
    info('Optional: the port `tinkernote mcp service install` listens on, to serve /mcp. Blank = no remote MCP.')
    MCP_PORT = await prompt('MCP_PORT', existing.MCP_PORT || '')
    if (MCP_PORT && !/^\d+$/.test(MCP_PORT)) {
      warn(`"${MCP_PORT}" is not a port number — leaving MCP_PORT unset.`)
      MCP_PORT = ''
    }
  }

  // Step 9 — Reverse proxy ------------------------------------------------------
  step(9, TOTAL_STEPS, 'Reverse proxy / tunnel (TRUST_PROXY)')
  info('Whether to believe the client address a proxy in front of the app reports. It feeds the rate')
  info('limits on sign-in/registration, and it decides whether a request counts as https.')
  info('  none        directly reachable (localhost, LAN, Tailscale): use the socket address (default)')
  info('  cloudflare  behind a Cloudflare Tunnel: use CF-Connecting-IP')
  info('  <number>    that many proxies of yours sit in front: use X-Forwarded-For, counted from the right')
  info('Behind the tunnel you MUST pick cloudflare, or every visitor shares one rate-limit bucket.')
  info('Pick it only when the app is reachable solely through the tunnel; otherwise a client could forge the header.')
  let TRUST_PROXY = await prompt('TRUST_PROXY', existing.TRUST_PROXY || 'none')
  TRUST_PROXY = TRUST_PROXY.trim().toLowerCase()
  if (TRUST_PROXY !== 'none' && TRUST_PROXY !== 'cloudflare' && !/^[1-9]\d*$/.test(TRUST_PROXY)) {
    warn(`"${TRUST_PROXY}" is not none, cloudflare or a number — using none.`)
    TRUST_PROXY = 'none'
  }
  if (TRUST_PROXY === 'none' && /^https:\/\/(?!localhost|127\.0\.0\.1)/.test(NEXTAUTH_URL)) {
    warn('NEXTAUTH_URL is a public https address. If a tunnel or proxy fronts the app, set TRUST_PROXY (see docs/setup-cloudflair-tunnel.md).')
  }
  if (TRUST_PROXY === 'none') TRUST_PROXY = '' // the default: leave it unset

  rl.close()

  // ---------------------------------------------------------------------------
  const envVars = {
    ORGANIZER_DIR,
    NEXTAUTH_URL,
    NEXTAUTH_SECRET,
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    ADMIN_EMAIL,
    GEMINI_API_KEY,
    AUDIT_RETENTION_DAYS,
    SERVER_VAULT_KEY,
    MCP_PORT,
    TRUST_PROXY,
  }

  header(scope === 'global' ? 'Saving (global)' : 'Saving (local)')
  if (scope === 'global') {
    applyGlobalEnv(envVars)
  } else {
    const lines = [`# Generated by scripts/setup-env.js on ${new Date().toString()}`]
    for (const [key, value] of Object.entries(envVars)) {
      if (!value && ['GEMINI_API_KEY', 'SERVER_VAULT_KEY', 'MCP_PORT', 'TRUST_PROXY'].includes(key)) continue
      lines.push(`${key}=${value}`)
    }
    // Keep anything added by hand that the wizard doesn't ask about (GEMINI_MODEL,
    // GEMINI_VOICE_MODEL, …) instead of silently dropping it on a re-run.
    const extras = Object.entries(existing).filter(([key]) => !(key in envVars))
    if (extras.length) {
      lines.push('', '# Kept from the previous .env.local')
      for (const [key, value] of extras) lines.push(`${key}=${value}`)
    }
    fs.writeFileSync(TARGET_ENV, lines.join('\n') + '\n', 'utf-8')
    ok(`Wrote ${TARGET_ENV}`)
  }

  // ---------------------------------------------------------------------------
  header('Summary')
  const summaryRows = [
    ['ORGANIZER_DIR', ORGANIZER_DIR],
    ['NEXTAUTH_URL', NEXTAUTH_URL],
    ['NEXTAUTH_SECRET', mask(NEXTAUTH_SECRET)],
    ['GOOGLE_CLIENT_ID', GOOGLE_CLIENT_ID ? mask(GOOGLE_CLIENT_ID) : style.dim('(empty)')],
    ['GOOGLE_CLIENT_SECRET', GOOGLE_CLIENT_SECRET ? mask(GOOGLE_CLIENT_SECRET) : style.dim('(empty)')],
    ['ADMIN_EMAIL', ADMIN_EMAIL || style.dim('(empty)')],
    ['GEMINI_API_KEY', GEMINI_API_KEY ? mask(GEMINI_API_KEY) : style.dim('(skipped)')],
    ['AUDIT_RETENTION_DAYS', AUDIT_RETENTION_DAYS],
    ['SERVER_VAULT_KEY', SERVER_VAULT_KEY ? mask(SERVER_VAULT_KEY) : style.dim('(off)')],
    ['MCP_PORT', MCP_PORT || style.dim('(off)')],
    ['TRUST_PROXY', TRUST_PROXY || style.dim('(none: socket address)')],
  ]
  const labelWidth = Math.max(...summaryRows.map(([label]) => label.length))
  for (const [label, value] of summaryRows) {
    console.log(`  ${style.bold(label.padEnd(labelWidth))}  ${value}`)
  }

  header('Next steps')
  console.log(`  ${icon.arrow} bun install ${style.dim('(or npm install)')}`)
  if (scope === 'global') {
    console.log(`  ${icon.arrow} Open a new terminal window (so the OS-level env vars are picked up).`)
  }
  console.log(`  ${icon.arrow} bun run dev`)
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
    console.log(`  ${icon.arrow} Open /register to create an email/password account, then set its "approval" to "approved" in .users.json in ${style.bold(ORGANIZER_DIR)}.`)
    console.log(`    ${style.dim('(You are the first user, so no one else can approve you yet.)')}`)
  } else {
    console.log(`  ${icon.arrow} Sign in with Google using ${style.bold(ADMIN_EMAIL || '<ADMIN_EMAIL>')}, then complete signup.`)
    console.log(`  ${icon.arrow} Edit .users.json in ${style.bold(ORGANIZER_DIR)}: set your entry's "approval" to "approved".`)
    console.log(`    ${style.dim('(You are the first user, so no one else can approve you yet.)')}`)
  }
  console.log('')
}

main().catch((err) => {
  console.log('')
  console.log(`  ${style.red(style.bold('Setup failed:'))} ${err.message || err}`)
  process.exit(1)
})
