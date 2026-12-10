import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'

/**
 * Phase 6: the tree hook runs against `MemoryBackend` with no server, no
 * session and no keyring. (Registering a DOM only for this file: bun runs every
 * test file in one process, so it is removed again afterwards.)
 */
GlobalRegistrator.register()
// @ts-expect-error fake-indexeddb ships types its package exports do not resolve
await import('fake-indexeddb/auto')
const { renderHook, waitFor, act } = await import('@testing-library/react')
const { useFileTree } = await import('./useFileTree')
const { setBackend } = await import('@/lib/activeBackend')
const { MemoryBackend } = await import('@/lib/backend/MemoryBackend')
const { createHttpBackend } = await import('@/lib/backend/HttpBackend')

afterAll(async () => {
  setBackend(createHttpBackend())
  await GlobalRegistrator.unregister()
})

beforeEach(() => {
  ;(globalThis as { fetch: unknown }).fetch = () => {
    throw new Error('the hook must not touch the network when a backend is installed')
  }
})

describe('useFileTree on MemoryBackend', () => {
  test('loads the tree from the backend and refreshes after a change', async () => {
    const mem = new MemoryBackend()
    await mem.create('a.md', '# a')
    await mem.create('folder/b.md', '# b')
    setBackend(mem)

    const { result } = renderHook(() => useFileTree())
    await waitFor(() => expect(result.current.loading).toBe(false))

    expect(result.current.error).toBeNull()
    expect(result.current.tree.map((n) => n.path)).toEqual(['folder', 'a.md'])
    expect(result.current.tree[0].children?.map((n) => n.path)).toEqual(['folder/b.md'])

    await mem.rename('a.md', 'renamed.md')
    await act(async () => {
      await result.current.refresh(true)
    })
    expect(result.current.tree.map((n) => n.path)).toEqual(['folder', 'renamed.md'])
  })

  test('an empty backend yields an empty tree, not an error', async () => {
    setBackend(new MemoryBackend())
    const { result } = renderHook(() => useFileTree())
    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.tree).toEqual([])
    expect(result.current.error).toBeNull()
  })
})
