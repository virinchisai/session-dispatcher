import { expect, mock, test } from 'claude-code/testing'

const HOME = '/home/dev'
const ON = { options: { folders: `${HOME}/acme`, repos: 'acme/api,acme/web', exclude: 'private,' } }
const START = { surface: 'vscode', isInteractive: false } as const

const SESSIONS = [
  { name: 'work', kind: 'interactive', pid: 2, cwd: `${HOME}/acme`, status: 'idle', sessionId: 'mine' },
  { name: 'Dispatcher', kind: 'interactive', pid: 3, cwd: `${HOME}/acme/web`, status: 'busy', sessionId: 'boss' },
  { name: 'private notes', kind: 'interactive', pid: 4, cwd: `${HOME}/acme`, sessionId: 'skipped' },
  { name: 'other', kind: 'interactive', pid: 5, cwd: `${HOME}/elsewhere`, sessionId: 'outside' },
]

const BOARD = `# Board

| session | status | item | needs you |
| :- | :- | :- | :- |
| a1 | asked | status check | no |
| (closed) | gone | api#7 note | yes: decide |
`

const RUN = [
  'cut off"}]}}',
  { type: 'user', message: { content: 'review #1 <system-reminder>hidden</system-reminder>' } },
  { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'secret thought' }, { type: 'tool_use', id: 'a', name: 'Read', input: { file_path: '/x' } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'SECRET=1' }] } },
  { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: { description: 'List', command: 'ls -a' } }] } },
]
  .map(one => (typeof one === 'string' ? one : JSON.stringify(one)))
  .join('\n')

type Setup = { agents?: object[]; store?: Record<string, unknown>; board?: string; isPlaced?: boolean; requests?: object[]; startError?: string; startThrows?: boolean }

function world($: any, on: any, setup: Setup = {}) {
  const calls: string[][] = []
  const sent: { to: string; text: string }[] = []
  const written: Record<string, string> = {}
  const replies: any[] = []
  const clock = mock.clock(on, { now: 10_000_000 })
  mock.store(on, setup.store ?? {})
  mock.env(on, { HOME })
  const out = (stdout: string) => ({
    value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  })
  on('command.register', () => ({ value: { command: 'session-dispatcher' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.open', () => ({ value: setup.isPlaced === false ? { isPlaced: false, reason: 'no surface' } : { isPlaced: true } }))
  on('fs.write', (_: unknown, e: any) => {
    written[e.path] = e.text
    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: any) => ({ value: e.path.endsWith('board.md') ? (setup.board ?? '') : '' }))
  on('process.run', (_: unknown, e: any) => {
    calls.push([...e.argv])
    if (setup.startThrows && e.argv.includes('--bg')) throw new Error('no such folder')
    if (setup.startError && e.argv.includes('--bg'))
      return { value: { exitCode: 1, stdout: '', stderr: setup.startError, isStdoutTruncated: false, isStderrTruncated: false } }
    if (e.argv[0] === 'find') return out(e.argv.includes('-mmin') ? '' : '/p/mine.jsonl\n')
    if (e.argv[0] === 'tail') return out(RUN)
    return out(JSON.stringify(setup.agents ?? []))
  })
  on('session.send', (_: unknown, e: any) => {
    sent.push(e)
    return { isDelivered: true }
  })
  // Stands for server.py: prints its link, sends the given requests, exits.
  const pieces = [{ url: 'http://127.0.0.1:5000/#secret' }, ...(setup.requests ?? [])].map(one => ({
    stream: 'stdout',
    text: `${JSON.stringify(one)}\n`,
  }))
  on('process.open', () => ({ value: { token: 'child' } }))
  on('process.read', () => ({ value: pieces.shift() ?? { exit: { code: 0, signal: null } } }))
  on('process.send', (_: unknown, e: any) => {
    replies.push(JSON.parse(e.text))
    return { value: undefined }
  })
  const command = (args = '') => $.command.run({ command: 'session-dispatcher', args } as any) as Promise<any>
  const start = async (cwd = `${HOME}/acme`) => {
    await $.session.start({ cwd, ...START })
    await clock.advance(1000)
  }
  const spawns = () => calls.filter(argv => argv.includes('--bg')).length
  return { calls, sent, written, replies, command, start, spawns }
}

// A request runs un-awaited: let it finish before asserting.
declare function setTimeout(done: (value: unknown) => void, ms: number): unknown
const settle = () => new Promise(done => setTimeout(done, 80))

test('a fresh install starts nothing', ON, async ($, on) => {
  const w = world($, on)
  await w.start()
  expect(w.spawns()).toBe(0)
})

test('turning it on starts one, in the first folder, and writes the config', ON, async ($, on) => {
  const w = world($, on)
  await w.command('on')
  expect(w.spawns()).toBe(1)
  const spawn = w.calls.find(argv => argv.includes('--bg'))
  expect(spawn?.includes('/loop 60m /session-dispatcher:dispatch')).toBe(true)
  expect(spawn?.[spawn.indexOf('--permission-mode') + 1]).toBe('default')
  expect(JSON.parse(w.written[`${HOME}/.claude/session-dispatcher/config.json`] ?? '{}').repos).toEqual(['acme/api', 'acme/web'])
})

test('with no folders configured it starts nothing and lists nothing', async ($, on) => {
  const w = world($, on, { agents: SESSIONS, requests: [{ action: 'on' }] })
  await w.command()
  await settle()
  expect(w.spawns()).toBe(0)
  expect(w.replies[0]?.view.sessions.length).toBe(0)
  expect(w.replies[0]?.view.setup.includes('/plugin')).toBe(true)
  expect(w.replies[0]?.view.canOpen).toBe(false)
})

test('a session outside the folders starts nothing', ON, async ($, on) => {
  const w = world($, on, { store: { on: true } })
  await w.start(`${HOME}/elsewhere`)
  expect(w.spawns()).toBe(0)
})

test('off stops it and on right after starts one', ON, async ($, on) => {
  const w = world($, on, { store: { on: true, lock: 10_000_000 } })
  await w.command('off')
  await w.command('on')
  expect(w.spawns()).toBe(1)
})

test('a failed start says why in full, stays off, and the next try starts again', ON, async ($, on) => {
  const why = `Added folder not trusted: /home/dev/${'deep/'.repeat(50)}. Start claude there once and accept the trust prompt.`
  const w = world($, on, { startError: why, requests: [{ action: 'on' }] })
  await w.command()
  await settle()
  expect(w.replies[0]?.note.includes('accept the trust prompt')).toBe(true)
  expect(w.replies[0]?.view.status).toBe('off')
  const typed = await w.command('on')
  expect(typed.text.includes('accept the trust prompt')).toBe(true)
  expect(w.spawns()).toBe(2)
})

test('a start that throws frees the lock too', ON, async ($, on) => {
  const w = world($, on, { startThrows: true })
  await w.command('on')
  await w.command('on')
  expect(w.spawns()).toBe(2)
})

test('the page lists only the folders, without excluded names', ON, async ($, on) => {
  const w = world($, on, { agents: SESSIONS, board: BOARD, requests: [{ action: 'view' }] })
  await w.command()
  await settle()
  const view = w.replies[0]?.view
  expect(view.sessions.map((one: any) => one.id)).toEqual(['mine', 'boss'])
  expect(view.rows.map((row: any) => row.mine)).toEqual([true, false])
  expect(view.claimsRead).toBe(true)
  expect(view.dispatcher.kind).toBe('interactive')
})

test('with no pane the command answers the link and the board', ON, async ($, on) => {
  const w = world($, on, { board: BOARD, isPlaced: false })
  const ran = await w.command()
  expect(ran.text.includes('Browser: http://127.0.0.1:5000/#secret')).toBe(true)
  expect(ran.text.includes('api#7')).toBe(true)
})

test('a message reaches a listed session, marked as no approval; others are refused', ON, async ($, on) => {
  const w = world($, on, {
    agents: SESSIONS,
    requests: [
      { action: 'send', to: 'mine', text: ' skip it ' },
      { action: 'send', to: 'skipped', text: 'hi' },
      { action: 'send', to: 'outside', text: 'hi' },
    ],
  })
  await w.command()
  await settle()
  expect(w.sent.length).toBe(1)
  expect(w.sent[0]?.text.startsWith('Session Dispatcher page: skip it')).toBe(true)
  expect(w.sent[0]?.text.includes('not approval')).toBe(true)
})

test('New session passes a hostile folder as an argument, not as script', { options: { folders: `${HOME}/it's "x"` } }, async ($, on) => {
  const w = world($, on, { requests: [{ action: 'new' }] })
  await w.command()
  await settle()
  const open = w.calls.find(argv => argv[0] === '/usr/bin/osascript')
  expect(open?.includes(`${HOME}/it's "x"`)).toBe(true)
  expect(open?.some(part => part.includes('quoted form of (item 1 of argv)') && !part.includes(HOME))).toBe(true)
})

test('activity shows commands and what is running, without results or thinking', ON, async ($, on) => {
  const w = world($, on, { agents: SESSIONS, requests: [{ action: 'activity', to: 'mine' }, { action: 'activity', to: 'outside' }] })
  await w.command()
  await settle()
  const shown = w.replies[0]?.activity
  expect(shown.steps.map((one: any) => [one.text, one.running])).toEqual([
    ['review #1', false],
    ['Read: /x', false],
    ['Bash: List · ls -a', true],
  ])
  expect(JSON.stringify(shown).includes('SECRET')).toBe(false)
  expect(JSON.stringify(shown).includes('secret thought')).toBe(false)
  expect(Boolean(w.replies[1]?.activity.error)).toBe(true)
})

test('the pane draws on terminal and vscode', ON, async ($, on) => {
  const w = world($, on, { agents: SESSIONS, board: BOARD })
  await w.command()
  for (const surface of ['terminal', 'vscode'] as const) {
    const ui = await $.ui.mount({
      plugin: 'session-dispatcher',
      component: 'Pane',
      requestId: 'session-dispatcher',
      props: { title: 'x', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
      surface,
    })
    expect(Boolean(await ui.find({ type: 'Text', text: /api#7/ }))).toBe(true)
    await ui.unmount()
  }
})

test('a changed option reaches config.json at session start, starting nothing', ON, async ($, on) => {
  const w = world($, on)
  await w.start()
  expect(JSON.parse(w.written[`${HOME}/.claude/session-dispatcher/config.json`] ?? '{}').exclude).toEqual(['private'])
  expect(w.spawns()).toBe(0)
})
