# Phase 4 — Public server-rendered pages

**Goal:** `/blog`, `/blog/<slug>`, `/blog/<slug>/<post>`, `/discover`, `/share/<token>`, `/share-target` served by the new server with identical URLs, status codes and `<head>`.

## Scope
`app/blog/**`, `app/discover`, `app/share/[token]`, `app/share-target/route.ts` and their data access (`lib/blog.ts`, `lib/shares.ts`, `lib/markdown.ts`). Reads only from `.published/` and `.shared/` (never the vault), as today.

## Tasks
1. **Spike (D4):** can the presentational blog/share components be rendered with `react-dom/server` without client-only imports? If yes, share them; if no, extract the markup to server-only templates and keep the visual design via the same Tailwind output (a single extracted stylesheet).
2. Replace `generateMetadata` with an explicit head builder (`title`, description, canonical, OG/Twitter) and diff against the Phase 0 golden `<head>` snapshots.
3. `notFound()` → HTTP 404 page; `redirect()` → 301/302 exactly as before; `/blog` → `/discover`; unauthenticated `/` → `/discover`.
4. Cache headers: blog and share pages may be cached briefly; never cache a page that depends on the session. Keep the "re-declassify on save" behaviour working (no stale public copy beyond today's behaviour).
5. `/share-target`: `POST` with form data → 303 to the editor (keep the known `/editor/<path>` 404 bug as `@pending` unless fixed deliberately and noted).
6. Public media gate: `GET /api/blog/media` still checks `.published/media/` existence as access control.
7. Hydration: public pages may ship zero JS except small progressive enhancements (copy link, theme); no SPA bundle on blog pages.

## Acceptance
- Gherkin 06b (publishing/sharing) and 13 (blog, discover, share, share-target) equal baseline.
- `<head>` snapshots identical (or each difference listed and approved).
- Lighthouse SEO/accessibility not worse than baseline; Time-to-first-byte measured.

## Rollback
Keep Next pages until Phase 5; the new server just does not mount these routes.

## Open questions
- Image optimisation previously via `next/image` on blog pages? (Inventory in Phase 0.) If so, `loading="lazy"` and explicit width/height replace it.
