import { describe, expect, test } from 'bun:test'
import { applySavedOrder, moveWithinGroup, nudgeWithinGroup } from './ribbonOrder'

const item = (qualifiedId: string, order = 100) => ({ qualifiedId, order })
const ids = (items: { qualifiedId: string }[]) => items.map((i) => i.qualifiedId)

describe('applySavedOrder', () => {
  test('with nothing saved it is the default order, then id', () => {
    const items = [item('c', 20), item('a', 10), item('b'), item('a2', 10)]
    expect(ids(applySavedOrder(items, []))).toEqual(['a', 'a2', 'c', 'b'])
  })

  test('saved ids come first in saved order', () => {
    const items = [item('a'), item('b'), item('c')]
    expect(ids(applySavedOrder(items, ['c', 'a', 'b']))).toEqual(['c', 'a', 'b'])
  })

  test('a newly registered id goes after the saved ones, by its own order', () => {
    const items = [item('a'), item('b'), item('new1', 20), item('new2', 10)]
    expect(ids(applySavedOrder(items, ['b', 'a']))).toEqual(['b', 'a', 'new2', 'new1'])
  })

  test('saved ids that are not registered are ignored, not an error', () => {
    expect(ids(applySavedOrder([item('a'), item('b')], ['gone', 'b', 'a']))).toEqual(['b', 'a'])
  })

  test('does not mutate its input', () => {
    const items = [item('b'), item('a')]
    applySavedOrder(items, ['a', 'b'])
    expect(ids(items)).toEqual(['b', 'a'])
  })
})

describe('moveWithinGroup', () => {
  test('moves an item down and up', () => {
    expect(moveWithinGroup(['a', 'b', 'c'], ['a', 'b', 'c'], 'a', 'c')).toEqual(['b', 'c', 'a'])
    expect(moveWithinGroup(['a', 'b', 'c'], ['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b'])
  })

  test('starts from the visible order when nothing is saved yet', () => {
    expect(moveWithinGroup([], ['a', 'b', 'c'], 'c', 'b')).toEqual(['a', 'c', 'b'])
  })

  test('ids that are not visible keep their slots, so a disabled plugin returns where it was', () => {
    // 'hidden' sits between a and b but is not registered right now.
    const saved = ['a', 'hidden', 'b', 'c']
    const out = moveWithinGroup(saved, ['a', 'b', 'c'], 'a', 'c')
    expect(out).toEqual(['b', 'hidden', 'c', 'a'])
    expect(ids(applySavedOrder([item('a'), item('hidden'), item('b'), item('c')], out))).toEqual(['b', 'hidden', 'c', 'a'])
  })

  test("the other group's ids are untouched", () => {
    const saved = ['t1', 'b1', 't2', 'b2']
    expect(moveWithinGroup(saved, ['t1', 't2'], 't1', 't2')).toEqual(['t2', 'b1', 't1', 'b2'])
    expect(moveWithinGroup(saved, ['b1', 'b2'], 'b2', 'b1')).toEqual(['t1', 'b2', 't2', 'b1'])
  })

  test('dropping on itself or on an unknown id changes nothing', () => {
    expect(moveWithinGroup(['a', 'b'], ['a', 'b'], 'a', 'a')).toEqual(['a', 'b'])
    expect(moveWithinGroup(['a', 'b'], ['a', 'b'], 'a', 'zzz')).toEqual(['a', 'b'])
    expect(moveWithinGroup(['a', 'b'], ['a', 'b'], 'zzz', 'a')).toEqual(['a', 'b'])
  })

  test('removes duplicates in a corrupt saved list', () => {
    expect(moveWithinGroup(['a', 'a', 'b'], ['a', 'b'], 'a', 'b')).toEqual(['b', 'a'])
  })
})

describe('nudgeWithinGroup', () => {
  test('moves one place and stops at the edges', () => {
    const vis = ['a', 'b', 'c']
    expect(nudgeWithinGroup(vis, vis, 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(nudgeWithinGroup(vis, vis, 'b', 1)).toEqual(['a', 'c', 'b'])
    expect(nudgeWithinGroup(vis, vis, 'a', -1)).toEqual(['a', 'b', 'c'])
    expect(nudgeWithinGroup(vis, vis, 'c', 1)).toEqual(['a', 'b', 'c'])
  })
})
