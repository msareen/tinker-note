// Terminals while NOT in Local mode (connected to a server, or on the Connect screen). No server needed.
// The main process chooses the folder (the home directory), never the page, and asks the user first.
//   TINKER_E2E_TERMINAL=deny answers that question "Cancel"; otherwise a test run answers "Open Terminal".
import os from 'node:os'
import { launch, check, finish, toSetup } from './launch.mjs'

const create = (page, cwd) => page.evaluate((c) => window.tinkerDesktop.terminal.create({ cwd: c, cols: 80, rows: 24 }), cwd)

// 1. Allowed: the shell starts in the home folder, whatever folder the page asked for.
{
  const { page, close } = await launch()
  try {
    await toSetup(page)
    const res = await create(page, '../../../etc')
    check('while not in Local mode a terminal opens', res.ok === true, JSON.stringify(res))
    check('…in the home folder, ignoring the folder the page asked for', res.ok && res.terminal.cwd.toLowerCase() === os.homedir().toLowerCase(), JSON.stringify(res))
    if (res.ok) await page.evaluate((id) => window.tinkerDesktop.terminal.kill(id), res.terminal.id)
  } finally {
    await close()
  }
}

// 2. Refused: the user answers Cancel, so no shell starts, and asking again asks again.
{
  const { page, close } = await launch({ TINKER_E2E_TERMINAL: 'deny' })
  try {
    await toSetup(page)
    const first = await create(page, '')
    const second = await create(page, '')
    check('when the user cancels, no terminal is opened', first.ok === false && /cancel/i.test(first.error), JSON.stringify(first))
    check('…and a later attempt asks again (a no is not remembered)', second.ok === false)
  } finally {
    await close()
  }
}

finish()
