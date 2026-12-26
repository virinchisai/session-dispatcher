// What github-watch needs from the plugin: a timer that looks for events, a guard on its agents, and their drafts.
import type { EngineInterface, Register } from 'claude-code'

import type { Job } from '../types'
import { python } from './python'

const AGENTS = ['reviewer', 'investigator', 'advisor', 'doctor', 'patcher']
// events.py looks for gh in the same places. shortcut: a gh installed elsewhere works only as plain `gh`.
const GH_AT = ['gh', '/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh']
export const WATCH_MS = 5 * 60_000

/** The words of each command in a pipe, or undefined if the shell would do anything beyond running them. */
function pipe(command: string): string[][] | undefined {
  const parts: string[][] = [[]]
  let word: string | undefined
  let quote = ''
  for (let i = 0; i < command.length; i++) {
    const c = command[i] as string
    if (quote) {
      if (c === quote) quote = ''
      else if (quote === '"' && /[$`\\]/.test(c)) return undefined
      else word += c
    } else if (c === "'" || c === '"') {
      quote = c
      word ??= ''
    } else if (c === '|') {
      if (word !== undefined) parts.at(-1)?.push(word)
      word = undefined
      parts.push([])
    } else if (/[ \t]/.test(c)) {
      if (word !== undefined) parts.at(-1)?.push(word)
      word = undefined
    } else if (/[;&<>()$`\\\n\r{}*?[\]~#!=]/.test(c) && !(c === '=' && word) && !(c === '?' && word)) return undefined
    else word = (word ?? '') + c
  }
  if (quote) return undefined
  if (word !== undefined) parts.at(-1)?.push(word)
  return parts.every(part => part.length > 0) ? parts : undefined
}

const GH: Record<string, string[]> = {
  pr: ['view', 'diff', 'checks', 'list'],
  issue: ['view', 'list'],
  run: ['view', 'list'],
  repo: ['view'],
  search: ['prs', 'issues', 'code', 'commits'],
}
// The flags each git command may have, long ones in full: git also takes `--op=sh` for `--open-files-in-pager` and `-nOsh` for `-O`, which runs sh.
const flags = (short: string, long: string) => new RegExp(`^-(?:${short}|-(?:${long})(?:=.*)?)$`)
const HISTORY = flags(
  '[puswbWRzrtmcgiEFPaq]+|[MCB][\\d%]*|[nUl]\\d*|\\d+|[SGL].*',
  'oneline|stat|numstat|shortstat|name-only|name-status|patch|no-patch|unified|raw|summary|check|exit-code|quiet|cc|' +
    'format|pretty|abbrev|abbrev-commit|date|decorate|graph|color|no-color|color-words|word-diff|' +
    'all|branches|tags|remotes|not|max-count|skip|reverse|first-parent|merges|no-merges|follow|topo-order|date-order|left-right|cherry-pick|cherry-mark|ancestry-path|boundary|walk-reflogs|' +
    'grep|author|committer|since|until|after|before|regexp-ignore-case|all-match|invert-grep|pickaxe-regex|fixed-strings|extended-regexp|perl-regexp|' +
    'diff-filter|find-renames|find-copies|no-renames|ignore-all-space|ignore-space-change|ignore-blank-lines|cached|staged|merge-base|no-index|relative|function-context|no-ext-diff|no-textconv',
)
const GIT: Record<string, RegExp> = {
  log: HISTORY,
  show: HISTORY,
  diff: HISTORY,
  grep: flags(
    '(?=.)[ivwnlLcEFGPhHIaoqzpWr]*(?:[ABCm]?\\d*|e.*)',
    'cached|untracked|no-index|ignore-case|word-regexp|invert-match|line-number|column|files-with-matches|files-without-match|name-only|count|only-matching|' +
      'extended-regexp|basic-regexp|perl-regexp|fixed-strings|full-name|max-depth|max-count|context|after-context|before-context|function-context|show-function|' +
      'break|heading|color|no-color|all-match|and|or|not|quiet|no-textconv',
  ),
  blame: flags('[wsefnltcpkb]+|[MC]\\d*|L.*', 'porcelain|line-porcelain|incremental|show-email|show-name|show-number|reverse|first-parent|since|date|abbrev|ignore-rev|root'),
  status: flags('[sbzv]+|u(?:no|normal|all)?', 'short|branch|porcelain|untracked-files|ignored|long'),
  'ls-files': flags('[comdiskzt]+', 'cached|others|modified|deleted|ignored|stage|unmerged|exclude|exclude-standard|error-unmatch|full-name'),
  'ls-tree': flags('[rtdlz]+', 'name-only|name-status|full-tree|full-name|long|abbrev'),
  'merge-base': flags('a', 'all|octopus|independent|is-ancestor|fork-point'),
  'rev-parse': flags('q', 'verify|quiet|short|abbrev-ref|show-toplevel|show-prefix|git-dir|git-common-dir|is-inside-work-tree|symbolic|symbolic-full-name'),
}

/** `gh` can be sent to another host by a URL, `git@host:` or HOST/OWNER/REPO. */
const elsewhere = (arg: string) =>
  (/:\/\//.test(arg) && !/^https:\/\/github\.com\//.test(arg)) || /^\S+@\S+:/.test(arg) || /^(-\w*R=?|--repo=)?[^\s/]+\/[^\s/]+\/[^\s/]+$/.test(arg)

function readsOnly([name = '', ...args]: string[]): boolean {
  if (GH_AT.includes(name)) {
    const [group = '', verb = ''] = args
    // `gh api` sends a GET unless it is given a method, a field or a body, and takes a full URL to any host.
    if (group === 'api') {
      return !args.some(arg => /^-[^-]*[XfF]/.test(arg) || /^--(method|field|raw-field|input|hostname)\b/.test(arg) || /graphql|:\/\//.test(arg))
    }
    return GH[group]?.includes(verb) === true && !args.some(arg => /^(--web|-w)$/.test(arg) || elsewhere(arg))
  }
  if (name === 'git') {
    const [sub = '', ...rest] = args[0] === '-C' ? args.slice(2) : args
    // Every dash word is checked, after `--` too: in `git grep -e -- -Osh x` the `--` is the pattern and -Osh still runs sh.
    return Object.hasOwn(GIT, sub) && rest.every(arg => !arg.startsWith('-') || arg === '--' || GIT[sub]?.test(arg) === true)
  }
  if (name === 'sed') return args[0] === '-n' && /^\d+(,\+?\d+)?p$/.test(args[1] ?? '') && !args.slice(2).some(arg => arg.startsWith('-'))
  if (name === 'base64') return args.length === 1 && /^(-d|-D|--decode)$/.test(args[0] ?? '')
  return ['grep', 'head', 'tail', 'wc', 'cut', 'jq', 'cat', 'ls'].includes(name)
}

/** True only for commands known to read. A list of what is allowed: a list of what is not would miss a spelling. */
export const isRead = (command: string) => pipe(command.trim())?.every(readsOnly) === true

/** Where `git -C` is sent. git runs what the settings it finds there name, so it must be the user's own clone. */
export const gitFolders = (command: string) =>
  (pipe(command.trim()) ?? []).filter(([name, flag]) => name === 'git' && flag === '-C').map(part => part[2] ?? '')

async function roleOf($: EngineInterface, plugin: string, id: string) {
  const type = (await $.agent.list()).find(one => one.id === id)?.type ?? ''
  return AGENTS.find(name => type === `${plugin}:${name}`)
}

async function says($: EngineInterface, python: string, question: 'inside' | 'checkout', path: string) {
  const ran = await $.process.run([python, '-I', `${$.plugin.root}/skills/github-watch/events.py`, question, path], { cwd: $.plugin.root })
  return ran.exitCode === 0 && ran.stdout.trim() === 'yes'
}

export const runsPost = (command: string) => /\bhooks\b[\s\S]*\bpost\.py\b|\bevents\.(post\w*|review|comment|as_user)\b|\bpost_by_hand\b|\bimport post\b|\bfrom events import\b/i.test(command)

/** The agents of github-watch can read and nothing else, whatever the permission mode. The patcher can also edit in its own checkout. */
export function guard(on: Parameters<Register>[0], plugin: string) {
  on('tool.call', async ($, e, next) => {
    // Posting a draft is the user's two presses on the page: no session or agent runs it.
    if (['Bash', 'PowerShell'].includes(e.tool) && runsPost(String((e as { command?: unknown }).command))) return { deny: 'Only the Drafts tab posts a draft, after the user confirms it there.' }
    if (!e.agentId || ['Read', 'Grep', 'Glob'].includes(e.tool)) return next(e)
    const role = await roleOf($, plugin, e.agentId)
    if (!role) return next(e)
    const { command = '', file_path = '' } = e as { command?: unknown; file_path?: unknown }
    if (role === 'patcher' && ['Edit', 'Write'].includes(e.tool)) {
      return (await says($, await python($), 'inside', String(file_path))) ? next(e) : { deny: 'The patcher edits only inside the worktree it was given, and no .git, .claude or .vscode there.' }
    }
    if (e.tool === 'Bash' && isRead(String(command))) {
      for (const folder of gitFolders(String(command))) {
        if (!(await says($, await python($), 'checkout', folder))) return { deny: `git -C takes the full path of a clone in the project folders, not ${folder}` }
      }
      return next(e)
    }
    return { deny: 'This agent only reads. Allowed: gh and git read commands, grep, sed -n A,Bp, head, tail, jq, joined by | only. No -X, -f or full URL with gh api (use gh search code). Put patterns in single quotes.' }
  }).catch(($, e, next) => (e.agentId && !next.called ? { deny: 'The read-only check failed.' } : next(e)))
}

/** Looks for new events. Returns how many wait if the watcher should be told now, else 0. */
export async function newEvents($: EngineInterface, python: string): Promise<number> {
  const ran = await $.process.run(
    [python, '-I', `${$.plugin.root}/skills/github-watch/events.py`, 'scan', '--every', String(WATCH_MS / 1000 - 30)],
    { cwd: $.plugin.root, timeoutMs: 120_000 },
  )
  if (ran.exitCode !== 0) throw new Error(ran.stderr.slice(-200))
  const said = JSON.parse(ran.stdout) as { new?: number; ping?: boolean; error?: string }
  if (said.error) throw new Error(said.error)
  return said.ping ? (said.new ?? 0) : 0
}

/** The last reading of the account's limits: the newest at the top, and one for each account and app in `accounts`. */
export async function noteUsage($: EngineInterface, state: string, limits: readonly { kind: string; percentUsed: number }[]) {
  const used = Object.fromEntries(limits.map(one => [one.kind, one.percentUsed]))
  const at = new Date(await $.clock.now()).toISOString().replace(/\.\d+/, '')
  const app = String((await $.env.get('CLAUDE_CODE_ENTRYPOINT').catch(() => '')) ?? '')
  const who = await $.session.identity().then(one => one.email ?? one.accountId?.slice(0, 8) ?? one.kind ?? 'unknown account').catch(() => 'unknown account')
  const name = `${app.includes('vscode') ? 'VS Code' : app.includes('desktop') ? 'Claude app' : 'Terminal'} · ${who.split('@')[0]}`
  const held = await $.fs.read(`${state}/usage.json`).then(text => JSON.parse(String(text))).catch(() => ({}))
  await $.fs.write(`${state}/usage.json`, JSON.stringify({ ...used, at, accounts: { ...held?.accounts, [name]: { ...used, at } } }))
}

/** Lets one free agent study. events.py holds the limits, so several open sessions cannot exceed them together. */
export async function study($: EngineInterface, python: string) {
  const ran = await $.process.run([python, '-I', `${$.plugin.root}/skills/github-watch/events.py`, 'study'], { cwd: $.plugin.root, timeoutMs: 330_000 })
  if (ran.exitCode !== 0) throw new Error(ran.stderr.slice(-200))
  const said = JSON.parse(ran.stdout) as { lesson?: number; agent?: string }
  if (said.lesson) await $.ui.toast(`The ${said.agent} proposes lesson ${said.lesson}: see the Learning tab`)
}

export async function setStudy($: EngineInterface, python: string, to = '') {
  const ran = await $.process.run([python, '-I', `${$.plugin.root}/skills/github-watch/events.py`, 'study', to === 'on' ? 'on' : 'off'], { cwd: $.plugin.root })
  if (ran.exitCode !== 0) throw new Error(ran.stderr.slice(-200))
  return to === 'on' ? 'Free agents may study.' : 'Studying is off.'
}

type Event = { thread: string; state: string; agent: string; title: string }

/** Drafts that wait for the user, as board rows. */
export function draftRows(events: string, plugin: string) {
  const waiting = new Map<string, Event>()
  try {
    for (const one of Object.values((JSON.parse(events || '{}') as { events?: Record<string, Event> }).events ?? {})) {
      if (one.state === 'draft') waiting.set(one.thread, one)
    }
  } catch {
    return [{ session: 'github-watch', status: 'broken', item: 'events.json does not parse', needs: 'yes: look at the file' }]
  }
  return [...waiting.values()].map(one => ({
    session: one.agent,
    status: 'draft ready',
    item: `${one.thread} ${one.title}`,
    needs: `yes: run /${plugin}:github-watch list, then say post, change or drop`,
  }))
}

type Held = { files: string[]; more: number; at: string; by?: string }
type Seat = { id: string; name: string; agents: { id: string; name: string }[] }

/** Open rows of claims.md: what is claimed, and by which session. */
export const openClaims = (claims: string) =>
  claims
    .split('\n')
    .map(row => row.split('|').map(cell => cell.trim()))
    .filter(cells => cells.length === 6 && /#\d/.test(cells[1] ?? '') && /^(open|draft ready)$/.test(cells[4] ?? ''))
    .map(cells => ({ item: cells[1] ?? '', session: cells[2] ?? '' }))

/** `Web#3 re-check` is about `acme-Web#3`. */
function isAbout(item: string, thread: string) {
  const [, word = '', number] = /([\w.-]*)\s*#(\d+)/.exec(item.toLowerCase()) ?? []
  const [name = '', wanted] = thread.toLowerCase().split('#')
  return number === wanted && (word === '' || word === name || name.endsWith(`-${word}`))
}

let claimsSeen: Set<string> | undefined

/** The files of each recent item and who has it now, for the courier on the page. */
export async function jobs($: EngineInterface, python: string, state: string, seats: Seat[]): Promise<Job[]> {
  const file = (name: string) => $.fs.read(`${state}/${name}`).then(String, () => '')
  const [ledger, text] = await Promise.all([file('events.json'), file('claims.md')])
  const claims = openClaims(text)
  // Claims from before the page was opened are not new; each later one is looked up once.
  const fresh = claimsSeen ? claims.filter(one => !claimsSeen?.has(one.item)) : []
  claimsSeen = new Set(claims.map(one => one.item))
  if (fresh.length) {
    void $.process
      .run([python, '-I', `${$.plugin.root}/skills/github-watch/events.py`, 'files', ...fresh.slice(0, 5).map(one => one.item)], { cwd: $.plugin.root, timeoutMs: 60_000 })
      .catch(() => undefined)
  }
  return match(ledger, claims, seats)
}

/** Every item with looked-up files, and who has it: the agent named after it, else the session that claimed it. */
export function match(ledger: string, claims: ReturnType<typeof openClaims>, seats: Seat[]): Job[] {
  let book: { files?: Record<string, Held>; events?: Record<string, Event>; people?: string[] } = {}
  try {
    book = JSON.parse(ledger || '{}')
  } catch {}
  const events = Object.values(book.events ?? {})
  return Object.entries(book.files ?? {}).map(([thread, held]) => {
    const title = events.find(one => one.thread === thread)?.title ?? ''
    const job = { thread, title, files: held.files, more: held.more, at: held.at, by: held.by ?? '', shirt: (book.people ?? []).indexOf(held.by ?? '') }
    for (const seat of seats) {
      const agent = seat.agents.find(one => one.name.split(/[^\w.#-]+/).includes(thread))
      if (agent) return { ...job, to: `${seat.id} ${agent.id}`, who: agent.name }
    }
    const claim = claims.find(one => isAbout(one.item, thread))
    const short = /\[([\w-]{4,})\]/.exec(claim?.session ?? '')?.[1]
    const seat = claim && seats.find(one => (short ? one.id.startsWith(short) : one.name === claim.session))
    return { ...job, to: seat?.id ?? '', who: seat?.name ?? '' }
  })
}
