# Session Dispatcher for Claude Code

See all your Claude Code sessions as one live pixel office inside VS Code. Each session has a desk: who is working and
on what, who waits for you, who is free. Click a worker to see its last steps or to send it a message.

![The office: rooms with sessions at their desks, and a list of what needs you](https://raw.githubusercontent.com/virinchisai/session-dispatcher/main/vscode/media/office.png)

![My work: a stand-up and what waits on you](https://raw.githubusercontent.com/virinchisai/session-dispatcher/main/docs/my-work.png)

![Drafts: approve, ask for changes, or clear](https://raw.githubusercontent.com/virinchisai/session-dispatcher/main/docs/drafts.png)

## Features

**The office**

- Each project folder is a room and each session a person: typing, waiting with a raised hand, or resting in the break room.
- Subagents arrive, work and leave. Those on your own pull requests and issues sit in **My PRs & Issues**.
- Click a worker to see its last steps or write to it. **Speak** fills the message box by voice, where the browser can listen.
- Counts, a filter, keyboard shortcuts, desktop notices, a date and time sign, and usage limits per account and app.

**Tabs**

| Tab | Does |
| :- | :- |
| My work | A stand-up to copy, and the GitHub items waiting on you, each handed to a free session with one button |
| Approvals | Drafts and questions waiting for you, stuck threads, long runs, two sessions on one item |
| Drafts | Approve and Confirm to post, ask for changes, or clear |
| Posted | What you approved from the office, and your own recent GitHub activity |
| Timeline | What the office did with each thread |
| Learning | Lessons each agent proposes, and the study switch |
| Costs | Time and tokens per agent |
| Screenshots | Your newest screenshots, added to a message with a click |
| Server room | Names of your MCP servers, plugins, skills and hooks; no values |

**Behind it**

- A dispatcher that hands waiting work to free sessions.
- A GitHub watch with reviewer, investigator, advisor, patcher and doctor agents that stop at a draft.
- A secret check: a draft that looks like it holds an API key or private key is not posted from the office. It matches
  patterns, so it can miss some, and text posted with `gh` from a chat is not checked.

**New session** opens a terminal window on macOS, Linux (with a display), WSL and Windows.

Credits and more in the [repository](https://github.com/virinchisai/session-dispatcher#readme).

## Requirements

- macOS, Linux, WSL (use a WSL window) or Windows. Only macOS has been tried in a real session; see the
  [requirements per system](https://github.com/virinchisai/session-dispatcher#requirements).
- Claude Code 2.1.356 or later, and Python 3. On Windows `python3`, `python` or `py` will do.
- `gh`, signed in, if you want work taken from GitHub.

## Set up

1. In Claude Code, install the plugin at user scope and choose your project folders:

       /plugin marketplace add virinchisai/session-dispatcher
       /plugin install session-dispatcher@session-dispatcher
       /plugin configure session-dispatcher@session-dispatcher

2. In VS Code, run **Session Dispatcher: Open**, or press **Dispatcher** in the status bar.

The extension uses `~/.local/bin/claude` (`claude.exe` on Windows), else `claude` on PATH (on Windows also `claude.cmd` from an npm install). Set
`sessionDispatcher.claudePath` for anything else.

## Updating

In Claude Code:

    /plugin marketplace update session-dispatcher
    /plugin update session-dispatcher@session-dispatcher

Restart Claude Code afterwards. Update this extension from the Extensions view.

## What it runs

- Opening the panel starts one headless Claude Code session that serves the page on `127.0.0.1`, behind a random token.
  Closing the panel ends it. This sends no model request.
- **Turn on** starts a background session that runs a pass every hour, messages your other sessions, and costs model
  tokens. Nothing starts until you press it.
- The extension sends no telemetry.

More in the [repository](https://github.com/virinchisai/session-dispatcher#readme).
