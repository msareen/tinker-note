/**
 * Command-line options of the desktop app. Each one has a matching setting (Settings → Desktop); a flag
 * overrides the setting for this run, except `--server`, which is the same as connecting and is remembered.
 *
 *   --server <url>       connect to this server (saved, like the Connect screen)
 *   --notes-dir <dir>    the default notes folder for this run
 *   --local              start in Local mode this run even if a server is configured
 *
 * Both `--flag value` and `--flag=value` are accepted. Anything else that starts with `-` is left for Chromium.
 */
export interface CliFlags {
  server?: string
  notesDir?: string
  local: boolean
}

const VALUE_FLAGS = new Set(['--server', '--notes-dir'])

/** Splits the app's own flags from the rest. `rest` keeps argv's order and everything that is not ours. */
export function parseCliFlags(args: string[]): { flags: CliFlags; rest: string[] } {
  const flags: CliFlags = { local: false }
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    const eq = a.indexOf('=')
    const name = eq > 0 ? a.slice(0, eq) : a
    if (name === '--local') {
      flags.local = true
    } else if (VALUE_FLAGS.has(name)) {
      let value: string | undefined = eq > 0 ? a.slice(eq + 1) : undefined
      if (value === undefined && i + 1 < args.length && !args[i + 1].startsWith('--')) value = args[++i]
      if (value) {
        if (name === '--server') flags.server = value
        else flags.notesDir = value
      }
    } else rest.push(a)
  }
  return { flags, rest }
}

/** `argv` without the app's own flags (and their values), so a flag's value can never be mistaken for a file to open. */
export function withoutAppFlags(argv: string[], packaged: boolean): string[] {
  const skip = packaged ? 1 : 2
  return [...argv.slice(0, skip), ...parseCliFlags(argv.slice(skip)).rest]
}
