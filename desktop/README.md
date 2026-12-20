# Tinker Note — desktop app

An Electron shell around the same React app the browser runs. It adds two things a browser can't: **Local mode** (open a `.md` / `.html` file or a folder straight from disk, no account) and **OS file association** (double-click a note to edit it). It can also connect to a Tinker Note server, like the web app.

| | Web app (PWA) | Desktop |
|---|---|---|
| Edit notes on a server (sync, offline cache, E2EE vault) | yes | yes |
| Open files and folders from disk, no account | no | **yes (Local mode)** |
| Double-click a `.md` to open it | no | **yes** |
| Sign in with the system browser (API credential held outside the page) | no | **yes** |
| Install | "Add to home screen" | installer from GitHub Releases |

Distributed only through GitHub Releases (`desktop-v*` tags). Never published to npm. **No telemetry.** The only network traffic of its own is the update check against GitHub Releases and requests to the server you configure.

## Install

Download the installer for your OS from the Releases page (`desktop-v…`): Windows: one setup `.exe` (per-user, no admin); macOS: one universal `.dmg` (Intel and Apple Silicon); Linux `.AppImage`. (The macOS `.zip` on the release is only for the in-app updater.) Check it against `SHA256SUMS-*.txt` if you like. Builds are unsigned unless the release notes say otherwise; Windows SmartScreen and macOS Gatekeeper will warn about an unsigned one. The app updates itself from the same releases: **Help → Check for Updates…** (or Settings → Desktop → Check for updates) says whether you are up to date, or offers *Download*, then *Restart now* / *Later* (a postponed update installs when you quit). It also checks quietly a few seconds after start and speaks up only if there is a newer version. Nothing downloads or restarts without your say-so.

## Starting up

The app **starts in Local mode**: it opens the folder you used last, or on a first run creates `Documents/Tinker Notes` with a Welcome note. No account or server is needed. To use a server, choose **File → Connect to a Server…** (or Settings → Local files → *Connect to a server…*); the address defaults to **https://tinkernote.in**. Once you've connected, the app starts on that server.

The **ribbon** at the window's left edge always shows which mode you're in: the **cloud** is Online (your server), the **disk** is Local (files on this computer). The active one is highlighted with a bar on its left; hover it for the server or folder name. Click the other icon to switch: the cloud goes back to your server (or to the Connect screen if you haven't set one up), the disk opens your local notes folder. Unsaved changes can veto the switch, as with any other location change. (The ribbon appears in the wide layout; a window narrower than 1024 px uses the compact mobile layout, which has none.)

### Settings and command-line options

Everything configurable is in **Settings → Desktop**, and has a matching command-line flag (a flag applies to that run and overrides the setting, except `--server`, which is the same as connecting and is remembered):

| Setting | Flag | What it does |
|---|---|---|
| Default server | `--server <url>` | The address the Connect screen offers (`https://tinkernote.in` unless you run your own; `http` only for `localhost`). The flag connects to that server right away. |
| Default notes folder | `--notes-dir <folder>` | Opened at startup instead of the last-used folder. Empty = `Documents/Tinker Notes`. Absolute local path; network (UNC) paths are refused. In Settings → Desktop, **Browse…** opens the system folder picker. |
| — | `--local` | Start in Local mode this run even though a server is configured. |

Both `--flag value` and `--flag=value` work. Anything else on the command line is a file or folder to open. Settings are stored in `settings.json` in the data folder (no secrets in it).

## Use it without an account (Local mode)

- **The open folder is named at the top of the sidebar.** Click it to open another folder or file, show this one in File Explorer/Finder, or go back to a recent one. On a first run the Welcome note opens.
- **Workspaces of several folders.** *Add Folder to Workspace…* (that menu, or File) puts another folder next to the open one, as in VS Code: each folder is a top-level entry of the tree, notes can be moved between them, and a new note with no folder chosen goes into the first one. Remove a folder from the same menu, or right-click it → *Remove Folder from Workspace* (its files stay on disk). The workspace is remembered and reopens on the next start, and shows up under Recent.
- **Where is this file?** Right-click any note or folder (or the open note's ⋯ menu): *Show in File Explorer* (Finder on a Mac), *Copy Path*, *Open in Integrated Terminal*, *Open in System Terminal*. Notes are plain files in the folder you opened; on a first run that's `Documents/Tinker Notes`.
- **Integrated terminal.** `` Ctrl+` `` shows or hides the terminal panel under the editor (starting a terminal if there is none), `` Ctrl+Shift+` `` opens another one as a new tab; the **Terminal** menu has the same plus *Kill Terminal* and *Open in System Terminal*. Shells start in the workspace's first folder (or the folder you right-clicked): PowerShell 7 if installed, else Windows PowerShell; your `$SHELL` on macOS/Linux. Drag the panel's top edge to resize it. In Local mode terminals never start outside the open folders. While connected to a server there is no local folder, so a terminal starts in your home folder, and the app asks you to confirm first (once per window session, with a native dialog the page cannot answer for you). Tick **Always allow** in that dialog to stop being asked; Settings → Desktop → *Ask me again* undoes it. Only the dialog can grant this, so page script cannot switch the prompt off. Terminals are not offered in the browser, and they end when you switch location or reload.
- File → **Open File…** / **Open Folder…**, or double-click a `.md`, `.markdown`, `.mdown`, `.html`, `.htm` or `.txt` file, or run `"Tinker Note" path/to/notes`.
- **File associations.** The installer registers those types with the Tinker Note icon (the app's own logo; drop `md.ico`/`md.icns`-style files into `build/` to give a type its own). On Windows, a default you already chose for a type ("Open with → Always use this app") still wins; pick Tinker Note there to make it the default. On macOS `.txt` is offered in "Open With" without claiming it. On Linux the app is listed as a handler for `text/markdown`, `text/html` and `text/plain`, but files keep the icon theme's icons.
- The app can only touch what you opened: a single file, or that folder and below. Links, junctions and `..` can't lead it out; hidden files, `.bak` files and non-notes aren't listed.
- Saving writes the file in place, atomically, and keeps a `name.md.bak` of the first save of a session. Frontmatter is preserved byte for byte. Deleting sends the file to the OS trash.
- If another program changes a file you have open: a clean tab reloads silently; if you have unsaved edits you get the conflict dialog and your text is not overwritten.
- Local mode never contacts a server and never uses your account or vault.
- Opening another file while you have unsaved edits asks first; closing the window does too.

Not available in Local mode yet: pasting an image, full-text search across the folder (only notes already opened), images referenced relative to a note in a sub-folder, publish/share, recycle bin, sync, vault.

## Connect to a server

File → **Connect to a Server…** → check the server address (prefilled with `https://tinkernote.in`; change the default in Settings → Desktop, e.g. for a self-hosted server) → **Connect** → **Sign in with your browser**. The app opens your system browser at `<server>/cli-auth`, shows a verification code, and you approve it there if the page shows the same code. The app then holds an API credential **in its main process**, encrypted with the OS keychain (Windows DPAPI / macOS Keychain / libsecret). The page you edit in never sees it. "Use password sign-in here instead" signs in inside the app the usual way.

An encrypted vault still asks for your Vault Password when you open the app (the vault key lives only in memory). Sign out (Settings) revokes the key on the server. If your server is older than the app expects, you'll get a one-time notice naming what won't work.

**Import:** drop a folder onto the editor and it is copied into the vault with its structure; relative images are uploaded (encrypted when the vault is) and relinked; existing notes are never overwritten (a second copy is made); dropping the same folder again adds nothing. Dragging between a Local pane and a Vault pane is not built yet.

## Verifying a download and updates

Each installer on a release has a SHA-256 in `SHA256SUMS-*.txt` and a build-provenance attestation: `gh attestation verify Tinker-Note-<version>-win-x64.exe --repo msareen/tinker-note` proves it was built by this repository's release workflow from the tagged commit.

**Until the installers are code-signed** (Windows SmartScreen and macOS Gatekeeper will warn, and macOS cannot auto-update an unsigned app), an update is authenticated only by TLS to GitHub and the hash in the release's `latest.yml`; there is no publisher signature to check. Someone who could replace a release's assets could ship a malicious update, which is why releases are drafted by CI, approved by the owner, and the tag must be on `master`.

## Files and uninstalling

The app's data folder is Electron's default for the product name (Windows `%APPDATA%\Tinker Note`, macOS `~/Library/Application Support/Tinker Note`, Linux `~/.config/Tinker Note`; *not* checked on every OS). It holds `settings.json` (just the server URL), `credentials.bin` (encrypted credential), window state, recents, logs (`logs/main.log`, scrubbed of tokens and cookies) and Local-mode caches. To forget the sign-in, sign out in the app or delete `credentials.bin`. **Uninstalling never touches your notes**; the Windows uninstaller keeps this folder unless you delete it.

## Develop

```bash
bun install
bun run desktop:dev                # electron-vite dev (HMR)
bun run desktop:build              # bundle main, preload and renderer
bun run --cwd desktop dist:dir     # unpacked app in desktop/release/ (no installer)
bun run --cwd desktop dist         # installers for this OS, unsigned unless signing env vars are set (never publishes)
bun run --cwd desktop dist:test    # a copy with the debugger fuse on, in release-test/, for e2e/packaged.mjs only (never ship it)
node desktop/e2e/fuses.mjs         # asserts the shipped binary's Electron fuses (after dist:dir)
bun test desktop                   # unit tests: IPC schemas, path grants, LocalFs, credentials, proxy, compat
node desktop/e2e/smoke.mjs        # Playwright-Electron: launch + security checks
node desktop/e2e/local.mjs        # Local mode
node desktop/e2e/workspace.mjs    # workspaces of several folders, file actions, integrated terminal
node desktop/e2e/todo.mjs         # the Todo board in Local mode (and connected, with E2E_SERVER/E2E_ORGANIZER)
node desktop/e2e/print.mjs        # Export to PDF in Local mode (rendered by the app itself; note menu and File menu)
# against a throwaway server (never your real vault):
env ORGANIZER_DIR=/tmp/v NEXTAUTH_URL=http://localhost:3097 NEXTAUTH_SECRET=… bun run dev:server --port 3097
E2E_SERVER=http://localhost:3097 E2E_ORGANIZER=/tmp/v node desktop/e2e/{connected,auth,import,todo}.mjs
```

Electron's binary isn't downloaded by `bun install`; if it's missing run `node desktop/node_modules/electron/install.js`.

## Security baseline

`contextIsolation`, `sandbox`, no Node in the page, a dependency-free preload, a privileged `app://tinker` scheme served from the bundle, CSP set by headers, all navigation and window-open locked to the app (links open in the system browser, `http(s)` only), permissions denied by default, every IPC channel checked for sender and validated with zod, the `TINKER_E2E` test hook disabled in packaged builds, and these Electron fuses in the shipped binary: `RunAsNode` off, `EnableNodeOptionsEnvironmentVariable` off, `EnableNodeCliInspectArguments` off, `EnableCookieEncryption` on, `EnableEmbeddedAsarIntegrityValidation` on, `OnlyLoadAppFromAsar` on, `GrantFileProtocolExtraPrivileges` off (`e2e/fuses.mjs` asserts them on every platform in CI). A release has no DevTools (the menu entries are gone and an opened one is closed), the window never navigates to `/api/*`, proxied API responses carry the same CSP and `nosniff` as the app's own files, and changing the server address from the page asks you first in a native dialog. Details: `feature/react-migration/phase-7-electron-shell.md`.

## Troubleshooting

- **"Server is out of date" notice:** the server lacks a capability the app was built against; update the server. The app keeps working with what it supports.
- **Browser sign-in says the server doesn't support it:** it predates `GET /api/cli-auth`; use password sign-in, or update the server.
- **Nothing happens when I double-click a file:** the OS association is set at install time; reinstall, or use File → Open File.
- **Blank window on Linux:** run the AppImage with `--no-sandbox` only as a last resort; prefer fixing the system's user-namespace setting.
- Logs: `<data folder>/logs/main.log`.

## Platform notes (macOS, Linux)

Developed and tested on Windows only. The code is written to be portable, and a review for macOS found and fixed the Windows assumptions below; none of it has been run on a Mac.

- Windows-only filename rules (reserved names like `con.md`, trailing dots/spaces, `: * ? " < > |`) apply **only on Windows**; on macOS/Linux those are ordinary names. Control characters, `\`, `..` and absolute paths are refused everywhere.
- Folder containment is case-insensitive on macOS (default APFS/HFS+), and grants use the native `realpath` there so `/var` → `/private/var` and case differences resolve to one canonical path.
- The app keeps running with no window on macOS (standard behaviour); a file opened from Finder/Dock then opens a new window. The `activate` and `open-file` events are handled; `open-file` is registered before `ready`.
- macOS auto-update needs the **zip** artifact alongside the dmg (added), and the app must be **signed** for Squirrel.Mac to apply an update; an unsigned build can be installed but not auto-updated.
- **`bun run dev` fails with `Error: Electron uninstall`:** the Electron binary was never downloaded (its install script didn't run under bun). Run `node desktop/node_modules/electron/install.js` once (CI does the same).
- **An unsigned packaged build dies at launch on Apple Silicon** (exit 137, `SIGKILL (Code Signature Invalid)`, crash in `Electron Framework`): flipping the fuses modifies the framework after its only (linker-made) signature. `build/adhoc-sign.cjs` (`afterSign`) re-seals the bundle ad hoc when it doesn't verify, and does nothing when a real identity signed it. It must not use `--options runtime`, which makes dyld reject the ad-hoc framework ("different Team IDs"). A downloaded unsigned app still needs right-click → Open (Gatekeeper).
- The integrated terminal uses `node-pty` (built against N-API, so it needs no rebuild for Electron; `npmRebuild: false`). Windows and macOS use its prebuilt binaries; on **Linux it compiles during `bun install`** (needs `python3`, `make`, `g++`, which the Ubuntu CI runner has). Its files are unpacked from the asar (`asarUnpack`). Verified packaged on Windows only; the macOS `spawn-helper` and the Linux build are not.
- **Spellcheck** is on. On Linux (and on Windows where the system spell checker is unavailable) Chromium downloads Hunspell dictionaries from Google's servers the first time a language is used; macOS and Windows 8+ use the operating system's checker and download nothing. Turn spellcheck off in the OS language settings if you do not want that request.
- On Linux the credential store refuses Electron's `basic_text` fallback (no keyring ⇒ nothing is written to disk; the sign-in lasts until you quit).
- Not verified on macOS: dmg/zip build, notarisation (`notarize: true` needs the Apple secrets), universal binary, the Dock/Finder open flow, Keychain prompts on an unsigned build, `fs.watch`-based watching of large folders.
