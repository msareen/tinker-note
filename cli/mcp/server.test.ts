/**
 * End-to-end over real stdio: spawns `tinkernote mcp` from source with an empty
 * home directory (no API key) and talks to it with the SDK's own client.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const cliEntry = path.join(import.meta.dir, '..', 'tinker-note-cli.ts')
const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tinkernote-mcp-'))

afterAll(() => fs.rmSync(emptyHome, { recursive: true, force: true }))

describe('tinkernote mcp (stdio)', () => {
  test('starts without an API key and reports how to set one up', async () => {
    const env: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && !k.startsWith('TINKER_')) env[k] = v
    }
    Object.assign(env, { HOME: emptyHome, USERPROFILE: emptyHome })

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliEntry, 'mcp'],
      cwd: emptyHome, // no legacy ./.tinker-cli.env either
      env,
      stderr: 'ignore',
    })
    const client = new Client({ name: 'test', version: '0.0.0' })
    await client.connect(transport)
    try {
      const { tools } = await client.listTools()
      expect(tools.map((t) => t.name).sort()).toEqual(
        [
          'create_folder', 'delete_note', 'list_notes', 'list_published', 'move_note', 'publish_note', 'read_note', 'remove_folder', 'reorder_note', 'pin_note', 'unpin_note', 'list_pinned', 'unpublish_note', 'search_notes', 'whoami', 'write_note',
          'share_note', 'unshare_note', 'list_shared',
          'list_deleted', 'read_deleted', 'restore_deleted', 'purge_deleted', 'empty_recycle_bin',
          'list_todos', 'add_todo', 'update_todo', 'complete_todo', 'delete_todo', 'reorder_todo', 'archive_todos', 'list_todo_tags', 'get_todo', 'edit_todo_step',
        ].sort()
      )
      const res = (await client.callTool({ name: 'whoami', arguments: {} })) as {
        isError?: boolean
        content: { type: string; text: string }[]
      }
      expect(res.isError).toBe(true)
      expect(res.content[0].text).toContain('tinkernote auth')
    } finally {
      await client.close()
    }
  }, 30_000)
})
