export type BoardRow = { session: string; status: string; item: string; needs: string }

export type Step = { time: string; kind: 'prompt' | 'text' | 'tool'; text: string; running: boolean }

export type View = {
  status: 'running' | 'not running' | 'off'
  rows: BoardRow[]
  /** The board file as written, shown when its table does not parse. */
  raw: string
  heading: string
  queue: string
  claimsRead: boolean
  claims: { item: string; session: string; status: string }[]
  sessions: { id: string; name: string; status: string; waitingFor: string; cwd: string }[]
  /** Who a pass or a request goes to: the background one, else the single `Dispatcher` window. */
  dispatcher: { id: string; kind: string } | null
  /** What is missing from the configuration, or empty. */
  setup: string
  repos: string[]
  canOpen: boolean
}

declare module 'claude-code' {
  interface PluginState {
    'session-dispatcher': { view: Shaped<View | null>; note: Shaped<string> }
  }
}

/** The files of one pull request or issue, on their way to the session or subagent `to`. */
export type Job = { thread: string; title: string; files: string[]; more: number; at: string; to: string; who: string; /** Whose work it is, and that person's place in the list of colours; -1: unknown. */ by: string; shirt: number }
