# Phase 5 — Declassified publishing

**Status: ✅ Done. Blog/share work correctly for both plaintext and encrypted vaults.**

## Scope (from `design.md`, §3l and the "Phase 5" line in §6)

> `.published/` and `.shared/` areas; client-side publish/share that uploads plaintext;
> re-declassify-on-save for published paths; the "not end-to-end encrypted" notice; fix
> `/api/blog/media` to serve only published media.

Full design context: §3l (the declassification model — chosen over fragment-key shares specifically
to keep SSR/OG previews/`/discover` working) in `design.md`.

## Current state (as of Phase 0–2)

Phase 0 already moved publish-state bookkeeping fully into `.blog.json` (see the Phase 0 status
file) — `publishFile`/`unpublishFile` no longer read or rewrite the note's frontmatter. But the
actual **rendering** path for a published post or a share link still reads the note's live content
directly (`app/blog/[blogSlug]/[...slug]/page.tsx`, `app/api/blog/post/route.ts`,
`app/share/[token]/page.tsx`) — for an encrypted vault, that content is ciphertext, so **publishing
and sharing are effectively broken for any encrypted vault today**, not gracefully degraded. This
phase is what actually fixes that, by giving publish/share their own plaintext copies.

## What needs to happen

- **New `.published/` and `.shared/` areas** in each user's vault directory, holding plaintext
  copies — genuinely public, genuinely not encrypted, and the UI must say so at the moment of
  publishing (not in a tooltip).
- **Publish/share become client-side declassification**: the client decrypts the note (it already
  has to, to display it) and POSTs the plaintext to a new endpoint that writes into `.published/` or
  `.shared/`, rather than the server reading the vault file directly.
- **Re-declassify-on-save**: if a published note is edited, the `.published/` copy must be
  refreshed, or the public world silently reads a stale version forever. This needs to hook into
  `useEditor.ts`'s save path (check `blogStore`/`shareStore` for the path, matching the plan's
  language).
- **`app/api/blog/media`** currently serves *any* file in a blog owner's `.media/` directory to
  anyone who knows the slug and filename — this phase should fix that alongside the plaintext-copy
  work, restricting it to media actually referenced by a published post.
- **Unpublish must delete the `.published/<slug>.md` file**, not just the `.blog.json` index entry
  — otherwise the plaintext copy survives on disk after the user thinks they've taken it down.

## Why this matters before offering enrollment more broadly

`design.md` §7 is explicit: **enrollment (converting an existing plaintext vault to encrypted)
should only be offered to a user with a non-empty `.blog.json` or `.shares.json` once this phase
ships** — otherwise enrolling would break their existing published content with no replacement path.
Since Phase 1's enrollment wizard isn't built yet either (see the Phase 1 status file), this ordering
constraint hasn't bitten in practice yet, but it will as soon as enrollment work resumes.

## What was built

- `lib/blog.ts` and `lib/shares.ts` rewritten: `publishFile`/`createShare` now take the caller's
  plaintext `content` directly and write it into `.published/<path>` / `.shared/<path>`;
  `unpublishFile`/`revokeShare` delete that copy. `getPublishedPaths`/`readPublishedFile`/
  `readSharedFile` read from these areas instead of the live vault file. Referenced `media://` files
  are copied into `.published/media/` on publish (regex-scanned from the plaintext body); unpublish
  deliberately leaves published media in place (another still-published post may reference the same
  file — an orphaned file is a disk-space nit, not a confidentiality issue).
- `app/api/blog/publish/route.ts` and `app/api/share/route.ts` now require `content` in the body
  (400 if missing) and forward it — the server never reads the vault file for these paths, so it
  no longer matters whether that file is plaintext or an encrypted envelope.
- `app/api/blog/post/route.ts`, `app/blog/[blogSlug]/[...slug]/page.tsx`, `app/share/[token]/page.tsx`
  now read `.published/`/`.shared/` instead of the live note.
- `app/api/blog/media/route.ts` fixed: existence in `.published/media/` is now the access check,
  replacing the prior bug where any file registered in `.media.json` was servable to anyone who knew
  the slug and filename.
- `components/layout/Breadcrumb.tsx`'s Publish/Share actions now send `activeTab.content` (the
  editor's always-plaintext buffer, regardless of vault mode) and show a `window.confirm()` warning
  that the copy is "NOT end-to-end encrypted" before proceeding.
- `hooks/useEditor.ts` gained `redeclassifyIfNeeded()`, called after every successful save: if the
  saved path is currently published/shared (checked via `blogStore`/`shareStore`), it fires the same
  publish/share POST again with the fresh plaintext so the public copy never goes stale.

## Verification (live E2E against a throwaway dev server, both vault modes)

**Plaintext vault**: created a note, published it, confirmed the blog listing and post page render
the title/body signed-out, edited the note and re-published, confirmed the public copy showed the
updated body, unpublished and confirmed both the `.published/` file was gone from disk and the post
URL 404'd. Same sequence for a share link (create, render, unshare, 404, plus confirmed `.shared/`
was empty afterward).

**Encrypted vault**: created a vault and used the real `lib/crypto/keyring.ts` (`createVault`/
`encryptNote`/`decryptNote`) to encrypt a note client-side before `POST /api/files` — confirmed the
on-disk vault file is a genuine envelope (`tnk:` header, no plaintext). Published the note by sending
the already-decrypted plaintext to `/api/blog/publish` — confirmed the `.published/` copy on disk is
real plaintext (not an envelope) and the public blog page rendered the decrypted body while signed
out. Re-confirmed the original vault file was still ciphertext after publishing (no plaintext
leakage into the encrypted copy). Edited the note (re-encrypted, re-PUT) and republished — the public
page picked up the new body. Round-tripped `decryptNote` against the updated envelope to confirm it
matched the plaintext that was sent.

No regressions found; no bugs required fixing beyond what's already reflected in the code above.
`bunx tsc --noEmit`, `bun test` (225/225), and `bun run build` all pass.
