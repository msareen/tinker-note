// Asserts the Electron fuses of the SHIPPED binary (release/…, from `dist`/`dist:dir`), not the test build.
// `node desktop/e2e/fuses.mjs [path-to-app]` — path to the executable (Windows/Linux) or the .app bundle (macOS).
import fs from 'node:fs'
import path from 'node:path'
import fuses from '@electron/fuses'
import { check, desktopDir, finish } from './launch.mjs'

const defaults = {
  win32: ['win-unpacked', 'Tinker Note.exe'],
  darwin: ['mac-universal', 'Tinker Note.app'],
  linux: ['linux-unpacked', 'tinker-note'],
}
const target = process.argv[2] ?? process.env.TINKER_PACKAGED_EXE ?? path.join(desktopDir, 'release', ...defaults[process.platform])
if (!fs.existsSync(target)) { console.error(`not found: ${target}`); process.exit(2) }
// A path inside the bundle (…/Contents/MacOS/Tinker Note) means the bundle itself.
const app = process.platform === 'darwin' ? target.replace(/\/Contents\/MacOS\/[^/]+$/, '') : target

const { FuseV1Options, getCurrentFuseWire } = fuses
// The wire holds one character per fuse: '1' enabled, '0' disabled, 'r' removed (FuseState is a type-only export).
const ENABLED = 49, DISABLED = 48
const wire = await getCurrentFuseWire(app)
const expected = {
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
}
for (const [id, want] of Object.entries(expected)) {
  const name = FuseV1Options[id]
  const state = wire[id]
  check(`fuse ${name} is ${want ? 'on' : 'off'}`, state === (want ? ENABLED : DISABLED), `is ${state === ENABLED ? 'on' : state === DISABLED ? 'off' : `removed (${state})`}`)
}
finish()
