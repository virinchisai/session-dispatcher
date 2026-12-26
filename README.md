# Session Dispatcher for Claude Code

Run several Claude Code sessions and see them on one page: what each is doing right now, what waits on you,
and which GitHub items are claimed. A background dispatcher can hand review and reply work to idle sessions.

![The office: rooms with sessions at their desks, and a list of what needs you](docs/office.png)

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
- **New session** opens a terminal window on macOS, Linux (with a display), WSL and Windows.

![My work: a stand-up and what waits on you](docs/my-work.png)

![Drafts: approve, ask for changes, or clear](docs/drafts.png)

## Requirements

- Claude Code 2.1.356 or later. It uses plugin hooks modules, so older versions may not load it. If
  `/session-dispatcher` is answered by Claude in words instead of giving a link, the plugin did not load: update
  Claude Code, and do not ask Claude to build the page for you, which costs tokens.
- Python 3. macOS, Linux and WSL need the name `python3`. On Windows `python3`, `python` or `py` will do.
- `gh`, signed in, if you want work taken from GitHub.

| System | State |
| :- | :- |
| macOS | Supported. Built and used here. |
| Linux | Meant to work. CI runs the automated tests; not yet tried in a real session. |
| WSL | Not tested; expected to behave like Linux. |
| Windows | Experimental. CI runs the automated tests; not yet tried in a real session. Needs [Git for Windows](https://git-scm.com/download/win). |

| Feature | macOS | Linux | WSL | Windows |
| :- | :- | :- | :- | :- |
| Office, page, dispatcher, GitHub watch | yes | yes | yes | yes, with Git for Windows |
| **New session** | Terminal | the first terminal found (GNOME, Konsole, Xfce, kitty, Alacritty, foot, WezTerm, xterm and others); needs a display | Windows Terminal, else `cmd` | a new console window |
| **Screenshots** room | the screenshot folder set in macOS | `Screenshots` in your Pictures folder, else the Desktop | the same folder on the Windows side, else Pictures there | `Screenshots` in your Pictures folder (also in OneDrive), else the Desktop |
| **Speak** button | depends on the browser, not the system: it is hidden where the browser has no speech recognition | | | |

Only macOS has been tried in a real session; the rest is covered by tests that simulate it. Where no terminal can be
opened (for example over SSH), **New session** shows the command to run yourself. In WSL it also does so when a path
holds one of `; & | < > ^ % ! "`.

On Windows, install Claude Code with its native installer: an npm install (`claude.cmd`) is not tried with the plugin.
Reports from Linux, WSL and Windows are welcome.

**WSL:** install Claude Code, the plugin and `python3` inside WSL, and write project folders as WSL sees them
(`/home/...` or `/mnt/c/...`, not `C:\...`). Sessions started on the Windows side are not listed. Open the link in your
Windows browser; WSL forwards `127.0.0.1` by default. In VS Code, use a WSL window and install the extension there.

## What costs tokens

- `/session-dispatcher` and looking at the page cost none.
- **Turn on** (or `/session-dispatcher on`) starts a Sonnet session that runs every hour. It stays on across
  restarts until you turn it off.
- **Watch GitHub** and **Study while idle** are off until you enable them in the options.
- A message sent from the page, `/session-dispatcher:dispatch`, `github-watch` and `front-desk` run a model. Claude can
  also pick these skills up when you ask in your own words; type `/session-dispatcher` when you only want the page.

## Install

In Claude Code:

    /plugin marketplace add virinchisai/session-dispatcher
    /plugin install session-dispatcher@session-dispatcher

Install it at **user** scope (the default): the VS Code panel runs outside your project folders and does not see
a project-scope install. Then configure it:

    /plugin configure session-dispatcher@session-dispatcher

| Option | Meaning |
| :- | :- |
| Project folders | Only sessions inside these are listed or contacted. Required. |
| GitHub repositories | `owner/name` list. Work is taken only from these. |
| Watch GitHub | Look for new activity every 5 minutes. Off by default. |
| Study while idle | When no GitHub work waits, a small model with web access only looks for one useful rule for one agent. At most 3 runs in 24 hours, up to $0.50 each, none once session or weekly usage reaches 60%. The rule waits for your OK. Off by default. |
| GitHub user | Whose activity to watch. Empty: the active `gh` account. |
| Excluded names | Sessions whose name or folder contains one are ignored. |
| claude command | Path to `claude`, if not the default. |
| Dispatcher permission mode | Mode of the background dispatcher. `default` by default: it waits for your approval. |

### Trust two folders before **Turn on**

The background session cannot show a trust prompt, so it fails to start until you have accepted one for your first
project folder and for the dispatcher's own folder. Run `claude` once in each, accept the prompt, then exit:

    cd /path/to/your/first/project && claude
    mkdir -p ~/.claude/session-dispatcher && cd ~/.claude/session-dispatcher && claude

If you set `CLAUDE_CONFIG_DIR`, the second folder is `session-dispatcher` inside it.

### Updating

In Claude Code:

    /plugin marketplace update session-dispatcher
    /plugin update session-dispatcher@session-dispatcher

Restart Claude Code afterwards. Update the VS Code extension from the Extensions view.

## Use

    /session-dispatcher        board pane and a browser link
    /session-dispatcher on     start the background dispatcher
    /session-dispatcher off    stop it

The page is a small pixel office. Each project folder is a room and each session is a person: typing at a desk while it
works, a raised hand when it waits on you, an hourglass while a command runs, in the lounge when idle. Subagents come by
elevator, hand over their work and leave. Click a person, or a name in the list, to see what the session is doing and
write to it. Drag to move, scroll to zoom.
Press `?` on the page for keyboard shortcuts.

## The office

Each project folder is a room and each session a person at a desk. Free sessions go to the lounge and read, pick a book,
have coffee or stretch until they get work; that is only drawn and costs nothing. The server room has one rack for each
configured repository. When the GitHub watch hands out an item, or the dispatcher claims one while the page is open, the
courier walks to that repository's rack, finds the files the pull request changes (or the paths an issue names), and
brings them to whoever has the item. **Files handed out** lists them. Agents of the GitHub watch get the same list in
their task.

**Your sign-off** is the room where work that needs you queues at the desk; a click there opens **Approvals**. A project
with more than six people gets a second room.

The **Screenshots** room holds your 12 newest screenshots. Click one to add its path to the message for a session, which
can then read the picture.

Each person at work has a clock: amber after 20 minutes, red after 45 or the same step five times in a row, and a red one is listed under Approvals. Everyone working on one author's pull requests and issues wears that author's colour. The office shows the date and time; street lamps light up at dusk. Approvals also names two that edited one file or wrote to one pull request or issue in the last half hour, and the browser can notify you of a new wait.

To add a pastime, add a line to `PASTIMES` in `page.html`, a place in `REST`, and its furniture.

## GitHub watch (optional)

    /session-dispatcher:github-watch         take new events now
    /session-dispatcher:github-watch list    show what is open

It finds what others did that concerns you in your configured repositories: mentions, assignments, review requests,
comments and reviews on your work, new commits on pull requests you reviewed, and failed checks on your own. Each
event is taken once and goes to one agent, on the model that fits the work:

| Agent | Model | Gets |
| :- | :- | :- |
| `reviewer` | Sonnet | Review requests and new commits on pull requests by others |
| `investigator` | Sonnet | Failed checks, bug reports, "why does this happen" |
| `advisor` | Opus | Everything else that needs your decision or reply |
| `patcher` | Sonnet | A proven cause in your own or an assigned pull request: it writes the fix |
| `doctor` | Haiku | A thread that got no draft within an hour: it says what went wrong |

You get a draft and a question: post, change or drop. The agents can only run read commands; a hook refuses the rest.
The patcher can also edit files, only in its own worktree under `<your clone>/.worktrees/`. It does not run tests, commit
or push.

When you change or drop a draft and say why, you are offered a check that catches the mistake next time (a lint rule, a
test). Only when no check can, a written lesson is proposed; agents use it only after you keep it.

    /session-dispatcher:front-desk           ask what is going on and what waits for you

Turn on **Watch GitHub** in the plugin options to look every 5 minutes while a session is open in a project folder.
Looking costs no model tokens. New events wake your dispatcher (or show a notice if none runs), and that does. The first
look only sets the starting point.

### Secrets in drafts

Before a draft is posted from the Drafts tab, it is checked for keys that look like AWS, GitHub, Anthropic, OpenAI, Slack
or live Stripe keys, a private key block, or a Google service account file. A match is not posted: the message names the
kind, never the value, and the text is not changed. Something like `password = "..."` only warns. The warning shows on the
draft's card and when the draft is saved. Turn it off with **Check drafts for secrets** in the plugin options.

The check is a few regular expressions, so it can miss secrets and can flag text that only quotes a key header. Text that
you or Claude post with `gh` directly from the chat is not checked.

## VS Code extension (optional)

After the plugin is installed, build and install the extension:

    cd vscode
    npx @vscode/vsce package
    code --install-extension session-dispatcher-0.3.4.vsix

Reload the window, then run **Session Dispatcher: Open** or press **Dispatcher** in the status bar.

**Turn on** starts a background Claude Code session in your chosen permission mode. It runs a pass every hour,
messages your sessions, and costs model tokens. Nothing starts until you turn it on.

If you name one of your own windows `Dispatcher` and run `/session-dispatcher:dispatch` there, use that or
**Turn on**, not both: two dispatchers can assign the same item twice.

## Privacy and safety

- The page is served on `127.0.0.1` only, with a random token in the link. Anyone who has the link can use it.
- While the page is in view it reads the local transcripts of the listed sessions every few seconds. It hides thinking and tool output, but shows prompts and full commands,
  including any secret typed inline in one.
- The page can fetch files from your screenshot folder only, and only ones named like a screenshot.
- Messages sent from the page are not approvals. Sessions are told to stop at a draft.
- The Drafts tab is the one place the page writes to GitHub: Approve, then Confirm, posts the shown draft as a comment from the configured account. Changed text is refused.
- The dispatcher reads text from GitHub that others can write. In `default` mode it waits for your approval
  (`claude attach <id>`, id from `claude agents`). `auto` runs unattended: choose it only for repositories where
  you trust everyone who can write there.

## Credits

- No code from other repositories is included. The office, its pixel art and its pages were written for this project.
- The idea of a pixel office for coding sessions was prompted by [habblaud](https://www.claudemod.com/mods/habblaud). None of its code or art is used.
- It uses the [GitHub CLI](https://github.com/cli/cli), installed separately.

Claude and Claude Code are trademarks of Anthropic. This is a community project, not made or endorsed by Anthropic.

## License

[MIT](LICENSE)
