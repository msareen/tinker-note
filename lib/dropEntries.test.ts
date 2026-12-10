import { describe, expect, test } from 'bun:test'
import { collectDropped, type DropEntry } from './dropEntries'

const file = (name: string, text: string): DropEntry => ({ isFile: true, isDirectory: false, name, file: (ok) => ok(new File([text], name)) })
const dir = (name: string, kids: DropEntry[], page = 2): DropEntry => ({
  isFile: false,
  isDirectory: true,
  name,
  createReader: () => {
    let i = 0
    return { readEntries: (ok) => { const batch = kids.slice(i, i + page); i += page; ok(batch) } }
  },
})

describe('collecting a drop', () => {
  test('walks nested folders (reading in batches) and keeps relative paths', async () => {
    const d = await collectDropped([dir('proj', [file('a.md', 'A'), dir('img', [file('p.png', 'PNG')]), file('b.md', 'B'), file('c.md', 'C')])])
    expect(d.hadFolder).toBe(true)
    expect(d.sources.map((s) => s.relPath).sort()).toEqual(['proj/a.md', 'proj/b.md', 'proj/c.md', 'proj/img/p.png'])
    expect(await d.sources.find((s) => s.relPath === 'proj/b.md')!.read()).toBe('B')
    expect((await d.readAsset('proj/img/p.png'))?.bytes.length).toBe(3)
    expect(await d.readAsset('proj/img/none.png')).toBeNull()
  })
  test('a lone file is not a folder drop', async () => {
    const d = await collectDropped([file('x.md', 'x')])
    expect(d.hadFolder).toBe(false)
    expect(d.sources.map((s) => s.relPath)).toEqual(['x.md'])
  })
})
