import { describe, expect, test } from 'bun:test'
import { openPlace } from './todoView'

describe('openPlace: an open card takes two columns of its row', () => {
  test('its own column and the next', () => {
    expect(openPlace(0, 4)).toEqual({ gridRow: 1, gridColumn: '1 / span 2' })
    expect(openPlace(5, 4)).toEqual({ gridRow: 2, gridColumn: '2 / span 2' })
  })

  test('in the last column, the one before and its own, so it stays under the pointer', () => {
    expect(openPlace(3, 4)).toEqual({ gridRow: 1, gridColumn: '3 / span 2' })
    expect(openPlace(5, 3)).toEqual({ gridRow: 2, gridColumn: '2 / span 2' })
  })

  test('with one column there is nothing to take: it only grows taller', () => {
    expect(openPlace(2, 1)).toBeUndefined()
  })
})
