# Session Dispatcher for Claude Code

See all your Claude Code sessions as one live pixel office inside VS Code. Each session has a desk: who is working and
on what, who waits for you, who is free. Click a worker to see its last steps or to send it a message.

![The office: rooms with sessions at their desks, and a list of what needs you](https://raw.githubusercontent.com/virinchisai/session-dispatcher/main/vscode/media/office.png)

![My work: a stand-up and what waits on you](https://raw.githubusercontent.com/virinchisai/session-dispatcher/main/docs/my-work.png)

![Drafts: approve, ask for changes, or clear](https://raw.githubusercontent.com/virinchisai/session-dispatcher/main/docs/drafts.png)

## Features

- One room per project folder; subagents on your own pull requests and issues in their own room.
- My work with a stand-up, drafts you approve with two presses, your posted items, costs, lessons and screenshots.
- Click a worker to read its last steps, or write to it by keyboard or voice where the browser allows.

Full list and credits in the [repository](https://github.com/virinchisai/session-dispatcher#readme).

This extension is a window onto the `session-dispatcher` Claude Code plugin. **It does nothing without that plugin.**
It is a community project and is not made or endorsed by Anthropic.

## Requirements

- macOS. Linux may work but is untested. Windows is not supported.
- Claude Code 2.1.356 or later, and `python3`.
- `gh`, signed in, if you want work taken from GitHub.

## Set up

1. In Claude Code, install the plugin at user scope and choose your project folders:

       /plugin marketplace add virinchisai/session-dispatcher
       /plugin install session-dispatcher@session-dispatcher
       /plugin configure session-dispatcher@session-dispatcher

2. In VS Code, run **Session Dispatcher: Open**, or press **Dispatcher** in the status bar.

If `claude` is not at `~/.local/bin/claude`, set `sessionDispatcher.claudePath`.

## What it runs

- Opening the panel starts one headless Claude Code session that serves the page on `127.0.0.1`, behind a random token.
  Closing the panel ends it. This sends no model request.
- **Turn on** starts a background session that runs a pass every hour, messages your other sessions, and costs model
  tokens. Nothing starts until you press it.
- The extension sends no telemetry.

More in the [repository](https://github.com/virinchisai/session-dispatcher#readme).
