import { beforeEach, describe, expect, test } from 'bun:test'
import { useExplorerStore } from './explorerStore'

const s = () => useExplorerStore.getState()

beforeEach(() => {
  useExplorerStore.setState({ columnPath: [], activeChildByFolder: {} })
})

describe('explorer columns: goToDepth and goBack', () => {
  function drill3() {
    s().drillInto('a', 0)
    s().drillInto('a/b', 1)
    s().drillInto('a/b/c', 2)
  }

  test('goToDepth keeps that many folders open', () => {
    drill3()
    s().goToDepth(1)
    expect(s().columnPath).toEqual(['a'])
    s().goToDepth(0)
    expect(s().columnPath).toEqual([])
  })

  test('going back closes only the newest column, and stops at the top', () => {
    drill3()
    s().goBack()
    expect(s().columnPath).toEqual(['a', 'a/b'])
    s().goBack()
    s().goBack()
    expect(s().columnPath).toEqual([])
    s().goBack() // already at the top: nothing happens
    expect(s().columnPath).toEqual([])
  })

  test('the folder that was open beside the last column loses its highlight', () => {
    drill3()
    s().goToDepth(1)
    // Column "a" no longer has a folder open next to it; the top column still highlights "a".
    expect(s().activeChildByFolder['a']).toBeUndefined()
    expect(s().activeChildByFolder['']).toBe('a')
    s().goToDepth(0)
    expect(s().activeChildByFolder['']).toBeUndefined()
  })

  test('a depth beyond what is open (or negative) is harmless', () => {
    drill3()
    s().goToDepth(9)
    expect(s().columnPath).toEqual(['a', 'a/b', 'a/b/c'])
    s().goToDepth(-4)
    expect(s().columnPath).toEqual([])
  })
})
