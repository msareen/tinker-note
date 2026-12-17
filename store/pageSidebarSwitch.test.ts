import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { useEditorStore } from './editorStore'
import { usePageStore } from './pageStore'
import { linkPageAndSidebar } from './pageSidebarSwitch'

const sidebar = () => useEditorStore.getState().sidebarOpen
const page = () => usePageStore.getState().page
let off: () => void

beforeEach(() => {
  usePageStore.setState({ page: null })
  useEditorStore.getState().setSidebarOpen(true)
  off = linkPageAndSidebar()
})
afterEach(() => off())

describe('a page and the sidebar are one switch', () => {
  test('opening a page hides the sidebar; closing it brings the sidebar back', () => {
    usePageStore.getState().open('view:todo.board')
    expect(sidebar()).toBe(false)
    usePageStore.getState().close()
    expect(sidebar()).toBe(true)
  })

  test('opening the sidebar (the explorer icon) closes the page', () => {
    usePageStore.getState().open('view:todo.board')
    useEditorStore.getState().setSidebarOpen(true)
    expect(page()).toBeNull()
    expect(sidebar()).toBe(true)
  })

  test('a sidebar that was closed stays closed when the page closes', () => {
    useEditorStore.getState().setSidebarOpen(false)
    usePageStore.getState().open('view:todo.board')
    usePageStore.getState().close()
    expect(sidebar()).toBe(false)
  })

  test('from one page to another, the sidebar comes back after the last', () => {
    usePageStore.getState().open('view:todo.board')
    usePageStore.getState().open('marketplace')
    expect(sidebar()).toBe(false)
    usePageStore.getState().toggle('marketplace')
    expect(page()).toBeNull()
    expect(sidebar()).toBe(true)
  })

  test('nothing is linked once unsubscribed', () => {
    off()
    usePageStore.getState().open('view:todo.board')
    expect(sidebar()).toBe(true)
    off = () => {}
  })
})
