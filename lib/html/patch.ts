/**
 * Writes inline edits back into the original HTML text without re-serialising
 * the document. The edited DOM is compared with the original parse tree
 * (`parseSource`); only the source ranges whose nodes changed are rewritten.
 * A no-op edit therefore returns the original string unchanged, and a text edit
 * changes only that text node's bytes. Doctype, `<head>`, comments, attribute
 * order, entities and whitespace outside the edited nodes are never touched.
 *
 * When an edit can't be mapped to a source range (an implied element with no
 * tag to anchor on), `patchSource` says so and the editor refuses to save
 * instead of writing a lossy file.
 */
import { parseSource, type SrcNode } from './parseSource'

export interface EditedNode {
  kind: 'element' | 'text' | 'comment'
  name: string
  attrs: { name: string; value: string }[]
  text: string
  children: EditedNode[]
}

export type PatchResult =
  | { ok: true; source: string; patches: number }
  | { ok: false; reason: string }

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
const RAW_TEXT = new Set(['script', 'style'])
const ORIG_PREFIX = 'data-tn-orig-'
const TN_PREFIX = 'data-tn-'

/** Minimal view of a DOM node, so this works on a real DOM and on test doubles. */
export interface DomLike {
  nodeType: number
  nodeName: string
  nodeValue: string | null
  childNodes: ArrayLike<DomLike>
  getAttributeNames?: () => string[]
  getAttribute?: (name: string) => string | null
}

/**
 * Turns an edited DOM subtree into a plain tree: the editor's own `data-tn-*`
 * attributes are dropped, attributes the render copy rewrote (`data-tn-orig-src`)
 * are restored to what the file really says, and adjacent text nodes (which
 * editing splits) are merged.
 */
export function domToEdited(node: DomLike): EditedNode {
  if (node.nodeType === 3) return { kind: 'text', name: '', attrs: [], text: node.nodeValue ?? '', children: [] }
  if (node.nodeType === 8) return { kind: 'comment', name: '', attrs: [], text: node.nodeValue ?? '', children: [] }
  const names = node.getAttributeNames?.() ?? []
  const attrs: { name: string; value: string }[] = []
  for (const n of names) {
    if (n.startsWith(TN_PREFIX)) continue
    const original = node.getAttribute?.(ORIG_PREFIX + n)
    attrs.push({ name: n, value: original ?? node.getAttribute?.(n) ?? '' })
  }
  const children: EditedNode[] = []
  for (let i = 0; i < node.childNodes.length; i++) {
    const c = node.childNodes[i]
    if (c.nodeType !== 1 && c.nodeType !== 3 && c.nodeType !== 8) continue
    const e = domToEdited(c)
    const last = children[children.length - 1]
    if (e.kind === 'text' && last && last.kind === 'text') last.text += e.text
    else if (e.kind === 'text' && e.text === '') continue
    else children.push(e)
  }
  return { kind: 'element', name: node.nodeName.toLowerCase(), attrs, text: '', children }
}

// ── comparison ──────────────────────────────────────────────────────────────

function attrsEqual(o: SrcNode, e: EditedNode): boolean {
  if (o.attrs.length !== e.attrs.length) return false
  for (const a of o.attrs) {
    const m = e.attrs.find((x) => x.name === a.name)
    if (!m || m.value !== a.value) return false
  }
  return true
}

function same(o: SrcNode, e: EditedNode): boolean {
  if (o.kind !== e.kind && !(o.kind === 'doctype')) return false
  if (o.kind === 'text' || o.kind === 'comment') return o.text === e.text
  if (o.name !== e.name || !attrsEqual(o, e) || o.children.length !== e.children.length) return false
  for (let i = 0; i < o.children.length; i++) if (!same(o.children[i], e.children[i])) return false
  return true
}

// ── serialising edited nodes ────────────────────────────────────────────────

function escapeText(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;')
}
function escapeAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/ /g, '&nbsp;')
}

export function serializeEdited(n: EditedNode, parentName = ''): string {
  if (n.kind === 'text') return RAW_TEXT.has(parentName) ? n.text : escapeText(n.text)
  if (n.kind === 'comment') return `<!--${n.text}-->`
  const attrs = n.attrs.map((a) => ` ${a.name}="${escapeAttr(a.value)}"`).join('')
  if (VOID.has(n.name)) return `<${n.name}${attrs}>`
  return `<${n.name}${attrs}>${n.children.map((c) => serializeEdited(c, n.name)).join('')}</${n.name}>`
}

// ── diffing ─────────────────────────────────────────────────────────────────

interface Patch {
  start: number
  end: number
  text: string
}

class Unmappable extends Error {}

/** Source range of a node, including implied wrappers whose children are anchored. */
function rangeOf(n: SrcNode): { start: number; end: number } | null {
  if (n.start !== undefined && n.end !== undefined && n.start >= 0) return { start: n.start, end: n.end }
  if (n.children.length === 0) return null
  const first = rangeOf(n.children[0])
  const last = rangeOf(n.children[n.children.length - 1])
  return first && last ? { start: first.start, end: last.end } : null
}

function innerRangeOf(n: SrcNode): { start: number; end: number } | null {
  if (n.innerStart !== undefined && n.innerEnd !== undefined) return { start: n.innerStart, end: n.innerEnd }
  // An element with no tags of its own (implied `<body>`): its content is where its children are.
  if (n.start === undefined && n.children.length) {
    const first = rangeOf(n.children[0])
    const last = rangeOf(n.children[n.children.length - 1])
    if (first && last) return { start: first.start, end: last.end }
  }
  return null
}

function diffNode(o: SrcNode, e: EditedNode, out: Patch[]): void {
  if (same(o, e)) return

  if (o.kind === 'text' && e.kind === 'text') {
    const r = rangeOf(o)
    if (!r) throw new Unmappable('text without a source position')
    // Text inside <style> is not escaped; the user cannot edit it, but keep it faithful.
    out.push({ ...r, text: o.parent && RAW_TEXT.has(o.parent.name) ? e.text : escapeText(e.text) })
    return
  }

  if (o.kind === 'element' && e.kind === 'element' && o.name === e.name && attrsEqual(o, e)) {
    diffChildren(o, e.children, out)
    return
  }

  // Different kind, tag or attributes: this node is replaced as a whole.
  const r = rangeOf(o)
  if (!r) throw new Unmappable(`<${o.name || o.kind}> has no source position`)
  out.push({ ...r, text: serializeEdited(e, o.parent?.name ?? '') })
}

function diffChildren(o: SrcNode, edited: EditedNode[], out: Patch[]): void {
  const oc = o.children
  let pre = 0
  while (pre < oc.length && pre < edited.length && same(oc[pre], edited[pre])) pre++
  let suf = 0
  while (suf < oc.length - pre && suf < edited.length - pre && same(oc[oc.length - 1 - suf], edited[edited.length - 1 - suf])) suf++

  const oMid = oc.slice(pre, oc.length - suf)
  const eMid = edited.slice(pre, edited.length - suf)
  if (oMid.length === 0 && eMid.length === 0) return

  if (oMid.length === eMid.length) {
    for (let i = 0; i < oMid.length; i++) diffNode(oMid[i], eMid[i], out)
    return
  }

  // Nodes were added or removed: rewrite just the changed run.
  const text = eMid.map((c) => serializeEdited(c, o.name)).join('')
  let start: number
  let end: number
  if (oMid.length > 0) {
    const a = rangeOf(oMid[0])
    const b = rangeOf(oMid[oMid.length - 1])
    if (!a || !b) throw new Unmappable('a changed node has no source position')
    start = a.start
    end = b.end
  } else if (pre > 0) {
    const prev = rangeOf(oc[pre - 1])
    if (!prev) throw new Unmappable('an anchor node has no source position')
    start = end = prev.end
  } else if (suf > 0) {
    const next = rangeOf(oc[oc.length - suf])
    if (!next) throw new Unmappable('an anchor node has no source position')
    start = end = next.start
  } else {
    const inner = innerRangeOf(o)
    if (!inner) throw new Unmappable(`<${o.name}> has no content position`)
    start = end = inner.start
  }
  out.push({ start, end, text })
}

/**
 * Applies the edited `<body>` to `source`. Returns the original string
 * untouched when nothing changed.
 */
export function patchSource(source: string, editedBody: EditedNode): PatchResult {
  const parsed = parseSource(source)
  if (!parsed.body) return { ok: false, reason: 'This document has no <body> to edit.' }
  const patches: Patch[] = []
  try {
    diffNode(parsed.body, editedBody, patches)
  } catch (e) {
    if (e instanceof Unmappable) return { ok: false, reason: `This edit can't be saved without rewriting the page (${e.message}). Switch to Source to make it.` }
    throw e
  }
  if (patches.length === 0) return { ok: true, source, patches: 0 }

  patches.sort((a, b) => b.start - a.start)
  for (let i = 1; i < patches.length; i++) {
    if (patches[i].end > patches[i - 1].start) return { ok: false, reason: 'Overlapping edits could not be merged. Switch to Source.' }
  }
  let result = source
  for (const p of patches) result = result.slice(0, p.start) + p.text + result.slice(p.end)
  return { ok: true, source: result, patches: patches.length }
}
