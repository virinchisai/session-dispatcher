"""Localhost page for the dispatcher mod. Holds no logic: each request goes to the mod over stdio."""
import json
import os
import queue
import secrets
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = secrets.token_urlsafe(16)
ACTIONS = ('view', 'on', 'off', 'pass', 'new', 'send', 'activity')
FIELDS = {'send': ('to', 'text'), 'activity': ('to',)}  # what each needs in its body
MAX_BODY = 8192
PIPE = threading.Lock()
REPLIES = queue.Queue()

PAGE = r"""<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Session Dispatcher</title>
<style>
  :root { color-scheme: light dark; background: Canvas; color: CanvasText }
  body { font: 14px system-ui, sans-serif; max-width: 1040px; margin: 24px auto; padding: 0 16px }
  table { border-collapse: collapse; width: 100% }
  td, th { border-bottom: 1px solid #8884; padding: 6px 8px; text-align: left; vertical-align: top }
  button { font: inherit; padding: 4px 12px; margin: 0 6px 4px 0; cursor: pointer }
  pre { white-space: pre-wrap }
  .dim { opacity: .55 }
  #find { display: flex; gap: 16px; align-items: center; flex-wrap: wrap }
  input[type=search] { font: inherit; padding: 4px 8px; min-width: 280px }
  dialog { width: min(560px, 90vw) }
  #watch { width: min(820px, 92vw); max-height: 82vh; padding-top: 0 }
  #watchbar { position: sticky; top: 0; background: Canvas; display: flex; justify-content: space-between; align-items: center; gap: 12px }
  #steps li { margin: 4px 0; overflow-wrap: anywhere }
  .tool { font-family: ui-monospace, monospace; font-size: 12px }
  .running { font-weight: 600 }
  textarea, select { font: inherit; width: 100%; box-sizing: border-box; margin: 4px 0 12px }
</style>
<h1 id="state">Loading...</h1>
<div id="buttons"></div>
<p id="note" role="status"></p>
<div id="find">
  <input id="filter" type="search" placeholder="Filter board and claims" aria-label="Filter board and claims">
  <label><input id="mine" type="checkbox"> Needs me only (board)</label>
</div>
<div id="body"></div>
<dialog id="compose">
  <form>
    <label for="to">To</label>
    <select id="to" required></select>
    <label for="text">Message</label>
    <textarea id="text" rows="5" maxlength="2000" required></textarea>
    <p id="said" role="status"></p>
    <p class="dim">Sent as a message. It is not approval to push, post or merge.</p>
    <button id="send">Send</button>
    <button id="cancel" type="button">Cancel</button>
  </form>
</dialog>
<dialog id="watch">
  <div id="watchbar"><h2 id="watching"></h2><button id="close" type="button">Close</button></div>
  <div id="agents"></div>
  <p class="dim">Newest first. Refreshes every 3 seconds.</p>
  <ul id="steps"></ul>
</dialog>
<dialog id="sure">
  <p>Your Dispatcher window is already dispatching. Two dispatchers can assign the same item twice.</p>
  <button id="yes" type="button">Turn on anyway</button>
  <button id="no" type="button">Cancel</button>
</dialog>
<script>
const token = location.hash.slice(1)
const at = id => document.getElementById(id)
let view = null
let busy = 0

// DOM nodes and textContent only: board text can carry other people's PR titles.
function el(tag, text) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = text
  return node
}
function button(label, onclick) {
  const node = el('button', label)
  node.type = 'button'
  node.onclick = onclick
  return node
}
// "api#12" picks the configured repo called api (or ending -api); a bare #12 needs exactly one repo.
function repoFor(word) {
  const repos = view.repos
  const named = word && repos.find(repo => {
    const name = repo.split('/').pop().toLowerCase()
    return name === word.toLowerCase() || name.split('-').pop() === word.toLowerCase()
  })
  if (named) return { repo: named, named: true }
  return { repo: repos.length === 1 ? repos[0] : undefined, named: false }
}
function linked(text) {
  const node = el('span')
  let last = 0
  for (const found of text.matchAll(/(?:([\w.-]+)\s*)?#(\d+)/g)) {
    const { repo, named } = repoFor(found[1])
    if (!repo) continue
    const start = named ? found.index : found.index + found[0].lastIndexOf('#')
    const end = found.index + found[0].length
    const link = el('a', text.slice(start, end))
    link.href = `https://github.com/${repo}/issues/${found[2]}`
    link.target = '_blank'
    link.rel = 'noreferrer'
    // Inside the VS Code panel a new tab is blocked: hand the link to the frame's owner.
    if (window.parent !== window) {
      link.onclick = event => {
        event.preventDefault()
        window.parent.postMessage({ open: link.href }, '*')
      }
    }
    node.append(text.slice(last, start), link)
    last = end
  }
  node.append(text.slice(last))
  return node
}
function row(cells, tag = 'td') {
  const line = el('tr')
  for (const cell of cells) {
    const box = el(tag)
    box.append(...[].concat(cell))
    line.append(box)
  }
  return line
}
function table(title, head, lines) {
  const node = el('table')
  node.append(row(head, 'th'), ...lines)
  return [el('h2', title), node]
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text)
    at('note').textContent = 'Copied.'
  } catch {
    at('note').textContent = 'Copy this: ' + text
  }
}

// "1 [388df4]" on the board is session "1". Unsure means the dispatcher.
function targetFor(ref) {
  const name = ref.replace(/\s*\[.*\]$/, '')
  const found = view.sessions.filter(one => one.name === name)
  return found.length === 1 ? found[0].id : view.dispatcher?.id
}
function compose(to, text) {
  at('to').replaceChildren(...view.sessions.map(one => {
    const option = el('option', `${one.name} (${one.status})`)
    option.value = one.id
    return option
  }))
  at('to').value = to || view.dispatcher?.id || ''  // never guess a recipient
  at('text').value = text
  at('said').textContent = ''
  at('compose').showModal()
  at('text').focus()
}
function toDispatcher(label, text) {
  const node = button(label, () => compose(view.dispatcher.id, text))
  node.disabled = !view.dispatcher
  return node
}

function filter() {
  const word = at('filter').value.toLowerCase()
  const mine = at('mine').checked
  for (const line of document.querySelectorAll('[data-find]')) {
    line.hidden = !line.dataset.find.toLowerCase().includes(word) || (mine && line.dataset.mine === 'false')
  }
}

function draw({ view: next, note, error }) {
  if (error) { at('note').textContent = error; return }
  view = next
  at('state').textContent = 'Background dispatcher ' + view.status
  const press = action => () => call(action, true)
  const turnOn = () => {
    if (view.dispatcher?.kind === 'interactive') at('sure').showModal()
    else call('on', true)
  }
  at('buttons').replaceChildren(
    view.status === 'off' ? button('Turn on', turnOn) : button('Turn off', press('off')),
    ...(view.dispatcher ? [button('Run pass now', press('pass'))] : []),
    ...(view.canOpen ? [button('New session', press('new'))] : []),
    button('Refresh', press('view')),
  )
  at('note').textContent = view.setup || note

  const board = view.rows.map(one => {
    const acts = one.mine
      ? [
          button('Answer', () => compose(targetFor(one.session), `About "${one.item}": `)),
          button('Copy', () => copy(`Board item "${one.item}" (session ${one.session}; ${one.needs}): `)),
        ]
      : []
    const line = row([one.session, one.status, linked(one.item), one.needs, acts])
    line.dataset.find = `${one.session} ${one.status} ${one.item} ${one.needs}`
    line.dataset.mine = one.mine
    if (!one.mine) line.className = 'dim'
    return line
  })
  const sessions = view.sessions.map(one => row([
    one.name,
    one.waitingFor ? `${one.status}: ${one.waitingFor}` : one.status,
    [
      button('Watch', () => watch(one.id)),
      button('Message', () => compose(one.id, '')),
      toDispatcher('Give work', `Give session "${one.name}" its next items.`),
    ],
  ]))
  const claims = view.claims.map(one => {
    const line = row([linked(one.item), one.session, one.status, [
      toDispatcher('Reassign', `Reassign "${one.item}" (now with ${one.session}) to: `),
      toDispatcher('Drop', `Drop the claim "${one.item}" (${one.session}).`),
    ]])
    line.dataset.find = `${one.item} ${one.session} ${one.status}`
    return line
  })
  at('body').replaceChildren(
    ...table(view.heading, ['Session', 'Status', 'Item', 'Needs you', ''], board),
    ...(view.raw ? [el('pre', view.raw)] : []),
    ...table('Sessions', ['Name', 'Status', ''], sessions),
    ...(view.claimsRead
      ? table(`Open claims (${view.claims.length})`, ['Item', 'Session', 'Status', ''], claims)
      : [el('p', 'claims.md did not parse')]),
    el('p', view.queue),
  )
  filter()
}

async function call(action, pressed, body) {
  if (busy && !pressed) return  // only a poll is skipped; a click waits its turn
  busy++
  if (pressed) {
    at('note').textContent = 'Working...'
    for (const node of at('buttons').children) node.disabled = true
  }
  try {
    const res = await fetch('/' + action, {
      method: 'POST',
      headers: { 'X-Token': token },
      body: body && JSON.stringify(body),
    })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const data = await res.json()
    draw(data)
    return data
  } catch (err) {
    at('note').textContent = `Not reachable (${err.message}). Keep the session open, or run /dispatcher again.`
    for (const node of at('buttons').children) node.disabled = false
  } finally {
    busy--
  }
}

let turn = 0  // bumping it ends the running watch loop
function show(activity) {
  if (activity.error) {
    at('watching').textContent = activity.error
    at('agents').replaceChildren()
    at('steps').replaceChildren()
    return
  }
  const state = activity.waitingFor ? 'waiting on ' + activity.waitingFor : activity.status
  at('watching').textContent = `${activity.name}: ${state}`
  at('agents').replaceChildren(...activity.agents.map(one => el('p', `Subagent "${one.name}": ${one.last}`)))
  at('steps').replaceChildren(...activity.steps.slice().reverse().map(step => {
    const when = step.time ? new Date(step.time).toLocaleTimeString() + ' ' : ''
    const who = step.kind === 'prompt' ? 'asked: ' : step.running ? 'running: ' : ''
    const line = el('li', when + who + step.text)
    line.className = step.running ? 'tool running' : step.kind === 'tool' ? 'tool dim' : ''
    return line
  }))
}
async function watch(id) {
  const mine = ++turn
  show({ name: 'Loading', status: '...', agents: [], steps: [] })
  at('watch').showModal()
  at('watch').scrollTop = 0
  while (mine === turn) {
    try {
      const res = await fetch('/activity', {
        method: 'POST',
        headers: { 'X-Token': token },
        body: JSON.stringify({ to: id }),
      })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const data = await res.json()
      if (mine === turn) show(data.activity ?? data)
    } catch (err) {
      if (mine === turn) at('watching').textContent = `Not reachable (${err.message}).`
    }
    await new Promise(done => setTimeout(done, 3000))
  }
}

at('close').onclick = () => at('watch').close()
at('watch').onclose = () => { turn++ }
at('yes').onclick = () => { at('sure').close(); call('on', true) }
at('no').onclick = () => at('sure').close()
at('filter').oninput = filter
at('mine').onchange = filter
at('cancel').onclick = () => at('compose').close()
at('compose').querySelector('form').onsubmit = async event => {
  event.preventDefault()
  const text = at('text').value.trim()
  if (!text) return
  at('send').disabled = true
  const data = await call('send', true, { to: at('to').value, text })
  at('send').disabled = false
  // The dialog stays open, text and all, unless the message left.
  if (data?.note?.startsWith('Queued')) at('compose').close()
  else at('said').textContent = data?.note ?? data?.error ?? at('note').textContent
}
call('view')
setInterval(() => { if (!document.hidden) call('view') }, 30000)
</script>
"""


def read_replies():
    for line in sys.stdin:
        REPLIES.put(line)
    os._exit(0)  # the mod is gone


def ask(request):
    """One request line out, one reply line back."""
    with PIPE:
        print(json.dumps(request), flush=True)
        return REPLIES.get()


class Handler(BaseHTTPRequestHandler):
    timeout = 10

    def log_message(self, *args):
        pass

    def local(self):
        # A rebound DNS name reaches 127.0.0.1 but carries its own Host.
        return self.headers.get('Host') == f'127.0.0.1:{self.server.server_address[1]}'

    def reply(self, code, kind, text):
        body = text.encode()
        self.send_response(code)
        self.send_header('Content-Type', f'{kind}; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self.local():
            return self.reply(403, 'text/plain', 'forbidden')
        if self.path != '/':
            return self.reply(404, 'text/plain', 'not found')
        self.reply(200, 'text/html', PAGE)

    def do_POST(self):
        # The custom header forces a preflight from other sites, which gets no CORS answer.
        token = self.headers.get('X-Token', '')
        if not self.local() or not secrets.compare_digest(token.encode(), TOKEN.encode()):
            return self.reply(403, 'text/plain', 'forbidden')
        action = self.path[1:]
        if action not in ACTIONS:
            return self.reply(404, 'text/plain', 'not found')
        request = {'action': action}
        if action in FIELDS:
            try:
                length = int(self.headers.get('Content-Length', '0'))
                body = self.rfile.read(max(0, min(length, 65536)))
                if length > MAX_BODY:
                    raise ValueError('too long')
                data = json.loads(body)
                for key in FIELDS[action]:
                    request[key] = data[key]
                    if not isinstance(request[key], str):
                        raise ValueError('not text')
            except (ValueError, KeyError, TypeError):
                return self.reply(400, 'text/plain', 'bad request')
        self.reply(200, 'application/json', ask(request))


def main():
    sys.stdin.reconfigure(encoding='utf-8')
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=read_replies, daemon=True).start()
    # The token rides in the fragment, which the browser never sends in a request line.
    print(json.dumps({'url': f'http://127.0.0.1:{server.server_address[1]}/#{TOKEN}'}), flush=True)
    server.serve_forever()


if __name__ == '__main__':
    main()
