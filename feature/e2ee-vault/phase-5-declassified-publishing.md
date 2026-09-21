# Phase 5 — Declassified publishing

**Status: ⬜ Not started. Blog/share currently only work correctly for a plaintext vault.**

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

## Verification this phase will need (from `design.md` §9)

Item 12: publish a note, load the public URL while signed out (must render), edit the note, confirm
the public copy refreshes on save, unpublish, confirm the `.published/<slug>.md` file is actually
gone from disk and the URL 404s.
