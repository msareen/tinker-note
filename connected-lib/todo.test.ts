import { describe, expect, test } from 'bun:test'
import {
  allTags,
  completionPatch,
  dueLabel,
  filterTodos,
  formatTodoLine,
  joinChecklist,
  newTodoName,
  nextOccurrence,
  normalizeEstimate,
  normalizeRepeat,
  parseDueText,
  parseQuickAdd,
  parseTodo,
  readFrontmatter,
  serializeTodo,
  setTodoBody,
  sortTodos,
  splitChecklist,
  stepDepth,
  dueSoon,
  bodyOverview,
  toggleTodoSubtask,
  untickSubtasks,
  addTodoSubtask,
  removeTodoSubtask,
  applyStepChange,
  todoShareMarkdown,
  subtaskProgress,
  todoIdFromName,
  updateTodoContent,
  urgencyBucket,
  validatePatch,
  type Todo,
} from './src/todo'

// Wednesday 16 December 2026, 10:00 local time.
const NOW = new Date(2026, 11, 16, 10, 0)

const todo = (over: Partial<Todo> & { title: string }): Todo => ({
  path: `Todos/t-${over.title.toLowerCase().replace(/\W/g, '').slice(0, 6).padEnd(6, '0')}.md`,
  name: 't-x.md',
  id: over.title,
  status: 'open',
  tags: [],
  body: '',
  subtasks: { done: 0, total: 0 },
  ...over,
})

describe('format', () => {
  test('serialize then parse round-trips every field', () => {
    const content = serializeTodo(
      { title: 'Pay rent', due: '2026-12-20T17:00', priority: 1, tags: ['home', 'finance'], repeat: 'monthly', estimate: '30m', color: 'pink', created: '2026-12-16T10:00:00.000Z' },
      '- [x] transfer\n- [ ] pay\n'
    )
    expect(content).toBe(
      '---\ntype: todo\ntitle: Pay rent\nstatus: open\ndue: 2026-12-20T17:00\npriority: 1\ntags: [home, finance]\nrepeat: monthly\nestimate: 30m\ncolor: pink\ncreated: 2026-12-16T10:00:00.000Z\n---\n\n- [x] transfer\n- [ ] pay\n'
    )
    const t = parseTodo('Todos/t-abc123.md', content)!
    expect(t).toMatchObject({
      id: 'abc123',
      name: 't-abc123.md',
      title: 'Pay rent',
      status: 'open',
      due: '2026-12-20T17:00',
      priority: 1,
      tags: ['home', 'finance'],
      repeat: 'monthly',
      estimate: '30m',
      color: 'pink',
      subtasks: { done: 1, total: 2 },
    })
  })

  test('a note without type: todo is not a todo', () => {
    expect(parseTodo('Todos/a.md', '---\ntitle: x\n---\nbody')).toBeNull()
    expect(parseTodo('Todos/a.md', 'just text')).toBeNull()
  })

  test('titles that YAML would misread are quoted, and read back', () => {
    for (const title of ['2026', 'yes', 'Fix: the thing', "it's #1", ' padded', '[draft] spec']) {
      const t = parseTodo('Todos/t-aaaaaa.md', serializeTodo({ title: title.trim() }))!
      expect(t.title).toBe(title.trim())
    }
  })

  test('an update keeps unknown keys, comments and the body byte for byte', () => {
    const original = '---\r\ntype: todo\r\ntitle: Old\r\n# a comment\r\nowner: sam\r\naliases:\r\n  - one\r\n  - two\r\n---\r\nBody line\r\n\r\n- [ ] sub\r\n'
    const next = updateTodoContent(original, { title: 'New', due: '2026-12-24', tags: ['a'] })
    expect(next).toBe('---\r\ntype: todo\r\ntitle: New\r\ndue: 2026-12-24\r\ntags: [a]\r\n# a comment\r\nowner: sam\r\naliases:\r\n  - one\r\n  - two\r\n---\r\nBody line\r\n\r\n- [ ] sub\r\n')
    expect(readFrontmatter(next).data.aliases).toEqual(['one', 'two'])
  })

  test('null removes a key; an empty tag list removes tags', () => {
    const c = serializeTodo({ title: 'x', due: '2026-12-20', tags: ['a'] })
    const next = updateTodoContent(c, { due: null, tags: [] })
    expect(next).not.toContain('due:')
    expect(next).not.toContain('tags:')
  })

  test('block-list tags and comma tags are read', () => {
    expect(parseTodo('Todos/a.md', '---\ntype: todo\ntitle: x\ntags:\n  - Work\n  - "home"\n---\n')!.tags).toEqual(['work', 'home'])
    expect(parseTodo('Todos/a.md', '---\ntype: todo\ntitle: x\ntags: work, home\n---\n')!.tags).toEqual(['work', 'home'])
  })

  test('invalid values are dropped on read, refused on write', () => {
    const t = parseTodo('Todos/a.md', '---\ntype: todo\ntitle: x\ndue: someday\npriority: 9\nrepeat: sometimes\n---\n')!
    expect(t.due).toBeUndefined()
    expect(t.priority).toBeUndefined()
    expect(t.repeat).toBeUndefined()
    expect(() => validatePatch({ due: '2026-02-30' })).toThrow('Not a due date')
    expect(() => validatePatch({ priority: 7 as never })).toThrow('priority')
    expect(() => validatePatch({ title: '  ' })).toThrow('title')
    expect(() => validatePatch({ tags: ['has space'] })).toThrow('tag')
  })

  test('subtasks ignore code fences', () => {
    expect(subtaskProgress('- [x] a\n* [ ] b\n```\n- [ ] not one\n```\n  - [X] c')).toEqual({ done: 2, total: 3 })
  })

  test('names are random t-xxxxxx.md and avoid existing ones', () => {
    let i = 0
    const seq = [0, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5]
    const name = newTodoName(['t-000000.md'], () => seq[i++ % seq.length])
    expect(name).toBe('t-gggggg.md')
    expect(newTodoName()).toMatch(/^t-[0-9a-z]{6}\.md$/)
    expect(todoIdFromName('t-7f3k9q.md')).toBe('7f3k9q')
  })
})

describe('values', () => {
  test('repeat rules normalise', () => {
    expect(normalizeRepeat('every day')).toBe('daily')
    expect(normalizeRepeat('Every 2 weeks')).toBe('every 2 weeks')
    expect(normalizeRepeat('every 1 month')).toBe('monthly')
    expect(normalizeRepeat('every 3d')).toBe('every 3 days')
    expect(normalizeRepeat('weekdays')).toBe('weekdays')
    expect(normalizeRepeat('fortnightly')).toBeUndefined()
  })

  test('estimates normalise', () => {
    expect(normalizeEstimate('90m')).toBe('1h30m')
    expect(normalizeEstimate('~1.5h')).toBe('1h30m')
    expect(normalizeEstimate('2h')).toBe('2h')
    expect(normalizeEstimate('0m')).toBeUndefined()
    expect(normalizeEstimate('soon')).toBeUndefined()
  })
})

describe('due dates', () => {
  test('buckets, with a date-only due lasting the whole day', () => {
    const b = (due?: string) => urgencyBucket({ due }, NOW)
    expect(b(undefined)).toBe('none')
    expect(b('2026-12-15')).toBe('overdue')
    expect(b('2026-12-16')).toBe('today')
    expect(b('2026-12-16T09:59')).toBe('overdue')
    expect(b('2026-12-16T23:59')).toBe('today')
    expect(b('2026-12-17T00:00')).toBe('tomorrow')
    expect(b('2026-12-22')).toBe('week')
    expect(b('2026-12-23')).toBe('later')
    // Just before midnight, "tomorrow" is a minute away.
    expect(urgencyBucket({ due: '2026-12-17' }, new Date(2026, 11, 16, 23, 59))).toBe('tomorrow')
  })

  test('labels', () => {
    const l = (due: string) => dueLabel({ due }, NOW)
    expect(l('2026-12-16T13:00')).toBe('in 3h')
    expect(l('2026-12-16T10:20')).toBe('in 20m')
    expect(l('2026-12-16T08:00')).toBe('2h overdue')
    expect(l('2026-12-16')).toBe('Today')
    expect(l('2026-12-15')).toBe('Yesterday')
    expect(l('2026-12-13')).toBe('3d overdue')
    expect(l('2026-12-17T09:30')).toBe('Tomorrow 09:30')
    expect(l('2026-12-18')).toBe('Fri')
    expect(l('2027-01-20')).toBe('20 Jan 2027')
  })
})

describe('recurrence', () => {
  test('daily from a past due skips to tomorrow', () => {
    expect(nextOccurrence('2026-12-10', 'daily', NOW)).toBe('2026-12-17')
  })
  test('finishing early moves past the current due', () => {
    expect(nextOccurrence('2026-12-18T09:00', 'weekly', NOW)).toBe('2026-12-25T09:00')
  })
  test('every N days keeps the cadence from the due date', () => {
    expect(nextOccurrence('2026-12-01', 'every 10 days', NOW)).toBe('2026-12-21')
  })
  test('monthly keeps the anchor day across short months', () => {
    expect(nextOccurrence('2027-01-31', 'monthly', new Date(2027, 0, 31))).toBe('2027-02-28')
    expect(nextOccurrence('2027-01-31', 'every 2 months', new Date(2027, 0, 31))).toBe('2027-03-31')
  })
  test('yearly from a leap day', () => {
    expect(nextOccurrence('2028-02-29', 'yearly', new Date(2028, 1, 29))).toBe('2029-02-28')
  })
  test('weekdays skips the weekend', () => {
    // Friday 18 Dec → Monday 21 Dec.
    expect(nextOccurrence('2026-12-18', 'weekdays', new Date(2026, 11, 18, 9))).toBe('2026-12-21')
  })
  test('completing a repeating todo keeps it open with the next date', () => {
    const r = completionPatch({ due: '2026-12-16', repeat: 'daily' }, NOW)
    expect(r.nextDue).toBe('2026-12-17')
    expect(r.patch.status).toBe('open')
    expect(completionPatch({ due: '2026-12-16' }, NOW).patch.status).toBe('done')
  })
})

describe('sorting and filtering', () => {
  const list = [
    todo({ title: 'later', due: '2027-02-01', created: '2026-12-01' }),
    todo({ title: 'none-p1', priority: 1, created: '2026-12-05' }),
    todo({ title: 'today-p3', due: '2026-12-16', priority: 3, tags: ['work'] }),
    todo({ title: 'overdue', due: '2026-12-10', tags: ['home'] }),
    todo({ title: 'today-p1', due: '2026-12-16T18:00', priority: 1, tags: ['work', 'home'] }),
    todo({ title: 'done', status: 'done', tags: ['work'] }),
  ]
  const titles = (ts: Todo[]) => ts.map((t) => t.title)

  test('manual keeps the input order', () => {
    expect(titles(sortTodos(list, 'manual', NOW))).toEqual(titles(list))
  })
  test('urgency: bucket, then priority', () => {
    expect(titles(sortTodos(list, 'urgency', NOW)).slice(0, 5)).toEqual(['overdue', 'today-p1', 'today-p3', 'later', 'none-p1'])
  })
  test('due: soonest first, no date last', () => {
    expect(titles(sortTodos(list, 'due', NOW))).toEqual(['overdue', 'today-p1', 'today-p3', 'later', 'none-p1', 'done'])
  })
  test('priority, then due', () => {
    expect(titles(sortTodos(list, 'priority', NOW)).slice(0, 3)).toEqual(['today-p1', 'none-p1', 'today-p3'])
  })
  test('tags: any, all, untagged; done hidden by default', () => {
    expect(titles(filterTodos(list, { tags: ['work'] }, NOW))).toEqual(['today-p3', 'today-p1'])
    expect(titles(filterTodos(list, { tags: ['work', 'home'], match: 'all' }, NOW))).toEqual(['today-p1'])
    expect(titles(filterTodos(list, { tags: ['home'], untagged: true }, NOW))).toEqual(['later', 'none-p1', 'overdue', 'today-p1'])
    expect(titles(filterTodos(list, { status: 'done' }, NOW))).toEqual(['done'])
  })
  test('when and text', () => {
    expect(titles(filterTodos(list, { when: 'today' }, NOW))).toEqual(['today-p3', 'overdue', 'today-p1'])
    expect(titles(filterTodos(list, { text: 'P1' }, NOW))).toEqual(['none-p1', 'today-p1'])
  })
  test('snoozed todos are hidden until their day', () => {
    const s = [todo({ title: 's', snoozed: '2026-12-17' }), todo({ title: 'past', snoozed: '2026-12-16' })]
    expect(titles(filterTodos(s, {}, NOW))).toEqual(['past'])
    expect(titles(filterTodos(s, { includeSnoozed: true }, NOW))).toEqual(['s', 'past'])
  })
  test('tag counts', () => {
    expect(allTags(list.filter((t) => t.status === 'open'))).toEqual([
      { tag: 'home', count: 2 },
      { tag: 'work', count: 2 },
    ])
  })
})

describe('quick add', () => {
  const q = (s: string, now = NOW) => parseQuickAdd(s, now)

  test('the full example', () => {
    expect(q('Pay rent fri 5pm #home !1 ~15m')).toEqual({ title: 'Pay rent', due: '2026-12-18T17:00', priority: 1, tags: ['home'], estimate: '15m' })
  })
  test('yesterday, for something already late', () => {
    expect(q('Renew passport yesterday #admin')).toEqual({ title: 'Renew passport', due: '2026-12-15', tags: ['admin'] })
  })
  test('weekday rolls to next week when it is today', () => {
    expect(q('standup wed').due).toBe('2026-12-23')
  })
  test('a time alone is today, or tomorrow once passed', () => {
    expect(q('call at 3pm').due).toBe('2026-12-16T15:00')
    expect(q('call at 9am').due).toBe('2026-12-17T09:00')
    expect(q('call 17:30').due).toBe('2026-12-16T17:30')
  })
  test('relative dates', () => {
    expect(q('x tomorrow').due).toBe('2026-12-17')
    expect(q('x in 3 days').due).toBe('2026-12-19')
    expect(q('x in 2w').due).toBe('2026-12-30')
    expect(q('x in 2h').due).toBe('2026-12-16T12:00')
    expect(q('x next week').due).toBe('2026-12-21')
    expect(q('x next fri').due).toBe('2026-12-25')
  })
  test('named dates roll to next year once passed', () => {
    expect(q('x dec 20').due).toBe('2026-12-20')
    expect(q('x 3 dec').due).toBe('2027-12-03')
    expect(q('x on 2027-03-01 at noon').due).toBe('2027-03-01T12:00')
  })
  test('every', () => {
    expect(q('water plants every 3 days')).toMatchObject({ title: 'water plants', repeat: 'every 3 days', due: '2026-12-16' })
    expect(q('gym every monday 7am')).toMatchObject({ title: 'gym', repeat: 'weekly', due: '2026-12-21T07:00' })
    expect(q('report every weekday')).toMatchObject({ repeat: 'weekdays', due: '2026-12-16' })
  })
  test('words that only look like dates stay in the title', () => {
    expect(q('put toys in 3 boxes').title).toBe('put toys in 3 boxes')
    expect(q('meet at cafe').title).toBe('meet at cafe')
    expect(q('read may issue').title).toBe('read may issue')
  })
  test('parseDueText accepts ISO or a phrase, nothing else', () => {
    expect(parseDueText('2026-12-31', NOW)).toBe('2026-12-31')
    expect(parseDueText('fri 5pm', NOW)).toBe('2026-12-18T17:00')
    expect(parseDueText('banana', NOW)).toBeUndefined()
  })
})

test('formatTodoLine', () => {
  const t = todo({ title: 'Pay rent', due: '2026-12-16T13:00', priority: 1, tags: ['home'], repeat: 'monthly', estimate: '30m', subtasks: { done: 1, total: 2 } })
  expect(formatTodoLine(t, NOW, 1)).toBe('1. [ ] Pay rent · in 3h (Wed 16 Dec 13:00) · !1 · #home · repeats monthly · ~30m · 1/2 subtasks  (Pay rent)')
})

describe('editing the body in place', () => {
  test('splitChecklist reads free text followed by steps', () => {
    expect(splitChecklist('\nCall first.\n\n- [x] Transfer\n- [ ] Pay\n')).toEqual({
      details: 'Call first.',
      steps: [{ done: true, text: 'Transfer' }, { done: false, text: 'Pay' }],
    })
    expect(splitChecklist('')).toEqual({ details: '', steps: [] })
    expect(splitChecklist('just text')).toEqual({ details: 'just text', steps: [] })
    expect(splitChecklist('* [X] one\n+ [ ]')).toEqual({ details: '', steps: [{ done: true, text: 'one', marker: '* ' }, { done: false, text: '', marker: '+ ' }] })
  })

  test('splitChecklist refuses steps mixed with text, or inside a code fence', () => {
    expect(splitChecklist('- [ ] a\nmiddle\n- [ ] b')).toBeNull()
    expect(splitChecklist('```\n- [ ] in code')).toBeNull()
  })

  test('joinChecklist round-trips', () => {
    const body = 'Call first.\n\n- [x] Transfer\n- [ ] Pay'
    const parts = splitChecklist(body)!
    expect(joinChecklist(parts.details, parts.steps)).toBe(body)
    expect(joinChecklist('', [{ done: false, text: '  two   words ' }])).toBe('- [ ] two words')
    expect(joinChecklist('  ', [])).toBe('')
  })

  test('sub-steps and bullets survive a round trip, ticked or not', () => {
    const body = 'Plan\n\n- [ ] Main\n  - [ ] Sub A\n  - [x] Sub B\n\t* [ ] Tabbed\n+ [ ] Plus'
    const parts = splitChecklist(body)!
    expect(parts.steps.map((x) => x.marker ?? '- ')).toEqual(['- ', '  - ', '  - ', '\t* ', '+ '])
    expect(parts.steps.map(stepDepth)).toEqual([0, 1, 1, 1, 0])
    expect(joinChecklist(parts.details, parts.steps)).toBe(body)
    const ticked = parts.steps.map((x, i) => (i === 1 ? { ...x, done: true } : x))
    expect(joinChecklist(parts.details, ticked)).toBe(body.replace('  - [ ] Sub A', '  - [x] Sub A'))
  })

  test('setTodoBody keeps the frontmatter byte for byte and the line endings', () => {
    const note = '---\r\ntype: todo\r\ntitle: A\r\nodd:   kept  \r\n---\r\n\r\nold body\r\n'
    expect(setTodoBody(note, 'new\nbody\n\n')).toBe('---\r\ntype: todo\r\ntitle: A\r\nodd:   kept  \r\n---\r\n\r\nnew\r\nbody\r\n')
    expect(setTodoBody(note, '   \n')).toBe('---\r\ntype: todo\r\ntitle: A\r\nodd:   kept  \r\n---\r\n')
    // A note that ends right after its closing line gets a line break before the body.
    expect(setTodoBody('---\ntype: todo\n---', 'x')).toBe('---\ntype: todo\n---\n\nx\n')
    const t = parseTodo('Todos/t-aaaaaa.md', setTodoBody(serializeTodo({ title: 'A' }), '- [x] one\n- [ ] two'))!
    expect(t.title).toBe('A')
    expect(t.subtasks).toEqual({ done: 1, total: 2 })
  })
})

describe('todoShareMarkdown', () => {
  test('a todo as its share page shows it: title, what is set, then the body; private keys stay out', () => {
    const t = parseTodo(
      'Todos/t-aaaaaa.md',
      serializeTodo({ title: 'Pay "rent"', due: '2026-12-18T17:00', priority: 1, tags: ['home', 'bills'], repeat: 'monthly', estimate: '30m', color: 'pink', snoozed: '2026-12-17' }, '\nCall first.\n\n- [x] Transfer\n- [ ] Pay\n'),
    )!
    const md = todoShareMarkdown(t, NOW)
    expect(md).toBe(
      '---\ntitle: "Pay \\"rent\\""\n---\n\n**To do** · **Due** Fri 18 Dec 17:00 · **Priority** high · **Repeats** every month · **Takes** 30m · **Tags** home, bills\n\nCall first.\n\n- [x] Transfer\n- [ ] Pay\n',
    )
    expect(md).not.toContain('pink')
    expect(md).not.toContain('snoozed')
    expect(readFrontmatter(md).data.title).toBe('Pay "rent"')
  })

  test('a done todo with nothing else set', () => {
    const t = parseTodo('Todos/t-bbbbbb.md', serializeTodo({ title: 'Done thing', status: 'done' }))!
    expect(todoShareMarkdown(t, NOW)).toBe('---\ntitle: "Done thing"\n---\n\n**Done**\n')
  })
})

describe('bodyOverview and toggleTodoSubtask', () => {
  const body = 'Call first.\n\n- [x] Transfer\n- [ ] Pay\n\n```\n- [ ] not a step\n```\nAfter.\n  * [ ] Nested'
  test('the text and every step, outside code fences', () => {
    expect(bodyOverview(body)).toEqual({
      text: 'Call first.\n\n```\n- [ ] not a step\n```\nAfter.',
      steps: [
        { done: true, text: 'Transfer' },
        { done: false, text: 'Pay' },
        { done: false, text: 'Nested', marker: '  * ' },
      ],
    })
    expect(bodyOverview('')).toEqual({ text: '', steps: [] })
  })

  test('ticks exactly one character, keeping CRLF and everything else', () => {
    const note = '---\r\ntype: todo\r\ntitle: "- [ ] x"\r\n---\r\n' + body.replace(/\n/g, '\r\n')
    const once = toggleTodoSubtask(note, 1)
    expect(once).toBe(note.replace('- [ ] Pay', '- [x] Pay'))
    expect(toggleTodoSubtask(once, 1)).toBe(note)
    expect(toggleTodoSubtask(note, 0)).toBe(note.replace('- [x] Transfer', '- [ ] Transfer'))
    expect(toggleTodoSubtask(note, 2)).toBe(note.replace('* [ ] Nested', '* [x] Nested'))
    expect(toggleTodoSubtask(note, 3)).toBe(note)
  })
})

describe('dueSoon (the ribbon badge)', () => {
  // NOW is Wed 16 Dec 2026 10:00.
  const t = (due: string | undefined, extra: Partial<{ status: 'open' | 'done'; snoozed: string }> = {}) => ({ due, status: 'open' as const, ...extra })
  test('late or due within a day, open and not snoozed', () => {
    expect(
      dueSoon(
        [
          t('2026-12-15'), // yesterday: late
          t('2026-12-16T09:00'), // an hour ago: late
          t('2026-12-16'), // today, no time
          t('2026-12-16T23:00'), // tonight
          t('2026-12-17T09:59'), // in 23h59m
          t('2026-12-17T10:00'), // exactly a day: not yet
          t('2026-12-17'), // tomorrow, no time: not yet
          t(undefined), // no date
          t('2026-12-15', { status: 'done' }), // done
          t('2026-12-16T12:00', { snoozed: '2026-12-17' }), // snoozed
        ],
        NOW,
      ),
    ).toEqual({ count: 5, overdue: 2 })
    expect(dueSoon([], NOW)).toEqual({ count: 0, overdue: 0 })
  })
})

test('untickSubtasks unticks every step and nothing else', () => {
  const note = '---\ntype: todo\ntitle: "[x] in title"\n---\n- [x] A\n  * [X] B\n- [ ] C\n```\n- [x] code\n```\nText [x] here\n'
  expect(untickSubtasks(note)).toBe(note.replace('- [x] A', '- [ ] A').replace('* [X] B', '* [ ] B'))
})

describe('step changes', () => {
  const note = (body: string, fields: Record<string, unknown> = {}) => serializeTodo({ title: 'Trip', ...fields } as never, body)
  test('addTodoSubtask goes after the last step, or after the text, keeping CRLF', () => {
    expect(addTodoSubtask(note('Text\n\n- [ ] A\n\nAfter.\n'), ' B  c ')).toEndWith('- [ ] A\n- [ ] B c\n\nAfter.\n')
    expect(addTodoSubtask(note('Just text\n'), 'A')).toEndWith('Just text\n\n- [ ] A\n')
    expect(addTodoSubtask(note(''), 'A')).toEndWith('---\n- [ ] A\n')
    const crlf = note('- [ ] A\n').replace(/\n/g, '\r\n')
    expect(addTodoSubtask(crlf, 'B')).toBe(crlf.replace('- [ ] A\r\n', '- [ ] A\r\n- [ ] B\r\n'))
    expect(() => addTodoSubtask(note(''), '  ')).toThrow('A step needs some text')
  })

  test('removeTodoSubtask drops just that line', () => {
    expect(removeTodoSubtask(note('- [ ] A\n- [x] B\n- [ ] C\n'), 1)).toEndWith('---\n\n- [ ] A\n- [ ] C\n')
    expect(removeTodoSubtask(note('- [ ] A'), 0)).not.toContain('- [ ]')
  })

  test('applyStepChange: the last tick completes; a repeating todo moves on with steps unticked; unticking reopens', () => {
    const p = 'Todos/t-aaaaaa.md'
    const two = note('- [x] A\n- [ ] B\n')
    let r = applyStepChange(p, two, { check: 1 }, NOW)
    expect(r).toMatchObject({ completed: true, reopened: false })
    expect(parseTodo(p, r.content)!.status).toBe('done')
    expect(r.changed).toContain('- [x] B')
    expect(parseTodo(p, r.changed)!.status).toBe('open')
    r = applyStepChange(p, r.content, { uncheck: 0 }, NOW)
    expect(r).toMatchObject({ completed: false, reopened: true })
    expect(parseTodo(p, r.content)!.status).toBe('open')
    // Ticking an already ticked step, or removing the only open one, completes nothing.
    expect(applyStepChange(p, two, { check: 0 }, NOW)).toMatchObject({ completed: false, content: two })
    expect(applyStepChange(p, two, { remove: 1 }, NOW).completed).toBe(false)
    const rep = applyStepChange(p, note('- [ ] Water\n', { due: '2026-12-16', repeat: 'weekly' }), { toggle: 0 }, NOW)
    expect(rep.completed).toBe(true)
    expect(rep.nextDue).toBe('2026-12-23')
    expect(parseTodo(p, rep.content)).toMatchObject({ status: 'open', due: '2026-12-23', subtasks: { done: 0, total: 1 } })
    expect(() => applyStepChange(p, two, { check: 2 }, NOW)).toThrow('No step 3: "Trip" has 2 steps')
    expect(() => applyStepChange(p, '# not a todo', { check: 0 }, NOW)).toThrow('is not a todo')
  })
})
