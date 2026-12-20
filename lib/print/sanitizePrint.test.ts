import { describe, expect, test } from 'bun:test'
import { sanitizePrintBody } from './sanitizePrint'
import { MAX_PUBLIC_MARKDOWN_CHARS, renderMarkdown } from '../markdownRender'

describe('sanitizePrintBody (the body is sanitized again after Mermaid and the images are added)', () => {
  test('a diagram SVG keeps its drawing but loses any script or handler', () => {
    const svg = '<div class="print-diagram"><svg viewBox="0 0 10 10" onload="alert(1)"><style>.n{fill:#eee}</style><rect class="n" width="5" height="5" onclick="alert(2)"/><text x="1" y="8">A</text><script>alert(3)</script><foreignObject><div>x</div></foreignObject><a href="javascript:alert(4)"><text>B</text></a></svg></div>'
    const out = sanitizePrintBody(svg)
    expect(out).toContain('<svg')
    expect(out).toContain('<rect')
    expect(out).toContain('>A</text>')
    expect(out).not.toMatch(/onload|onclick|<script|alert\(3\)|foreignObject|javascript:/i)
  })

  test('embedded images and task checkboxes stay; frames, forms, links and external loads go', () => {
    const out = sanitizePrintBody(
      '<img src="data:image/png;base64,iVBORw0KGgo=" alt="ok" onerror="alert(1)"><input type="checkbox" checked disabled>' +
        '<iframe src="https://x.test"></iframe><form action="https://x.test"><button>b</button></form><link rel="stylesheet" href="https://x.test/a.css"><base href="https://x.test/"><video src="https://x.test/v.mp4"></video>',
    )
    expect(out).toContain('src="data:image/png;base64,iVBORw0KGgo="')
    expect(out).toContain('type="checkbox"')
    expect(out).not.toMatch(/onerror|<iframe|<form|<button|<link|<base|<video|x\.test/i)
  })
})

test('printing renders the whole note; the public pages keep their 1 MB cap', async () => {
  const long = `${'word '.repeat(Math.ceil(MAX_PUBLIC_MARKDOWN_CHARS / 5))}\n\nTHE-LAST-LINE`
  expect(await renderMarkdown(long)).not.toContain('THE-LAST-LINE')
  expect(await renderMarkdown(long, undefined, Infinity)).toContain('THE-LAST-LINE')
})
