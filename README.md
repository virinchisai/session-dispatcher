# Session Dispatcher for Claude Code

Run several Claude Code sessions and see them on one page: what each is doing right now, what waits on you,
and which GitHub items are claimed. A background dispatcher can hand review and reply work to idle sessions.

## Requirements

- Claude Code 2.1.356 (the version this was built and tested with). It uses plugin hooks modules, so older versions may not load it.
- `python3` on PATH, for the local web page.
- `gh`, signed in, if you want work taken from GitHub.
- macOS. Linux may work but is untested. Windows is not supported.
- **New session** opens Terminal and works on macOS only.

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
| Excluded names | Sessions whose name or folder contains one are ignored. |
| claude command | Path to `claude`, if not the default. |
| Dispatcher permission mode | Mode of the background dispatcher. `default` by default: it waits for your approval. |

### Trust two folders before **Turn on**

The background session cannot show a trust prompt, so it fails to start until you have accepted one for your first
project folder and for the dispatcher's own folder. Run `claude` once in each, accept the prompt, then exit:

    cd /path/to/your/first/project && claude
    mkdir -p ~/.claude/session-dispatcher && cd ~/.claude/session-dispatcher && claude

If you set `CLAUDE_CONFIG_DIR`, the second folder is `session-dispatcher` inside it.

## Use

    /session-dispatcher        board pane and a browser link
    /session-dispatcher on     start the background dispatcher
    /session-dispatcher off    stop it

## VS Code extension (optional)

After the plugin is installed, build and install the extension:

    cd vscode
    npx @vscode/vsce package --allow-missing-repository
    code --install-extension session-dispatcher-0.1.1.vsix

Reload the window, then run **Session Dispatcher: Open** or press **Dispatcher** in the status bar.

**Turn on** starts a background Claude Code session in your chosen permission mode. It runs a pass every hour,
messages your sessions, and costs model tokens. Nothing starts until you turn it on.

If you name one of your own windows `Dispatcher` and run `/session-dispatcher:dispatch` there, use that or
**Turn on**, not both: two dispatchers can assign the same item twice.

## Privacy and safety

- The page is served on `127.0.0.1` only, with a random token in the link. Anyone who has the link can use it.
- **Watch** reads local session transcripts. It hides thinking and tool output, but shows prompts and full commands,
  including any secret typed inline in one.
- Messages sent from the page are not approvals. Sessions are told to stop at a draft.
- The dispatcher reads text from GitHub that others can write. In `default` mode it waits for your approval
  (`claude attach <id>`, id from `claude agents`). `auto` runs unattended: choose it only for repositories where
  you trust everyone who can write there.
