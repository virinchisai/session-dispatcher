const { test } = require('node:test')
const assert = require('node:assert')
const { EventEmitter } = require('node:events')
const Module = require('node:module')
const childProcess = require('node:child_process')
const os = require('node:os')

// Runs the extension against a stand-in VS Code and claude, up to the frame it shows.
async function framed(remoteName) {
  let run
  let done
  const shown = new Promise(resolve => (done = resolve))
  const panel = {
    webview: {
      set html(text) {
        if (text.includes('<iframe')) done(text)
      },
      onDidReceiveMessage() {},
    },
    onDidDispose() {},
  }
  const vscode = {
    StatusBarAlignment: {},
    ViewColumn: {},
    window: { createStatusBarItem: () => ({ show() {} }), createWebviewPanel: () => panel },
    commands: { registerCommand: (_, command) => (run = command) },
    workspace: { getConfiguration: () => ({ get: () => '' }) },
    env: { remoteName, asExternalUri: async () => ({ toString: () => 'http://localhost:6000/' }) },
    Uri: { parse: text => text },
  }
  childProcess.execFile = (claude, args, opts, back) => back(null, '[{"id":"session-dispatcher@x"}]')
  childProcess.spawn = () => {
    const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} })
    proc.stdin = Object.assign(new EventEmitter(), {
      write: () => setImmediate(() => proc.stdout.emit('data', 'Browser: http://127.0.0.1:5000/#tok')),
      end() {},
    })
    return proc
  }
  const load = Module._load
  Module._load = (name, ...rest) => (name === 'vscode' ? vscode : load(name, ...rest))
  delete require.cache[require.resolve('./extension.js')]
  const extension = require('./extension.js')
  Module._load = load
  extension.activate({ subscriptions: [], globalStorageUri: { fsPath: os.tmpdir() } })
  run()
  const html = await shown
  extension.deactivate()
  return html.match(/<iframe src="([^"]+)"/)[1]
}

test('a local window frames the link as it is', async () => {
  assert.equal(await framed(undefined), 'http://127.0.0.1:5000/#tok')
})

test('a remote window frames the forwarded link with the token', async () => {
  assert.equal(await framed('wsl'), 'http://localhost:6000/#tok')
})

test('claude is found on each system; only a Windows .cmd needs a shell', () => {
  const load = Module._load
  Module._load = (name, ...rest) => (name === 'vscode' ? {} : load(name, ...rest))
  const { findClaude } = require('./extension.js')
  Module._load = load
  const none = () => false
  assert.deepEqual(findClaude('', 'linux', {}, '/h', none), { claude: 'claude', shell: false })
  assert.deepEqual(findClaude('', 'win32', {}, '/h', none), { claude: 'claude.exe', shell: false })
  // Simulated with this system's separators: an npm install leaves only claude.cmd on PATH.
  const cmd = require('node:path').join('npm dir', 'claude.cmd')
  assert.deepEqual(findClaude('', 'win32', { Path: 'npm dir' }, '/h', file => file === cmd), { claude: `"${cmd}"`, shell: true })
  assert.deepEqual(findClaude('/x/claude.cmd', 'linux', {}, '/h', none), { claude: '/x/claude.cmd', shell: false })
})
