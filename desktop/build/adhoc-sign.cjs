// electron-builder `afterSign` hook (macOS only).
//
// Flipping Electron fuses rewrites bytes inside "Electron Framework" and the main executable after their
// original ad-hoc signature was made (and the universal merge rewrites them again). With a real Developer ID
// identity electron-builder signs the whole bundle afterwards and everything is consistent. With NO identity
// (local builds, forks, CI without secrets) nothing re-signs, so the bundle keeps a stale, linker-only
// signature: on Apple Silicon the kernel kills the app at launch with "SIGKILL (Code Signature Invalid)" the
// first time it touches a modified page.
//
// So when the bundle does not verify, seal it ad hoc ourselves. Deliberately WITHOUT `--options runtime`:
// library validation would reject an ad-hoc framework ("mapping process and mapped file have different
// Team IDs"). A bundle that already verifies (a real identity, from CSC_LINK / CSC_NAME or found in the
// keychain) is left alone, so this can never replace a real signature.

const { execFileSync } = require('node:child_process')
const path = require('node:path')

function verifies(app) {
  try {
    execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') return

  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  if (verifies(app)) return // signed properly (or still intact): nothing to do

  console.log(`  • no valid signature: ad-hoc signing ${path.basename(app)} (the fuse flip invalidated it)`)
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
  execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' })
}
