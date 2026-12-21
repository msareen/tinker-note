# Covers: cli/login.ts (browserLogin, startLoopback, probeServer, verificationCode, normalizeServerUrl,
#   buildAuthUrl, readCompletionCode), cli/logout.ts (stripCredentials, clearCredentialFile),
#   cli/tinker-note-cli.ts (cmdAuth, pasteAuth, writeTokenConfig, cmdLogout, cmdMcp, cmdMcpService,
#   cmdInstall, cmdInstallRemote, cmdUninstall, chooseAgents, reportSteps, cmdWhoami),
#   cli/install.ts (agentSpecs, detectAgents, parseAgentList, launchSpec, mergeMcpJson, upsertTomlServer,
#   removeMcpJson, removeTomlServer, remoteEntry, installAgent, uninstallAgent),
#   cli/mcp/server.ts, cli/mcp/tools.ts, cli/mcp/http.ts, cli/mcp/service.ts, cli/skills/tinkernote/SKILL.md,
#   connected-lib/src/cliAuth.ts, connected-lib/src/vault.ts (VaultSession), connected-lib/src/api.ts
#   (decodeTinkerToken, loadConfigFromEnv, X-Tinker-Remote-Mcp), src/routes/CliAuthRoute.tsx,
#   components/cliAuth/CliAuthClient.tsx, server/api/cli-auth/route.ts, server/api/keys/route.ts (publicKey and
#   scope modes), lib/apiAuth.ts (requireAuth allowRemoteMcp), lib/remoteMcp.ts,
#   server/api/app-state/remote-mcp/route.ts, server/gate.ts (/mcp, /api/cli-auth whitelist, callbackUrl),
#   server/mcpProxy.ts (/mcp forward), components/settings/{McpModal,RemoteMcpSection,SettingsPaneContent}.tsx
#
# Invocation and exit codes are as in 06c-cli-and-api-keys.feature: `tinkernote <cmd>` = the built CLI or
#   `bun run cli <cmd>`; exit 0 ok, 1 failure, 2 usage/config error. `fail()` messages go to stderr.
# NEVER touch the real ~/.tinker-cli: every scenario here points HOME / USERPROFILE at a scratch dir
#   (`<home>`), or passes `--file <scratch>/config.env`, and clears TINKER_TOKEN unless it sets one.
#   Agent config files are likewise redirected: HOME=<home>, CODEX_HOME=<home>/.codex, and (Windows)
#   APPDATA / LOCALAPPDATA under <home>. Put a stub dir without `claude` first on PATH so claude-code's
#   `claude mcp add-json` path is not taken unless a scenario says so.
# Server: the app on http://localhost:3097 (see 00-conventions.md); a remote MCP service is
#   `tinkernote mcp --http --port 3198 --app-url http://localhost:3097`. No scenario uses port 3000.
# Names used below:
#   <mcp client>   a stdio MCP client driven by the runner (spawns `tinkernote mcp`, sends JSON-RPC
#                  `initialize`, `tools/list`, `tools/call`); "calls <tool>" returns { content, isError }.
#   <remote client> POSTs JSON-RPC to http://localhost:3198/mcp with `Authorization: Bearer <token>`,
#                  `Accept: application/json, text/event-stream`.
#   a plain key    an ordinary key (server-generated, Settings -> Manage API Keys), token tnk_...
#   an E2EE key    a key minted with the Vault Password on an encrypted zero-knowledge vault; its token
#                  carries the X25519 private key (`x`).
#   a remote MCP key  minted by the "Create a remote MCP key" button; ApiKeyRecord.scope = "remote-mcp";
#                  token has no `x`.
#   <token fields> decode a token with: base64url-decode the part after "tnk_" -> JSON.
# UI strings verified: McpModal title "MCP", settings button "Connect coding agents", "Remote MCP",
#   "Allow remote MCP for my account", "Create a remote MCP key", "Shown once. It works only for remote MCP,
#   and only while this is on.", /cli-auth "Authorize the tinkernote CLI", "Verification code", "Authorize",
#   "Cancel", "CLI authorized", "Login cancelled", "Invalid login link".

Feature: CLI browser login, logout, local and remote MCP servers, and agent install

  Background:
    Given a fresh vault dir
    And the app is running on http://localhost:3097 with NEXTAUTH_URL=http://localhost:3097
    And a scratch <home> directory with no ~/.tinker-cli/config.env
    And TINKER_TOKEN is unset in the CLI's environment

  # ======================================================================
  # 1. Browser login (`tinkernote auth`)
  # ======================================================================

  @api
  Scenario: The capability probe is public and carries no account data
    When I GET /api/cli-auth with no credentials
    Then the status is 200 and the body is exactly {"cliAuth":1}

  @api
  Scenario: The /cli-auth page for a signed-out user bounces to login and keeps the request
    When I GET "/cli-auth?pub=P&xpub=X&state=S&host=h&port=40000" with no session cookie, not following redirects
    Then the response redirects to "/login"
    And the "callbackUrl" parameter of that redirect is "/cli-auth?pub=P&xpub=X&state=S&host=h&port=40000" (query string kept)

  @cli @smoke
  Scenario: Loopback login on a plain account writes a mode-600 config
    Given a plain account signed in to the browser
    When I run "tinkernote auth --url http://localhost:3097 --file <home>/config.env" and capture the authorize URL it prints
    Then stdout starts with "tinkernote auth — signing in to http://localhost:3097"
    And the URL has the form "http://localhost:3097/cli-auth?pub=…&xpub=…&state=…&host=<hostname>&port=<n>" with n >= 1024
    And stdout contains "Check that the page shows this verification code: " followed by XXXX-XXXX (Crockford base32, no I, L, O or U)
    And stdout contains "Waiting for the browser… (Ctrl+C to cancel)"

  @ui @cli @smoke
  Scenario: Approving in the browser completes the login
    Given a plain account signed in to the browser
    And "tinkernote auth" is waiting for the browser with the URL above
    When I open that URL in the signed-in browser
    Then the page heading is "Authorize the tinkernote CLI" and names the CLI's hostname and the account email
    And the "Verification code" shown equals the code printed by the terminal
    And the "Authorize" button is disabled
    When I tick "I ran tinkernote auth myself, and my terminal shows this same code." and click "Authorize"
    Then the page shows "CLI authorized" / "Returning to your terminal. You can close this tab."
    And the CLI's loopback page said "tinkernote CLI is signed in"
    And the CLI prints "Wrote <home>/config.env (permissions 600)." with "  server  http://localhost:3097" and the account email
    And the CLI prints "  vault   not encrypted"
    And the CLI prints "Signed in. Verify any time with: tinkernote whoami"
    And <home>/config.env holds a single TINKER_TOKEN="tnk_…" line under a "# tinkernote configuration — generated by `tinkernote auth`." comment
    And the file mode is 600 (POSIX)
    And "tinkernote whoami" prints "authenticated OK as <email> (key <keyId>) @ http://localhost:3097"

  @api
  Scenario: Client-supplied public key mode never returns private material
    Given a signed-in browser session and a valid base64url raw Ed25519 public key P
    When I POST /api/keys with {"label":"CLI on box","expiresInDays":90,"publicKey":P}
    Then the status is 200 and the body has id, label, publicKey (PEM), createdAt, expiresAt
    And the body has no "privateKey" and no "token"
    And ORGANIZER_DIR/.api-keys.json holds the PEM for that id

  @api
  Scenario Outline: POST /api/keys input validation
    When I POST /api/keys from a signed-in session with <body>
    Then the status is <status> and the "error" is "<error>"
    Examples:
      | body                                                   | status | error                                                          |
      | {}                                                     | 400    | label is required                                              |
      | {"label":"x","publicKey":"not-a-key"}                  | 400    | publicKey must be a base64url raw Ed25519 public key           |
      | {"label":"x","scope":"admin"}                          | 400    | scope must be "remote-mcp" or omitted                          |
      | {"label":"x","scope":"remote-mcp","publicKey":"<good>"} | 400    | A remote MCP key can only be created from the app, by the server |

  @ui
  Scenario: The verification code must be confirmed before Authorize is enabled
    Given the /cli-auth page is open for a valid request
    When I leave the confirmation checkbox unticked
    Then "Authorize" is disabled
    When I tick it
    Then "Authorize" is enabled

  @ui
  Scenario: The default label and expiry on the authorize page
    Given the /cli-auth page is open for a request with host=laptop
    Then the label input holds "CLI on laptop"
    And the expiry <select> offers "30 days", "90 days", "1 year", "Never" with "90 days" selected
    When I clear the label and click "Authorize"
    Then I see "Label is required" and no POST /api/keys was sent

  @unit
  Scenario: The verification code is the same on both sides
    Given pub, xpub and state strings
    When the CLI computes SHA-256 over "tinkernote-cli-auth-v1\n<pub>\n<xpub>\n<state>" and formats the first 40 bits
    Then it equals what the page shows for the same query string
    And the format is XXXX-XXXX using the alphabet 0123456789ABCDEFGHJKMNPQRSTVWXYZ
    And changing any one of pub, xpub or state changes the code

  @ui
  Scenario: A link carrying someone else's keys shows a different code
    Given the terminal printed code A for its own request
    When I open a /cli-auth link with a different pub (an attacker's key) but the same state and host
    Then the page's "Verification code" differs from A
    And the user is expected to refuse (the tick box asserts the codes match)

  @ui
  Scenario Outline: Malformed login links are rejected with a reason
    When I open /cli-auth with <defect>
    Then the heading is "Invalid login link" and the text includes "<message>" and "Start again from your terminal with tinkernote auth."
    And no key is created
    Examples:
      | defect                              | message                                         |
      | pub that is not 32 bytes            | The link is missing a valid signing key.        |
      | xpub that is not 32 bytes           | The link is missing a valid encryption key.     |
      | a state under 16 bytes              | The link is missing a valid state value.        |
      | no host                             | The link is missing the computer name.          |
      | port=80                             | The link has an invalid port.                   |
      | port=abc                            | The link has an invalid port.                   |

  @ui @cli
  Scenario: Cancelling in the browser aborts the CLI without creating a key
    Given "tinkernote auth" is waiting on its loopback listener
    When I click "Cancel" on the authorize page
    Then the page shows "Login cancelled" / "No key was created. You can close this tab."
    And the CLI exits 2 with "Login was cancelled in the browser."
    And no config file was written
    And .api-keys.json has no new key

  @cli
  Scenario: A callback with the wrong state is refused and ignored
    Given "tinkernote auth" is waiting on its loopback port
    When I GET http://127.0.0.1:<port>/callback?state=WRONG&keyId=k&email=a@b.c
    Then the response is 400 with the page "Login failed" / "This login link has expired. Run tinkernote auth again."
    And the CLI is still waiting (it did not exit and wrote nothing)
    When I then complete the real login in the browser
    Then the CLI finishes normally

  @cli
  Scenario: The loopback listener answers only GET /callback
    Given "tinkernote auth" is waiting on its loopback port
    When I GET http://127.0.0.1:<port>/other and POST http://127.0.0.1:<port>/callback
    Then both return 404 with an empty body

  @cli
  Scenario: A callback missing keyId or email fails the login
    Given "tinkernote auth" is waiting on its loopback port
    When I GET /callback with the right state but no keyId
    Then the response is 400 "Login failed" / "The callback was incomplete."
    And the CLI exits 2 with "The browser returned an incomplete response."

  @cli
  Scenario: The loopback listener binds to 127.0.0.1 only
    Given "tinkernote auth" is waiting on its loopback port
    Then connecting to the port on the machine's LAN address is refused
    And connecting on 127.0.0.1 succeeds

  @manual
  Scenario: The browser wait times out after 10 minutes
    Given "tinkernote auth" is waiting and nobody approves
    When 10 minutes pass
    Then the CLI exits 2 with "Timed out waiting for the browser (10 minutes)."
    # manual: needs a 10 minute wait; LOGIN_TIMEOUT_MS is not configurable

  @cli
  Scenario: --no-browser prints a link and asks for a completion code
    Given a plain account signed in to the browser
    When I run "tinkernote auth --no-browser --url http://localhost:3097 --file <home>/config.env" with stdin piped
    Then stdout contains "Open this link in a browser where you're signed in to http://localhost:3097:"
    And the link has no "port" parameter
    And stdout contains "Check that the page shows this verification code: " and then the prompt "Completion code: "
    And no loopback listener is opened

  @ui @cli
  Scenario: The completion code is shown as a tnkc_ string and the CLI accepts it
    Given "tinkernote auth --no-browser" is waiting at "Completion code: "
    When I open the printed link, tick the confirmation and click "Authorize"
    Then the page shows "CLI authorized" with a <pre> starting "tnkc_" and a "Copy" button that becomes "Copied"
    When I paste that code into the terminal
    Then the CLI writes <home>/config.env as in the loopback flow and prints "Signed in. Verify any time with: tinkernote whoami"

  @cli
  Scenario: A completion code from a different attempt is rejected
    Given "tinkernote auth --no-browser" is waiting at "Completion code: "
    When I paste a tnkc_ code produced for another login attempt (different state)
    Then the CLI exits 2 with "That completion code belongs to a different login attempt. Run `tinkernote auth` again."
    And no config file is written

  @cli
  Scenario: Garbage at the completion prompt gets three tries
    Given "tinkernote auth --no-browser" is waiting at "Completion code: "
    When I enter "hello" three times
    Then each time stdout shows 'That is not a completion code (it starts with "tnkc_"). Try again.'
    And the third failure exits 2 with "No valid completion code entered."

  @cli
  Scenario: An empty completion code ends the login
    Given "tinkernote auth --no-browser" is waiting at "Completion code: "
    When stdin is closed (EOF)
    Then the CLI exits 2 with "No completion code entered."

  @cli
  Scenario: Over SSH the CLI falls back to manual mode by itself
    When I run "tinkernote auth" with SSH_CONNECTION=1.2.3.4 22 5.6.7.8 22 in the environment
    Then it behaves as --no-browser (link without a port, "Completion code: " prompt)
    And the same applies when only SSH_TTY is set

  @cli
  Scenario: An older server without the page fails fast and points at --paste
    Given the server answers GET /api/cli-auth with 404
    When I run "tinkernote auth --url http://localhost:3097"
    Then it exits 2 with "http://localhost:3097 doesn't support browser login yet (it needs a newer tinker-note app)."
    And the message ends "Run `tinkernote auth --paste` and paste a key from Settings → API Keys instead."
    And no browser was opened and no listener started

  @cli
  Scenario: An unreachable server is reported
    When I run "tinkernote auth --url http://127.0.0.1:9"
    Then it exits 2 with a message starting "Could not reach http://127.0.0.1:9:"

  @cli
  Scenario Outline: --url is normalized
    When I run "tinkernote auth --url <input>" against an unreachable host and read the "signing in to" line
    Then the line is "tinkernote auth — signing in to <normalized>"
    Examples:
      | input                  | normalized             |
      | example.com            | https://example.com    |
      | localhost:3097         | http://localhost:3097  |
      | 127.0.0.1:3097/        | http://127.0.0.1:3097  |
      | https://example.com/x/ | https://example.com/x  |

  @cli
  Scenario: The default server is https://tinkernote.in
    When I run "tinkernote auth" with no --url against a blocked network and read the first line
    Then it says "signing in to https://tinkernote.in"

  @cli
  Scenario: An invalid --url is a usage error
    When I run "tinkernote auth --url http://"
    Then it exits 2 with "Invalid --url: http://"

  @cli
  Scenario: auth, login and init are the same command
    When I run "tinkernote login --paste" and "tinkernote init --paste" with a good tnk_ token on stdin
    Then both write the config exactly as "tinkernote auth --paste" does

  @cli
  Scenario: --paste keeps a saved key on Enter and masks it
    Given <home>/config.env holds TINKER_TOKEN=<token>
    When I run "tinkernote auth --paste" and press Enter at the prompt
    Then stdout shows "(an API key is already saved: tnk_XXXX…YYYY — press Enter to keep it)" with only the first 4 chars after the prefix and the last 4 shown
    And the file still holds the same token

  @cli
  Scenario: --paste rejects a malformed key before writing anything
    When I run "tinkernote auth --paste" and enter "tnk_garbage"
    Then it exits 2 with a TinkerConfigError message ending " Nothing written."
    And no file was written

  @cli
  Scenario: --paste with no key at all writes nothing
    When I run "tinkernote auth --paste" and press Enter on an empty config
    Then it exits 2 with "No API key provided. Nothing written."

  @cli @e2ee
  Scenario: Login on an encrypted vault wraps the vault key to the CLI's X25519 key
    Given a fully-enrolled encrypted vault signed in and unlocked in the browser
    When I run "tinkernote auth --url http://localhost:3097 --file <home>/config.env" and open the printed URL
    Then the authorize page shows a "Vault Password" input and the text "Your Vault Password stays in this browser."
    When I tick the confirmation, enter the Vault Password and click "Authorize"
    Then ".vault.json" wraps.devices has an entry keyed by the new key id with "kind": "api-key"
    And the CLI's loopback callback carried vault=1
    And the decoded token in <home>/config.env has an "x" field (32-byte X25519 private key)
    And the CLI does not print "  vault   not encrypted"
    And "tinkernote cat a.md" prints decrypted text

  @ui @e2ee
  Scenario: A wrong Vault Password on the authorize page leaves no orphan key
    Given an encrypted vault and "tinkernote auth" waiting
    When I authorize with a wrong Vault Password
    Then the page shows "Incorrect Vault Password" and stays on the form
    And the key POSTed a moment earlier was revoked (DELETE /api/keys?id=<id>) and no wrap for it exists in .vault.json
    And the CLI is still waiting

  @ui @e2ee
  Scenario: The Vault Password is required on an encrypted vault
    Given an encrypted vault and the authorize page open
    When I click "Authorize" with an empty Vault Password
    Then I see "Enter your Vault Password" and no POST /api/keys was sent

  @unit
  Scenario: The token the CLI builds is its own
    Given a completed login result { keyId, email, vault: false }
    Then the packed token's seed is the CLI-generated Ed25519 seed, whose public half equals the "pub" it sent
    And a vault: false result produces a token with no "x" field

  # ======================================================================
  # 2. Logout
  # ======================================================================

  @cli @smoke
  Scenario: Logout revokes the key and deletes the config
    Given <home>/config.env was written by "tinkernote auth" for key K
    When I run "tinkernote logout"
    Then stdout contains "Revoked key K on http://localhost:3097."
    And stdout contains "Deleted <home>/config.env." and "Signed out of <email>."
    And the file is gone
    And ".api-keys.json" has K with revoked true
    And a request signed with K now fails with 401 "Invalid API key"

  @cli @e2ee
  Scenario: Logout on an encrypted vault removes the key's wrap
    Given a key K minted by browser login on an encrypted vault
    When I run "tinkernote logout"
    Then ".vault.json" wraps.devices no longer has an entry for K

  @cli
  Scenario: --keep-key forgets locally but leaves the key active
    Given <home>/config.env holds key K
    When I run "tinkernote logout --keep-key"
    Then stdout contains "Key K is still active on the server (--keep-key)." and "Deleted <home>/config.env."
    And K is not revoked in .api-keys.json

  @cli
  Scenario: An unreachable server leaves everything in place
    Given <home>/config.env holds key K for a server that is down
    When I run "tinkernote logout"
    Then it exits 1 with a message starting "Couldn't revoke key K on <url>:"
    And the message includes "Nothing was removed, so you can retry." and "tinkernote logout --keep-key"
    And the file is unchanged

  @cli
  Scenario Outline: An already-dead key is forgotten without error
    Given the server answers DELETE /api/keys with <status>
    When I run "tinkernote logout"
    Then stdout contains "Key K was already revoked or expired." and "Deleted <home>/config.env."
    Examples:
      | status |
      | 401    |
      | 404    |

  @cli
  Scenario: Other lines in the config file survive logout
    Given <home>/config.env holds "FOO=bar", a comment, and TINKER_TOKEN="…"
    When I run "tinkernote logout --keep-key"
    Then stdout contains "Removed the credentials from <home>/config.env."
    And the file still holds "FOO=bar" and the comment but no TINKER_TOKEN line

  @cli
  Scenario: Logout with nothing saved is a no-op
    When I run "tinkernote logout"
    Then stdout is "No saved credentials in <home>/.tinker-cli/config.env." and the exit code is 0

  @cli
  Scenario: Logout warns about credentials still set in the environment
    Given TINKER_TOKEN is also set in the shell environment
    When I run "tinkernote logout --keep-key"
    Then stderr contains "warning: TINKER_TOKEN is still set in your environment, so the CLI will keep using it. Unset it in your shell or profile."
    And with --json the "warnings" array holds the same text

  @cli
  Scenario: Logout points at a legacy per-directory file
    Given ./.tinker-cli.env in the cwd also holds credentials
    When I run "tinkernote logout --keep-key"
    Then stderr contains "also holds credentials. Clear it with: tinkernote logout --file .tinker-cli.env"

  @cli
  Scenario: --json logout output
    When I run "tinkernote logout --keep-key --json"
    Then stdout is JSON with ok true, file, fileAction "deleted", key "kept", keyId, email, warnings []

  @cli
  Scenario: Logout revokes the file's key, not the environment's
    Given the file holds key K1 and TINKER_TOKEN in the environment holds key K2
    When I run "tinkernote logout"
    Then K1 is revoked and K2 is not

  # ======================================================================
  # 3. Local stdio MCP server (`tinkernote mcp`)
  # ======================================================================

  @mcp @smoke
  Scenario: The server lists exactly thirteen tools and no sync
    Given a plain vault and TINKER_TOKEN set
    When <mcp client> sends initialize and tools/list
    Then the server name is "tinker-note"
    And the tools are exactly: list_notes, read_note, write_note, delete_note, move_note, reorder_note, create_folder, remove_folder, search_notes, publish_note, unpublish_note, list_published, whoami
    And there is no tool named "sync"

  @mcp
  Scenario: stdout carries only JSON-RPC
    When <mcp client> runs a full session
    Then every line the process wrote to stdout parses as JSON-RPC
    And diagnostics (if any) were written to stderr

  @mcp
  Scenario: Tool annotations tell the agent which tools are safe
    When <mcp client> lists tools
    Then list_notes, read_note, search_notes and whoami have readOnlyHint true
    And write_note, delete_note and remove_folder have destructiveHint true
    And write_note has idempotentHint true; move_note has destructiveHint false
    And reorder_note has destructiveHint false and idempotentHint true
    And publish_note has destructiveHint true and openWorldHint true; list_published has readOnlyHint true

  @mcp
  Scenario: reorder_note moves a note inside its folder and answers with the new order
    Given notes "mcp-r/a.md", "mcp-r/b.md", "mcp-r/c.md" (no saved order)
    When <mcp client> calls reorder_note {path:"mcp-r/c.md", position:"top"}
    Then the text is "moved mcp-r/c.md to position 1 in mcp-r\n1. c.md\n2. a.md\n3. b.md"
    When it calls reorder_note {path:"mcp-r/a.md", after:"mcp-r/b.md"}
    Then the text starts with "moved mcp-r/a.md to position 3 in mcp-r"
    When it calls list_notes {path:"mcp-r"}
    Then the rows are mcp-r, mcp-r/c.md, mcp-r/b.md, mcp-r/a.md
    And "tinkernote ls mcp-r" and the web sidebar (Manual sort) show the same order

  @mcp
  Scenario Outline: reorder_note refuses impossible requests as tool errors
    When <mcp client> calls reorder_note <args>
    Then the result has isError true and text containing "<message>"
    And ".app-state.json" is unchanged
    Examples:
      | args                                                     | message                     |
      | {path:"mcp-r/a.md"}                                      | Give exactly one of         |
      | {path:"mcp-r/a.md", position:"top", before:"mcp-r/b.md"} | Give exactly one of         |
      | {path:"mcp-r/nope.md", position:"top"}                   | No note or folder           |
      | {path:"mcp-r/a.md", before:"elsewhere/x.md"}             | move_note                   |
      | {path:"mcp-r/a.md", after:"mcp-r/a.md"}                  | before or after itself      |

  @mcp @remote
  Scenario: reorder_note works through remote /mcp
    Given a plain account with remote MCP enabled and a remote MCP key R, and notes "mcp-r/a.md", "mcp-r/b.md"
    When an MCP client connected to "<app>/mcp" with R calls reorder_note {path:"mcp-r/b.md", position:"top"}
    Then the text starts with "moved mcp-r/b.md to position 1"
    And the app answered PUT /api/order with 200, not 403 "remote-mcp-not-allowed"

  # Publishing: parity with the CLI's publish / unpublish / published (06c). Automated against a
  # fake server in cli/publish.test.ts; these run against the real one.

  @mcp
  Scenario: publish_note publishes the decrypted note and answers with its URL
    Given an encrypted vault with "mcp-p/post.md" containing "---\ntitle: MCP post\n---\nmcp-public-phrase"
    When <mcp client> calls publish_note {path:"mcp-p/post.md"}
    Then the text is "published mcp-p/post.md → <app>/blog/<blogName>/mcp-p/post"
    And "<app>/blog/<blogName>/mcp-p/post" shows "MCP post" and "mcp-public-phrase" to a signed-out browser
    And ".published/mcp-p/post.md" is plaintext and "mcp-p/post.md" on disk is still an envelope

  @mcp
  Scenario: publish_note tells the model the note becomes public
    When <mcp client> lists tools
    Then publish_note's description contains "PUBLIC ON THE INTERNET" and "Only call it when the user has explicitly asked"

  @mcp
  Scenario: write_note keeps a published note's public page current
    Given "mcp-p/post.md" is published
    When <mcp client> calls write_note {path:"mcp-p/post.md", content:"changed-public-phrase"}
    Then the text ends with "also updated its public copy → <app>/blog/<blogName>/mcp-p/post"
    And the public page shows "changed-public-phrase"

  @mcp
  Scenario: unpublish_note and list_published
    Given "mcp-p/post.md" is published
    When <mcp client> calls list_published {}
    Then the text lists "mcp-p/post.md → <app>/blog/<blogName>/mcp-p/post"
    When it calls unpublish_note {path:"mcp-p/post.md"}
    Then the text is "unpublished mcp-p/post.md" and the public page is a 404
    When it calls unpublish_note {path:"mcp-p/post.md"} again
    Then the text is "mcp-p/post.md is not published; nothing changed"

  @mcp @remote
  Scenario: Remote MCP can list published notes but never publish or unpublish
    Given a plain account with remote MCP enabled, a remote MCP key R and "mcp-p/post.md" published
    When an MCP client connected to "<app>/mcp" with R calls list_published {}
    Then it lists "mcp-p/post.md"
    When it calls publish_note {path:"mcp-p/post.md"}
    Then the result has isError true and text containing "not available through remote MCP"
    And the app answered POST /api/blog/publish with 403 "remote-mcp-not-allowed"
    When it calls write_note {path:"mcp-p/post.md", content:"remote edit"}
    Then the note is saved and the text warns that remote MCP cannot update its public copy

  @mcp
  Scenario: write_note creates, then updates
    When <mcp client> calls write_note {path:"mcp/a.md", content:"hello mcp"}
    Then the text is "created mcp/a.md"
    When it calls write_note again with content "changed"
    Then the text is "updated mcp/a.md"
    And "tinkernote cat mcp/a.md" prints "changed"

  @mcp
  Scenario: read_note returns the full content
    Given "mcp/a.md" containing "hello mcp"
    When <mcp client> calls read_note {path:"mcp/a.md"}
    Then the single text block is the note's content

  @mcp
  Scenario: read_note on a missing note is an isError result, not a protocol error
    When <mcp client> calls read_note {path:"nope.md"}
    Then the result has isError true and the text is the server's error message
    And the JSON-RPC response itself has no "error" member

  @mcp
  Scenario: Empty path is rejected by the schema
    When <mcp client> calls read_note {path:""}
    Then the call fails input validation (path must have at least 1 character)

  @mcp
  Scenario: list_notes returns compact JSON rows
    Given notes "a.md" and "mcp/b.md" and folder "mcp"
    When <mcp client> calls list_notes with no arguments
    Then the text is a single-line JSON array of {type, path} rows including {"type":"folder","path":"mcp"} and {"type":"file","path":"mcp/b.md"}

  @mcp
  Scenario Outline: list_notes accepts sloppy folder paths
    When <mcp client> calls list_notes {path:"<arg>"}
    Then only "mcp" and entries below it are returned
    Examples:
      | arg     |
      | mcp     |
      | /mcp    |
      | ./mcp   |
      | mcp/    |
      | /mcp//  |

  @mcp
  Scenario: list_notes on an unknown folder is an error, not an empty list
    When <mcp client> calls list_notes {path:"ghost"}
    Then isError is true and the text is 'No folder or note at "ghost"'

  @mcp
  Scenario: delete_note
    Given "mcp/a.md"
    When <mcp client> calls delete_note {path:"mcp/a.md"}
    Then the text is "deleted mcp/a.md"
    And the note is gone from the tree and present in the recycle bin

  @mcp
  Scenario: move_note renames and moves, and refuses to overwrite
    Given "x.md" and "y.md"
    When <mcp client> calls move_note {oldPath:"x.md", newPath:"mcp/x.md"}
    Then the text is "moved x.md -> mcp/x.md"
    When it calls move_note {oldPath:"mcp/x.md", newPath:"y.md"}
    Then isError is true and the text mentions that the file already exists (409)

  @mcp
  Scenario: create_folder then remove_folder
    When <mcp client> calls create_folder {path:"mcp/sub"}
    Then the text is "created folder mcp/sub"
    When it calls remove_folder {path:"mcp/sub"}
    Then the text is "deleted folder mcp/sub"

  @mcp
  Scenario: remove_folder refuses a non-empty folder
    Given folder "mcp" holding "b.md"
    When <mcp client> calls remove_folder {path:"mcp"}
    Then isError is true and the folder still exists

  @mcp
  Scenario: search_notes on a plain vault uses the server
    Given a plain account with "s.md" containing "needle-phrase"
    When <mcp client> calls search_notes {query:"needle"}
    Then the text is JSON {results:[{path:"s.md", matches:[{line, text}]}]}

  @mcp
  Scenario: Empty search query is rejected by the schema
    When <mcp client> calls search_notes {query:""}
    Then the call fails input validation

  @mcp
  Scenario: whoami in the MCP server
    Given a plain account
    When <mcp client> calls whoami
    Then the JSON has email, keyId, apiUrl, serverVersion and "vault":"none","unlock":null

  @mcp @e2ee
  Scenario: whoami on an encrypted vault reports end-to-end and device unlock
    Given an E2EE key on an encrypted zero-knowledge vault
    When <mcp client> calls whoami
    Then the JSON has "vault":"end-to-end" and "unlock":"device"

  @mcp
  Scenario: No key configured: the server starts and tools explain how to fix it
    Given no TINKER_TOKEN and no config file
    When <mcp client> spawns "tinkernote mcp" and calls list_notes
    Then initialize succeeds
    And stderr contains "[tinkernote mcp] not configured yet (" and "tools will report this until `tinkernote auth` is run"
    And the result has isError true and the text starts "Missing config: TINKER_TOKEN" and contains "tinkernote auth"

  @mcp
  Scenario: Authenticating after the client started needs no restart
    Given the server was started with no config and list_notes returned the isError result
    When I run "tinkernote auth --paste --file <home>/.tinker-cli/config.env" with a good token (HOME=<home> for both processes)
    And <mcp client> calls list_notes again on the same connection
    Then it succeeds

  @mcp
  Scenario: A malformed token surfaces as a tool error with the auth hint
    Given TINKER_TOKEN=tnk_garbage
    When <mcp client> calls list_notes
    Then isError is true and the text contains "API key is malformed" and "Ask the user to run `tinkernote auth`"

  @mcp @e2ee
  Scenario: Encrypted vault: read decrypts, write encrypts, locally
    Given an E2EE key and an encrypted vault with "a.md" containing "mcp-secret-a"
    When <mcp client> calls read_note {path:"a.md"}
    Then the text is "mcp-secret-a" and contains no "tnk:"
    When it calls write_note {path:"new.md", content:"mcp-written"}
    Then the text is "created new.md" and "new.md" on disk is an envelope not containing "mcp-written"
    When it calls write_note on "a.md" with content "changed"
    Then "a.md" on disk is an envelope with the same "id:" header as before

  @mcp @e2ee
  Scenario: Encrypted vault: search decrypts locally
    Given an E2EE key and an encrypted vault with "a.md" containing "mcp-secret-a"
    When <mcp client> calls search_notes {query:"SECRET-A"}
    Then the result lists "a.md" (case-insensitive) with the matching line
    And GET /api/search returned 409 vault-encrypted to the first attempt, and the server never saw the query term in a decrypted form

  @mcp @e2ee
  Scenario: Encrypted vault with a key that has no X25519 wrap cannot read
    Given an old plain key (no "x") on an encrypted zero-knowledge vault
    When <mcp client> calls read_note on an encrypted note
    Then isError is true and the text contains "This API key predates vault-decryption support" and "Regenerate it in Settings"

  @mcp @e2ee
  Scenario: A revoked wrap is reported clearly
    Given an E2EE key whose wrap was removed from .vault.json
    When <mcp client> calls read_note on an encrypted note
    Then isError is true and the text contains "This key has no wrap for this vault"

  @mcp @e2ee
  Scenario: A long-running server survives a vault rotation
    Given an E2EE key and the MCP server has already read one note
    When the vault key is rotated in the browser (wraps re-issued for the key)
    And <mcp client> calls write_note on that note
    Then the call succeeds: the first 409 (stale-vault/vault-encrypted) triggers one re-read of the vault and a retry

  @mcp
  Scenario: The server exits when the client closes stdin
    When <mcp client> closes the process's stdin
    Then "tinkernote mcp" exits with code 0

  # ======================================================================
  # 4. Install / uninstall for coding agents
  # ======================================================================

  @cli
  Scenario: --dry-run changes nothing
    Given <home>/.claude, <home>/.cursor and <home>/.codex exist
    When I run "tinkernote install --agent all --dry-run --yes"
    Then each agent line is "added" and the output ends "(dry run — nothing was written)"
    And no agent config or skill file was created or modified

  @cli @smoke
  Scenario: Install into Cursor merges and keeps every other key
    Given <home>/.cursor/mcp.json is {"theme":"dark","mcpServers":{"other":{"command":"x"}}}
    When I run "tinkernote install --agent cursor"
    Then the file has "theme":"dark", "other" and a new "tinkernote" entry {command, args:[<abs script>, "mcp"]}
    And <home>/.cursor/mcp.json.tinkernote.bak holds the original text
    And the output line reads "Cursor          MCP server  added" and ends with "Restart the agents above (or start a new session) to load tinkernote."

  @cli
  Scenario: The API key is never written into an agent config
    Given a configured TINKER_TOKEN
    When I run "tinkernote install --agent cursor,gemini,codex,claude-desktop"
    Then no written file contains the token, "tnk_" or "TINKER_TOKEN"
    And the registered command is the absolute runtime path followed by the absolute dist/tinker-note-cli.js and "mcp"

  @cli
  Scenario: Re-running install says "already there" unless forced
    Given tinkernote is already registered with Cursor
    When I run "tinkernote install --agent cursor"
    Then the line reads "already there (--force to replace)" and the file is unchanged
    When I run it with --force
    Then the line reads "replaced"

  @cli
  Scenario: Indentation and line endings of the original file are preserved
    Given <home>/.gemini/settings.json uses 4-space indentation and CRLF endings
    When I run "tinkernote install --agent gemini --no-skill"
    Then the rewritten file still uses 4 spaces and CRLF

  @cli
  Scenario: Install is atomic and leaves no temp file
    When I run "tinkernote install --agent cursor"
    Then <home>/.cursor/mcp.json.tinkernote.tmp does not exist afterwards

  @cli
  Scenario: A broken JSON config is reported, not clobbered
    Given <home>/.cursor/mcp.json contains "{not json"
    When I run "tinkernote install --agent cursor"
    Then the line reads "FAILED: …", the file is unchanged, and the exit code is 1
    And other selected agents are still processed

  @cli
  Scenario: A config where mcpServers is not an object is refused
    Given <home>/.cursor/mcp.json is {"mcpServers":[]}
    When I run "tinkernote install --agent cursor"
    Then the line reads 'FAILED: "mcpServers" is not an object' and the exit code is 1

  @cli
  Scenario: Codex gets a TOML table, everything else byte-for-byte
    Given $CODEX_HOME/config.toml holds 'model = "x"' and a [profiles.a] table
    When I run "tinkernote install --agent codex"
    Then the file ends with a "[mcp_servers.tinkernote]" table with command = "<abs>" and args = ["<script>", "mcp"]
    And the earlier text is unchanged and a .tinkernote.bak exists
    And the skill is written to $CODEX_HOME/skills/tinkernote/SKILL.md

  @cli
  Scenario: Codex --force replaces the table and its sub-tables only
    Given config.toml has [mcp_servers.tinkernote] and [mcp_servers.tinkernote.env] plus [mcp_servers.other]
    When I run "tinkernote install --agent codex --force"
    Then there is exactly one tinkernote table, no tinkernote.env table, and [mcp_servers.other] is untouched

  @cli
  Scenario: Skills are installed where each agent reads them
    When I run "tinkernote install --agent claude,codex,gemini --force" with the claude binary stubbed out
    Then SKILL.md exists at <home>/.claude/skills/tinkernote/, $CODEX_HOME/skills/tinkernote/ and <home>/.gemini/skills/tinkernote/
    And it equals cli/skills/tinkernote/SKILL.md (name: tinkernote)
    And Cursor and Claude Desktop get no skill step

  @cli
  Scenario: --no-mcp and --no-skill
    When I run "tinkernote install --agent gemini --no-skill"
    Then only the MCP server step is reported
    When I run "tinkernote install --agent gemini --no-mcp --force"
    Then only the skill step is reported

  @cli
  Scenario: Claude Code with a spawnable claude binary uses its own CLI
    Given a native `claude` on PATH that records its arguments
    When I run "tinkernote install --agent claude-code"
    Then the recorded call is `claude mcp add-json -s user tinkernote {"type":"stdio","command":…,"args":[…]}`
    And ~/.claude.json was not edited by tinkernote (and so no .tinkernote.bak)
    # discrepancy note: the .bak guarantee in AGENTS.md applies to the direct-edit fallback only

  @cli
  Scenario: Claude Code falls back to editing ~/.claude.json
    Given no spawnable `claude` binary
    When I run "tinkernote install --agent claude-code"
    Then ~/.claude.json gains mcpServers.tinkernote with "type":"stdio" and a .tinkernote.bak is written

  @cli
  Scenario: Claude Desktop on Windows targets the Store package's virtual roaming dir
    Given platform win32, LOCALAPPDATA\Packages\Claude_abc exists and %APPDATA%\Claude does not
    When agentSpecs is computed
    Then the Claude Desktop config path is LOCALAPPDATA\Packages\Claude_abc\LocalCache\Roaming\Claude\claude_desktop_config.json

  @unit
  Scenario Outline: Agent detection and selection parsing
    When I parse the --agent value "<value>"
    Then the result is <result>
    Examples:
      | value              | result                                                      |
      | claude             | [claude-code]                                               |
      | desktop            | [claude-desktop]                                            |
      | gemini-cli         | [gemini]                                                    |
      | cursor,cursor      | [cursor]                                                    |
      | all                | all five: claude-code, claude-desktop, codex, cursor, gemini |
      | emacs              | error: unknown agent "emacs" (expected claude-code, claude-desktop, codex, cursor, gemini or all) |

  @cli
  Scenario: An unknown --agent is a usage error
    When I run "tinkernote install --agent emacs"
    Then it exits 2 with 'unknown agent "emacs"'

  @cli
  Scenario: Without a TTY, install takes the agents it detects
    Given only <home>/.cursor exists (no other agent folder, no agent binaries on PATH)
    When I run "tinkernote install --json" with stdin not a TTY
    Then results cover only Cursor
    And "tinkernote install --json" reports { ok:true, dryRun:false, command, args, configured, results:[…] }

  @cli
  Scenario: Install with no detected agents does nothing
    When I run "tinkernote install --yes" in an empty <home> with no agent binaries
    Then stdout is "Nothing to do: no agents selected."

  @cli
  Scenario: Install warns when no key is configured
    Given no TINKER_TOKEN and no config file
    When I run "tinkernote install --agent cursor --yes"
    Then it still registers the server
    And stdout ends with "No API key is configured yet: run `tinkernote auth` before using the tools."

  @cli @manual
  Scenario: Install offers auth first on a TTY with no key
    Given no key is configured and stdin is a TTY
    When I run "tinkernote install"
    Then it prints "No API key is configured yet — the MCP server needs one." and runs the auth flow before the agent picker
    # manual: needs a real TTY

  @cli @manual
  Scenario: Interactive picker
    Given a TTY and only Cursor detected
    When I run "tinkernote install"
    Then a numbered list "1. [ ] Claude Code (not found)" ... "4. [x] Cursor (found)" is shown with the hint 'Enter to accept [x], or type numbers (e.g. 1,3), "all" or "none".'
    And typing "9" prints '"9" is not one of 1-5' and asks again
    # manual: needs a real TTY

  @cli
  Scenario: Install via npx registers an npx command
    Given the CLI script path is inside an "_npx" cache directory
    When I run "tinkernote install --agent cursor"
    Then the entry is {command:"npx", args:["-y","@msareen/tinker-note-cli","mcp"]}
    And the footer includes "Registered via npx, so each start resolves the package first."
    And on win32 the entry is {command:"cmd", args:["/c","npx","-y","@msareen/tinker-note-cli","mcp"]}

  @cli
  Scenario: Uninstall removes only what install added
    Given install ran for Cursor and Codex, and Cursor's mcp.json also has "other"
    When I run "tinkernote uninstall --agent cursor,codex"
    Then Cursor's mcp.json keeps "other" and loses "tinkernote"
    And config.toml loses the [mcp_servers.tinkernote] table and keeps the rest
    And the Codex skill file and its now-empty folder are removed
    And the lines read "removed" and the footer is "Restart the agents above to drop tinkernote."

  @cli
  Scenario: Uninstall twice reports "not installed"
    When I run "tinkernote uninstall --agent cursor" a second time
    Then the line reads "not installed" and the exit code is 0

  @cli
  Scenario: Uninstall leaves a skill folder that holds other files
    Given <home>/.gemini/skills/tinkernote/ contains SKILL.md and notes.txt
    When I run "tinkernote uninstall --agent gemini --no-mcp"
    Then SKILL.md is removed and the folder with notes.txt remains

  @cli
  Scenario: skill install and skill print
    When I run "tinkernote skill print"
    Then stdout is the bundled SKILL.md
    When I run "tinkernote skill install --agent codex --force"
    Then it is copied to $CODEX_HOME/skills/tinkernote/SKILL.md

  # ======================================================================
  # 5. Remote MCP (server-managed or plaintext vaults only)
  # ======================================================================

  @cli
  Scenario: The HTTP service health endpoint
    Given "tinkernote mcp --http --port 3198 --app-url http://localhost:3097" is running
    When I GET http://localhost:3198/health and /mcp/health
    Then both return 200 {"ok":true,"version":"<cli version>"}

  @api
  Scenario: The service is POST-only and stateless
    When I GET http://localhost:3198/mcp
    Then the status is 405 with header "Allow: POST" and a JSON-RPC error "Method not allowed"
    And any other path returns 404 {"error":"Not found"}

  @api
  Scenario: A request without a tnk_ bearer is refused
    When I POST http://localhost:3198/mcp with no Authorization header, and again with "Bearer abc"
    Then both return 401 with "WWW-Authenticate: Bearer" and the message 'Missing API key: send "Authorization: Bearer tnk_…" (a remote MCP key).'

  @api @e2ee
  Scenario: The service refuses a token that carries an X25519 key
    Given an E2EE key token (has "x")
    When <remote client> calls tools/list with it
    Then the status is 401 and the JSON-RPC error message starts "This key can decrypt an end-to-end vault, so it must never be sent to a server."
    And the message names "Settings → Connect coding agents"
    And the service made no request to the app for it

  @api
  Scenario: A malformed token is a 401
    When <remote client> sends "Bearer tnk_garbage"
    Then the status is 401 and the message contains "malformed"

  @api
  Scenario: Oversized bodies are rejected
    When <remote client> POSTs a body larger than 4 MiB with a good remote MCP key
    Then the status is 400 with "Request body too large"

  @api
  Scenario: Per-key rate limit
    When <remote client> sends 241 requests within a minute with one key
    Then the 241st returns 429 "Too many requests for this key; slow down." with "Retry-After: 60"

  @ui
  Scenario: The Remote MCP section on a plain account
    Given a plain account signed in
    When I open Settings -> "Connect coding agents"
    Then a modal titled "MCP" opens with a "Remote MCP" section and an unticked "Allow remote MCP for my account" checkbox
    And no "Create a remote MCP key" button is visible

  @ui @api
  Scenario: Turning remote MCP on and minting a remote key
    Given a plain account signed in
    When I tick "Allow remote MCP for my account"
    Then PUT /api/app-state/remote-mcp {enabled:true} returned {enabled:true, allowed:true}
    And a "Create a remote MCP key" button appears
    When I click it
    Then POST /api/keys {label:"Remote MCP", scope:"remote-mcp"} succeeds and the page shows "Shown once. It works only for remote MCP, and only while this is on."
    And a config block shows {"mcpServers":{"tinkernote":{"type":"http","url":"<origin>/mcp","headers":{"Authorization":"Bearer tnk_…"}}}}
    And the token has no "x" field and the key record has scope "remote-mcp"
    And GET /api/keys lists the key with "scope":"remote-mcp"

  @api
  Scenario: A remote MCP key works end to end when the account allows it
    Given a plain account with remote MCP enabled and a remote MCP key R
    When <remote client> with R calls tools/call write_note {path:"r.md", content:"remote"} then read_note {path:"r.md"}
    Then the results are "created r.md" and "remote"
    And the app's audit log entry for the write has via "api-key" with R's label

  @api
  Scenario Outline: A remote MCP key is accepted on the MCP routes only
    Given a plain account with remote MCP enabled and a remote MCP key R
    When I call <method> <route> directly on the app with R's assertion and the header "x-tinker-remote-mcp: 1"
    Then the status is <outcome>
    Examples:
      | method | route                      | outcome                                         |
      | GET    | /api/files                 | 200                                             |
      | POST   | /api/files                 | 200 (allowRemoteMcp)                            |
      | PUT    | /api/files                 | 200                                             |
      | DELETE | /api/files?path=r.md       | 200                                             |
      | POST   | /api/files/rename          | 200 or 404 on a missing source, never 403       |
      | POST   | /api/folders               | 200                                             |
      | PUT    | /api/order                 | 200 (reorder_note)                              |
      | GET    | /api/order                 | 403 remote-mcp-not-allowed                      |
      | GET    | /api/blog/status           | 200 (list_published, write_note)                |
      | GET    | /api/blog/config           | 200 (list_published)                            |
      | PUT    | /api/blog/config           | 403 remote-mcp-not-allowed                      |
      | POST   | /api/blog/publish          | 403 remote-mcp-not-allowed                      |
      | POST   | /api/blog/unpublish        | 403 remote-mcp-not-allowed                      |
      | GET    | /api/search?q=r            | 200                                             |
      | GET    | /api/version               | 200                                             |
      | GET    | /api/keys                  | 403 remote-mcp-not-allowed                      |
      | POST   | /api/keys                  | 403 remote-mcp-not-allowed                      |
      | DELETE | /api/keys?id=<R>           | 403 remote-mcp-not-allowed                      |
      | PUT    | /api/vault                 | 403 remote-mcp-not-allowed                      |
      | GET    | /api/media?path=x          | 403 remote-mcp-not-allowed                      |
      | PUT    | /api/app-state/remote-mcp  | 403 "Change this setting from the app"          |

  @api
  Scenario: A remote key on a route that is not allowed says why
    When a remote MCP key calls GET /api/keys
    Then the status is 403, "error" is "remote-mcp-not-allowed" and "message" is "A remote MCP key can only read and write notes; this request needs an ordinary API key or a browser session."

  @api
  Scenario: A remote key does nothing while the switch is off
    Given a plain account whose remote MCP is switched off and a remote MCP key R
    When <remote client> calls any tool with R
    Then the tool result is an error carrying 403 remote-mcp-not-allowed
    And the message is "Remote MCP is switched off for this account. Turn it on in Settings → Connect coding agents."
    When I tick "Allow remote MCP for my account" in the browser
    Then the same call succeeds without minting a new key

  @api
  Scenario: Switching remote MCP off cuts every remote key at once
    Given remote MCP is on and a remote key R works
    When the browser unticks "Allow remote MCP for my account"
    Then the next call with R is 403 remote-mcp-not-allowed
    And GET /api/app-state/remote-mcp returns {enabled:false, allowed:false, reason:"disabled"}
    And the minted-key token block is cleared from the modal

  @api @e2ee
  Scenario: A zero-knowledge vault is never served remotely
    Given an encrypted zero-knowledge vault with remote MCP switched on in app state and a remote MCP key R
    When <remote client> calls list_notes with R
    Then the app answers 403 remote-mcp-not-allowed with "Remote MCP is not available for an end-to-end encrypted vault: the server would have to decrypt it."
    And GET /api/app-state/remote-mcp returns {enabled:true, allowed:false, reason:"zero-knowledge"}

  @ui @e2ee
  Scenario: The Remote MCP section on a zero-knowledge vault
    Given an encrypted zero-knowledge vault
    When I open "Connect coding agents"
    Then the Remote MCP section says "Not available: your vault is end-to-end encrypted, so this server can't read it."
    And there is no "Allow remote MCP for my account" checkbox and no key button
    And the footer note says "Your vault is encrypted: notes are decrypted on your computer, and this server only ever sees ciphertext."

  @api @e2ee
  Scenario: A server-managed vault is served remotely and decrypted by the server
    Given a server-managed vault with "m.md" containing "managed-secret", remote MCP on, and a remote MCP key R
    When <remote client> calls read_note {path:"m.md"} and search_notes {query:"managed-secret"}
    Then both return the plaintext (the server unlocked the vault via POST /api/vault/unlock)
    And whoami returns "vault":"server-managed","unlock":"server"
    And write_note creates an envelope on disk

  @api
  Scenario: A plain key can never use the remote header
    Given a plain key P and the header "x-tinker-remote-mcp: 1" set on a direct call to GET /api/files with P's assertion
    Then the status is 403, "error" is "remote-mcp-not-allowed" and "message" starts "Remote MCP only accepts a remote MCP key."

  @api
  Scenario: Spoofing the header cannot widen a remote key
    Given a remote MCP key R and a direct call to POST /api/keys with R's assertion, with and without the header "x-tinker-remote-mcp"
    Then both are 403 remote-mcp-not-allowed (the header only ever narrows what a plain key may do)

  @api
  Scenario: A plain key sent to /mcp is refused by the app, not just the service
    Given a plain key P (no "x") and the remote service running
    When <remote client> sends P as the bearer and calls list_notes
    Then the tool result is an error with 403 remote-mcp-not-allowed ("Remote MCP only accepts a remote MCP key.")

  @api
  Scenario: A remote key cannot mint or revoke keys, so it cannot widen itself
    Given a remote MCP key R
    When R's assertion is used for POST /api/keys and DELETE /api/keys?id=<R>
    Then both are 403 remote-mcp-not-allowed and R stays active

  @api
  Scenario: A remote key created for a zero-knowledge vault is inert
    Given an encrypted zero-knowledge vault and a browser session
    When I POST /api/keys {label:"r", scope:"remote-mcp"}
    Then the key is created (200, scope "remote-mcp") but every call with it is 403 remote-mcp-not-allowed
    # the UI hides the button for this case; the API does not refuse minting

  @api
  Scenario: Revoking a remote key stops it immediately
    Given a working remote MCP key R
    When I DELETE /api/keys?id=<R> from the browser session
    Then <remote client> with R gets a tool error 401 "Invalid API key"

  @api
  Scenario: Only a browser session may change the remote switch
    When an ordinary key's assertion calls PUT /api/app-state/remote-mcp {enabled:true}
    Then the status is 403 "Change this setting from the app"
    When the browser calls PUT /api/app-state/remote-mcp {enabled:"yes"}
    Then the status is 400 "enabled must be a boolean"

  @api
  Scenario: Remote MCP status endpoint
    When the browser GETs /api/app-state/remote-mcp
    Then plain + off returns {enabled:false, allowed:false, reason:"disabled"}
    And plain + on returns {enabled:true, allowed:true}

  @api
  Scenario: /mcp is not behind the login redirect
    Given the app was built with MCP_PORT=3198 and the service is running
    When I GET http://localhost:3097/mcp/health with no cookie
    Then the status is 200 {"ok":true,...} (forwarded to the service, no redirect to /login)
    When I POST http://localhost:3097/mcp with no Authorization header
    Then the status is 401 from the service ("Missing API key"), not a redirect

  @api
  Scenario: Without MCP_PORT at build time there is no /mcp
    Given the app was built without MCP_PORT
    When I GET http://localhost:3097/mcp/health
    Then the status is 404 (no rewrite) and not the service's body
    # server/gate.ts still lets the path through unauthenticated; with no rewrite the app answers 404

  @manual
  Scenario: The /mcp rewrite is fixed at build time
    Given the app was built with MCP_PORT=3198
    When MCP_PORT is changed to 3199 and the app is only restarted
    Then /mcp still forwards to 3198 until "bun run pm2:update" rebuilds
    # manual: needs two production builds

  @cli
  Scenario: Install the remote endpoint into an agent
    Given a remote MCP key token T (no "x")
    When I run "tinkernote install --remote https://notes.example.com/mcp --token T --agent cursor,gemini,codex,claude-code"
    Then Cursor gets {url, headers:{Authorization:"Bearer T"}}
    And Gemini gets {httpUrl, headers}
    And Claude Code gets {type:"http", url, headers} (via `claude mcp add-json` or ~/.claude.json)
    And Codex's config.toml gets [mcp_servers.tinkernote] with url = "…" and http_headers = { "Authorization" = "Bearer T" }
    And no skill is installed
    And the footer says "The key is stored in their config files: revoke it in Settings → API Keys if one leaks."

  @cli
  Scenario: Claude Desktop cannot take a remote server
    When I run "tinkernote install --remote https://notes.example.com/mcp --token T --agent claude-desktop"
    Then the line reads "FAILED: Claude Desktop can't use a remote MCP server from its config file; use the local server (install without --remote)" and the exit code is 1

  @cli
  Scenario: install --remote with an E2EE token writes nothing
    Given an E2EE key token (has "x")
    When I run "tinkernote install --remote https://notes.example.com/mcp --token <that> --agent cursor"
    Then it exits 2 with "This key can decrypt an end-to-end vault, so it must never be written into an agent config or sent to a server."
    And no agent config file was created

  @cli
  Scenario Outline: install --remote usage errors
    When I run "<command>"
    Then it exits 2 with "<message>"
    Examples:
      | command                                              | message                                                                   |
      | tinkernote install --remote notes.example.com --token T | Usage: tinkernote install --remote <https://your-server/mcp> [--token tnk_…] [--agent …] |
      | tinkernote install --remote https://h/mcp (no token, no TINKER_REMOTE_TOKEN, no TTY) | A remote MCP key is required: --token tnk_… (or TINKER_REMOTE_TOKEN) |
      | tinkernote install --remote https://h/mcp --token tnk_garbage | API key is malformed or truncated — re-copy it from the web app. |

  @cli
  Scenario: TINKER_REMOTE_TOKEN is read from the environment
    Given TINKER_REMOTE_TOKEN=<remote token>
    When I run "tinkernote install --remote https://h/mcp --agent cursor --dry-run"
    Then Cursor's line reads "added" without --token

  @cli
  Scenario: mcp service flags
    When I run "tinkernote mcp --http --port 99999"
    Then it exits 2 with "--port must be a port number"
    When I run "tinkernote mcp service bogus --manager pm2"
    Then it exits 2 with "Usage: tinkernote mcp service <install|uninstall|status|logs> [--manager pm2|systemd|launchd] [--port 3100] [--host 127.0.0.1] [--app-url http://127.0.0.1:3000]"
    When I run "tinkernote mcp service install --manager runit"
    Then it exits 2 with "--manager must be pm2, systemd or launchd"

  @cli @manual
  Scenario: mcp service install under pm2
    Given pm2 is on PATH
    When I run "tinkernote mcp service install --port 3198 --app-url http://localhost:3097"
    Then "pm2 describe tinkernote-mcp" shows the process and `pm2 save` ran
    And stdout contains "Listening on http://127.0.0.1:3198/mcp → app http://localhost:3097" and "Set MCP_PORT=3198 for the app"
    When I run "tinkernote mcp service uninstall"
    Then the process is gone and `pm2 save --force` ran
    # manual: needs pm2 and changes the machine's service list

  @unit
  Scenario: Service unit text
    When systemdUnit and launchdPlist are generated for a spec with port 3100
    Then the unit file is ~/.config/systemd/user/tinkernote-mcp.service and the plist is ~/Library/LaunchAgents/in.tinkernote.mcp.plist
    And both run the CLI with "mcp --http --host … --port … --app-url …"

  # ======================================================================
  # 6. Settings -> Connect coding agents (McpModal)
  # ======================================================================

  @ui @smoke
  Scenario: The settings entry opens the MCP modal
    Given a signed-in account
    When I open Settings and click "Connect coding agents" under the "MCP" label
    Then the settings drawer closes and a modal titled "MCP" opens
    And it shows a copy block "Set up (needs Node 18+)" with the three lines "npm install -g @msareen/tinker-note-cli", "tinkernote auth" and "tinkernote install"
    And a block "Any other MCP client (stdio)" with {"mcpServers":{"tinkernote":{"command":"tinkernote","args":["mcp"]}}}

  @ui
  Scenario: Copy buttons
    When I click "Copy" on a block
    Then the button shows "Copied" for about 1.5 s and the clipboard holds the block's text

  @ui
  Scenario: Closing the modal
    When I press Escape, or click the backdrop, or the X
    Then the modal closes

  @ui
  Scenario: Manage API Keys shortcut
    When I click "Manage API Keys →" in the MCP modal
    Then the MCP modal closes and the "API Keys" modal opens

  @ui @plain-only
  Scenario: Footer note for a plain account
    Then the note says "Your API key stays in the CLI's config file on your computer and is never copied into an agent's settings. Treat the key like a password."

  @ui @e2ee
  Scenario: Footer note for a server-managed vault
    Given a server-managed vault
    Then the note includes "Your vault is server-managed: notes are decrypted on your computer here too, though the server could also unlock them."

  @ui @e2ee
  Scenario: Footer note for a zero-knowledge vault
    Given a zero-knowledge vault
    Then the note includes "The agent itself does see the notes it reads."

  # ======================================================================
  # 7. Known gaps and doc/code differences
  # ======================================================================

  @pending
  Scenario: Remote MCP for Claude Desktop
    # Not built: Claude Desktop only takes remote servers via Settings -> Connectors, which needs OAuth.
    When I run "tinkernote install --remote <url> --token <t> --agent claude-desktop"
    Then the agent is configured to use the remote server

  @pending
  Scenario: Minting a remote MCP key is refused for a zero-knowledge vault
    # Not built: POST /api/keys accepts scope "remote-mcp" whatever the vault mode; only the UI hides the
    # button and every use of the key is refused with 403. Refusing at mint time would fail earlier.
    When I POST /api/keys {label:"r", scope:"remote-mcp"} on a zero-knowledge vault
    Then the status is 4xx and no key is created

  @pending
  Scenario: A remote MCP key can sign itself out
    # Not built: DELETE /api/keys does not pass allowRemoteMcp, so `tinkernote logout` with a remote key
    # fails 403 and the key can only be revoked from the browser.
    When a remote MCP key calls DELETE /api/keys?id=<its own id>
    Then the key is revoked
