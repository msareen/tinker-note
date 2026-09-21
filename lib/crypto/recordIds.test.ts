import { beforeEach, describe, expect, test } from 'bun:test'
import {
  _resetForTests,
  forgetRecordId,
  getOrCreateRecordId,
  observeRecordId,
  renameRecordId,
} from './recordIds'

beforeEach(() => _resetForTests())

describe('getOrCreateRecordId', () => {
  test('mints a fresh id for an unseen path', () => {
    const id = getOrCreateRecordId('a.md')
    expect(id.length).toBeGreaterThan(0)
  })

  test('returns the same id on repeated calls for the same path', () => {
    expect(getOrCreateRecordId('a.md')).toBe(getOrCreateRecordId('a.md'))
  })

  test('different paths get different ids', () => {
    expect(getOrCreateRecordId('a.md')).not.toBe(getOrCreateRecordId('b.md'))
  })
})

describe('observeRecordId', () => {
  test('makes a later getOrCreateRecordId return the observed id', () => {
    observeRecordId('a.md', 'existing-id-123')
    expect(getOrCreateRecordId('a.md')).toBe('existing-id-123')
  })

  test('overwrites a previously minted id for the same path', () => {
    const minted = getOrCreateRecordId('a.md')
    observeRecordId('a.md', 'server-truth-id')
    expect(getOrCreateRecordId('a.md')).not.toBe(minted)
    expect(getOrCreateRecordId('a.md')).toBe('server-truth-id')
  })
})

describe('renameRecordId', () => {
  test('carries the id forward to the new path', () => {
    const id = getOrCreateRecordId('old.md')
    renameRecordId('old.md', 'new.md')
    expect(getOrCreateRecordId('new.md')).toBe(id)
  })

  test('the old path no longer holds that id (a fresh lookup mints a new one)', () => {
    const id = getOrCreateRecordId('old.md')
    renameRecordId('old.md', 'new.md')
    expect(getOrCreateRecordId('old.md')).not.toBe(id)
  })

  test('is a no-op when the old path has no tracked id', () => {
    renameRecordId('never-seen.md', 'new.md')
    // Should not throw, and 'new.md' should mint fresh rather than crash.
    expect(getOrCreateRecordId('new.md').length).toBeGreaterThan(0)
  })
})

describe('forgetRecordId', () => {
  test('a forgotten path mints a fresh id next time', () => {
    const id = getOrCreateRecordId('a.md')
    forgetRecordId('a.md')
    expect(getOrCreateRecordId('a.md')).not.toBe(id)
  })

  test('is a no-op for an untracked path', () => {
    expect(() => forgetRecordId('never-seen.md')).not.toThrow()
  })
})
