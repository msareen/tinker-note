import matter from 'gray-matter'

/**
 * Frontmatter parsing. Always go through this, never `gray-matter` directly.
 *
 * gray-matter picks its parser from the text after the opening fence, and `---js` (or
 * `---javascript`) selects an engine that runs the header through `eval`. A note's text is
 * user-controlled, and the server parses published and shared notes, so a note opening with
 * `---js` would run its header as code on the server (and in the browser when opened). Here
 * those engines read as an empty header instead; YAML and JSON are unchanged.
 *
 * vite.config.mts also removes the `eval` from gray-matter in the browser bundle.
 */
const noScript = {
  parse: () => ({}),
  stringify: () => {
    throw new Error('JavaScript frontmatter is not supported')
  },
}

export function parseFrontmatter(raw: string) {
  return matter(raw, { engines: { javascript: noScript, js: noScript } })
}
