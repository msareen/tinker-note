import { describe, expect, test } from 'bun:test'
import { assessPreflight, remainingToConvert, type PreflightInput } from './vaultLifecycle'
import type { VaultScan } from '@/types/api'

const clear: PreflightInput = { unlocked: true, online: true, dirtyTabs: 0, dirtyNotes: 0, queuedMutations: 0 }

describe('assessPreflight', () => {
  test('is empty when nothing is in the way', () => {
    expect(assessPreflight(clear)).toEqual([])
  })

  test('blocks on a locked vault and on being offline', () => {
    expect(assessPreflight({ ...clear, unlocked: false })).toEqual(['Unlock your vault first.'])
    expect(assessPreflight({ ...clear, online: false })[0]).toContain('offline')
  })

  test('blocks on unsaved open notes, with singular and plural wording', () => {
    expect(assessPreflight({ ...clear, dirtyTabs: 1 })[0]).toContain('1 open note has unsaved changes')
    expect(assessPreflight({ ...clear, dirtyTabs: 3 })[0]).toContain('3 open notes have unsaved changes')
  })

  test('counts unsynced notes and queued offline operations together', () => {
    const [msg] = assessPreflight({ ...clear, dirtyNotes: 2, queuedMutations: 1 })
    expect(msg).toContain('3 changes are still waiting to sync')
    expect(assessPreflight({ ...clear, queuedMutations: 1 })[0]).toContain('1 change is still waiting')
  })

  test('reports every problem at once rather than one at a time', () => {
    expect(assessPreflight({ unlocked: false, online: false, dirtyTabs: 1, dirtyNotes: 1, queuedMutations: 1 })).toHaveLength(4)
  })
})

describe('remainingToConvert', () => {
  const scan = (over: Partial<VaultScan>): VaultScan => ({
    plaintextNotes: 0,
    envelopeNotes: 0,
    plaintextRecycle: 0,
    envelopeRecycle: 0,
    plaintextMedia: 0,
    encryptedMedia: 0,
    plaintextPluginData: 0,
    envelopePluginData: 0,
    ...over,
  })

  test('encrypting is done when no plaintext note or deleted note remains', () => {
    expect(remainingToConvert('encrypt', scan({ envelopeNotes: 40, envelopeRecycle: 2 }))).toBe(0)
    expect(remainingToConvert('encrypt', scan({ plaintextNotes: 3, plaintextRecycle: 1 }))).toBe(4)
  })

  test('plugin data counts both ways: plaintext holds up encrypting, envelopes hold up decrypting', () => {
    expect(remainingToConvert('encrypt', scan({ plaintextPluginData: 2, envelopePluginData: 5 }))).toBe(2)
    expect(remainingToConvert('decrypt', scan({ plaintextPluginData: 2, envelopePluginData: 5 }))).toBe(5)
  })

  test('a server from before plugin data (no such counts) is read as zero, not NaN', () => {
    const old = { ...scan({ plaintextNotes: 1 }) } as Partial<VaultScan>
    delete old.plaintextPluginData
    delete old.envelopePluginData
    expect(remainingToConvert('encrypt', old as VaultScan)).toBe(1)
    expect(remainingToConvert('decrypt', old as VaultScan)).toBe(0)
  })

  test('a leftover plaintext attachment does not hold up encrypting', () => {
    expect(remainingToConvert('encrypt', scan({ plaintextMedia: 5 }))).toBe(0)
  })

  test('decrypting is done only when no envelope or encrypted attachment remains', () => {
    expect(remainingToConvert('decrypt', scan({ plaintextNotes: 40 }))).toBe(0)
    expect(remainingToConvert('decrypt', scan({ envelopeNotes: 1, envelopeRecycle: 1, encryptedMedia: 2 }))).toBe(4)
  })

  test('an encrypted attachment does block decrypting, since deleting the vault would orphan it', () => {
    expect(remainingToConvert('decrypt', scan({ encryptedMedia: 1 }))).toBe(1)
  })
})
