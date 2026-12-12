import { beforeEach, describe, expect, test } from 'bun:test'
import { usePageStore } from './pageStore'
import { useEditorStore } from './editorStore'

beforeEach(() => usePageStore.setState({ page: null }))

describe('pageStore', () => {
  test('open, close and toggle', () => {
    usePageStore.getState().open('marketplace')
    expect(usePageStore.getState().page).toBe('marketplace')
    usePageStore.getState().toggle('marketplace')
    expect(usePageStore.getState().page).toBeNull()
    usePageStore.getState().toggle('marketplace')
    expect(usePageStore.getState().page).toBe('marketplace')
    usePageStore.getState().close()
    expect(usePageStore.getState().page).toBeNull()
  })

  test('opening a note leaves the page, even the note that is already open', () => {
    useEditorStore.getState().openFile('a.md', 'x')
    usePageStore.getState().open('marketplace')
    useEditorStore.getState().openFile('a.md', 'x')
    expect(usePageStore.getState().page).toBeNull()
    usePageStore.getState().open('marketplace')
    useEditorStore.getState().openFile('b.md', 'y')
    expect(usePageStore.getState().page).toBeNull()
  })

  test('typing in a note does not close the page', () => {
    useEditorStore.getState().openFile('a.md', 'x')
    usePageStore.getState().open('marketplace')
    useEditorStore.getState().markDirty('a.md', 'xy')
    expect(usePageStore.getState().page).toBe('marketplace')
  })
})
