import { describe, expect, test } from 'bun:test'
import { parseFrontmatter } from './frontmatter'

describe('parseFrontmatter', () => {
  test('reads YAML frontmatter', () => {
    const parsed = parseFrontmatter('---\ntitle: Hello\n---\nbody')
    expect(parsed.data).toEqual({ title: 'Hello' })
    expect(parsed.content).toBe('body')
  })

  test('never runs a ---js header', () => {
    const g = globalThis as { __frontmatterRan?: boolean }
    delete g.__frontmatterRan
    for (const fence of ['---js', '---javascript', '--- js']) {
      const parsed = parseFrontmatter(`${fence}\n{ x: (globalThis.__frontmatterRan = true) }\n---\nbody`)
      expect(parsed.data).toEqual({})
      expect(parsed.content).toBe('body')
    }
    expect(g.__frontmatterRan).toBeUndefined()
  })
})
