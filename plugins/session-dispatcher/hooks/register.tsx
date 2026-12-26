import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { BoardRow, Step, View } from '../types'
import { draftRows, guard, jobs, newEvents, noteUsage, setStudy, study, WATCH_MS } from './github'
import { findPython, forgetPython, python, windows } from './python'

const NAME = 'session-dispatcher'
const PASS = `/${NAME}:dispatch`
const NOT_CONFIGURED = `Set your project folders first: /plugin configure ${NAME}@${NAME}`
const NO_PYTHON = 'Python 3 was not found. Install it (Windows: python.org with Add to PATH; Linux and WSL: sudo apt install python3), then run /session-dispatcher again.'
const HOUR = 60 * 60_000
const LOCK_MS = 2 * 60_000
const REFRESH_MS = 30_000
const BOARD_HEADER = '| session | status | item | needs you |'
const CLAIMS_HEADER = '| item | session | assigned | status |'

const view = atom({ plugin: 'session-dispatcher', key: 'view' } as const, null, { shape: 'view-1' })
const note = atom({ plugin: 'session-dispatcher', key: 'note' } as const, '', { shape: 'note-1' })

type Agent = {
  id?: string
  name?: string
  kind?: string
  state?: string
  status?: string
  pid?: number
  cwd?: string
  sessionId?: string
  waitingFor?: string
}

type Request = { action: string; to?: string; text?: string; n?: number; thread?: string; agent?: string; sum?: string }

type Config = {
  folders: string[]
  repos: string[]
  user: string
  watch: boolean
  study: boolean
  secretCheck: boolean
  exclude: string[]
  claude: string
  permissionMode: string
  state: string
  projects: string
}

// Filled from the plugin's options by register().
let options: Readonly<Record<string, unknown>> = {}

const list = (value: unknown) =>
  String(value ?? '')
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)

/** The error in words: a missing Python is the one the user can fix. */
const why = async ($: EngineInterface, err: unknown) => ((await findPython($)) ? String(err) : NO_PYTHON)

/** What the user still has to set up; '' when nothing. */
async function unready($: EngineInterface, cfg: Config): Promise<string> {
  if (cfg.folders.length === 0) return NOT_CONFIGURED
  const gone: string[] = []
  for (const folder of cfg.folders) if (!(await $.fs.exists(folder).catch(() => true))) gone.push(folder)
  if (gone.length === 0) return ''
  return `Project folder not found on this machine: ${gone.join(', ')}. Write it as this system does (in WSL: /home/... or /mnt/c/...) with /plugin configure ${NAME}@${NAME}`
}

/** Windows paths compare with either slash, in any case. */
const flat = (path: string) => {
  const slashed = path.replaceAll('\\', '/')
  return /^[a-z]:/i.test(slashed) ? slashed.toLowerCase() : slashed
}

async function config($: EngineInterface): Promise<Config> {
  const win = await windows($)
  const home = (win ? await $.env.get('USERPROFILE') : await $.env.get('HOME')) ?? ''
  const claudeDir = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${home}/.claude`
  let claude = String(options.claudePath ?? '').trim()
  if (!claude) {
    // Not /bin/test: some Linux systems have none, and a command that cannot start throws.
    const local = `${home}/.local/bin/claude${win ? '.exe' : ''}`
    claude = (await $.fs.exists(local).catch(() => false)) ? local : 'claude'
  }
  return {
    folders: list(options.folders).map(one => one.replace(/^~(?=[\\/]|$)/, home).replace(/(?<=.)[\\/]+$/, '')),
    repos: list(options.repos),
    user: String(options.githubUser ?? '').trim(),
    watch: options.watch === true || options.watch === 'true',
    study: options.study === true || options.study === 'true',
    secretCheck: options.secretCheck !== false && options.secretCheck !== 'false',
    exclude: list(options.exclude).map(one => one.toLowerCase()),
    claude,
    permissionMode: String(options.permissionMode || 'default'),
    state: `${claudeDir}/session-dispatcher`,
    projects: `${claudeDir}/projects`,
  }
}

const within = (folders: string[], cwd: string) =>
  folders.some(folder => flat(cwd) === flat(folder) || flat(cwd).startsWith(`${flat(folder)}/`))

/** The bundled skill reads this: it cannot see the plugin's options. */
async function share($: EngineInterface, cfg: Config) {
  const make = (await windows($)) ? [await python($), '-I', '-c', 'import os,sys;os.makedirs(sys.argv[1],exist_ok=True)', cfg.state] : ['mkdir', '-p', cfg.state]
  await $.process.run(make, { cwd: $.plugin.root })
  const { folders, repos, user, exclude, claude, study, secretCheck } = cfg
  await $.fs.write(`${cfg.state}/config.json`, `${JSON.stringify({ folders, repos, user, exclude, claude, study, secretCheck }, null, 2)}\n`)
}

async function agents($: EngineInterface): Promise<Agent[]> {
  const { claude } = await config($)
  const ran = await $.process.run([claude, 'agents', '--json', '--all'], { timeoutMs: 20_000 })
  if (ran.exitCode !== 0) throw new Error(`claude agents failed: ${ran.stderr.slice(0, 200)}`)
  return JSON.parse(ran.stdout) as Agent[]
}

// Background only: a window the user names this way is not the background dispatcher.
const isDispatcher = (a: Agent) => a.name === NAME && a.kind === 'background'

/** Listed dispatchers, dead ones included. */
const listed = async ($: EngineInterface) => (await agents($)).filter(isDispatcher)

const isActive = (a: Agent) => a.state === 'working' || a.state === 'blocked'

// The /loop timer lives in the process: no pid means no dispatcher, whatever its state says.
const running = async ($: EngineInterface) => (await listed($)).filter(a => a.pid !== undefined)

/** Stops one and drops it from the list, so it cannot be revived. The transcript stays on disk. */
async function retire($: EngineInterface, id: string): Promise<boolean> {
  const { claude } = await config($)
  const stopped = (await $.process.run([claude, 'stop', id])).exitCode === 0
  if (stopped) await $.process.run([claude, 'rm', id])
  return stopped
}

/** Starts the background dispatcher, only once the user has turned it on. */
async function ensure($: EngineInterface): Promise<string> {
  if ((await $.store.get('on')) !== true) return 'off'
  const cfg = await config($)
  if (!cfg.folders[0]) return NOT_CONFIGURED
  if ((await running($)).length > 0) return 'already running'
  // Several sessions start together: only the one that takes the lock spawns.
  const held = await $.store.get('lock', { isVersioned: true })
  const now = await $.clock.now()
  if (typeof held.value === 'number' && now - held.value < LOCK_MS) return 'starting in another session'
  const { isSet } = await $.store.set('lock', now, { ifVersion: held.version })
  if (!isSet) return 'starting in another session'
  try {
    // Stop dead ones first, so the supervisor cannot bring one back beside the new one.
    for (const a of await listed($)) {
      if (a.id && isActive(a)) await retire($, a.id)
    }
    await share($, cfg)
    const ran = await $.process.run(
      [cfg.claude, '--bg', `/loop 60m ${PASS}`, '--name', NAME, '--model', 'sonnet', '--permission-mode', cfg.permissionMode, '--add-dir', cfg.state],
      { cwd: cfg.folders[0], timeoutMs: 60_000 },
    )
    if (ran.exitCode !== 0) throw new Error(`start failed: ${ran.stderr.slice(0, 600)}`)
    return 'started'
  } catch (err) {
    await $.store.set('lock', 0) // a failed start must not hold off the next try
    throw err
  }
}

async function turnOff($: EngineInterface): Promise<number> {
  await $.store.set('on', false)
  // Free the start lock, so "on" right after "off" starts one.
  await $.store.set('lock', 0)
  let stopped = 0
  // Dead but still active ones too: the supervisor could revive them.
  for (const a of await listed($)) {
    if (a.id && (a.pid !== undefined || isActive(a)) && (await retire($, a.id))) stopped++
  }
  return stopped
}

async function turnOn($: EngineInterface): Promise<string> {
  if (!(await config($)).folders[0]) return NOT_CONFIGURED
  const was = await $.store.get('on')
  await $.store.set('on', true)
  // A failed start puts the setting back, so the page still offers "Turn on".
  return ensure($).catch(async (err: unknown) => {
    await $.store.set('on', was === true)
    throw err
  })
}

/** The background dispatcher if it runs, else the one window the user named "Dispatcher". */
function dispatcherOf(all: Agent[], folders: string[]): Agent | undefined {
  const background = all.find(a => isDispatcher(a) && a.pid !== undefined)
  if (background) return background
  const windows = all.filter(
    a => a.pid !== undefined && a.kind === 'interactive' && a.name === 'Dispatcher' && a.cwd && within(folders, a.cwd),
  )
  return windows.length === 1 ? windows[0] : undefined
}

async function runPass($: EngineInterface): Promise<string> {
  const dispatcher = dispatcherOf(await agents($), (await config($)).folders)
  if (!dispatcher?.sessionId) return 'No dispatcher running.'
  const sent = await $.session.send({
    to: { sessionId: dispatcher.sessionId },
    text: `Session Dispatcher page: run one ${PASS} pass now. (This is not approval to push, post, comment or merge.)`,
  })
  return sent.isDelivered ? 'Pass requested.' : `Not sent: ${sent.reason}`
}

/** macOS opens Terminal from here; Windows, Linux and WSL go through terminal.py. */
const isMac = async ($: EngineInterface) => !(await windows($)) && (await $.fs.exists('/usr/bin/osascript').catch(() => false))

const terminal = async ($: EngineInterface, ...args: string[]) =>
  $.process.run([await python($), '-I', `${$.plugin.root}/hooks/terminal.py`, ...args], { cwd: $.plugin.root })

/** A new interactive session in its own terminal window, where the user can see it and approve. */
async function openSession($: EngineInterface): Promise<string> {
  const cfg = await config($)
  const [folder] = cfg.folders
  if (!folder) return NOT_CONFIGURED
  const name = `worker-${Math.floor((await $.clock.now()) / 1000) % 100_000}`
  const next = async () => ((await running($)).length > 0 ? 'Run pass now gives it work.' : `Run ${PASS} in your Dispatcher session to give it work.`)
  if (!(await isMac($))) {
    const ran = await terminal($, name, folder, cfg.claude)
    const said = ran.stdout.trim() || `Not opened: ${ran.stderr.slice(-200)}`
    return ran.exitCode === 0 ? `${said} ${await next()}` : said
  }
  // Folder and path are passed as arguments and quoted by AppleScript, never spliced into the script.
  const script = [
    'on run argv',
    'tell application "Terminal" to do script "cd " & quoted form of (item 1 of argv) & " && " & quoted form of (item 2 of argv) & " --name " & (item 3 of argv)',
    'tell application "Terminal" to activate',
    'end run',
  ]
  const ran = await $.process.run(['/usr/bin/osascript', ...script.flatMap(line => ['-e', line]), folder, cfg.claude, name])
  if (ran.exitCode !== 0) return `Not opened: ${ran.stderr.slice(0, 200)}`
  return `Opened ${name} in Terminal. ${await next()}`
}

/** A message from the page, only to a running session in the configured folders. */
async function send($: EngineInterface, to = '', text = ''): Promise<string> {
  if (!text.trim()) return 'Not sent: empty message.'
  const target = (await load($)).sessions.find(one => one.id !== '' && one.id === to)
  if (!target) return 'Not sent: no listed session there.'
  const sent = await $.session.send({
    to: { sessionId: target.id },
    text: `Session Dispatcher page: ${text.trim()}\n(This is not approval to push, post, comment or merge.)`,
  })
  return sent.isDelivered ? `Queued for ${target.name}.` : `Not sent: ${sent.reason}`
}

const short = (text: unknown, max = 200) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/** The last things a transcript shows. Thinking and tool results stay out: results can hold secrets. */
function steps(raw: string): Step[] {
  const done = new Set<string>()
  const found: (Step & { id?: string })[] = []
  for (const line of raw.split('\n')) {
    let row: any
    try {
      row = JSON.parse(line)
    } catch {
      continue // the tail starts mid-line
    }
    // A message that came while the session was busy is written as an attachment, not as a prompt.
    if (row?.type === 'attachment' && row.attachment?.type === 'queued_command' && row.attachment.commandMode === 'prompt') {
      row = { type: 'user', timestamp: row.timestamp, message: { content: row.attachment.prompt } }
    }
    if (row?.isMeta || (row?.type !== 'user' && row?.type !== 'assistant')) continue
    const content = row.message?.content
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []
    const time = String(row.timestamp ?? '')
    for (const block of blocks) {
      if (block.type === 'tool_result') done.add(block.tool_use_id)
      else if (block.type === 'tool_use') {
        const input = block.input ?? {}
        // A command is shown with its label: the label alone does not say what is running.
        const what = input.command
          ? [input.description, input.command].filter(Boolean).join(' · ')
          : (input.description ?? input.file_path ?? input.skill ?? input.summary ?? '')
        found.push({ time, kind: 'tool', text: short(`${block.name}: ${what}`, 400), running: true, id: block.id })
      } else if (block.type === 'text') {
        const text =
          row.type === 'user'
            ? short(String(block.text).replace(/<system-reminder[\s\S]*?<\/system-reminder[^>]*>/g, '').replace(/<[^>]*>/g, ' '))
            : short(block.text)
        if (text) found.push({ time, kind: row.type === 'user' ? 'prompt' : 'text', text, running: false })
      }
    }
  }
  return found.map(({ id, ...step }) => ({ ...step, running: id !== undefined && !done.has(id) }))
}

/** The sessions the page may show and write to. */
const sessionsOf = (cfg: Config, all: Agent[]) =>
  all
    .filter(a => a.pid !== undefined && a.cwd && within(cfg.folders, a.cwd))
    .filter(a => !cfg.exclude.some(word => `${a.name} ${a.cwd}`.toLowerCase().includes(word)))
    .map(a => ({
      id: a.sessionId ?? '',
      name: a.name ?? '(unnamed)',
      status: a.status ?? a.state ?? '?',
      waitingFor: a.waitingFor ?? '',
      cwd: (a.cwd ?? '').replaceAll('\\', '/'), // the page names rooms by the last part
    }))

/** What every listed session, and its subagents, are doing now. The one the page has open (`to`) comes with more steps. */
/** Since when it works on the last request, and how often its last step came in a row. */
function pace(all: Step[]) {
  const tools = all.filter(one => one.kind === 'tool')
  const other = tools.findLastIndex(one => one.text !== tools.at(-1)?.text)
  // Files it edited and threads it wrote to: the page warns when two have one in common.
  const touched = tools.flatMap(one => {
    const what = /^(?:Edit|Write): ((?:\/|[A-Za-z]:[\\/])\S+)/.exec(one.text)?.[1] ?? /\bgh (?:pr|issue) (?:comment|review|merge|close) (\d+)/.exec(one.text)?.[1]?.replace(/^/, '#')
    return what ? [{ what: what.replaceAll('\\', '/'), at: one.time }] : [] // the page splits at /
  })
  return { since: (all.findLast(one => one.kind === 'prompt') ?? all[0])?.time ?? '', same: tools.length - 1 - other, touched }
}

/** find, tail and head, which Windows does not have. */
const unix = async ($: EngineInterface, argv: string[]) =>
  $.process.run((await windows($)) ? [await python($), '-I', `${$.plugin.root}/hooks/files.py`, ...argv] : argv, { cwd: $.plugin.root })

async function office($: EngineInterface, to = '') {
  const cfg = await config($)
  const seated = sessionsOf(cfg, await agents($)).filter(one => one.id !== '')
  const find = async (...args: string[]) =>
    (await unix($, ['find', ...args])).stdout.split('\n').filter(Boolean)
  const tail = async (path: string) => (await unix($, ['tail', '-c', '262144', path])).stdout
  return Promise.all(
    seated.map(async one => {
      const [path] = await find(cfg.projects, '-maxdepth', '2', '-name', `${one.id}.jsonl`)
      if (!path) return { ...one, steps: [], agents: [], since: '', same: 0, touched: [] }
      // A subagent writes its own file; one touched in the last two minutes counts as active.
      const busy = await find(`${path.slice(0, -'.jsonl'.length)}/subagents`, '-name', 'agent-*.jsonl', '-mmin', '-2')
      const helpers = await Promise.all(
        busy.slice(0, 5).map(async file => {
          const meta = await $.fs.read(file.replace(/\.jsonl$/, '.meta.json')).then(
            text => JSON.parse(String(text)),
            () => ({}),
          )
          const all = steps(await tail(file))
          const first = steps((await unix($, ['head', '-n', '1', file])).stdout)
          return { id: file.slice(file.lastIndexOf('/') + 1), name: short(meta.description ?? meta.agentType ?? 'subagent'), last: all.at(-1)?.text ?? '', ...pace([...first, ...all.filter(step => step.kind === 'tool')]) }
        }),
      )
      const all = steps(await tail(path))
      return { ...one, steps: all.slice(one.id === to ? -30 : -5), agents: helpers, ...pace(all) }
    }),
  )
}

/** What each button does, in the pane and on the web page. */
async function act($: EngineInterface, { action, to, text }: Request): Promise<string> {
  if (action === 'send') return send($, to, text)
  if (action === 'on') return `Dispatcher: ${await turnOn($)}.`
  if (action === 'off') return `Stopped ${await turnOff($)}.`
  if (action === 'pass') return runPass($)
  if (action === 'new') return openSession($)
  if (action === 'study') return setStudy($, await python($), to)
  return 'Refreshed.'
}

/** Cells of each table row under `header`, or undefined when the table is missing or malformed. */
function table(text: string, header: string): string[][] | undefined {
  const lines = text.split('\n').map(line => line.trim())
  const at = lines.indexOf(header)
  if (at < 0) return undefined
  const width = header.split('|').length - 2
  const rows: string[][] = []
  for (const line of lines.slice(at + 2)) {
    if (!line.startsWith('|')) break
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim())
    if (cells.length !== width) return undefined
    rows.push(cells)
  }
  return rows
}

const needsUser = (row: BoardRow) => !/^(no\b|none\b|nothing\b|-|—|$)/i.test(row.needs)

async function load($: EngineInterface): Promise<View> {
  const cfg = await config($)
  const file = (name: string) => $.fs.read(`${cfg.state}/${name}`).then(String, () => '')
  const [board, claims, queue, events, all] = await Promise.all([
    file('board.md'),
    file('claims.md'),
    file('queue.md'),
    file('events.json'),
    agents($),
  ])
  const rows = (table(board, BOARD_HEADER) ?? []).map(
    ([session = '', status = '', item = '', needs = '']) => ({ session, status, item, needs }),
  )
  rows.unshift(...draftRows(events, NAME))
  const enabled = (await $.store.get('on')) === true
  const boss = dispatcherOf(all, cfg.folders)
  const claimed = table(claims, CLAIMS_HEADER)
  return {
    status: !enabled ? 'off' : all.some(a => isDispatcher(a) && a.pid !== undefined) ? 'running' : 'not running',
    rows: rows.sort((a, b) => Number(needsUser(b)) - Number(needsUser(a))),
    raw: table(board, BOARD_HEADER) ? '' : board,
    heading: board.split('\n')[0]?.replace(/^#+\s*/, '') || 'No board yet.',
    queue: queue.split('\n')[0] ?? '',
    // No claims file yet is an empty list, not a broken one.
    claimsRead: claims === '' || claimed !== undefined,
    claims: (claimed ?? [])
      .map(([item = '', session = '', , status = '']) => ({ item, session, status }))
      .filter(claim => claim.status !== 'done' && claim.status !== 'dropped'),
    setup: await unready($, cfg),
    repos: cfg.repos,
    canOpen: cfg.folders.length > 0, // where no window can open, pressing it says what to run
    sessions: sessionsOf(cfg, all),
    dispatcher: boss?.sessionId ? { id: boss.sessionId, kind: boss.kind ?? '' } : null,
  }
}

const refresh = async ($: EngineInterface) => {
  try {
    const next = await load($)
    await update($, view, () => next)
  } catch (err) {
    await update($, note, () => String(err))
  }
}

type Child = Awaited<ReturnType<EngineInterface['process']['open']>>['token']

/** The child's stdout, one line at a time: a piece can end mid-line. */
async function* lines($: EngineInterface, child: Child) {
  let rest = ''
  for (;;) {
    const piece = await $.process.read({ token: child })
    if ('exit' in piece) return
    if (piece.stream !== 'stdout' || !('text' in piece)) continue
    const parts = (rest + piece.text).split('\n')
    rest = parts.pop() ?? ''
    yield* parts
  }
}

/** One request from the web page. Never throws: the server waits for exactly one reply. */
/** Posts the draft the user read on the Drafts tab and confirmed. */
async function post($: EngineInterface, { thread = '', agent = '', sum = '' }: Request) {
  const ran = await $.process.run([await python($), '-I', `${$.plugin.root}/hooks/post.py`, thread, agent, sum], { cwd: $.plugin.root })
  return ran.exitCode === 0 ? ran.stdout.trim() : `Not posted: ${ran.stderr.slice(-200)}`
}

/** The user's own threads, from the file My work keeps. A look that is due is started and not waited for. */
let looking = false
async function ownWork($: EngineInterface, state: string): Promise<string[]> {
  const held = await $.fs.read(`${state}/work.json`).then(text => JSON.parse(String(text))).catch(() => ({}))
  if (!looking && !(Date.now() - Date.parse(held.at) < 600_000)) {
    looking = true
    void $.process.run([await python($), '-I', `${$.plugin.root}/skills/github-watch/events.py`, 'work'], { cwd: $.plugin.root, timeoutMs: 120_000 }).catch(() => undefined).finally(() => { looking = false })
  }
  return held.own ?? []
}

async function answer($: EngineInterface, request: Request) {
  try {
    // Polled while the page is in view: no note, no board reload.
    if (request.action === 'office') {
      const cfg = await config($)
      const own = await ownWork($, cfg.state)
      const seats = await office($, request.to)
      return { office: seats, jobs: await jobs($, await python($), cfg.state, seats), usage: await $.fs.read(`${cfg.state}/usage.json`).then(text => JSON.parse(String(text))).catch(() => ({})), racks: cfg.repos.map(repo => repo.split('/')[1] ?? repo), own }
    }
    // Read when one of the other tabs is open.
    if (request.action === 'desk' || request.action === 'work') {
      const ran = await $.process.run([await python($), '-I', `${$.plugin.root}/skills/github-watch/events.py`, request.action], { cwd: $.plugin.root })
      if (ran.exitCode !== 0) throw new Error(ran.stderr.slice(-200))
      return request.action === 'work' ? { work: JSON.parse(ran.stdout) } : { desk: JSON.parse(ran.stdout) }
    }
    if (request.action !== 'view') {
      await update($, note, () => 'Working…')
      const said = await (request.action === 'post' ? post($, request) : act($, request)).catch((err: unknown) => String(err))
      await update($, note, () => said)
    }
    const shown = await load($)
    await update($, view, () => shown)
    const rows = shown.rows.map(row => ({ ...row, mine: needsUser(row) }))
    return { view: { ...shown, rows }, note: await read($, note) }
  } catch (err) {
    return { error: String(err) }
  }
}

// The link and its server live as long as this load of the module.
let web: Promise<string> | undefined

/** Starts server.py, answers its requests until it exits, resolves with the link. */
async function serve($: EngineInterface): Promise<string> {
  const { token: child } = await $.process.open({ argv: [await python($), '-I', `${$.plugin.root}/server.py`], cwd: $.plugin.root })
  const out = lines($, child)
  const first = await out.next()
  if (first.done) throw new Error('server.py exited before printing its link')
  const { url } = JSON.parse(first.value) as { url: string }
  void (async () => {
    try {
      for await (const line of out) {
        const request = JSON.parse(line) as Request
        // Not awaited: one slow request, such as a message to a session that does not take it, must not hold up the others.
        void answer($, request)
          .then(reply => $.process.send({ token: child, text: `${JSON.stringify({ ...reply, n: request.n })}\n` }))
          .catch((err: unknown) => $.ui.toast(`session dispatcher page: ${String(err)}`))
      }
    } finally {
      web = undefined
    }
  })().catch((err: unknown) => $.ui.toast(`session dispatcher page: ${String(err)}`))
  return url
}

const linkLine = ($: EngineInterface) => {
  web ??= serve($)
  return web.then(
    url => `Browser: ${url}`,
    async (err: unknown) => {
      web = undefined
      return `No browser link: ${await why($, err)}`
    },
  )
}

/** Runs a button's job un-awaited: a press has a short budget, a start can take a minute. */
function press($: EngineInterface, job: () => Promise<string>) {
  void (async () => {
    await update($, note, () => 'Working…')
    const said = await job().catch((err: unknown) => String(err))
    await update($, note, () => said)
    await refresh($)
  })()
}

const tick = ($: EngineInterface) =>
  ensure($).catch((err: unknown) => $.ui.toast(`session dispatcher: ${String(err)}`))

/** Looks for new GitHub events and tells the dispatcher session, which runs the watcher. No model is used until there are some. */
async function watchGitHub($: EngineInterface) {
  const cfg = await config($)
  if (!cfg.watch || cfg.repos.length === 0) return
  const count = await newEvents($, await python($))
  if (count === 0) return
  const dispatcher = dispatcherOf(await agents($), cfg.folders)
  const sent = dispatcher?.sessionId
    ? await $.session.send({
        to: { sessionId: dispatcher.sessionId },
        text: `Session Dispatcher: ${count} new GitHub event${count === 1 ? '' : 's'}. Run the github-watch skill. (This is not approval to push, post, comment or merge.)`,
      })
    : undefined
  if (!sent?.isDelivered) await $.ui.toast(`${count} new GitHub event${count === 1 ? '' : 's'}: run /${NAME}:github-watch`)
}

const watchTick = ($: EngineInterface) =>
  watchGitHub($).catch((err: unknown) => $.ui.toast(`session dispatcher: GitHub watch: ${String(err)}`))

const studyTick = ($: EngineInterface) =>
  python($).then(py => study($, py)).catch((err: unknown) => $.ui.toast(`session dispatcher: study: ${String(err)}`))

export const register: Register = (on, given) => {
  options = given
  forgetPython()
  // Runs only while the pane is open.
  let timer: { cancel: () => void } | undefined
  let state = ''  // set in a session of a project folder
  guard(on, NAME)

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: NAME,
      description: 'Session dispatcher: board pane and browser link. "on" starts it, "off" stops it',
    })
    // A changed option reloads the plugin and lands here: a running dispatcher must see it.
    const cfg = await config($)
    await share($, cfg).catch((err: unknown) => $.ui.toast(`session dispatcher: ${String(err)}`))
    if (within(cfg.folders, e.cwd)) {
      $.clock.after(5000, () => void watchTick($))
      $.clock.every(WATCH_MS, () => void watchTick($))
      if (cfg.study) $.clock.every(WATCH_MS, () => void studyTick($))
      state = cfg.state
      $.clock.after(1000, () => void tick($))
      $.clock.every(HOUR, () => void tick($))
    }
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    if (state && e.rateLimits.length > 0) await noteUsage($, state, e.rateLimits)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: NAME }, async ($, e) => {
    const arg = e.args.trim()
    if (arg === 'off') return { text: `Session dispatcher off. Stopped ${await turnOff($)}.` }
    if (arg === 'on')
      // Answer with the reason: a thrown hook is dropped and the user sees nothing.
      return { text: await turnOn($).then(said => `Dispatcher: ${said}.`, (err: unknown) => String(err)) }
    const cfg = await config($)
    // A thrown hook shows nothing at all: answer with the reason.
    const failed = await share($, cfg).then(() => '', (err: unknown) => why($, err))
    if (failed) return { text: failed }
    const setup = await unready($, cfg)
    await refresh($)
    const opened = await $.ui.open({ id: NAME, title: 'Session Dispatcher' })
    if (opened.isPlaced) {
      timer?.cancel()
      timer = $.clock.every(REFRESH_MS, () => void refresh($))
      return { text: `Dispatcher pane opened.\n${await linkLine($)}${setup && `\n${setup}`}` }
    }
    const board = await $.fs.read(`${cfg.state}/board.md`).then(String, () => 'No board yet.')
    const status = (await $.store.get('on')) !== true ? 'off' : (await running($)).length > 0 ? 'running' : 'not running'
    const link = await linkLine($)
    return { text: `Dispatcher: ${status}\n${link}\n${setup && `${setup}\n`}(No pane here: ${opened.reason})\n\n${board}` }
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === NAME) timer?.cancel()
    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: NAME }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const shown = await read($, view)
    const said = await read($, note)
    if (!shown) return <Text dimColor>{said || 'Loading…'}</Text>
    const ask = (row: BoardRow) =>
      press($, async () => {
        const filled = await $.prompt.fill({
          text: `Board item "${row.item}" (session ${row.session}; ${row.needs}): `,
          mode: 'append',
        })
        return filled.isFilled ? 'Added to your prompt.' : 'No prompt box to fill here.'
      })

    return (
      <Box flexDirection="column" gap={1}>
        <Box gap={1}>
          <Text bold>Background dispatcher {shown.status}</Text>
          {shown.status === 'off' ? (
            <Button key="on" label="Turn on" onPress={() => press($, () => act($, { action: 'on' }))} />
          ) : (
            <Button key="off" label="Turn off" onPress={() => press($, () => act($, { action: 'off' }))} />
          )}
          {shown.dispatcher && (
            <Button key="pass" label="Run pass now" onPress={() => press($, () => act($, { action: 'pass' }))} />
          )}
          {shown.canOpen && (
            <Button key="new" label="New session" onPress={() => press($, () => act($, { action: 'new' }))} />
          )}
          <Button key="refresh" label="Refresh" onPress={() => press($, () => act($, { action: 'view' }))} />
        </Box>
        {shown.setup !== '' && <Text>{shown.setup}</Text>}
        {said !== '' && <Text dimColor>{said}</Text>}
        <Box flexDirection="column">
          <Text bold>{shown.heading}</Text>
          {shown.raw !== '' && <Text>{shown.raw}</Text>}
          {shown.rows.map((row, i) => (
            <Box gap={1}>
              {needsUser(row) && <Button key={`ask-${i}`} label="Handle here" onPress={() => ask(row)} />}
              <Text dimColor={!needsUser(row)}>
                {row.session} [{row.status}] {row.item}: {row.needs}
              </Text>
            </Box>
          ))}
        </Box>
        <Box flexDirection="column">
          <Text bold>Sessions</Text>
          {shown.sessions.map(one => (
            <Text>{one.status} {one.name}</Text>
          ))}
        </Box>
        <Box flexDirection="column">
          <Text bold>{shown.claimsRead ? `Open claims (${shown.claims.length})` : 'claims.md did not parse'}</Text>
          {shown.claims.map(claim => (
            <Text>{claim.item}: {claim.session}, {claim.status}</Text>
          ))}
        </Box>
        <Text dimColor>{shown.queue}</Text>
      </Box>
    )
  })
}
