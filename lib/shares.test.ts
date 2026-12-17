import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createShare, findShareByPath, findShareByToken, moveSharesForPath, readSharedFile, revokeSharesForPath } from './shares'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tn-shares-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('share links follow their notes', () => {
  test('a moved note keeps its link (same token) and its copy moves with it', async () => {
    const { token } = await createShare('Todos/t-aaaaaa.md', 'Trip', dir, 'public copy')
    expect(await moveSharesForPath('Todos/t-aaaaaa.md', 'Todos/Archive/t-aaaaaa.md', dir)).toBe(1)
    expect((await findShareByToken(token, dir))?.filePath).toBe('Todos/Archive/t-aaaaaa.md')
    expect(await readSharedFile(dir, 'Todos/Archive/t-aaaaaa.md')).toBe('public copy')
    expect(await readSharedFile(dir, 'Todos/t-aaaaaa.md')).toBeNull()
  })

  test('renaming a folder moves the links of the notes inside it, and only those', async () => {
    const a = await createShare('Work/a.md', 'A', dir, 'a')
    const b = await createShare('Work/sub/b.md', 'B', dir, 'b')
    const c = await createShare('Workshop/c.md', 'C', dir, 'c')
    expect(await moveSharesForPath('Work', 'Jobs', dir)).toBe(2)
    expect((await findShareByToken(a.token, dir))?.filePath).toBe('Jobs/a.md')
    expect((await findShareByToken(b.token, dir))?.filePath).toBe('Jobs/sub/b.md')
    expect((await findShareByToken(c.token, dir))?.filePath).toBe('Workshop/c.md')
    expect(await readSharedFile(dir, 'Jobs/sub/b.md')).toBe('b')
  })

  test('a deleted note loses its link and the copy behind it', async () => {
    const { token } = await createShare('notes/x.md', 'X', dir, 'secret-ish')
    await createShare('notes/y.md', 'Y', dir, 'y')
    expect(await revokeSharesForPath('notes/x.md', dir)).toBe(1)
    expect(await findShareByToken(token, dir)).toBeNull()
    expect(await readSharedFile(dir, 'notes/x.md')).toBeNull()
    expect(await findShareByPath('notes/y.md', dir)).not.toBeNull()
    expect(await revokeSharesForPath('notes/none.md', dir)).toBe(0)
  })
})
