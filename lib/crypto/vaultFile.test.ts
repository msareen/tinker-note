import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { fetchVault, putVault, updateVaultWithRetry, VaultApiError, VaultWriteConflictError } from './vaultFile'
import type { VaultFile } from '@/types/api'

function sampleVault(overrides: Partial<VaultFile> = {}): VaultFile {
  return {
    version: 1,
    rev: 1,
    gen: 1,
    kdf: { alg: 'argon2id', m: 65536, t: 3, p: 1, salt: 'c2FsdA' },
    kekSource: 'separate-password',
    enrollment: { state: 'done' },
    wraps: {
      password: { alg: 'AES-KW', ct: 'd3JhcHBlZA' },
      devices: {},
    },
    identity: {
      x25519Pub: 'cHVi',
      wrappedPriv: { iv: 'aXY', ct: 'Y3Q' },
    },
    ...overrides,
  }
}

/** Queues canned `Response`s for consecutive `fetch()` calls, in order. */
function mockFetchSequence(responses: Response[]): { calls: { url: string; init?: RequestInit }[] } {
  const calls: { url: string; init?: RequestInit }[] = []
  let i = 0
  // @ts-expect-error - test-only global stub
  globalThis.fetch = async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    const res = responses[Math.min(i, responses.length - 1)]
    i++
    return res
  }
  return { calls }
}

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('fetchVault', () => {
  test('returns the parsed vault on 200', async () => {
    const vault = sampleVault()
    mockFetchSequence([new Response(JSON.stringify(vault), { status: 200 })])
    expect(await fetchVault()).toEqual(vault)
  })

  test('returns null on 404 (no vault created yet)', async () => {
    mockFetchSequence([new Response(JSON.stringify({ error: 'not found' }), { status: 404 })])
    expect(await fetchVault()).toBeNull()
  })

  test('throws VaultApiError with the server message on other errors', async () => {
    mockFetchSequence([new Response(JSON.stringify({ error: 'boom' }), { status: 500 })])
    await expect(fetchVault()).rejects.toThrow(VaultApiError)
    try {
      mockFetchSequence([new Response(JSON.stringify({ error: 'boom' }), { status: 500 })])
      await fetchVault()
      throw new Error('should have thrown')
    } catch (err) {
      expect(err).toBeInstanceOf(VaultApiError)
      expect((err as VaultApiError).status).toBe(500)
      expect((err as VaultApiError).message).toBe('boom')
    }
  })

  test('requests with cache: no-store', async () => {
    const { calls } = mockFetchSequence([new Response(JSON.stringify(sampleVault()), { status: 200 })])
    await fetchVault()
    expect(calls[0].url).toBe('/api/vault')
    expect(calls[0].init?.cache).toBe('no-store')
  })
})

describe('putVault', () => {
  test('returns the vault stamped with the server-assigned rev', async () => {
    mockFetchSequence([new Response(JSON.stringify({ ok: true, rev: 4 }), { status: 200 })])
    const { rev: _drop, ...withoutRev } = sampleVault()
    const result = await putVault(withoutRev, 3)
    expect(result.rev).toBe(4)
    expect(result.kekSource).toBe('separate-password')
  })

  test('sends expectedRev and the vault body', async () => {
    const { calls } = mockFetchSequence([new Response(JSON.stringify({ ok: true, rev: 1 }), { status: 200 })])
    const { rev: _drop, ...withoutRev } = sampleVault()
    await putVault(withoutRev, 0)
    const body = JSON.parse(calls[0].init!.body as string)
    expect(body.expectedRev).toBe(0)
    expect(body.vault.kekSource).toBe('separate-password')
    expect(calls[0].init?.method).toBe('PUT')
  })

  test('throws VaultWriteConflictError with the current record on 409', async () => {
    const current = sampleVault({ rev: 9 })
    mockFetchSequence([new Response(JSON.stringify({ error: 'vault-conflict', current }), { status: 409 })])
    const { rev: _drop, ...withoutRev } = sampleVault()
    await expect(putVault(withoutRev, 3)).rejects.toThrow(VaultWriteConflictError)
    try {
      mockFetchSequence([new Response(JSON.stringify({ error: 'vault-conflict', current }), { status: 409 })])
      await putVault(withoutRev, 3)
      throw new Error('should have thrown')
    } catch (err) {
      expect(err).toBeInstanceOf(VaultWriteConflictError)
      expect((err as VaultWriteConflictError).current).toEqual(current)
    }
  })

  test('throws VaultApiError on a 400', async () => {
    mockFetchSequence([new Response(JSON.stringify({ error: 'invalid kdf' }), { status: 400 })])
    const { rev: _drop, ...withoutRev } = sampleVault()
    await expect(putVault(withoutRev, 0)).rejects.toThrow(VaultApiError)
  })
})

describe('updateVaultWithRetry', () => {
  test('creates a new vault when none exists (404 -> expectedRev 0)', async () => {
    const { calls } = mockFetchSequence([
      new Response(JSON.stringify({ error: 'not found' }), { status: 404 }), // GET
      new Response(JSON.stringify({ ok: true, rev: 1 }), { status: 200 }), // PUT
    ])
    const { rev: _drop, ...withoutRev } = sampleVault()
    const result = await updateVaultWithRetry(() => withoutRev)
    expect(result.rev).toBe(1)
    const putBody = JSON.parse(calls[1].init!.body as string)
    expect(putBody.expectedRev).toBe(0)
  })

  test('retries against the fresher record on a single conflict', async () => {
    const original = sampleVault({ rev: 1 })
    const fresher = sampleVault({ rev: 2, wraps: { ...original.wraps, devices: { d1: {} as never } } })
    let mutateCallCount = 0
    mockFetchSequence([
      new Response(JSON.stringify(original), { status: 200 }), // GET
      new Response(JSON.stringify({ error: 'vault-conflict', current: fresher }), { status: 409 }), // PUT #1
      new Response(JSON.stringify({ ok: true, rev: 3 }), { status: 200 }), // PUT #2 (retry)
    ])

    const result = await updateVaultWithRetry((current) => {
      mutateCallCount++
      if (!current) throw new Error('expected a current vault')
      // Prove the retry saw the fresher record, not the original.
      expect(current.rev).toBe(mutateCallCount === 1 ? 1 : 2)
      const { rev: _drop, ...withoutRev } = current
      return withoutRev
    })

    expect(mutateCallCount).toBe(2)
    expect(result.rev).toBe(3)
  })

  test('gives up after maxRetries conflicts', async () => {
    const vault = sampleVault({ rev: 1 })
    const conflictResponses = Array.from(
      { length: 5 },
      () => new Response(JSON.stringify({ error: 'vault-conflict', current: vault }), { status: 409 }),
    )
    mockFetchSequence([new Response(JSON.stringify(vault), { status: 200 }), ...conflictResponses])

    const { rev: _drop, ...withoutRev } = vault
    await expect(updateVaultWithRetry(() => withoutRev, 2)).rejects.toThrow(VaultWriteConflictError)
  })
})
