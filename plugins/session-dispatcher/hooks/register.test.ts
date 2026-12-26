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
  { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: 'a task ended' } },
  { type: 'attachment', attachment: { type: 'queued_command', commandMode: 'prompt', prompt: '<cross-session-message from="x">sent while busy</cross-session-message>' } },
  { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'b', name: 'Bash', input: { description: 'List', command: 'ls -a' } }] } },
]
  .map(one => (typeof one === 'string' ? one : JSON.stringify(one)))
  .join('\n')

type Setup = { agents?: object[]; store?: Record<string, unknown>; board?: string; isPlaced?: boolean; requests?: object[]; startError?: string; startThrows?: boolean; scan?: object; events?: string; claims?: () => string; env?: Record<string, string>; gone?: string[]; pythons?: string[]; noWindow?: string; run?: string }

// On Windows the engine hands a path to fs as C:\\home\\dev\\...: compare it in one spelling.
const posix = (path: string) => path.replaceAll('\\', '/').replace(/^[A-Za-z]:/, '')

function world($: any, on: any, setup: Setup = {}) {
  const calls: string[][] = []
  const sent: { to: string; text: string }[] = []
  const written: Record<string, string> = {}
  const replies: any[] = []
  const opened: string[][] = []
  const clock = mock.clock(on, { now: 10_000_000 })
  mock.store(on, setup.store ?? {})
  mock.env(on, { HOME, ...setup.env })
  on('fs.exists', (_: unknown, e: any) => ({ value: !setup.gone?.some(end => posix(e.path).endsWith(end)) }))
  const out = (stdout: string) => ({
    value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  })
  on('command.register', () => ({ value: { command: 'session-dispatcher' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.open', () => ({ value: setup.isPlaced === false ? { isPlaced: false, reason: 'no surface' } : { isPlaced: true } }))
  on('fs.write', (_: unknown, e: any) => {
    written[posix(e.path)] = e.text
    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: any) => ({ value: e.path.endsWith('board.md') ? (setup.board ?? '') : e.path.endsWith('events.json') ? (setup.events ?? '') : e.path.endsWith('claims.md') ? (setup.claims?.() ?? '') : '' }))
  on('process.run', (_: unknown, e: any) => {
    calls.push([...e.argv])
    // The search for Python: which of python3, python and py work here.
    if (e.argv.at(-1)?.includes('sys.executable')) {
      if (!(setup.pythons ?? ['python3']).includes(e.argv[0])) throw new Error('cannot start')
      return out(`${e.argv[0]}\n`)
    }
    if (setup.startThrows && e.argv.includes('--bg')) throw new Error('no such folder')
    if (setup.startError && e.argv.includes('--bg'))
      return { value: { exitCode: 1, stdout: '', stderr: setup.startError, isStdoutTruncated: false, isStderrTruncated: false } }
    if (e.argv.some((part: string) => part.endsWith('terminal.py')))
      return { value: { exitCode: setup.noWindow ? 1 : 0, stdout: setup.noWindow ?? 'Opened worker-1 in a new window.\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    if (e.argv.includes('scan')) return out(JSON.stringify(setup.scan))
    if (e.argv.includes('study')) return out(JSON.stringify({ skipped: 'agents have work' }))
    const tool = e.argv[2]?.endsWith('files.py') ? e.argv[3] : e.argv[0] // Windows goes through files.py
    if (tool === 'find') return out(e.argv.includes('-mmin') ? '' : '/p/mine.jsonl\n')
    if (tool === 'tail') return out(setup.run ?? RUN)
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
  on('process.open', (_: unknown, e: any) => {
    opened.push([...e.argv])
    if (setup.pythons?.length === 0) throw new Error('cannot start')
    return { value: { token: 'child' } }
  })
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
  return { calls, sent, written, replies, opened, command, start, spawns, clock }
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

test('on Windows either slash and any case are one folder, and files are read through files.py', { options: { folders: '~\\acme', repos: 'acme/api' } }, async ($, on) => {
  const agents = [
    { name: 'work', kind: 'interactive', pid: 2, cwd: 'c:\\users\\dev\\Acme\\web', status: 'idle', sessionId: 'mine' },
    { name: 'other', kind: 'interactive', pid: 3, cwd: 'C:\\Users\\dev\\acme-old', sessionId: 'outside' },
  ]
  const run = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'e', name: 'Edit', input: { file_path: 'C:\\Users\\dev\\acme\\a.ts' } }] } })
  const w = world($, on, { agents, run, env: { OS: 'Windows_NT', USERPROFILE: 'C:\\Users\\dev' }, requests: [{ action: 'view' }, { action: 'office' }] })
  await w.command()
  await settle()
  const view = w.replies[0]?.view
  expect(view.sessions.map((one: any) => [one.id, one.cwd])).toEqual([['mine', 'c:/users/dev/Acme/web']])
  expect(view.canOpen).toBe(true)
  expect(w.calls.some(argv => argv[0] === 'python3' && argv[2]?.endsWith('/hooks/files.py') === true && argv[3] === 'find')).toBe(true)
  expect(w.calls.some(argv => argv[0] === 'find' || argv[0] === '/bin/test')).toBe(false)
  // The page names what two have in common by the part after the last slash.
  expect(w.replies[1]?.office[0]?.touched.map((one: any) => one.what)).toEqual(['C:/Users/dev/acme/a.ts'])
})

test('on Windows the Python that works is the one that runs', ON, async ($, on) => {
  const w = world($, on, { env: { OS: 'Windows_NT', USERPROFILE: 'C:\\Users\\dev' }, pythons: ['py'] })
  await w.command()
  expect(w.opened[0]?.[0]).toBe('py')
})

test('without Python the command says what to install', ON, async ($, on) => {
  const w = world($, on, { pythons: [] })
  const said = await w.command()
  expect(said.text.includes('Python 3 was not found')).toBe(true)
})

test('a folder that is not on this machine is named, in the command and on the page', ON, async ($, on) => {
  const w = world($, on, { gone: ['/acme'], requests: [{ action: 'view' }] })
  const said = await w.command()
  await settle()
  expect(said.text.includes(`not found on this machine: ${HOME}/acme`)).toBe(true)
  expect(w.replies[0]?.view.setup.includes('not found')).toBe(true)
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

test('approving a draft runs post with exactly what the page showed', ON, async ($, on) => {
  const w = world($, on, { agents: SESSIONS, requests: [{ action: 'post', thread: 'api#1', agent: 'advisor', sum: 'abc' }] })
  await w.command()
  await settle()
  expect(w.calls.find(argv => String(argv[2]).endsWith('/hooks/post.py'))?.slice(-3)).toEqual(['api#1', 'advisor', 'abc'])
})

test('on Windows posting a draft runs the Python that works', ON, async ($, on) => {
  const w = world($, on, { env: { OS: 'Windows_NT', USERPROFILE: 'C:\\Users\\dev' }, pythons: ['py'], requests: [{ action: 'post', thread: 'api#1', agent: 'advisor', sum: 'abc' }] })
  await w.command()
  await settle()
  expect(w.calls.find(argv => String(argv[2]).endsWith('/hooks/post.py'))?.[0]).toBe('py')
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

test('New session on Linux and Windows goes through terminal.py', ON, async ($, on) => {
  const w = world($, on, { gone: ['/usr/bin/osascript', '/.local/bin/claude'], requests: [{ action: 'new' }] })
  await w.command()
  await settle()
  const open = w.calls.find(argv => argv.some(part => part.endsWith('terminal.py')))
  expect(open?.slice(-3, -2)[0]?.startsWith('worker-')).toBe(true)
  expect(open?.slice(-2)).toEqual([`${HOME}/acme`, 'claude'])
  expect(w.calls.some(argv => argv[0] === '/usr/bin/osascript')).toBe(false)
  expect(w.replies.at(-1)?.note?.startsWith('Opened worker-1 in a new window.')).toBe(true)
  expect(w.replies.at(-1)?.view?.canOpen).toBe(true)
})

test('where no window can open, New session says what to run', ON, async ($, on) => {
  const w = world($, on, { gone: ['/usr/bin/osascript'], noWindow: "No terminal window can be opened here. Run: cd /a && claude --name worker-1\n", requests: [{ action: 'new' }] })
  await w.command()
  await settle()
  expect(w.replies.at(-1)?.note).toBe('No terminal window can be opened here. Run: cd /a && claude --name worker-1')
  expect(w.replies.at(-1)?.view?.canOpen).toBe(true)
})

test('the office shows commands and what is running, without results, thinking or outside sessions', ON, async ($, on) => {
  const w = world($, on, { agents: SESSIONS, requests: [{ action: 'office', to: 'outside' }] })
  await w.command()
  await settle()
  const office = w.replies[0]?.office
  expect(office.map((one: any) => one.id).includes('outside')).toBe(false)
  expect(w.calls.some(argv => argv.some(word => word.includes('outside')))).toBe(false)
  const shown = office.find((one: any) => one.id === 'mine')
  expect(shown.cwd).toBe(`${HOME}/acme`)
  expect(shown.steps.map((one: any) => [one.text, one.running])).toEqual([
    ['review #1', false],
    ['Read: /x', false],
    ['sent while busy', false],
    ['Bash: List · ls -a', true],
  ])
  expect(JSON.stringify(shown).includes('SECRET')).toBe(false)
  expect(JSON.stringify(shown).includes('secret thought')).toBe(false)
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
  expect(JSON.parse(w.written[`${HOME}/.claude/session-dispatcher/config.json`] ?? '{}').secretCheck).toBe(true)
  expect(w.spawns()).toBe(0)
})

test('the secret check can be switched off', { options: { ...ON.options, secretCheck: false } }, async ($, on) => {
  const w = world($, on)
  await w.start()
  expect(JSON.parse(w.written[`${HOME}/.claude/session-dispatcher/config.json`] ?? '{}').secretCheck).toBe(false)
})

const WATCH = { options: { ...ON.options, watch: true, githubUser: 'ann' } }

test('new GitHub events wake the dispatcher window, marked as no approval', WATCH, async ($, on) => {
  const w = world($, on, { agents: SESSIONS, scan: { new: 2, ping: true } })
  await w.start()
  expect(JSON.parse(w.written[`${HOME}/.claude/session-dispatcher/config.json`] ?? '{}').user).toBe('ann')
  await w.clock.advance(5000)
  await settle()
  expect(w.sent.length).toBe(1)
  expect(JSON.stringify(w.sent[0]).includes('boss')).toBe(true)
  expect(w.sent[0]?.text.includes('2 new GitHub events')).toBe(true)
  expect(w.sent[0]?.text.includes('not approval')).toBe(true)
  await w.clock.advance(5 * 60_000)
  await settle()
  expect(w.calls.filter(argv => argv.includes('scan')).length).toBe(2)
})

test('nothing new wakes nobody', WATCH, async ($, on) => {
  const w = world($, on, { agents: SESSIONS, scan: { new: 3, ping: false } })
  await w.start()
  await w.clock.advance(5000)
  await settle()
  expect(w.sent.length).toBe(0)
})

test('without the option GitHub is never looked at', ON, async ($, on) => {
  const w = world($, on, { agents: SESSIONS })
  await w.start()
  await w.clock.advance(20 * 60_000)
  await settle()
  expect(w.calls.some(argv => argv.includes('scan'))).toBe(false)
})

test('study: the usage reading is shared and the timer asks events.py, only with the option', { options: { ...ON.options, study: true } }, async ($, on) => {
  on('session.measure', (_: unknown, e: any) => ({ changed: e.changed }))
  const w = world($, on, { agents: SESSIONS })
  await w.start()
  expect(JSON.parse(w.written[`${HOME}/.claude/session-dispatcher/config.json`] ?? '{}').study).toBe(true)
  await $.session.measure({ context: {} as never, rateLimits: [{ kind: 'five_hour', percentUsed: 12.5 }, { kind: 'seven_day', percentUsed: 40 }], changed: ['rateLimits'] })
  const used = JSON.parse(w.written[`${HOME}/.claude/session-dispatcher/usage.json`] ?? '{}')
  expect([used.five_hour, used.seven_day, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(used.at)]).toEqual([12.5, 40, true])
  await w.clock.advance(5 * 60_000)
  await settle()
  expect(w.calls.filter(argv => argv.at(-1) === 'study').length).toBe(1)
})

test('study: never without the option', WATCH, async ($, on) => {
  const w = world($, on, { agents: SESSIONS, scan: { new: 0, ping: false } })
  await w.start()
  await w.clock.advance(20 * 60_000)
  await settle()
  expect(w.calls.some(argv => argv.includes('study'))).toBe(false)
})

test('the page can switch studying off', ON, async ($, on) => {
  const w = world($, on, { agents: SESSIONS, requests: [{ action: 'study', to: 'off' }] })
  await w.command()
  await settle()
  expect(w.calls.some(argv => argv.slice(-2).join(' ') === 'study off')).toBe(true)
})

test('a draft shows on the page as something that needs you', ON, async ($, on) => {
  const events = JSON.stringify({ events: { a: { thread: 'api#7', state: 'draft', agent: 'advisor', title: 'Retry' } } })
  const w = world($, on, { agents: SESSIONS, board: BOARD, events, requests: [{ action: 'view' }] })
  await w.command()
  await settle()
  const row = w.replies[0]?.view.rows[0]
  expect([row.item, row.status, row.mine]).toEqual(['api#7 Retry', 'draft ready', true])
  expect(row.needs.includes('/session-dispatcher:github-watch list')).toBe(true)
})

test('the page gets the racks, and only a claim made while it is open is looked up', ON, async ($, on) => {
  const claims = (): string => `| item | session | assigned | status |\n| :- | :- | :- | :- |\n| api#1 | work | 1 | open |\n${w.replies.length ? '| api#44 new | work | 1 | open |\n' : ''}`
  const w = world($, on, { agents: SESSIONS, claims, requests: [{ action: 'office' }, { action: 'office' }, { action: 'office' }] })
  await w.command()
  for (let i = 0; i < 5; i++) await settle()
  expect(w.replies[0]?.racks).toEqual(['api', 'web'])
  expect(w.replies[0]?.jobs).toEqual([])
  expect(w.calls.filter(argv => argv.includes('files')).map(argv => argv.slice(-2))).toEqual([['files', 'api#44 new']])
})
