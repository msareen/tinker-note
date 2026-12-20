/**
 * `tinkernote todo …`: the CLI front end of the todo plugin. A thin layer over
 * `connected-lib/src/todoVault.ts`, which the MCP todo tools use as well, so
 * both give the same results and refusals.
 */
import type { VaultSession } from '../connected-lib/src/vault.js'
import { TodoError, TODO_SORTS, queryTodos, todoJson, todoDetailJson, formatTodoDetail, formatTodoLine, type StepChange, type TodoEditInput, type TodoSort } from '../connected-lib/src/todo.js'
import {
  addTodo,
  archiveDone,
  changeTodoStep,
  completeTodo,
  formatStepResult,
  shareWarningJson,
  getTodo,
  deleteTodo,
  formatArchive,
  formatComplete,
  formatTags,
  formatTodoList,
  formatTodoReorder,
  listTodos,
  reopenTodo,
  reorderTodo,
  todoTags,
  updateTodo,
  type TodoReorderTarget,
} from '../connected-lib/src/todoVault.js'

export const TODO_HELP = `  todo [ls] [opts]        List todos (the Todo board, from the Todos/ folder),
                            most urgent first. Each line ends with the todo's id.
      --tag <t>           Only todos with this tag (repeat, or a,b) …
      --all-tags          … with every given tag, not any of them
      --untagged          … or with no tag at all
      --overdue | --today | --week   Only todos due by then (incl. overdue)
      --done | --all      Show done todos instead / as well
      --sort <s>          urgency (default) | manual | due | created | priority
      --text <q>          Only todos whose title, note or tags contain <q>
  todo add <text> [opts]  Add a todo. <text> may hold the date, tags and so on:
                            "Pay rent fri 5pm #home !1 ~15m every month"
      --due <when>        2026-12-20, 2026-12-20T17:00 or "fri 5pm"
      --priority <1-3>    1 high, 2 medium, 3 low
      --tag <t>           Add a tag (repeat, or a,b)
      --repeat <rule>     daily | weekdays | weekly | monthly | yearly | "every 3 days"
      --estimate <time>   30m, 1h, 1h30m
      --color <c>         yellow | green | blue | pink | purple | orange | gray
      --note <markdown>   Details; "- [ ] step" lines become subtasks
  todo edit <todo> [opts] Change a todo. <todo> is its id, path, or the start of
                            its title. Options as for add, plus:
      --title <text>      New title
      --tag <t>           Replace all tags; --add-tag / --remove-tag change one
      --snooze <when>     Hide it until that day (--snooze none to wake it)
      (use "none" to clear: --due none, --priority none, --repeat none, …)
  todo show <todo>        The todo with its details and numbered steps
  todo step <todo> <change>   Change one step (number it as todo show does):
      --add <text>        Add a step at the end of the checklist
      --check <n>         Tick step n (ticking the last open step completes the
                            todo; a repeating one moves on, its steps unticked)
      --uncheck <n>       Untick step n (a done todo is reopened)
      --rm <n>            Remove step n
  todo done <todo>        Complete it (a repeating todo moves to its next date)
  todo reopen <todo>      Mark a done todo as not done
  todo rm <todo>          Delete it (moves to the recycle bin)
  todo reorder <todo> <where>   Move it in the board's manual order:
                            --top | --bottom | --position <n> |
                            --before <todo> | --after <todo>
  todo archive            Move done todos to Todos/Archive/
  todo tags               Tags on open todos, with counts`

const BOOLEAN = new Set(['all-tags', 'untagged', 'overdue', 'today', 'week', 'done', 'all', 'top', 'bottom', 'yes'])
const REPEATABLE = new Set(['tag', 'add-tag', 'remove-tag'])

/** Like the CLI's parseArgs, but knows which flags take no value and lets tag flags repeat. */
export function parseTodoArgs(argv: string[]): { positionals: string[]; flags: Record<string, string | true>; lists: Record<string, string[]> } {
  const positionals: string[] = []
  const flags: Record<string, string | true> = {}
  const lists: Record<string, string[]> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!/^--[a-zA-Z]/.test(a)) {
      positionals.push(a)
      continue
    }
    const eq = a.indexOf('=')
    const key = eq === -1 ? a.slice(2) : a.slice(2, eq)
    if (key === 'json') continue
    let value: string | true = true
    if (eq !== -1) value = a.slice(eq + 1)
    else if (!BOOLEAN.has(key) && argv[i + 1] !== undefined && !/^--[a-zA-Z]/.test(argv[i + 1])) value = argv[++i]
    if (REPEATABLE.has(key) && typeof value === 'string') (lists[key] ??= []).push(...value.split(',').map((t) => t.trim()).filter(Boolean))
    else flags[key] = value
  }
  return { positionals, flags, lists }
}

export interface TodoIO {
  session: () => VaultSession
  json: boolean
  print: (text: string) => void
  /** Prints a warning (stderr), e.g. a share link that could not be refreshed. */
  warn?: (text: string) => void
  /** Prints JSON (for `--json`). */
  printJson: (data: unknown) => void
  fail: (message: string, code: number) => never
  now?: () => Date
}

const valueOf = (flags: Record<string, string | true>, key: string, io: TodoIO): string | undefined => {
  const v = flags[key]
  if (v === true) io.fail(`--${key} requires a value`, 2)
  return v
}

/** Runs `todo <sub> …`. */
export async function runTodo(argv: string[], io: TodoIO): Promise<void> {
  const now = io.now?.() ?? new Date()
  const [sub0, ...rest] = argv
  const known = ['ls', 'list', 'add', 'edit', 'show', 'step', 'done', 'complete', 'reopen', 'undone', 'rm', 'delete', 'reorder', 'archive', 'tags', 'help']
  const sub = sub0 === undefined || sub0.startsWith('--') ? 'ls' : sub0
  const args = sub0 === undefined || sub0.startsWith('--') ? argv : rest
  if (!known.includes(sub)) io.fail(`unknown todo command "${sub}"\n\n${TODO_HELP}`, 2)
  const { positionals, flags, lists } = parseTodoArgs(args)
  const ref = positionals.join(' ')
  const needRef = (usage: string) => {
    if (!ref) io.fail(`usage: todo ${usage}`, 2)
    return ref
  }
  const emit = (text: string, data: unknown) => (io.json ? io.printJson(data) : io.print(text))
  /** Says a todo's share link couldn't be refreshed: on stderr as text, as `shareWarning` in JSON (already in `data`). */
  const warnShare = (warning: string | undefined) => {
    if (warning && !io.json) (io.warn ?? io.print)(`warning: ${warning}`)
  }

  try {
    switch (sub) {
      case 'help':
        io.print(TODO_HELP)
        return
      case 'ls':
      case 'list': {
        const sort = valueOf(flags, 'sort', io) ?? 'urgency'
        if (!(TODO_SORTS as string[]).includes(sort)) io.fail(`--sort must be one of ${TODO_SORTS.join(', ')}`, 2)
        const when = flags.overdue ? 'overdue' : flags.today ? 'today' : flags.week ? 'week' : undefined
        const { todos } = await listTodos(io.session())
        const shown = queryTodos(
          todos,
          {
            status: flags.all ? 'all' : flags.done ? 'done' : 'open',
            tags: lists.tag,
            match: flags['all-tags'] ? 'all' : 'any',
            untagged: !!flags.untagged,
            when,
            text: valueOf(flags, 'text', io),
            includeSnoozed: !!flags.all,
            sort: sort as TodoSort,
          },
          now
        )
        emit(formatTodoList(shown, now, todos.length ? 'No todos match' : 'No todos yet; add one with: tinkernote todo add "Buy milk tomorrow #home"'), shown.map((t) => todoJson(t, now)))
        return
      }
      case 'add': {
        const todo = await addTodo(
          io.session(),
          {
            text: ref || undefined,
            title: valueOf(flags, 'title', io),
            due: valueOf(flags, 'due', io),
            priority: valueOf(flags, 'priority', io),
            tags: lists.tag,
            repeat: valueOf(flags, 'repeat', io),
            estimate: valueOf(flags, 'estimate', io),
            color: valueOf(flags, 'color', io),
            note: valueOf(flags, 'note', io),
          },
          now
        )
        emit(`added ${formatTodoLine(todo, now)}`, todoJson(todo, now))
        return
      }
      case 'edit': {
        const input: TodoEditInput = {
          title: valueOf(flags, 'title', io),
          due: valueOf(flags, 'due', io),
          priority: valueOf(flags, 'priority', io),
          tags: lists.tag,
          addTags: lists['add-tag'],
          removeTags: lists['remove-tag'],
          repeat: valueOf(flags, 'repeat', io),
          estimate: valueOf(flags, 'estimate', io),
          color: valueOf(flags, 'color', io),
          snooze: valueOf(flags, 'snooze', io),
        }
        for (const k of Object.keys(input) as (keyof TodoEditInput)[]) if (input[k] === undefined) delete input[k]
        if (Object.keys(input).length === 0) io.fail('usage: todo edit <todo> [--title …] [--due …] [--priority …] [--tag …] [--add-tag …] [--remove-tag …] [--repeat …] [--estimate …] [--color …] [--snooze …]', 2)
        const todo = await updateTodo(io.session(), needRef('edit <todo> [options]'), input, now)
        emit(`updated ${formatTodoLine(todo, now)}`, { ...todoJson(todo, now), ...shareWarningJson(todo.shareWarning) })
        warnShare(todo.shareWarning)
        return
      }
      case 'show': {
        const todo = await getTodo(io.session(), needRef('show <todo>'))
        emit(formatTodoDetail(todo, now), todoDetailJson(todo, now))
        return
      }
      case 'step': {
        const usage = 'step <todo> (--add <text> | --check <n> | --uncheck <n> | --rm <n>)'
        const chosen = (['add', 'check', 'uncheck', 'rm'] as const).filter((k) => flags[k] !== undefined)
        if (chosen.length !== 1) io.fail(`give exactly one of --add, --check, --uncheck or --rm\nusage: todo ${usage}`, 2)
        const value = valueOf(flags, chosen[0], io)!
        let change: StepChange
        if (chosen[0] === 'add') change = { add: value }
        else {
          const n = Number(value)
          if (!Number.isInteger(n) || n < 1) io.fail(`--${chosen[0]} takes a step number, 1 or more (see: todo show <todo>)`, 2)
          change = chosen[0] === 'check' ? { check: n - 1 } : chosen[0] === 'uncheck' ? { uncheck: n - 1 } : { remove: n - 1 }
        }
        const r = await changeTodoStep(io.session(), needRef(usage), change, now)
        emit(`${formatStepResult(r, now)}\n\n${formatTodoDetail(r.todo, now)}`, {
          ...todoDetailJson(r.todo, now),
          completed: r.completed,
          reopened: r.reopened,
          ...(r.nextDue ? { nextDue: r.nextDue } : {}),
          ...shareWarningJson(r.shareWarning),
        })
        warnShare(r.shareWarning)
        return
      }
      case 'done':
      case 'complete': {
        const r = await completeTodo(io.session(), needRef('done <todo>'), now)
        emit(formatComplete(r, now), { ...todoJson(r.todo, now), ...(r.nextDue ? { repeated: true, nextDue: r.nextDue } : {}), ...shareWarningJson(r.todo.shareWarning) })
        warnShare(r.todo.shareWarning)
        return
      }
      case 'reopen':
      case 'undone': {
        const todo = await reopenTodo(io.session(), needRef('reopen <todo>'))
        emit(`reopened ${formatTodoLine(todo, now)}`, { ...todoJson(todo, now), ...shareWarningJson(todo.shareWarning) })
        warnShare(todo.shareWarning)
        return
      }
      case 'rm':
      case 'delete': {
        const todo = await deleteTodo(io.session(), needRef('rm <todo>'))
        emit(`deleted "${todo.title}" (moved to the recycle bin)`, { ok: true, deleted: todoJson(todo, now) })
        return
      }
      case 'reorder': {
        const usage = 'reorder <todo> (--top | --bottom | --position <n> | --before <todo> | --after <todo>)'
        const chosen = (['top', 'bottom', 'position', 'before', 'after'] as const).filter((k) => flags[k] !== undefined)
        if (chosen.length !== 1) io.fail(`give exactly one of --top, --bottom, --position, --before or --after\nusage: todo ${usage}`, 2)
        let target: TodoReorderTarget
        if (chosen[0] === 'top' || chosen[0] === 'bottom') target = { position: chosen[0] }
        else if (chosen[0] === 'position') {
          const n = Number(valueOf(flags, 'position', io))
          if (!Number.isInteger(n) || n < 1) io.fail('--position must be a whole number, 1 or more', 2)
          target = { position: n }
        } else if (chosen[0] === 'before') target = { before: valueOf(flags, 'before', io)! }
        else target = { after: valueOf(flags, 'after', io)! }
        const r = await reorderTodo(io.session(), needRef(usage), target)
        emit(formatTodoReorder(r, now), { todo: todoJson(r.todo, now), position: r.position, order: r.order.map((t) => todoJson(t, now)) })
        return
      }
      case 'archive': {
        const moved = await archiveDone(io.session())
        emit(formatArchive(moved), { archived: moved.map((t) => todoJson(t, now)) })
        return
      }
      case 'tags': {
        const tags = await todoTags(io.session())
        emit(formatTags(tags), tags)
        return
      }
    }
  } catch (err) {
    if (err instanceof TodoError) io.fail(err.message, 1)
    throw err
  }
}
