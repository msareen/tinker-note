import { describe, expect, test } from 'bun:test'
import { SavePdfSchema } from '../shared/ipc'
import { buildMenuTemplate } from './menu'
import { safePdfName } from './pdfName'

describe('pdf:save', () => {
  test('takes a file name and exactly one of bytes or html', () => {
    expect(SavePdfSchema.safeParse({ fileName: 'a.pdf', bytes: new Uint8Array([37, 80]) }).success).toBe(true)
    expect(SavePdfSchema.safeParse({ fileName: 'a.pdf', html: '<p>x</p>' }).success).toBe(true)
    expect(SavePdfSchema.safeParse({ fileName: 'a.pdf' }).success).toBe(false)
    expect(SavePdfSchema.safeParse({ fileName: 'a.pdf', html: 'x', bytes: new Uint8Array(1) }).success).toBe(false)
    expect(SavePdfSchema.safeParse({ fileName: '', html: 'x' }).success).toBe(false)
    expect(SavePdfSchema.safeParse({ fileName: 'a.pdf', html: 'x', path: 'C:/Windows/x' }).success).toBe(false)
  })

  test('the suggested name can never leave the folder or change type', () => {
    expect(safePdfName('Notes.pdf')).toBe('Notes.pdf')
    expect(safePdfName('../../etc/passwd')).toBe('passwd.pdf')
    expect(safePdfName('C:\\Windows\\evil.exe')).toBe('evil.exe.pdf')
    expect(safePdfName('..')).toBe('note.pdf')
    expect(safePdfName('a:b*c?.PDF')).toBe('a b c.pdf')
  })
})

test('File menu has Print… (shortcut owned by the page) and Export to PDF…', () => {
  const sent: string[] = []
  const tpl = buildMenuTemplate({ command: (id) => sent.push(id), checkForUpdates() {}, connectToServer() {}, openExternal() {}, isMac: false, devTools: false })
  const file = (tpl.find((m) => m.label === 'File')!.submenu as Electron.MenuItemConstructorOptions[])
  const print = file.find((i) => i.label === 'Print…')!
  const pdf = file.find((i) => i.label === 'Export to PDF…')!
  expect(print.accelerator).toBe('CmdOrCtrl+Shift+P')
  expect(print.registerAccelerator).toBe(false)
  ;(print.click as () => void)()
  ;(pdf.click as () => void)()
  expect(sent).toEqual(['print', 'export-pdf'])
})
