'use client'

/**
 * Resolves `/api/media?path=...` URLs to something a browser can actually
 * paint for an encrypted attachment.
 *
 * There is no JS in the loop when a browser fetches `<img src="...">`
 * directly — so for a plaintext vault (or a note that predates Phase 2),
 * that URL keeps working exactly as it does today, completely unmodified.
 * For an encrypted attachment it can't: the bytes at that URL are ciphertext.
 * This module fetches them itself, decrypts (`lib/crypto/attachments.ts` via
 * `lib/crypto/keyring.ts#decryptAttachmentDownload`), and hands back a
 * `blob:` URL the `<img>`/`<audio>`/`<video>` element can use instead.
 *
 * Deliberately NOT a service-worker interceptor — `/api/*` is kept
 * `NetworkOnly` on purpose (see AGENTS.md), and handing the Vault Key to a
 * service worker would widen its exposure for no real gain over resolving
 * blob URLs from the page itself.
 *
 * Every consumer (`ResizableImage.ts`, `AudioBlock.tsx`, `MediaCard.tsx`)
 * goes through this same cache, so `media://<filename>` <-> resolved-URL
 * round-tripping in the editor and its markdown serialization never has to
 * know encryption exists — only the *rendered DOM element's* `src` differs
 * from the canonical `/api/media?path=...` form, never `node.attrs.src` or
 * anything that gets serialized back to markdown.
 */

import { useEffect, useState } from 'react'
import { decryptAttachmentDownload, isUnlocked } from './keyring'
import type { Bytes } from './primitives'
import type { MediaEntry, MediaListResponse } from '@/types/api'

const API_MEDIA_PREFIX = '/api/media?path='
const MAX_CACHED_BLOBS = 60

/**
 * Attribute {@link applyMediaSrc} stamps with the canonical
 * `/api/media?path=...` URL, alongside the (possibly `blob:`) `src` it
 * actually sets. `element.src = blobUrl` updates the reflected `src`
 * *content attribute* too — `getAttribute('src')` is not the original URL
 * once a blob has been resolved — so any code that needs the canonical URL
 * back (context menus, drag-resize markdown reconstruction) must read this
 * attribute instead of `src`/`getAttribute('src')`. See
 * `components/Editor/WysiwygPane.tsx`'s context-menu and long-press
 * handlers for the two places this mattered in practice.
 */
export const MEDIA_SRC_ATTR = 'data-media-src'

/** Extracts the bare filename from a `/api/media?path=<filename>` URL, or `null` if it isn't one. */
export function extractMediaFilename(apiUrl: string): string | null {
  if (!apiUrl.startsWith(API_MEDIA_PREFIX)) return null
  const q = apiUrl.slice(API_MEDIA_PREFIX.length).split('&')[0]
  try {
    return decodeURIComponent(q)
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Entry metadata cache (needed to know whether a file is encrypted, and its
// wrapped key / chunk metadata if so) — populated lazily from /api/media/list
// and invalidated whenever the media store itself is (uploads, deletes).
// ---------------------------------------------------------------------------

let entriesPromise: Promise<Map<string, MediaEntry>> | null = null

async function getEntries(): Promise<Map<string, MediaEntry>> {
  if (!entriesPromise) {
    entriesPromise = fetch('/api/media/list', { cache: 'no-store' })
      .then((res) => (res.ok ? (res.json() as Promise<MediaListResponse>) : { entries: [] }))
      .then((data) => new Map(data.entries.map((e) => [e.filename, e])))
      .catch(() => new Map<string, MediaEntry>())
    // A fetch failure must not permanently poison the cache — let the next
    // caller retry rather than caching a rejected/empty promise forever.
    entriesPromise.catch(() => {
      entriesPromise = null
    })
  }
  return entriesPromise
}

/** Call after an upload, delete, or rename so the next resolution sees fresh metadata. */
export function invalidateMediaEntryCache(): void {
  entriesPromise = null
}

// ---------------------------------------------------------------------------
// Blob URL cache — capped, oldest-in-first-out, revokes evicted URLs so
// they don't leak. Not true LRU (a cache hit doesn't bump an entry's
// position) — a size cap with simple FIFO eviction is enough to bound
// memory in a long editing session without the bookkeeping a real LRU needs.
// ---------------------------------------------------------------------------

const blobUrls = new Map<string, string>() // filename -> object URL, insertion order = eviction order
const pending = new Map<string, Promise<string>>()

function cacheBlobUrl(filename: string, url: string): void {
  blobUrls.set(filename, url)
  while (blobUrls.size > MAX_CACHED_BLOBS) {
    const oldestKey = blobUrls.keys().next().value
    if (oldestKey === undefined) break
    const oldestUrl = blobUrls.get(oldestKey)
    blobUrls.delete(oldestKey)
    if (oldestUrl) URL.revokeObjectURL(oldestUrl)
  }
}

async function resolveBlobUrl(filename: string, apiUrl: string): Promise<string> {
  const cached = blobUrls.get(filename)
  if (cached) return cached

  const inFlight = pending.get(filename)
  if (inFlight) return inFlight

  const task = (async () => {
    const entries = await getEntries()
    const entry = entries.get(filename)
    if (!entry?.encryption) {
      // Not an encrypted attachment (plaintext vault, or predates Phase 2) —
      // nothing to decrypt; the plain URL is already correct.
      return apiUrl
    }

    const res = await fetch(apiUrl, { cache: 'no-store' })
    if (!res.ok) throw new Error(`Failed to fetch media (${res.status})`)
    const ciphertext = new Uint8Array(await res.arrayBuffer()) as Bytes
    const plaintext = await decryptAttachmentDownload(ciphertext, entry.encryption, entry.id)
    const blob = new Blob([plaintext], { type: entry.type })
    const url = URL.createObjectURL(blob)
    cacheBlobUrl(filename, url)
    return url
  })()

  pending.set(filename, task)
  try {
    return await task
  } finally {
    pending.delete(filename)
  }
}

/**
 * React-friendly resolver: returns the already-cached URL synchronously if
 * there is one (or the plain URL immediately, for a locked/plaintext/
 * unencrypted case), and asynchronously resolves+caches otherwise.
 *
 * `onReady` is called at most once, with the final URL, when resolution
 * completes — callers that need a synchronous value up front (e.g. a
 * NodeView's initial DOM setup) should call {@link peekMediaSrc} first and
 * fall back to this for the async path.
 */
export function resolveMediaSrc(apiUrl: string, onReady: (url: string) => void): void {
  const filename = extractMediaFilename(apiUrl)
  if (!filename || !isUnlocked()) {
    onReady(apiUrl)
    return
  }
  const cached = blobUrls.get(filename)
  if (cached) {
    onReady(cached)
    return
  }
  resolveBlobUrl(filename, apiUrl).then(onReady, () => onReady(apiUrl))
}

/** Synchronous best-effort lookup — an already-cached blob URL, or the plain URL if nothing to resolve. */
export function peekMediaSrc(apiUrl: string): string {
  const filename = extractMediaFilename(apiUrl)
  if (!filename || !isUnlocked()) return apiUrl
  return blobUrls.get(filename) ?? apiUrl
}

/**
 * React hook for a plain `<img src={...}>` consumer (`components/media/MediaCard.tsx`).
 * Returns the plain URL immediately for a non-encrypted attachment, `undefined`
 * while an encrypted one is still resolving, then the blob URL once ready.
 */
export function useMediaSrc(apiUrl: string): string | undefined {
  const filename = extractMediaFilename(apiUrl)
  const [src, setSrc] = useState<string | undefined>(() =>
    !filename || !isUnlocked() ? apiUrl : blobUrls.get(filename),
  )

  useEffect(() => {
    if (!filename || !isUnlocked()) {
      setSrc(apiUrl)
      return
    }
    let cancelled = false
    const cached = blobUrls.get(filename)
    if (cached) {
      setSrc(cached)
    } else {
      setSrc(undefined)
      resolveBlobUrl(filename, apiUrl).then(
        (url) => { if (!cancelled) setSrc(url) },
        () => { if (!cancelled) setSrc(apiUrl) },
      )
    }
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiUrl])

  return src
}

/**
 * Imperative helper for vanilla-DOM consumers (TipTap NodeViews): sets
 * `el.src` immediately (to whatever {@link peekMediaSrc} returns — the plain
 * URL if not yet resolved) and again once async resolution completes, if it
 * changes anything.
 */
export function applyMediaSrc(el: HTMLImageElement | HTMLAudioElement | HTMLVideoElement, apiUrl: string): void {
  el.setAttribute(MEDIA_SRC_ATTR, apiUrl)
  const immediate = peekMediaSrc(apiUrl)
  el.src = immediate
  resolveMediaSrc(apiUrl, (resolved) => {
    if (resolved !== immediate) el.src = resolved
  })
}
