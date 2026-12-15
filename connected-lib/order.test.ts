import { describe, expect, test } from 'bun:test'
import type { TinkerClient, TreeNode } from './src/api.js'
import { findSiblings, formatReorder, ReorderError, reorderInFolder, reorderNames } from './src/order.js'

const tree: TreeNode[] = [
  {
    name: 'projects',
    type: 'folder',
    path: 'projects',
    children: [
      { name: 'roadmap.md', type: 'file', path: 'projects/roadmap.md' },
      { name: 'ideas.md', type: 'file', path: 'projects/ideas.md' },
      { name: 'archive', type: 'folder', path: 'projects/archive', children: [{ name: 'old.md', type: 'file', path: 'projects/archive/old.md' }] },
    ],
  },
  { name: 'inbox.md', type: 'file', path: 'inbox.md' },
]

describe('findSiblings', () => {
  test('finds a nested item with its folder in server order', () => {
    expect(findSiblings(tree, 'projects/ideas.md')).toEqual({ folder: 'projects', names: ['roadmap.md', 'ideas.md', 'archive'] })
  })
  test('finds root items and deep items', () => {
    expect(findSiblings(tree, 'inbox.md')).toEqual({ folder: '', names: ['projects', 'inbox.md'] })
    expect(findSiblings(tree, 'projects/archive/old.md')).toEqual({ folder: 'projects/archive', names: ['old.md'] })
  })
  test('null for a missing path', () => {
    expect(findSiblings(tree, 'projects/nope.md')).toBeNull()
  })
})

describe('reorderNames', () => {
  const names = ['a.md', 'b.md', 'c.md', 'd.md']
  test('top and bottom', () => {
    expect(reorderNames(names, 'c.md', { position: 'top' }, 'f')).toEqual(['c.md', 'a.md', 'b.md', 'd.md'])
    expect(reorderNames(names, 'a.md', { position: 'bottom' }, 'f')).toEqual(['b.md', 'c.md', 'd.md', 'a.md'])
  })
  test('numeric position is 1-based and clamped', () => {
    expect(reorderNames(names, 'd.md', { position: 2 }, 'f')).toEqual(['a.md', 'd.md', 'b.md', 'c.md'])
    expect(reorderNames(names, 'a.md', { position: 99 }, 'f')).toEqual(['b.md', 'c.md', 'd.md', 'a.md'])
  })
  test('before and after a sibling', () => {
    expect(reorderNames(names, 'd.md', { before: 'f/b.md' }, 'f')).toEqual(['a.md', 'd.md', 'b.md', 'c.md'])
    expect(reorderNames(names, 'a.md', { after: 'f/c.md' }, 'f')).toEqual(['b.md', 'c.md', 'a.md', 'd.md'])
  })
  test('root-level siblings', () => {
    expect(reorderNames(names, 'b.md', { after: 'd.md' }, '')).toEqual(['a.md', 'c.md', 'd.md', 'b.md'])
  })
  test('refuses a sibling in another folder, a missing sibling, itself, or a missing item', () => {
    expect(() => reorderNames(names, 'a.md', { before: 'other/b.md' }, 'f')).toThrow(/move_note/)
    expect(() => reorderNames(names, 'a.md', { before: 'f/zz.md' }, 'f')).toThrow(/No note or folder/)
    expect(() => reorderNames(names, 'a.md', { after: 'f/a.md' }, 'f')).toThrow(/itself/)
    expect(() => reorderNames(names, 'zz.md', { position: 'top' }, 'f')).toThrow(/not in/)
  })
})

describe('reorderInFolder', () => {
  function fake() {
    const calls: { folder: string; order: string[] }[] = []
    const client = {
      listTree: async () => ({ tree }),
      setFolderOrder: async (folder: string, order: string[]) => {
        calls.push({ folder, order })
        return { ok: true }
      },
    } as unknown as TinkerClient
    return { client, calls }
  }

  test('writes the full folder order and reports the new position', async () => {
    const { client, calls } = fake()
    const r = await reorderInFolder(client, '/projects/archive/', { before: './projects/roadmap.md' })
    expect(calls).toEqual([{ folder: 'projects', order: ['archive', 'roadmap.md', 'ideas.md'] }])
    expect(r).toEqual({ path: 'projects/archive', folder: 'projects', position: 1, order: ['archive', 'roadmap.md', 'ideas.md'] })
    expect(formatReorder(r)).toBe('moved projects/archive to position 1 in projects\n1. archive\n2. roadmap.md\n3. ideas.md')
  })

  test('root folder is written as an empty folderPath', async () => {
    const { client, calls } = fake()
    await reorderInFolder(client, 'inbox.md', { position: 'top' })
    expect(calls).toEqual([{ folder: '', order: ['inbox.md', 'projects'] }])
  })

  test('a missing path is a ReorderError and writes nothing', async () => {
    const { client, calls } = fake()
    await expect(reorderInFolder(client, 'nope.md', { position: 'top' })).rejects.toBeInstanceOf(ReorderError)
    expect(calls).toEqual([])
  })
})
