# Covers: components/signup/SignupClient.tsx, src/routes/SignupCompleteRoute.tsx, src/routes/PendingRoute.tsx, components/signup/*, server/api/signup/route.ts,
#   server/api/admin/users/route.ts, components/admin/UserManagement.tsx, lib/apiAuth.ts#requireAdmin,
#   lib/approvalRedirect.ts, server/pages/guards.ts, components/login/LoginClient.tsx, server/gate.ts,
#   server/api/blog/{route,config,post,status,media,publish}/route.ts, server/pages/public.tsx,
#   components/blog/{BlogConfigModal,BlogSettings}.tsx, lib/blog.ts, server/api/share/route.ts,
#   server/api/ai/{transform,transcribe,transcribe-image}/route.ts, lib/{geminiConfig,voiceNote,imageTranscribe,aiDockShared}.ts,
#   hooks/useVoiceRecorder.ts, components/Editor/{EditorAiDock,TreeAiDock}.tsx, server/routes/share-target/route.ts,
#   public/manifest.json, vite.config.mts (PWA), server/pages/shell.ts, components/layout/{AppShell,AppShellMobile}.tsx,
#   hooks/useAppShellCore.ts (theme, shareError), lib/audit.ts, lib/apiKeyStore.ts#pruneDeadKeys, lib/rateLimit.ts,
#   server/api/recycle/**, lib/recycle.ts, components/RecycleBinModal.tsx
#
# Scenarios already covered elsewhere are NOT repeated: pending notice after /register, approval-state login matrix
# (03), the share-target 303 "unsupported-type" case and the "/editor/<path>" redirect bug (12), the basic unauthenticated
# matrix (12), publish/share/unshare happy paths and public media gate (06b), theme/font persistence (12), audit
# coalescing/retention/attribution (12), recycle restore/empty/conflict basics (10).
#
# ACCOUNT: the PLAIN ACCOUNT unless a scenario says otherwise. Desktop viewport 1280x800 unless stated.
# Extra terms used here:
#   forged session ... an @api request carrying a next-auth session cookie minted with `next-auth/jwt` `encode()` and the test
#                      server's NEXTAUTH_SECRET for an email that is NOT in `.users.json` (stands in for a first-time Google
#                      sign-in, which needs real OAuth). Cookie name "next-auth.session-token".
#   the admin ......... start the test server with ADMIN_EMAIL=<plain account email>; `session.user.isAdmin` is then true and
#                      Settings shows "User management" → "Manage users". Without ADMIN_EMAIL no one is admin.
#   mocked Gemini ..... the Gemini SDK call happens on the server, so browser `page.route()` cannot intercept it. UI scenarios
#                      therefore intercept the app's own `/api/ai/*` endpoints with `page.route()`; API scenarios only assert the
#                      paths that never reach Gemini (validation, missing key). NEVER run with a real GEMINI_API_KEY.
#                      Start the test server without GEMINI_API_KEY for the "not configured" scenarios.
#   fake mic .......... Chromium launched with --use-fake-ui-for-media-stream --use-fake-device-for-media-stream and
#                      --use-file-for-fake-audio-capture=<wav>; a silent wav (all zero samples) or a 440 Hz tone wav.
#   mobile viewport ... 390x844 with touch; desktop = >= 1024 px wide (AppShell switches at window.innerWidth >= 1024).
#   <vault> / ORGANIZER_DIR/ as in 00-conventions.md.

@general
Feature: Accounts and admin, public routing, blog, AI, PWA, rate limiting and recycle-bin edge cases

  # ====================================================================================================
  # Sign-up, pending, approval
  # ====================================================================================================

  @ui
  Scenario: The sign-up page offers Google only and links back to sign in
    When I open "/signup" signed out
    Then it shows "Create an account" and a button "Sign up with Google"
    And a link "Sign in" pointing to "/login"
    And there is no email or password field

  @api
  Scenario Outline: Sign-up landing pages are reachable signed out only where whitelisted
    Given a signed-out request context
    When I GET "<path>" without following redirects
    Then the response is <result>

    Examples:
      | path             | result                                                  |
      | /signup          | 200                                                     |
      | /register        | 200                                                     |
      | /login           | 200                                                     |
      | /pending         | 307 to /login?callbackUrl=%2Fpending                    |
      | /signup/complete | 307 to /login?callbackUrl=%2Fsignup%2Fcomplete          |
    # /pending and /signup/complete are NOT in server/gate.ts's public list, so the gate redirects before the pages' own
    # "redirect('/login')" / "redirect('/signup')" guards can run.

  @api
  Scenario: POST /api/signup needs a session
    Given a signed-out request context
    When I POST "/api/signup" with {"folderName":"newbie"}
    Then the response is 401 {"error":"Unauthorized"}

  @api
  Scenario: A first-time user's sign-up creates a pending entry
    Given a forged session for "newbie@example.com" who is not in ".users.json"
    When I POST "/api/signup" with {"folderName":"  NewBie  ","telegramId":"123","telegramDisplayName":"New Bie"}
    Then the response is 200 {"ok":true}
    And "ORGANIZER_DIR/.users.json" has an entry with "email":"newbie@example.com", "folderName":"newbie", "approval":"pending", "telegramId":"123", "telegramFirstName":"New Bie" and a "registeredAt" ISO timestamp
    And no "ORGANIZER_DIR/newbie/" directory exists yet
    # The vault folder is provisioned only at approval (ensureUserVaultDir in POST /api/admin/users).

  @api
  Scenario Outline: Sign-up folder-name and Telegram validation
    Given a forged session for "newbie@example.com" who is not in ".users.json"
    When I POST "/api/signup" with <body>
    Then the response is 400 with an "error" containing "<error>"

    Examples:
      | body                                              | error                                      |
      | {"folderName":""}                                 | Folder name must be 2–32 chars             |
      | {"folderName":"-lead"}                            | Folder name must be 2–32 chars             |
      | {"folderName":"trail-"}                           | Folder name must be 2–32 chars             |
      | {"folderName":"has space"}                        | Folder name must be 2–32 chars             |
      | {"folderName":"a_b"}                              | Folder name must be 2–32 chars             |
      | {"folderName":"<33 x 'a'>"}                       | Folder name must be 2–32 chars             |
      | {"folderName":"ok","telegramId":"<65 chars>"}     | Telegram ID must be 64 characters or fewer |
      | {"folderName":"ok","telegramDisplayName":"<65 chars>"} | Telegram display name must be 64 characters or fewer |

  @api
  Scenario: Sign-up rejects invalid JSON
    Given a forged session for "newbie@example.com" who is not in ".users.json"
    When I POST "/api/signup" with the raw body "not json"
    Then the response is 400 {"error":"Invalid JSON"}

  @api @pending
  Scenario: A single-character folder name is refused as the message promises
    # Pending (app bug / copy mismatch): the pattern /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/ accepts ONE character,
    # while both the API and the form say "2–32 chars". Either the pattern or the message is wrong.
    Given a forged session for "newbie@example.com" who is not in ".users.json"
    When I POST "/api/signup" with {"folderName":"a"}
    Then the response is 400 with an "error" containing "Folder name must be 2–32 chars"

  @api
  Scenario: Sign-up refuses a duplicate account, a taken folder name and an existing directory
    Given the plain account exists with folder "plainfolder"
    And a forged session for "newbie@example.com" who is not in ".users.json"
    When I POST "/api/signup" with {"folderName":"plainfolder"}
    Then the response is 409 {"error":"That folder name is already taken."}
    When "ORGANIZER_DIR/stray/" exists as a directory that no user owns
    And I POST "/api/signup" with {"folderName":"stray"}
    Then the response is 409 {"error":"That folder name is already taken."}
    When a forged session for the plain account's own email POSTs {"folderName":"unique-one"}
    Then the response is 409 {"error":"Account already exists for this email."}

  @ui
  Scenario: The completion form validates client-side and shows server errors
    Given a forged session for "newbie@example.com" who is not in ".users.json"
    When I open "/signup/complete"
    Then it shows "Complete your sign-up", "Signed in as" with "newbie@example.com", and fields "Telegram ID (optional)" and "Telegram display name (optional)"
    When I submit the form with folder name "Bad Name"
    Then the form shows "Folder name must be 2–32 chars, lowercase letters/digits/dashes, and not start or end with a dash." and no POST /api/signup is sent
    When I submit with the plain account's folder name
    Then the form shows "That folder name is already taken."
    When I submit with folder name "newbie"
    Then the browser lands on "/pending"

  @ui
  Scenario: The pending page shows the email and signs out
    Given a forged session for "newbie@example.com" whose ".users.json" entry has "approval":"pending"
    When I open "/pending"
    Then it shows "Pending approval", "newbie@example.com" and "Your account is awaiting admin approval. You'll be able to sign in once approved."
    When I click "Sign out"
    Then the browser lands on "/login"

  @api
  Scenario Outline: Signed-in entry points route by approval state (lib/approvalRedirect.ts)
    Given a forged session for "newbie@example.com" whose ".users.json" entry is <entry>
    When I GET "<path>" without following redirects
    Then the response redirects to "<target>"

    Examples:
      | entry                  | path             | target                 |
      | missing                | /                | /signup/complete       |
      | "approval":"pending"   | /                | /pending               |
      | "approval":"rejected"  | /                | /login?error=Rejected  |
      | "approval":"approved"  | /                | /editor                |
      | missing                | /pending         | /signup/complete       |
      | "approval":"approved"  | /pending         | /editor                |
      | "approval":"rejected"  | /pending         | /login?error=Rejected  |
      | "approval":"approved"  | /signup/complete | /editor                |
      | "approval":"pending"   | /signup/complete | /pending               |
      | "approval":"rejected"  | /signup/complete | /login?error=Rejected  |

  @ui
  Scenario Outline: The login page maps error codes to messages
    When I open "/login?error=<code>" signed out
    Then the page shows "<message>"

    Examples:
      | code            | message                                                                         |
      | AccessDenied    | 403 Error: User entry not found. Please sign up to request access.              |
      | PendingApproval | Your account is pending admin approval. You'll be able to sign in once approved. |
      | Rejected        | Access denied. Contact the admin if you think this is a mistake.                |
      | Whatever        | Authentication error. Please try again.                                         |

  @api
  Scenario: Admin approval provisions the vault directory
    Given the server runs with ADMIN_EMAIL set to the admin's email
    And "newbie@example.com" is pending with folder "newbie" and "ORGANIZER_DIR/newbie/" does not exist
    When the admin POSTs "/api/admin/users" with {"email":"NewBie@Example.com","action":"approve"}
    Then the response is 200 and its "users" entry has "approval":"approved"
    And "ORGANIZER_DIR/newbie/" now exists as a directory

  @api
  Scenario Outline: Admin POST validation
    Given the server runs with ADMIN_EMAIL set to the admin's email
    When the admin POSTs "/api/admin/users" with <body>
    Then the response is <status> with "error" "<error>"

    Examples:
      | body                                               | status | error                                                  |
      | not json                                           | 400    | Invalid JSON                                           |
      | {"action":"approve"}                               | 400    | email is required                                      |
      | {"email":"ghost@example.com","action":"approve"}   | 404    | User not found                                         |
      | {"email":"<pending user>","action":"delete"}       | 400    | action must be approve, reject, or set-blog-slug       |
      | {"email":"<the admin's own email>","action":"reject"} | 400 | Cannot change approval state of the admin account.     |

  @api
  Scenario: Revoking an approved user makes their next sign-in fail with "Rejected"
    Given "newbie@example.com" is an approved password account
    When the admin POSTs {"email":"newbie@example.com","action":"reject"}
    Then ".users.json" shows "approval":"rejected"
    And a password sign-in by that account returns the login error "Access denied. Contact the admin if you think this is a mistake."
    When the admin POSTs {"email":"newbie@example.com","action":"approve"} again
    Then that account signs in normally

  @api
  Scenario Outline: set-blog-slug admin action validates and de-duplicates
    Given the server runs with ADMIN_EMAIL set to the admin's email
    And another user already has blogSlug "taken-slug"
    When the admin POSTs {"email":"<pending or approved user>","action":"set-blog-slug","blogSlug":"<slug>"}
    Then the response is <status>

    Examples:
      | slug       | status                                                                                    |
      | ab         | 400 {"error":"blogSlug must be 3–40 lowercase alphanumeric characters or hyphens"}        |
      | Has Space  | 400 (same message)                                                                        |
      | taken-slug | 409 {"error":"blogSlug is already taken"}                                                 |
      | fresh-one  | 200 and that user's ".users.json" entry has "blogSlug":"fresh-one"                        |
      |            | 200 and the entry's blogSlug is removed (empty slug clears it)                            |

  @ui
  Scenario: User management shows pending users and acts on them
    Given the server runs with ADMIN_EMAIL set to the plain account's email
    And "newbie@example.com" is pending
    When I open Settings
    Then a "User management" section has a button "Manage users" with a "1 pending" badge
    When I click "Manage users"
    Then a dialog "User management" lists "Pending approvals (1)" with a row for "newbie@example.com" and buttons "Approve" and "Reject"
    When I click "Approve"
    Then the row moves to the user table with state "approved" and a "Revoke" button
    When I click "Revoke"
    Then its state reads "rejected" and the button reads "Re-approve"
    And the admin's own row has no action buttons

  @ui
  Scenario: Non-admins never see user management
    Given the server runs without ADMIN_EMAIL
    When I open Settings
    Then there is no "User management" section
    # The component also bails out when GET /api/admin/users answers 403.

  # ====================================================================================================
  # Login page and route-protection matrix
  # ====================================================================================================

  @ui
  Scenario: The login page offers password sign-in alongside Google
    When I open "/login" signed out
    Then it shows "Sign in", a button "Sign in with Google", "or", fields with placeholders "Email" and "Password", and a "Sign in" submit button
    And links "Sign up with Google" (to "/signup") and "Register with a password" (to "/register") and "← Blog" (to "/blog")

  @ui @pending
  Scenario: A server without Google credentials hides the Google buttons
    # Pending: LoginClient and SignupClient render "Sign in with Google" / "Sign up with Google" unconditionally; with
    # GOOGLE_CLIENT_ID/SECRET unset (documented as supported) the button leads to a broken OAuth flow.
    Given the server started without GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET
    When I open "/login" signed out
    Then there is no "Sign in with Google" button
    And the email and password form is the only sign-in option

  @ui
  Scenario: callbackUrl is honoured after password sign-in
    Given the password account is approved and signed out
    When I open "/editor" and am redirected to "/login?callbackUrl=%2Feditor"
    And I sign in with the account's email and password
    Then the browser ends on "/editor"

  @api
  Scenario Outline: Signed-out page requests keep their path and query in callbackUrl
    Given a signed-out request context
    When I GET "<path>" without following redirects
    Then the response redirects to "<location>"

    Examples:
      | path                               | location                                                       |
      | /editor                            | /login?callbackUrl=%2Feditor                                   |
      | /cli-auth?pub=abc&state=xyz&port=1 | /login?callbackUrl=%2Fcli-auth%3Fpub%3Dabc%26state%3Dxyz%26port%3D1 |
      | /share-target                      | /login?callbackUrl=%2Fshare-target                             |

  @api
  Scenario Outline: Protected API routes answer 401 JSON, public ones answer normally (server/gate.ts)
    Given a signed-out request context
    When I <method> "<path>"
    Then the response is <result>

    Examples:
      | method | path                                  | result                                                  |
      | GET    | /api/blog/status                      | 401 {"error":"Unauthorized"}                            |
      | GET    | /api/blog/config                      | 401 {"error":"Unauthorized"}                            |
      | PUT    | /api/blog/config                      | 401 {"error":"Unauthorized"}                            |
      | GET    | /api/share?path=a.md                  | 401                                                     |
      | POST   | /api/ai/transform                     | 401                                                     |
      | POST   | /api/ai/transcribe                    | 401                                                     |
      | POST   | /api/ai/transcribe-image              | 401                                                     |
      | GET    | /api/recycle                          | 401                                                     |
      | GET    | /api/audit                            | 401                                                     |
      | GET    | /api/admin/users                      | 401                                                     |
      | GET    | /api/manifest                         | 401                                                     |
      | GET    | /api/blog?blogSlug=nobody             | not 401 (public; see the unknown-slug scenario below)   |
      | GET    | /api/blog/post?blogSlug=x&path=a.md   | not 401 (public)                                        |
      | GET    | /api/blog/media?blogSlug=x&path=a.png | not 401 (public)                                        |
      | GET    | /api/cli-auth                         | 200 {"cliAuth":1}                                       |
      | GET    | /manifest.json                        | 200 (excluded from the proxy matcher)                   |
      | GET    | /icons/192x192.png                    | 200                                                     |

  @api
  Scenario: Only GET is public on /api/blog and /api/blog/media
    Given a signed-out request context
    When I POST "/api/blog" with {}
    Then the response is 401 {"error":"Unauthorized"}
    When I DELETE "/api/blog/media?blogSlug=x&path=a.png"
    Then the response is 401 {"error":"Unauthorized"}

  @api
  Scenario: A Bearer header skips the proxy but not the route check
    Given a signed-out request context
    When I GET "/api/files" with header "Authorization: Bearer not-a-jwt"
    Then the response is 401 {"error":"Invalid API key"}
    # Without the header the same request is the proxy's {"error":"Unauthorized"}: the differing body proves which layer answered.
    When I GET "/api/blog/status" with header "Authorization: Basic abc"
    Then the response is 401 {"error":"Unauthorized"}

  @api
  Scenario: A Bearer header on a page URL does not bypass the proxy
    Given a signed-out request context
    When I GET "/editor" with header "Authorization: Bearer anything" without following redirects
    Then the response redirects to "/login?callbackUrl=%2Feditor"
    # The pass-through in server/gate.ts is only for pathnames starting with /api/.

  @api
  Scenario: The /mcp paths are not gated by the login redirect
    Given the app was built without MCP_PORT
    When I GET "/mcp" signed out without following redirects
    Then the response is NOT a redirect to /login (it is a plain 404 because no rewrite exists)

  # ====================================================================================================
  # Blog config, public pages, feed
  # ====================================================================================================

  @api
  Scenario Outline: Blog config slug rule /^[a-z0-9-]{3,40}$/
    Given I am signed in as the plain account
    When I PUT "/api/blog/config" with {"blogName":"<name>"}
    Then the response is <result>

    Examples:
      | name                                       | result                                                                                                  |
      | abc                                        | 200 {"ok":true}                                                                                         |
      | a-b-1                                      | 200                                                                                                     |
      | <40 x 'a'>                                 | 200                                                                                                     |
      | <41 x 'a'>                                 | 400 {"error":"Blog URL name must be 3–40 lowercase letters, numbers, or hyphens (no spaces)"}           |
      | ab                                         | 400 (same message)                                                                                      |
      | My-Blog                                    | 400 (uppercase is not auto-lowercased)                                                                  |
      | has space                                  | 400                                                                                                     |
      | under_score                                | 400                                                                                                     |
      | ../etc                                     | 400                                                                                                     |

  @api
  Scenario: Blog config requires blogName and keeps .blog.json and .users.json in step
    Given I am signed in as the plain account
    When I PUT "/api/blog/config" with {}
    Then the response is 400 {"error":"blogName is required"}
    When I PUT "/api/blog/config" with {"blogName":"my-blog","blogDisplayName":"My Blog"}
    Then GET "/api/blog/config" returns {"blogName":"my-blog","blogDisplayName":"My Blog"}
    And "<vault>/.blog.json" has "blogName":"my-blog" and "blogDisplayName":"My Blog"
    And the plain account's entry in "ORGANIZER_DIR/.users.json" has "blogSlug":"my-blog"
    When I PUT {"blogName":"my-blog-2"} without blogDisplayName
    Then GET "/api/blog/config" still returns "blogDisplayName":"My Blog"
    When I PUT {"blogName":"my-blog-2","blogDisplayName":""}
    Then GET "/api/blog/config" returns "blogDisplayName":""
    And the blog title falls back to the formatted slug "My Blog 2" on "/blog/my-blog-2"

  @api
  Scenario: Blog names are unique across accounts, case-insensitively
    Given another approved account already has blogName "shared-name" in its ".blog.json"
    When I PUT "/api/blog/config" with {"blogName":"shared-name"}
    Then the response is 409 {"error":"Blog name \"shared-name\" is already taken"}
    And a user whose ".users.json" blogSlug is "slug-only" (no .blog.json) also blocks PUT {"blogName":"slug-only"} with 409
    When I PUT {"blogName":"my-own-name"} twice
    Then both succeed (an account never conflicts with itself)

  @api
  Scenario: GET /api/blog/config auto-generates a slug for an account that has none
    Given the plain account's ".blog.json" has no blogName and its ".users.json" entry has no blogSlug
    When I GET "/api/blog/config"
    Then the response has an 8-character lowercase alphanumeric "blogName"
    And "<vault>/.blog.json" and the user's ".users.json" "blogSlug" both hold it
    And a second GET returns the same value
    # lib TODO in the route: "temp auto-generation; remove once all users have set blogName".

  @api @pending
  Scenario: PUT /api/blog/config with an invalid JSON body is a 400, not a crash
    # Pending: the route calls `await request.json()` outside any try/catch, so a malformed body throws and Next answers a bare 500.
    Given I am signed in as the plain account
    When I PUT "/api/blog/config" with the raw body "not json"
    Then the response is 400 with an "error"

  @ui
  Scenario: Configure Blog dialog validates before saving
    Given Settings is open
    When I click "Configure Blog"
    Then a dialog "Configure Blog" shows inputs with placeholders "my-blog" and "My Blog"
    When I enter "My Blog" in the URL field
    Then it shows "Use hyphens instead of spaces"
    When I enter "ab"
    Then it shows "Must be 3–40 lowercase letters, numbers, or hyphens only"
    When I clear the URL field and try to save
    Then it shows "Blog URL name is required"
    When I enter "ui-blog" and "UI Blog" and click "Save"
    Then PUT /api/blog/config is sent and "/blog/ui-blog" renders the heading "UI Blog"

  @ui
  Scenario: Configure Blog surfaces a server conflict and a network failure
    Given another account owns blogName "taken-name"
    When I save "taken-name" in the Configure Blog dialog
    Then the dialog shows "Blog name \"taken-name\" is already taken"
    When PUT /api/blog/config is aborted by route interception and I save "free-name"
    Then the dialog shows "Network error — please try again"

  @ui
  Scenario: A blog's public listing shows posts newest first with ten per page
    Given blogName "paged-blog" and 12 published posts with distinct published dates
    When an anonymous visitor opens "/blog/paged-blog"
    Then the 10 newest titles are listed, each linking to "/blog/paged-blog/<post path without .md>"
    And "Page 1 of 2" and a "Next →" link are shown, with no "← Previous"
    When they click "Next →"
    Then the URL is "/blog/paged-blog?page=2", the 2 oldest posts are listed and "← Previous" is shown but not "Next →"

  @ui
  Scenario Outline: Out-of-range page numbers clamp instead of failing
    Given blogName "paged-blog" with 12 published posts
    When an anonymous visitor opens "/blog/paged-blog?page=<page>"
    Then the response is 200 and shows posts from page <shown>

    Examples:
      | page | shown |
      | 0    | 1     |
      | -5   | 1     |
      | 99   | 2     |

  @ui
  Scenario: A blog with no posts, an unknown blog, and an unknown post
    Given blogName "empty-blog" has no published posts
    When an anonymous visitor opens "/blog/empty-blog"
    Then it shows "No posts published yet."
    When they open "/blog/does-not-exist"
    Then the response is 404
    When they open "/blog/empty-blog/never-published"
    Then the response is 404

  @ui
  Scenario: The blog header links to Discover and offers Login or Editor depending on the session
    Given blogName "link-blog"
    When an anonymous visitor opens "/blog/link-blog"
    Then there is a "← Discover" link to "/discover", a link titled "Discover" and a "Login" link to "/login"
    When I open it signed in
    Then the last link reads "Editor" and points to "/editor"

  @ui
  Scenario: /blog redirects to /discover
    When an anonymous visitor opens "/blog"
    Then they land on "/discover"

  @ui
  Scenario: Discover lists approved blogs with post counts and a latest-posts feed
    Given two approved accounts with blog slugs "alpha-blog" (display name "Alpha", 2 posts) and "beta-blog" (no display name, 1 post)
    And a pending account with a blogSlug and a published post
    When an anonymous visitor opens "/discover"
    Then it shows the heading "Discover" and "Published blogs"
    And cards "Alpha" "2 posts" and "Beta Blog" "1 post" (the slug is formatted when no display name exists), ordered alphabetically by display name
    And the pending account's blog is NOT listed
    And under "Latest Posts" the posts of both blogs appear newest first, each with a blog-name pill linking to "/blog/<slug>"

  @ui
  Scenario: Discover caps the feed at 20 posts and shows an empty state
    Given approved blogs holding 25 published posts in total
    When an anonymous visitor opens "/discover"
    Then "Latest Posts" lists exactly 20 entries
    Given no approved account has a blogSlug
    Then "/discover" shows "No blogs published yet."

  @api
  Scenario: The public blog API validates its parameters
    Given a signed-out request context
    When I GET "/api/blog"
    Then the response is 400 {"error":"blogSlug is required"}
    When I GET "/api/blog/post?blogSlug=x"
    Then the response is 400 {"error":"path required"}
    When I GET "/api/blog/post?path=a.md"
    Then the response is 400 {"error":"blogSlug is required"}
    When I GET "/api/blog/post?blogSlug=x&path=../.users.json"
    Then the response is 400 {"error":"Invalid path"}

  @api @pending
  Scenario: Unknown blog slugs on the public blog API are 404
    # Pending: GET /api/blog and GET /api/blog/post call getBlogUserBaseDirBySlug(), which throws, and the catch answers 500
    # with the sanitized message. (The HTML pages correctly 404.) A missing blog is a client error, not a server fault.
    Given a signed-out request context
    When I GET "/api/blog?blogSlug=nobody-here"
    Then the response is 404
    When I GET "/api/blog/post?blogSlug=nobody-here&path=a.md"
    Then the response is 404

  @api
  Scenario: The public blog API only returns published entries
    Given blogName "api-blog" with published "post.md" and an unpublished "draft.md"
    When I GET "/api/blog?blogSlug=api-blog&page=1" signed out
    Then the response lists "post.md" and its entries never include "draft.md"
    And each entry has only the published title and date, never the note's other content
    When I GET "/api/blog/post?blogSlug=api-blog&path=draft.md"
    Then the response is 404 {"error":"Not found"}
    When I GET "/api/blog/post?blogSlug=api-blog&path=post.md"
    Then the response is 200 with "html", "title" and "publishedDate"

  @api
  Scenario: GET /api/blog/status lists only my published paths
    Given I published "a.md" and "dir/b.md" and another account published "other.md"
    When I GET "/api/blog/status"
    Then the response is {"publishedPaths":["a.md","dir/b.md"]} in some order and never mentions "other.md"

  @api
  Scenario: Published HTML is sanitized
    Given a note containing "<script>alert(1)</script>" and "<img src=x onerror=alert(1)>" is published
    When an anonymous visitor GETs its "/api/blog/post" HTML and opens its "/blog/<slug>/<post>" page
    Then the HTML contains neither "<script" nor "onerror"

  @api
  Scenario Outline: Blog media filename and range handling
    Given blogName "media-blog" whose ".published/media/pic.png" exists (published post references it)
    When an anonymous visitor GETs "<request>"
    Then the response is <result>

    Examples:
      | request                                                         | result                                                          |
      | /api/blog/media?path=pic.png                                    | 400 {"error":"blogSlug is required"}                            |
      | /api/blog/media?blogSlug=media-blog                             | 400 {"error":"Invalid path parameter"}                          |
      | /api/blog/media?blogSlug=media-blog&path=a/b.png                | 400 {"error":"Invalid path parameter"}                          |
      | /api/blog/media?blogSlug=media-blog&path=..%2F.users.json       | 400 {"error":"Invalid path parameter"}                          |
      | /api/blog/media?blogSlug=media-blog&path=pic.png                | 200 "Cache-Control: public, max-age=31536000, immutable"        |
      | /api/blog/media?blogSlug=media-blog&path=missing.png            | 404 {"error":"Not found"}                                       |
    # Range: "Range: bytes=0-9" gives 206 with "Content-Range: bytes 0-9/<size>"; "Range: bytes=999999-" gives 416.
    # A file that is in ".media/" and ".media.json" but NOT in ".published/media/" is 404 (the gate, see 06b).

  # ====================================================================================================
  # Share pages
  # ====================================================================================================

  @ui
  Scenario: A share link page is minimal, titled and not indexable
    Given I shared "note.md" with title "Shared Title" and obtained a token
    When an anonymous visitor opens "/share/<token>"
    Then it renders the heading "Shared Title" and the note body
    And the page head has "robots" with "noindex" and an Open Graph title "Shared Title"

  @ui
  Scenario Outline: Bad share tokens are 404
    When an anonymous visitor opens "/share/<token>"
    Then the response is 404

    Examples:
      | token                                                                                                       |
      | not-a-real-token                                                                                            |
      | <101 characters>                                                                                            |

  @ui
  Scenario: Shares only resolve for approved owners
    Given a share token owned by an account whose approval is then set to "rejected"
    When an anonymous visitor opens "/share/<token>"
    Then the response is 404

  @api
  Scenario: Share API parameter validation and ownership
    Given I am signed in as the plain account
    When I POST "/api/share" with {"title":"t","content":"x"}
    Then the response is 400 {"error":"path is required"}
    When I POST "/api/share" with {"path":"a.md","title":"t"}
    Then the response is 400 {"error":"content is required"}
    When I GET "/api/share" and when I DELETE "/api/share"
    Then both are 400 {"error":"path is required"}
    When I GET "/api/share?path=never-shared.md"
    Then the response is {"token":null}
    When I DELETE "/api/share?path=never-shared.md"
    Then the response is 200 {"ok":true} (revoking nothing is not an error)

  # ====================================================================================================
  # AI: transform, transcribe, image transcription, docks, silence guard
  # ====================================================================================================

  @api
  Scenario: Transform reports a missing Gemini key
    Given the server started without GEMINI_API_KEY
    When I POST "/api/ai/transform" with {"content":"hello","prompt":"proofread"}
    Then the response is 503 {"error":"AI feature is not configured (missing GEMINI_API_KEY)"}

  @api
  Scenario Outline: Transform validates its body before calling Gemini
    Given the server started with GEMINI_API_KEY set to a dummy value (no network call is reached for these inputs)
    When I POST "/api/ai/transform" with <body>
    Then the response is 400 with "error" "<error>"

    Examples:
      | body                                              | error                                         |
      | {"prompt":"proofread"}                            | content is required                           |
      | {"content":"","prompt":"proofread"}               | content is required                           |
      | {"content":123,"prompt":"proofread"}              | content is required                           |
      | {"content":"hello"}                               | prompt is required                            |
      | {"content":"hello","prompt":""}                   | prompt is required                            |
      | {"content":"<50001 x 'a'>","prompt":"proofread"}  | content too large (max 50,000 characters)     |

  @api
  Scenario: Transform with exactly 50,000 characters passes validation
    Given the server started with GEMINI_API_KEY set to a dummy value
    When I POST "/api/ai/transform" with 50,000 characters of content and prompt "proofread"
    Then the response is NOT 400 (it reaches the Gemini call; with a dummy key it is a sanitized 500)
    # Never assert a 200 here: that needs the real API.

  @api
  Scenario: Transform and transcribe-image never leak the vault path in errors
    Given the server started with GEMINI_API_KEY set to a dummy value
    When POST "/api/ai/transform" fails inside the Gemini call
    Then the 500 body "error" does not contain ORGANIZER_DIR or the vault folder path

  @api
  Scenario Outline: Transcribe validates the upload before touching Gemini
    Given I am signed in as the plain account
    When I POST multipart to "/api/ai/transcribe" with <form>
    Then the response is <result>

    Examples:
      | form                                               | result                                                     |
      | no "audio" field                                   | 400 {"error":"audio field is required"}                    |
      | "audio" as a plain text field, not a file          | 400 {"error":"audio field is required"}                    |
      | "audio" as an empty file                           | 400 {"error":"audio is empty"}                             |
      | "audio" of 5 MiB + 1 byte                          | 400 {"error":"audio too large (max 5242880 bytes)"}        |

  @api
  Scenario: Transcribe reports a missing Gemini key for a valid upload
    Given the server started without GEMINI_API_KEY
    When I POST multipart to "/api/ai/transcribe" with a 1 KB "audio" file of type "audio/webm"
    Then the response is 503 {"error":"AI feature is not configured (missing GEMINI_API_KEY)"}

  @api
  Scenario Outline: Image transcription validates the filename and the media entry
    Given I am signed in as the plain account and "<vault>/.media.json" lists an image "pic.png" and an audio file "clip.webm"
    When I POST "/api/ai/transcribe-image" with <body>
    Then the response is <result>

    Examples:
      | body                          | result                                  |
      | {}                            | 400 {"error":"filename is required"}    |
      | {"filename":""}               | 400 {"error":"filename is required"}    |
      | {"filename":"../x.png"}       | 400 {"error":"filename is required"}    |
      | {"filename":"a/b.png"}        | 400 {"error":"filename is required"}    |
      | {"filename":"nope.png"}       | 404 {"error":"Image not found"}         |
      | {"filename":"clip.webm"}      | 404 {"error":"Image not found"}         |

  @api
  Scenario: Image transcription needs the Gemini key for a real image
    Given the server started without GEMINI_API_KEY and "pic.png" is a registered plain image
    When I POST "/api/ai/transcribe-image" with {"filename":"pic.png"}
    Then the response is 503 with an "error" mentioning GEMINI_API_KEY

  @ui
  Scenario: The AI assistant offers presets and a custom prompt, and shows the result for review
    Given "ai-doc.md" with body "teh quick brown fox" is open in View mode and `/api/ai/transform` is mocked to return {"result":"The quick brown fox."}
    When I click the button titled "AI Assistant"
    Then the presets "Proofread", "Format & Proofread", "Auto Rename" and "Custom prompt..." are listed
    When I choose "Proofread"
    Then POST /api/ai/transform is sent with {"content":"teh quick brown fox\n","prompt":"proofread"} (exact whitespace may differ)
    And a panel "AI Suggestion" with the chip "Proofread" shows "The quick brown fox." with buttons "Dismiss" and "Accept changes"
    When I click "Dismiss"
    Then the note still reads "teh quick brown fox"
    When I run Proofread again and click "Accept changes"
    Then the note reads "The quick brown fox." and is marked unsaved

  @ui
  Scenario: A custom prompt is sent verbatim
    Given "ai-doc.md" is open in View mode and `/api/ai/transform` is mocked
    When I choose "Custom prompt...", type "make it shout" at the placeholder "Enter your prompt…" and run it
    Then the request body's "prompt" is "make it shout" and not one of the preset keys

  @ui
  Scenario Outline: AI dock error states
    Given "ai-doc.md" with body "some text" is open and `/api/ai/transform` is mocked to respond <mock>
    When I run "Proofread"
    Then the dock shows the error "<message>"

    Examples:
      | mock                                              | message                                         |
      | 503 {"error":"AI feature is not configured (missing GEMINI_API_KEY)"} | AI feature is not configured (missing GEMINI_API_KEY) |
      | 502 {"error":"AI returned an empty response"}     | AI returned an empty response                   |
      | a network abort                                   | Network error                                   |

  @ui
  Scenario: AI transforms on an empty note do nothing
    Given an open note whose body is only whitespace and `/api/ai/transform` is mocked
    When I run "Proofread"
    Then no request is sent and the dock stays idle

  @ui
  Scenario: Auto Rename on a note with no content explains itself
    Given an open note with an empty body
    When I choose "Auto Rename"
    Then the dock shows "Not enough content to generate a filename."

  @ui
  Scenario: The AI dock is hidden in Code mode and without an open note
    When no note is open, or the open note is in Code mode
    Then neither the button titled "AI Assistant" nor "Voice to text (insert at cursor)" is rendered
    # The dock needs an active TipTap editor (View mode).

  @ui
  Scenario: Voice to text inserts the transcript at the cursor
    Given the fake mic plays a 440 Hz tone, "ai-doc.md" is open in View mode, and `/api/ai/transcribe` is mocked to return {"text":"hello from voice"}
    When I click "Voice to text (insert at cursor)", wait 2 seconds and click "Stop recording"
    Then POST /api/ai/transcribe is sent as multipart with an "audio" file
    And the note body contains "hello from voice" at the cursor

  @ui
  Scenario: A silent recording is never sent for transcription
    Given the fake mic plays a silent wav (peak RMS below SILENCE_PEAK_LEVEL = 0.01) and "ai-doc.md" is open in View mode
    When I click "Voice to text (insert at cursor)", wait 2 seconds and click "Stop recording"
    Then the dock shows "No voice detected."
    And no request to "/api/ai/transcribe" was made

  @ui
  Scenario: A very short recording is discarded
    Given the fake mic plays a tone and "ai-doc.md" is open in View mode
    When I click "Voice to text (insert at cursor)" and click "Stop recording" within 800 ms
    Then the dock shows "Recording too short — discarded." and no request is sent

  @ui
  Scenario Outline: A server-side "no voice" answer is reported without inserting text
    Given the fake mic plays a tone and `/api/ai/transcribe` is mocked to respond <mock>
    When I record 2 seconds with "Voice to text (insert at cursor)" and stop
    Then the dock shows "No voice detected." and the note is unchanged

    Examples:
      | mock                                         |
      | 422 {"error":"No voice detected"}            |
      | 200 {"text":" "}                             |
      | 200 {"text":"a"}                             |

  @ui
  Scenario: Microphone permission denied
    Given the browser denies microphone permission
    When I click "Voice to text (insert at cursor)"
    Then the dock shows "Microphone permission was denied."

  @ui
  Scenario: Voice to prompt fills the custom prompt box
    Given the fake mic plays a tone and `/api/ai/transcribe` is mocked to return {"text":"make it formal"}
    When I open "AI Assistant", choose "Custom prompt...", click "Voice to prompt", record 2 seconds and stop
    Then the prompt box contains "make it formal"

  @ui
  Scenario: The quick voice note on the sidebar creates a note only when speech was heard
    Given the fake mic plays a tone and `/api/ai/transcribe` is mocked to return {"text":"Buy milk. And eggs."}
    When I click "Quick voice note" in the sidebar, record 2 seconds and stop
    Then a note "voice/voice-<yyyy-mm-dd-hhmm>.md" is created whose body starts with the title "# Buy milk"
    When I repeat with a silent wav
    Then a message "No voice detected — no file created." is shown and no new note appears

  @ui
  Scenario: Summarize recent notes tells you when nothing changed
    Given no note was modified in the last 24 hours
    When I click the sidebar button titled "Create from recent notes (summary)" and choose "Summarize today"
    Then a toast "No notes modified in that window." appears and `/api/ai/transform` is not called

  @manual
  Scenario: Real-model voice quality and silence behaviour
    # Needs a real GEMINI_API_KEY and a human; per lib/geminiConfig.ts, re-test silence/hiss handling before changing GEMINI_VOICE_MODEL.
    Given a real key
    When I record 3 seconds of room hiss, then 3 seconds of speech
    Then the hiss is refused client-side or answered NO_SPEECH, and the speech is transcribed

  # ====================================================================================================
  # Share target
  # ====================================================================================================

  @api
  Scenario: The share target needs a session
    Given a signed-out request context
    When I POST multipart to "/share-target" with an image in field "files" without following redirects
    Then the response redirects to "/login" (the proxy; the route itself would also return 401)

  @api
  Scenario Outline: Share-target failures redirect with a shareError code
    Given I am signed in as the plain account
    When I POST multipart to "/share-target" with <payload> without following redirects
    Then the response is 303 to "/editor?shareError=<code>"

    Examples:
      | payload                                          | code             |
      | no "files" field                                 | no-file          |
      | a text/plain file in "files"                     | unsupported-type |
      | a non-multipart body (application/json)          | bad-form         |

  @api
  Scenario: Shared audio without a Gemini key reports ai-not-configured
    Given the server started without GEMINI_API_KEY
    When I POST multipart to "/share-target" with an "audio/webm" file in "files"
    Then the response is 303 to "/editor?shareError=ai-not-configured"

  @api
  Scenario: A shared image becomes a photo note
    Given I am signed in as the plain account
    When I POST multipart to "/share-target" with a small PNG in "files" without following redirects
    Then the response is 303
    And "<vault>/photos/photo-<yyyy-mm-dd-hhmm>.md" exists with frontmatter "source: share-target" and a body "# Photo note" followed by "![<name>](media://<filename>)"
    And the PNG is stored under "<vault>/.media/" and listed in ".media.json"
    When I share a second image within the same minute
    Then the note is "photo-<same stamp>-2.md" (collisions get a numeric suffix, never overwrite)

  @ui
  Scenario Outline: shareError toasts and cleanup of the URL
    When I open "/editor?shareError=<code>"
    Then a toast reads "<message>"
    And the address bar no longer contains "shareError"

    Examples:
      | code             | message                                            |
      | no-voice         | No voice detected in shared audio.                 |
      | no-file          | Nothing was shared.                                |
      | bad-form         | Could not read the shared payload.                 |
      | ai-not-configured| Voice transcription is not configured on the server. |
      | server-error     | Failed to save the shared file.                    |
      | something-else   | Share failed                                       |

  # ====================================================================================================
  # PWA, installability, offline shell, responsive layout, theme
  # ====================================================================================================

  @api
  Scenario: The web app manifest declares an installable standalone app
    When I GET "/manifest.json" signed out
    Then the response is 200 JSON with "display":"standalone", "start_url":"/editor", "scope":"/", "name":"Tinker Note", "id":"com.tinkernote.app"
    And "icons" include a 192x192 and a 512x512 PNG that both return 200 from "/icons/192x192.png" and "/icons/512x512.png"
    And one icon has "purpose":"any maskable"
    And "share_target" has action "/share-target", method "POST", enctype "multipart/form-data" and files accepting "audio/*" and "image/*"

  @ui
  Scenario: The page head links the manifest, theme colours and the iOS web-app hints
    When I open "/login"
    Then the head has link rel="manifest" href "/manifest.json", meta "apple-mobile-web-app-capable" = "yes", meta "viewport" containing "width=device-width", an apple-touch-icon "/icons/192x192.png"
    And two meta name="theme-color" tags, "#141119" for "(prefers-color-scheme: dark)" and "#f3f1f8" for light

  @ui
  Scenario: The theme-color meta follows the in-app theme
    Given I am signed in as the plain account at "/editor"
    When I choose the theme "Sepia" in Settings
    Then every meta name="theme-color" has its content set to the computed "--sidebar-bg" value of <html>
    When I choose "Dark"
    Then the content changes to the dark "--sidebar-bg" value

  @ui
  Scenario: The first-paint theme script applies the stored theme before hydration
    Given localStorage "theme" is "sepia" and I load "/login"
    Then <html> has class "sepia" in the initial server HTML-to-script handoff (no light flash) and no "dark" class
    When localStorage "theme" is "system" and the browser prefers dark
    Then <html> has class "dark"
    When localStorage "theme" is "high-contrast" or "obsidian"
    Then <html> has that class

  @ui
  Scenario: The System theme follows the OS preference
    Given localStorage "theme" is "system"
    When the browser emulates "prefers-color-scheme: light" then "dark" and I reload
    Then <html> lacks, then has, the class "dark"

  @manual
  Scenario: Install the app from the browser
    # Needs a production build served over https or localhost (the service worker is disabled in `bun run dev`).
    Given "bun run build && bun run start"
    When I open the app in Chrome
    Then the browser offers "Install" and the installed window opens at "/editor" in standalone mode

  @ui
  Scenario: The service worker is registered in a production build only
    Given a production build ("bun run build" then "bun run start" with ORGANIZER_DIR and NEXTAUTH_* set on the command line) and I have visited "/login"
    When I read navigator.serviceWorker.getRegistrations()
    Then one registration with scope "/" exists
    # In dev (`bun run dev`) the layout runs the "sw-clear-dev" script and NO registration may exist; assert that on a dev server instead.

  @ui
  Scenario: API responses are never served from the service-worker cache
    Given a production build and the service worker active
    When I GET "/api/files" in the page, take the context offline and GET it again
    Then the second request fails with a network error (it is NOT answered from cache)
    And the Cache Storage entries "pages", "next-static" and "static-assets" hold no URL under "/api/"

  @ui
  Scenario: The app shell reloads offline after a first visit
    Given a production build, I am signed in and have loaded "/editor" once
    When I take the browser context offline and reload "/editor"
    Then the shell renders from the "pages" cache (NetworkFirst, 5 s timeout) rather than a browser error page
    And previously synced notes still open from IndexedDB

  @ui
  Scenario Outline: The layout switches at 1024 px
    When I open "/editor" signed in at <width>x800
    Then the <shell> shell is rendered

    Examples:
      | width | shell                                                   |
      | 1280  | desktop (AppShellDesktop)                               |
      | 1024  | desktop                                                 |
      | 1023  | mobile (AppShellMobile, title "Tinker Note" in the bar) |
      | 390   | mobile                                                  |

  @ui
  Scenario: Resizing across the breakpoint swaps shells without a reload
    Given the editor is open at 1280x800 with "doc.md" active
    When I resize the viewport to 800x800
    Then the mobile shell appears and "doc.md" is still the active note
    When I resize back to 1280x800
    Then the desktop shell returns

  @ui
  Scenario: Mobile header controls
    Given a 390x844 touch viewport with "doc.md" open
    Then the header has buttons titled "Toggle sidebar (Ctrl+\)", "Save (Ctrl+S)", "Search (Ctrl+P)" and "More"
    When I tap "Toggle sidebar (Ctrl+\)"
    Then the sidebar overlays the editor, and the AI dock buttons are hidden while it is open
    When I pick a note in the sidebar
    Then the sidebar closes

  @ui
  Scenario: The editor has no horizontal scrolling on a phone
    Given a 390x844 touch viewport with a note containing a 3-column table and a long code line
    Then document.documentElement.scrollWidth equals the viewport width (wide content scrolls inside its own block)

  @ui
  Scenario: Public pages are usable on a phone
    Given a 390x844 viewport
    When an anonymous visitor opens "/login", "/discover" and "/blog/<slug>"
    Then none of them scrolls horizontally

  @ui
  Scenario: Theme choice is applied across navigation
    Given I set the theme to "Dark" in Settings
    When I open "/discover" in the same browser and reload
    Then <html> has class "dark" there as well (the theme script reads the same localStorage key)

  # ====================================================================================================
  # Activity-log retention and API-key tombstones
  # ====================================================================================================

  @api
  Scenario Outline: AUDIT_RETENTION_DAYS configures the window
    Given the server started with AUDIT_RETENTION_DAYS=<env> and "<vault>/.audit.json" holds entries 2, 6 and 20 days old
    When I GET "/api/audit"
    Then "retentionDays" is <days> and the response contains the entries aged <kept> days only

    Examples:
      | env  | days | kept    |
      | 3    | 3    | 2       |
      | 7    | 7    | 2 and 6 |
      | unset| 15   | 2 and 6 |
      | abc  | 15   | 2 and 6 |
    # A non-numeric or non-positive value falls back to the default; confirm in lib/audit.ts#auditRetentionDays.

  @api
  Scenario: A write also prunes expired audit entries
    Given "<vault>/.audit.json" holds an entry 20 days old
    When I create a note "fresh.md"
    Then ".audit.json" on disk no longer contains the old entry and has the "create" entry

  @api
  Scenario: A revoked API key stays listed as a tombstone inside the window, then disappears
    Given I created an API key "tomb" and revoked it (DELETE /api/keys)
    When I GET "/api/keys"
    Then "tomb" is listed with "revoked": true and a "revokedAt"
    When "ORGANIZER_DIR/.api-keys.json" is edited so that key's "revokedAt" is 20 days ago and I GET "/api/keys" again
    Then "tomb" is absent from the list, from ".api-keys.json", and from the user's "apiKeyIds" in ".users.json"

  @api
  Scenario: Expired keys age out the same way, active keys never do
    Given an active key "keep" with no expiry and a key "old-exp" whose "expiresAt" is 20 days ago
    When I GET "/api/keys"
    Then "old-exp" is gone and "keep" is still listed and still authenticates a CLI request
    And a key that expired 1 day ago is still listed (inside the window) but a CLI request with it is 401

  @api
  Scenario: A revoked key stops working immediately even though its tombstone remains
    Given a CLI configured with key "tomb2"
    When I revoke "tomb2" from Settings → Manage API Keys
    Then "tinkernote whoami" fails with an authentication error on the very next call

  @api
  Scenario: Pruning is read-only on the per-request verify path
    Given a purgeable (revoked 20 days ago) key record and the CLI sends an assertion signed by it
    When the request is verified
    Then it is rejected as revoked, and "ORGANIZER_DIR/.api-keys.json" still contains the record (only GET /api/keys prunes)

  # ====================================================================================================
  # Rate limiting
  # ====================================================================================================

  @api
  Scenario: Salt lookups are limited to 30 per minute per IP
    Given a unique client IP
    When I POST "/api/auth/salt" with {"email":"rl@example.com"} 31 times within a minute from that IP
    Then calls 1-30 are 200 and call 31 is 429 {"error":"Too many requests"}
    And the same call from a different X-Forwarded-For IP is 200

  @api
  Scenario: The limit window resets
    Given a unique client IP that has just been answered 429 by "/api/auth/salt"
    When 61 seconds pass
    Then the next POST is 200 again
    # Counters live in process memory (lib/rateLimit.ts) and also reset when the server restarts.

  @api
  Scenario: Register is limited to 10 per hour per IP and 5 per hour per email
    Given a unique client IP
    When I POST "/api/auth/register" 6 times for the same email with valid bodies from that IP
    Then the 6th is 429 {"error":"Too many requests"} even though the IP allowance (10) is not spent
    When I POST for 11 different emails from one unique IP
    Then the 11th is 429

  @api
  Scenario: A 429 does not reveal whether an account exists
    Given a unique client IP over its salt limit
    When I POST "/api/auth/salt" for a real email and for an unknown email
    Then both responses are 429 {"error":"Too many requests"} with identical bodies

  @api
  Scenario: Rate-limit buckets are keyed by the first X-Forwarded-For hop
    When I POST "/api/auth/salt" 31 times with "X-Forwarded-For: 10.9.9.9, 192.0.2.1"
    Then call 31 is 429
    And a call with "X-Forwarded-For: 10.9.9.10, 192.0.2.1" is 200

  # ====================================================================================================
  # Recycle bin edge cases (basics are in 10-general-notes-and-files.feature)
  # ====================================================================================================

  @api
  Scenario Outline: Recycle API parameter errors
    Given I am signed in as the plain account
    When I <method> "<path>"<body>
    Then the response is <result>

    Examples:
      | method | path                    | body                           | result                                    |
      | DELETE | /api/recycle            |                                | 400 {"error":"id or all=1 required"}      |
      | DELETE | /api/recycle?id=nope    |                                | 404 with an "error"                       |
      | DELETE | /api/recycle?all=0      |                                | 400 {"error":"id or all=1 required"}      |
      | GET    | /api/recycle?id=nope    |                                | 404 with an "error"                       |
      | POST   | /api/recycle/restore    | with {}                        | 400 {"error":"id required"}               |
      | POST   | /api/recycle/restore    | with {"id":123}                | 400 {"error":"id required"}               |
      | POST   | /api/recycle/restore    | with {"id":"nope"}             | 404 with an "error"                       |
      | PUT    | /api/recycle            | with {"id":"nope","content":"x"} | 404 with an "error"                     |
      | PUT    | /api/recycle            | with {"id":"x"}                | 400 {"error":"id and content are required"} |

  @api
  Scenario: The recycle bin lists newest information and survives an empty state
    Given a brand-new vault with no ".recycle/" folder
    When I GET "/api/recycle"
    Then the response is 200 {"entries":[]}
    When I DELETE "/api/recycle?all=1"
    Then the response is 200 {"ok":true} (emptying nothing is not an error)

  @api
  Scenario: Two notes with the same name keep separate entries
    Given I delete "a/same.md" and then "b/same.md"
    When I GET "/api/recycle"
    Then two entries exist with the same "fileName" "same.md", different "id" and "fileRecycleName" ("same__<uuid>.md"), and "fileLocation" "a" and "b"
    When I restore the first with {"conflict":"rename"}
    Then "a/same.md" exists and "b/same.md" is still in the bin

  @api
  Scenario: Restoring with the default policy renames on a collision; "fail" refuses
    Given "doc.md" was deleted and a new "doc.md" now exists
    When I POST "/api/recycle/restore" with {"id":"<id>"}
    Then the response is 200 and "restoredPath" is a different free name such as "doc-1.md" (the default policy is rename)
    Given another "doc.md" was deleted and "doc.md" exists again
    When I POST "/api/recycle/restore" with {"id":"<id>","conflict":"fail"}
    Then the response is 409 with "conflict": true and a "destPath", and the entry is still in the bin

  @api
  Scenario: A restore writes an audit entry and refreshes the tree and manifest
    Given "gone.md" is in the recycle bin
    When I restore it
    Then GET "/api/audit" has an entry {"action":"restore","path":"gone.md"}
    And GET "/api/files" and GET "/api/manifest" both include "gone.md" immediately (caches were invalidated)

  @api
  Scenario: Deleting a note whose name has special characters round-trips through the bin
    Given a note "dir/héllo wörld #1.md" is deleted
    When I restore it
    Then it returns to "dir/héllo wörld #1.md" with identical bytes

  @ui
  Scenario: The recycle-bin dialog restores, deletes one and empties with toasts
    Given two notes are in the bin and Settings → "Open Recycle Bin" is open
    When I click "Restore" on one
    Then a toast "Restored <path>" appears and the row disappears
    When I click the button titled "Delete permanently" on the other
    Then the row disappears
    Given two more notes are in the bin
    When I click "Empty Bin"
    Then a toast "Recycle bin emptied" appears and the list is empty

  @ui
  Scenario: The recycle-bin dialog reports a failure instead of silently doing nothing
    Given a note is in the bin and POST /api/recycle/restore is mocked to respond 500 {"error":"boom"}
    When I click "Restore"
    Then a toast "boom" appears and the row stays

  @api
  Scenario: Recycle entries are private to their owner
    Given another approved account has a note in its recycle bin with id "<other id>"
    When I GET "/api/recycle?id=<other id>", POST "/api/recycle/restore" with it and DELETE "/api/recycle?id=<other id>"
    Then all three are 404 and the other account's bin is unchanged
