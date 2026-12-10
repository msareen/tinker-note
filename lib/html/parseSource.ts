/**
 * Parses an HTML document into a plain tree that remembers where every node
 * sits in the original text. The inline editor patches *those ranges* instead of
 * re-serialising the document, which is what keeps everything it did not touch
 * (doctype, `<head>`, comments, attribute order, entities, whitespace)
 * byte-identical.
 *
 * Offsets are UTF-16 code-unit indexes into the original string, which is what
 * `String#slice` uses.
 */
import { parse } from 'parse5'

export interface SrcAttr {
  name: string
  value: string
  /** Where the whole `name="value"` text is in the source. */
  start: number
  end: number
}

export interface SrcNode {
  kind: 'element' | 'text' | 'comment' | 'doctype'
  /** Lower-case tag name for elements. */
  name: string
  attrs: SrcAttr[]
  children: SrcNode[]
  /** Text for `text`, data for `comment`. */
  text: string
  /** Source range of the whole node; undefined for elements the parser implied (`<html>`, `<head>`, `<body>` with no tag). */
  start?: number
  end?: number
  /** Range between the start tag and the end tag; undefined when there is no end tag to anchor on. */
  innerStart?: number
  innerEnd?: number
  /** Where the start tag's closing `>` (or `/>`) begins, for adding attributes. */
  startTagEnd?: number
  /** True for void elements (`br`, `img`, …): no inner range exists. */
  void: boolean
  parent: SrcNode | null
  /** Unique, stable within one parse: the index in document order. */
  id: number
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])

interface P5Loc {
  startOffset: number
  endOffset: number
  startTag?: { startOffset: number; endOffset: number }
  endTag?: { startOffset: number; endOffset: number }
  attrs?: Record<string, { startOffset: number; endOffset: number }>
}
interface P5Node {
  nodeName: string
  tagName?: string
  value?: string
  data?: string
  attrs?: { name: string; value: string }[]
  childNodes?: P5Node[]
  content?: { childNodes: P5Node[] }
  sourceCodeLocation?: P5Loc | null
}

export interface ParsedSource {
  source: string
  root: SrcNode
  /** The `<html>` element, if the document has one (it always does after parsing). */
  html: SrcNode | null
  body: SrcNode | null
  head: SrcNode | null
  /** Every node, indexed by `id`. */
  nodes: SrcNode[]
}

export function parseSource(source: string): ParsedSource {
  const doc = parse(source, { sourceCodeLocationInfo: true }) as unknown as P5Node
  const nodes: SrcNode[] = []

  const convert = (n: P5Node, parent: SrcNode | null): SrcNode | null => {
    let node: SrcNode
    const loc = n.sourceCodeLocation ?? undefined
    if (n.nodeName === '#text') {
      node = base('text', '', parent, loc)
      node.text = n.value ?? ''
    } else if (n.nodeName === '#comment') {
      node = base('comment', '', parent, loc)
      node.text = n.data ?? ''
    } else if (n.nodeName === '#documentType') {
      node = base('doctype', '', parent, loc)
    } else if (n.nodeName === '#document') {
      node = base('element', '#document', parent, undefined)
    } else if (n.tagName) {
      const name = n.tagName.toLowerCase()
      node = base('element', name, parent, loc)
      node.void = VOID.has(name)
      node.attrs = (n.attrs ?? []).map((a) => {
        const al = loc?.attrs?.[a.name]
        return { name: a.name, value: a.value, start: al?.startOffset ?? -1, end: al?.endOffset ?? -1 }
      })
      if (loc?.startTag) {
        // The start tag ends in `>` or `/>`; attributes are added just before that.
        const closeAt = loc.startTag.endOffset - (source[loc.startTag.endOffset - 2] === '/' ? 2 : 1)
        node.startTagEnd = closeAt
        if (loc.endTag) {
          node.innerStart = loc.startTag.endOffset
          node.innerEnd = loc.endTag.startOffset
        } else if (!node.void && loc.endOffset >= loc.startTag.endOffset) {
          // Implied end tag (`<p>a<p>b`, `<li>`): the content ends where the element ends.
          node.innerStart = loc.startTag.endOffset
          node.innerEnd = loc.endOffset
        }
      }
    } else {
      return null
    }
    nodes.push(node)
    node.id = nodes.length - 1
    const kids = n.nodeName === 'template' && n.content ? n.content.childNodes : (n.childNodes ?? [])
    for (const c of kids) {
      const cn = convert(c, node)
      if (cn) node.children.push(cn)
    }
    return node
  }

  function base(kind: SrcNode['kind'], name: string, parent: SrcNode | null, loc?: P5Loc): SrcNode {
    return {
      kind,
      name,
      attrs: [],
      children: [],
      text: '',
      start: loc?.startOffset,
      end: loc?.endOffset,
      void: false,
      parent,
      id: -1,
    }
  }

  const root = convert(doc, null)!
  const find = (name: string): SrcNode | null => {
    const walk = (n: SrcNode): SrcNode | null => {
      if (n.kind === 'element' && n.name === name) return n
      for (const c of n.children) {
        const r = walk(c)
        if (r) return r
      }
      return null
    }
    return walk(root)
  }
  const html = find('html')
  return { source, root, html, body: find('body'), head: find('head'), nodes }
}

/** Depth-first walk over every node. */
export function walk(node: SrcNode, visit: (n: SrcNode) => void): void {
  visit(node)
  for (const c of node.children) walk(c, visit)
}
