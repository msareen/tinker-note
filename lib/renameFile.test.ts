import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { FileExistsError, renameFile } from './fileSystem'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rename-test-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('renameFile', () => {
  test('renames to a free name', async () => {
    await fs.writeFile(path.join(dir, 'a.md'), 'A')
    await renameFile('a.md', 'b.md', dir)
    expect(await fs.readFile(path.join(dir, 'b.md'), 'utf-8')).toBe('A')
  })

  test('refuses to overwrite an existing note and leaves both intact', async () => {
    await fs.writeFile(path.join(dir, 'a.md'), 'A')
    await fs.writeFile(path.join(dir, 'b.md'), 'B')
    await expect(renameFile('a.md', 'b.md', dir)).rejects.toBeInstanceOf(FileExistsError)
    expect(await fs.readFile(path.join(dir, 'a.md'), 'utf-8')).toBe('A')
    expect(await fs.readFile(path.join(dir, 'b.md'), 'utf-8')).toBe('B')
  })

  test('creates missing destination folders', async () => {
    await fs.writeFile(path.join(dir, 'a.md'), 'A')
    await renameFile('a.md', 'sub/deeper/a.md', dir)
    expect(await fs.readFile(path.join(dir, 'sub/deeper/a.md'), 'utf-8')).toBe('A')
  })

  test('a case-only rename is not treated as a collision', async () => {
    await fs.writeFile(path.join(dir, 'a.md'), 'A')
    await renameFile('a.md', 'A.md', dir)
    expect(await fs.readdir(dir)).toEqual(['A.md'])
  })
})
