/**
 * MCP tools for the Todo board: the same operations as `tinkernote todo`, from
 * the same shared code (`connected-lib/src/todoVault.ts`), with the same
 * refusals. Todos are notes in the vault's `Todos/` folder, so an encrypted
 * vault is decrypted here, on this machine, like every other tool.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { VaultSession } from '../../connected-lib/src/vault.js'
import { TODO_COLORS, TODO_SORTS, TodoError, queryTodos, todoJson, todoDetailJson, formatTodoLine, type StepChange, type TodoEditInput } from '../../connected-lib/src/todo.js'
import {
  addTodo,
  archiveDone,
  changeTodoStep,
  completeTodo,
  formatStepResult,
  shareWarningJson,
  withShareWarning,
  getTodo,
  deleteTodo,
  formatArchive,
  formatComplete,
  formatTodoReorder,
  listTodos,
  reorderTodo,
  todoTags,
  updateTodo,
  type TodoReorderTarget,
} from '../../connected-lib/src/todoVault.js'

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean }

export interface ToolHelpers {
  run: (fn: () => Promise<ToolResult>) => Promise<ToolResult>
  text: (value: string, isError?: boolean) => ToolResult
  json: (value: unknown) => ToolResult
}

const todoRef = z
  .string()
  .min(1)
  .describe('Which todo: its id (from list_todos), its path (Todos/t-….md), or the start of its title')
const dueText = 'YYYY-MM-DD, YYYY-MM-DDTHH:mm (local time), or a phrase such as "fri 5pm", "tomorrow", "in 3 days"'
const repeatText = 'daily, weekdays, weekly, monthly, yearly, or "every N days|weeks|months"'

export function registerTodoTools(server: McpServer, session: () => VaultSession, meta: Record<string, unknown> | undefined, h: ToolHelpers): void {
  const { run, text, json } = h
  /** A TodoError is the user's own mistake (no such todo, bad date): report it as a tool error the model can fix. */
  const guarded = (fn: () => Promise<ToolResult>) =>
    run(async () => {
      try {
        return await fn()
      } catch (err) {
        if (err instanceof TodoError) return text(err.message, true)
        throw err
      }
    })

  server.registerTool(
    'list_todos',
    {
      _meta: meta,
      title: 'List todos',
      description:
        'Lists todos from the Todo board (notes in the vault\'s Todos/ folder), most urgent first by default: overdue, today, tomorrow, this week, later, no date, then by priority. Each has an id to use with the other todo tools, plus due/dueLabel, urgency, priority (1 high … 3 low), tags, repeat, estimate and subtask progress. Tags are filters, not folders.',
      inputSchema: {
        tags: z.array(z.string()).optional().describe('Only todos with any of these tags (or all of them, with match: "all")'),
        match: z.enum(['any', 'all']).optional(),
        untagged: z.boolean().optional().describe('Include todos with no tag'),
        status: z.enum(['open', 'done', 'all']).optional().describe('Default open'),
        when: z.enum(['overdue', 'today', 'week']).optional().describe('Only todos due by then, overdue included'),
        text: z.string().optional().describe('Only todos whose title, note or tags contain this'),
        sort: z.enum(TODO_SORTS as [string, ...string[]]).optional().describe('urgency (default), manual (the board\'s own order), due, created, priority'),
      },
      annotations: { readOnlyHint: true },
    },
    (args) =>
      guarded(async () => {
        const now = new Date()
        const { todos } = await listTodos(session())
        const shown = queryTodos(
          todos,
          {
            tags: args.tags,
            match: args.match,
            untagged: args.untagged,
            status: args.status ?? 'open',
            when: args.when,
            text: args.text,
            includeSnoozed: args.status === 'all',
            sort: (args.sort ?? 'urgency') as never,
          },
          now
        )
        return json(shown.map((t) => todoJson(t, now)))
      })
  )

  server.registerTool(
    'add_todo',
    {
      _meta: meta,
      title: 'Add a todo',
      description:
        'Adds a todo to the top of the Todo board. Either give quick-add text, where the date, tags, priority, repeat and estimate are written inline ("Pay rent fri 5pm #home !1 every month ~15m"), or a title with explicit fields; explicit fields win over the text.',
      inputSchema: {
        text: z.string().optional().describe('Quick-add text: title plus #tags, !1-!3 priority, a date/time, "every …", ~30m estimate'),
        title: z.string().optional(),
        due: z.string().optional().describe(dueText),
        priority: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional().describe('1 high, 2 medium, 3 low'),
        tags: z.array(z.string()).optional(),
        repeat: z.string().optional().describe(repeatText),
        estimate: z.string().optional().describe('e.g. 30m, 1h, 1h30m'),
        color: z.enum(TODO_COLORS).optional(),
        note: z.string().optional().describe('Markdown details; "- [ ] step" lines become subtasks'),
      },
      annotations: { destructiveHint: false },
    },
    (args) =>
      guarded(async () => {
        if (!args.text && !args.title) return text('Give text or a title.', true)
        const now = new Date()
        const todo = await addTodo(session(), args, now)
        return text(`added ${formatTodoLine(todo, now)}`)
      })
  )

  server.registerTool(
    'update_todo',
    {
      _meta: meta,
      title: 'Change a todo',
      description:
        'Changes a todo\'s fields. Use null to clear due, priority, repeat, estimate, color or snoozed. tags replaces every tag; add_tags/remove_tags change some. status "done" completes it like complete_todo (a repeating todo moves to its next date); "open" reopens a done one. For its steps (subtasks) use edit_todo_step; for its details text, read_note/write_note its path.',
      inputSchema: {
        todo: todoRef,
        title: z.string().optional(),
        due: z.string().nullable().optional().describe(dueText),
        priority: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullable().optional(),
        tags: z.array(z.string()).optional(),
        add_tags: z.array(z.string()).optional(),
        remove_tags: z.array(z.string()).optional(),
        repeat: z.string().nullable().optional().describe(repeatText),
        estimate: z.string().nullable().optional(),
        color: z.enum(TODO_COLORS).nullable().optional(),
        snoozed: z.string().nullable().optional().describe('Hide it until this day (a date or "tomorrow", "mon")'),
        status: z.enum(['open', 'done']).optional(),
      },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    (args) =>
      guarded(async () => {
        const input: TodoEditInput = {
          title: args.title,
          due: args.due,
          priority: args.priority,
          tags: args.tags,
          addTags: args.add_tags,
          removeTags: args.remove_tags,
          repeat: args.repeat,
          estimate: args.estimate,
          color: args.color,
          snooze: args.snoozed,
          status: args.status,
        }
        for (const k of Object.keys(input) as (keyof TodoEditInput)[]) if (input[k] === undefined) delete input[k]
        if (Object.keys(input).length === 0) return text('Nothing to change: give at least one field.', true)
        const now = new Date()
        const todo = await updateTodo(session(), args.todo, input, now)
        return text(withShareWarning(`updated ${formatTodoLine(todo, now)}`, todo.shareWarning))
      })
  )

  server.registerTool(
    'get_todo',
    {
      _meta: meta,
      title: 'Get a todo',
      description: 'One todo with its fields, its details text and its steps (subtasks), numbered from 1 for edit_todo_step.',
      inputSchema: { todo: todoRef },
      annotations: { readOnlyHint: true },
    },
    ({ todo }) =>
      guarded(async () => {
        const now = new Date()
        return json(todoDetailJson(await getTodo(session(), todo), now))
      })
  )

  server.registerTool(
    'edit_todo_step',
    {
      _meta: meta,
      title: 'Change a step of a todo',
      description:
        'Adds, ticks, unticks or removes one step (subtask) of a todo; steps are numbered from 1 as get_todo lists them. Ticking the last open step completes the todo (a repeating todo moves to its next date with its steps unticked); unticking a step of a done todo reopens it. Returns the todo with its steps.',
      inputSchema: {
        todo: todoRef,
        action: z.enum(['add', 'check', 'uncheck', 'remove']),
        step: z.number().int().min(1).optional().describe('The step number, for check, uncheck and remove'),
        text: z.string().optional().describe('The new step, for add'),
      },
      annotations: { destructiveHint: false },
    },
    (args) =>
      guarded(async () => {
        let change: StepChange
        if (args.action === 'add') {
          if (!args.text?.trim()) return text('add needs text: the new step', true)
          change = { add: args.text }
        } else {
          if (args.step === undefined) return text(`${args.action} needs step: its number, as get_todo lists them`, true)
          const i = args.step - 1
          change = args.action === 'check' ? { check: i } : args.action === 'uncheck' ? { uncheck: i } : { remove: i }
        }
        const now = new Date()
        const r = await changeTodoStep(session(), args.todo, change, now)
        return json({
          message: withShareWarning(formatStepResult(r, now), r.shareWarning),
          ...todoDetailJson(r.todo, now),
          completed: r.completed,
          reopened: r.reopened,
          ...(r.nextDue ? { nextDue: r.nextDue } : {}),
          ...shareWarningJson(r.shareWarning),
        })
      })
  )

  server.registerTool(
    'complete_todo',
    {
      _meta: meta,
      title: 'Complete a todo',
      description: 'Marks a todo done. A repeating todo instead moves to its next due date and stays open.',
      inputSchema: { todo: todoRef },
      annotations: { destructiveHint: false },
    },
    ({ todo }) =>
      guarded(async () => {
        const now = new Date()
        const r = await completeTodo(session(), todo, now)
        return text(withShareWarning(formatComplete(r, now), r.todo.shareWarning))
      })
  )

  server.registerTool(
    'delete_todo',
    {
      _meta: meta,
      title: 'Delete a todo',
      description: 'Deletes a todo (moves its note to the recycle bin). To finish one, use complete_todo instead.',
      inputSchema: { todo: todoRef },
      annotations: { destructiveHint: true },
    },
    ({ todo }) =>
      guarded(async () => {
        const t = await deleteTodo(session(), todo)
        return text(`deleted "${t.title}" (moved to the recycle bin)`)
      })
  )

  server.registerTool(
    'reorder_todo',
    {
      _meta: meta,
      title: 'Move a todo in the board\'s manual order',
      description:
        'Changes a todo\'s place in the Todo board\'s manual order (what list_todos returns with sort: "manual"). Give exactly one of: position ("top", "bottom" or 1-based among open todos), before or after (another todo). Returns the new order.',
      inputSchema: {
        todo: todoRef,
        position: z.union([z.enum(['top', 'bottom']), z.number().int().min(1)]).optional(),
        before: z.string().min(1).optional().describe('Place it just before this todo'),
        after: z.string().min(1).optional().describe('Place it just after this todo'),
      },
      annotations: { destructiveHint: false, idempotentHint: true },
    },
    ({ todo, position, before, after }) =>
      guarded(async () => {
        const given = [position !== undefined, before !== undefined, after !== undefined].filter(Boolean).length
        if (given !== 1) return text('Give exactly one of position, before or after.', true)
        const target: TodoReorderTarget = position !== undefined ? { position } : before !== undefined ? { before } : { after: after! }
        return text(formatTodoReorder(await reorderTodo(session(), todo, target), new Date()))
      })
  )

  server.registerTool(
    'archive_todos',
    {
      _meta: meta,
      title: 'Archive done todos',
      description: 'Moves every done todo into Todos/Archive/ (the board\'s "Clear completed").',
      annotations: { destructiveHint: false },
    },
    () => guarded(async () => text(formatArchive(await archiveDone(session()))))
  )

  server.registerTool(
    'list_todo_tags',
    {
      _meta: meta,
      title: 'List todo tags',
      description: 'Lists the tags used on open todos, with how many todos carry each.',
      annotations: { readOnlyHint: true },
    },
    () => guarded(async () => json(await todoTags(session())))
  )
}
