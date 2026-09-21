# Phase 0 — Make the server content-agnostic

**Status: ✅ Complete and verified**

## Scope (from `design.md`, §6)

> - Gate frontmatter injection in `POST`/`PUT /api/files` (`app/api/files/route.ts:123`, `:190`) on
>   `!isEnvelope(body)`. Deliberately **not** removed outright: a plaintext vault must keep behaving
>   exactly as it does today, or every existing CLI user silently loses the `date`/`source` stamping.
>   The envelope's frontmatter shape already makes the current `startsWith('---')` check pass, but
>   relying on that coincidence is how a future refactor corrupts a vault — so the check becomes
>   explicit. Encrypted vaults get the stamping client-side in `lib/editorMarkdown.ts`, and
>   `cli/tinker-api.ts#uploadFile` skips its read-back workaround only for encrypted vaults.
> - Move publish state entirely into `.blog.json`; stop `lib/blog.ts` rewriting notes; delete
>   `rebuildBlog` and `POST /api/blog/rebuild`.
> - Delete the dead `components/Editor/PreviewPane.tsx` (no importers; the only browser caller of
>   `/api/render`).
> - Add `GET/PUT /api/vault` with CAS + atomic write, reusing the tmp+rename pattern from
>   `lib/appState.ts`. Returns 404 when no vault exists.
> - Fix the Windows path bug found en route: `app/api/order/route.ts#validateFolderOrder` and
>   `app/api/order/pin/route.ts` hardcode `'/'` instead of `path.sep`, so every non-root path 400s on
>   win32.

## What was built

- **`lib/crypto/envelope.ts`** — the encode/decode/`isEnvelope` codec everything downstream depends
  on. Pure string handling, no crypto, so the server can detect an envelope without any key
  material.
- **`app/api/files/route.ts`** — `POST`/`PUT` gate frontmatter injection on `!isEnvelope(content)`,
  made explicit rather than relying on the frontmatter-shape coincidence.
- **`lib/blog.ts`** — `publishFile`/`unpublishFile` rewritten to never touch the note; `.blog.json`
  is the sole publish-state source. `rebuildBlog()` and `POST /api/blog/rebuild` deleted, along with
  the "Rebuild Blog" Settings button and its prop plumbing across `AppShellDesktop.tsx`,
  `AppShellMobile.tsx`, `SettingsPaneContent.tsx`, `useAppShellCore.ts`.
- **`components/Editor/PreviewPane.tsx`** — deleted (confirmed zero importers).
- **`lib/vaultStore.ts` + `app/api/vault/route.ts`** — `GET/PUT /api/vault`, atomic tmp+rename write,
  compare-and-swap on `rev`, 404 when no vault exists. (`validateVaultInput` was later extracted out
  of the route into `lib/vaultStore.ts` during Phase 1.5 so `POST /api/auth/register` could reuse it.)
- **Windows path bug fixed** in both `app/api/order/route.ts` and `app/api/order/pin/route.ts` —
  hardcoded `'/'` replaced with `path.sep` in the traversal recheck (the real guard, `resolveSafePath`,
  was already correct; this was a redundant defense-in-depth check that happened to be wrong on
  Windows specifically).
- Introduced `bun test` as this repo's first test runner (there was none before).

## Verified

`tsc --noEmit` clean, full test suite green, production build green, and a live dev-server run
confirmed `GET /api/vault` returns 404 pre-creation with the exact expected error shape.

## Notably NOT in scope for this phase

Nothing deferred — this phase's list was completed in full.
