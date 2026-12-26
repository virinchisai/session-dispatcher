// A window onto the session-dispatcher plugin's page. It holds a headless Claude Code session open,
// which serves the page; all logic stays in the plugin.
const vscode = require('vscode')
const { execFile, spawn } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const LINK = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+$/
const INSTALL = 'Install the Claude Code plugin first: /plugin marketplace add virinchisai/session-dispatcher, then /plugin install session-dispatcher@session-dispatcher.'

let panel
let child

function stop() {
  const old = child
  child = undefined
  // A claude.cmd runs under a shell, which kill() alone would end without ending claude: closing its input does.
  old?.stdin?.end()
  old?.kill()
}

/** The command and whether it needs a shell: an npm install on Windows is claude.cmd, which Node starts no other way. */
function findClaude(set, platform = process.platform, env = process.env, home = os.homedir(), exists = fs.existsSync) {
  const win = platform === 'win32'
  let claude = set
  if (!claude) {
    const names = win ? ['claude.exe', 'claude.cmd'] : ['claude']
    const places = [path.join(home, '.local', 'bin'), ...(win ? String(env.Path ?? env.PATH ?? '').split(';').filter(Boolean) : [])]
    claude = places.flatMap(place => names.map(name => path.join(place, name))).find(exists) ?? names[0]
  }
  const shell = win && /\.(cmd|bat)$/i.test(claude)
  // The arguments given with a shell are our own constants; only the path needs quotes.
  return { claude: shell ? `"${claude}"` : claude, shell }
}

function show(body, script = '') {
  if (!panel) return
  const nonce = crypto.randomBytes(16).toString('base64')
  panel.webview.html = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; frame-src http://127.0.0.1:* http://localhost:*; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<style>html,body{margin:0;padding:0;height:100%}iframe{border:0;width:100%;height:100vh;display:block}
.msg{padding:16px}
/* The framed page takes light or dark from here, not from the operating system. */
.vscode-dark,.vscode-high-contrast{color-scheme:dark}.vscode-light,.vscode-high-contrast-light{color-scheme:light}</style>
${body}
<script nonce="${nonce}">const vscode = acquireVsCodeApi();${script}</script>`
}

const escape = text => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

function message(why) {
  show(
    `<div class="msg"><p>${escape(why)}</p><button id="again">Restart</button></div>`,
    `document.getElementById('again').onclick = () => vscode.postMessage({ restart: true })`,
  )
}

function fail(proc, why) {
  if (proc !== child) return // stopped on purpose, or already replaced
  stop()
  message(why)
}

// Asked before anything is sent: without the plugin, the slash command would reach the model as a prompt.
function installed(claude, cwd, shell) {
  return new Promise(done => {
    execFile(claude, ['plugin', 'list', '--json'], { cwd, shell, timeout: 30_000 }, (error, stdout) => {
      let found = false
      try {
        found = JSON.parse(stdout).some(one => String(one.id).startsWith('session-dispatcher@') && one.enabled !== false)
      } catch {}
      done({ found, error })
    })
  })
}

let attempt = 0

async function start(context) {
  stop()
  const mine = ++attempt
  // Outside every project folder, so opening the panel never starts a dispatcher.
  const cwd = context.globalStorageUri.fsPath
  fs.mkdirSync(cwd, { recursive: true })
  show('<div class="msg">Starting…</div>')
  const { claude, shell } = findClaude(vscode.workspace.getConfiguration('sessionDispatcher').get('claudePath'))
  const check = await installed(claude, cwd, shell)
  if (mine !== attempt || !panel) return // closed or restarted meanwhile
  if (!check.found) {
    const why = check.error?.code === 'ENOENT' ? `Could not start claude at ${claude}.` : INSTALL
    return message(why)
  }
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config']
  const options = { cwd, stdio: ['pipe', 'pipe', 'pipe'] }
  const proc = shell ? spawn([claude, ...args].join(' '), { ...options, shell }) : spawn(claude, args, options)
  child = proc
  let out = ''
  let err = ''
  let url
  proc.stdout.on('data', async chunk => {
    if (url) return // keep draining
    out += chunk
    url = out.match(/http:\/\/127\.0\.0\.1:\d+\/#[\w-]+/)?.[0]
    // The command answered without a link: say what it said instead of waiting.
    if (!url && /"type":"result"[^\n]*\n/.test(out)) return fail(proc, `No page. ${out.match(/"result":"([^"]{0,300})/)?.[1] ?? ''}`)
    if (!url) return
    out = ''
    clearTimeout(timer)
    let src = url
    // Remote (WSL, SSH, a container): the server is on that side, the webview on this one.
    if (vscode.env.remoteName) {
      const [base, token] = url.split('#')
      const outside = await vscode.env.asExternalUri(vscode.Uri.parse(base)).then(undefined, () => undefined)
      if (!outside) return fail(proc, `VS Code could not forward ${base} to this window.`)
      if (proc !== child) return
      src = `${outside.toString(true).replace(/\/?$/, '/')}#${token}`
    }
    show(
      `<iframe src="${src}" allow="clipboard-write"></iframe>`,
      `addEventListener('message', event => {
         if (event.data && typeof event.data.open === 'string') vscode.postMessage({ open: event.data.open })
       })`,
    )
  })
  proc.stderr.on('data', chunk => {
    err = (err + chunk).slice(-500)
  })
  const timer = setTimeout(() => fail(proc, `No page after 60 seconds. ${INSTALL}`), 60_000)
  proc.on('error', error => fail(proc, `Could not start claude: ${error.message}`))
  proc.on('exit', code => {
    clearTimeout(timer)
    fail(proc, `The dispatcher session ended (${code}). ${err} ${url ? '' : INSTALL}`)
  })
  proc.stdin.on('error', () => {})
  // Left open: the page lives as long as this session does. A slash command costs no model tokens.
  proc.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: '/session-dispatcher' } })}\n`)
}

function open(context) {
  if (panel) return panel.reveal()
  panel = vscode.window.createWebviewPanel('sessionDispatcher', 'Session Dispatcher', vscode.ViewColumn.Active, {
    enableScripts: true,
    retainContextWhenHidden: true,
  })
  panel.onDidDispose(() => {
    panel = undefined
    stop()
  })
  panel.webview.onDidReceiveMessage(message => {
    if (message.restart) start(context)
    else if (typeof message.open === 'string' && LINK.test(message.open)) {
      vscode.env.openExternal(vscode.Uri.parse(message.open))
    }
  })
  start(context)
}

exports.activate = context => {
  const button = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right)
  button.text = '$(organization) Dispatcher'
  button.tooltip = 'Open the session dispatcher'
  button.command = 'sessionDispatcher.open'
  button.show()
  context.subscriptions.push(button, vscode.commands.registerCommand('sessionDispatcher.open', () => open(context)))
}

exports.findClaude = findClaude
exports.deactivate = stop
