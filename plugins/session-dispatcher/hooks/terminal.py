"""Opens a session in a new terminal window on Windows, Linux and WSL. macOS uses osascript, not this file.

terminal.py NAME [FOLDER CLAUDE]   open one; without the last two they come from config.json
terminal.py --run NAME FOLDER CLAUDE   what runs inside the new Linux or WSL window
"""
import json
import os
import re
import shlex
import shutil
import subprocess
import sys

# Terminals by the flag after which the rest is the command, as separate arguments.
TERMINALS = (('x-terminal-emulator', '-e'), ('gnome-terminal', '--'), ('ptyxis', '--'), ('kgx', '--'), ('konsole', '-e'),
             ('xfce4-terminal', '-x'), ('kitty', None), ('alacritty', '-e'), ('foot', None), ('wezterm', 'start', '--'), ('xterm', '-e'))
# What marks a process as part of this session: a new one must not take itself for a child of it.
MARKS = ('CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SSE_PORT',
         'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_PID',
         'CLAUDE_CODE_DISABLE_CRON', 'CLAUDE_CODE_SIMPLE', 'CLAUDE_CODE_HOST_SESSION_ID', 'CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH',
         'CLAUDE_CODE_PLUGIN_DIRS', 'CLAUDE_CODE_CHILD_NOTES_DIR', 'CLAUDE_CODE_DISABLE_TERMINAL_TITLE')
# Windows Terminal splits its command line at `;`, cmd.exe acts on the rest.
UNSAFE = set(';&|<>^%!"\r\n')
NO_WINDOW = 'No terminal window can be opened here. '


def clean():
    return {key: value for key, value in os.environ.items() if key not in MARKS and not key.startswith('CLAUDE_AGENT_SDK_')}


def installed(claude):
    """claude as a full path, from absolute PATH entries only: Windows also searches the current folder."""
    if os.path.isabs(claude):
        return claude if os.path.isfile(claude) else None
    for folder in os.environ.get('PATH', '').split(os.pathsep):
        for suffix in ('.exe', '.cmd', ''):
            found = os.path.join(folder, claude + suffix)
            if os.path.isabs(folder) and os.path.isfile(found):
                return found
    return None


def terminal():
    """The command prefix that opens a window, or '' when there is none."""
    if os.environ.get('WSL_DISTRO_NAME'):
        if shutil.which('wt.exe'):
            return ['wt.exe', '-w', 'new']
        return ['cmd.exe', '/c', 'start', ''] if shutil.which('cmd.exe') else ''
    if not (os.environ.get('DISPLAY') or os.environ.get('WAYLAND_DISPLAY')):
        return ''
    for name, *flags in TERMINALS:
        if shutil.which(name):
            return [name, *(flag for flag in flags if flag)]
    return ''


def start(name, folder, claude):
    """Returns (opened, what to tell the user)."""
    if not re.fullmatch(r'worker-\d{1,8}', name):
        return False, 'Not opened: a session is named worker-<digits>.'
    if not os.path.isdir(folder):
        return False, f'Not opened: no folder {folder}'
    detached = {'stdin': subprocess.DEVNULL, 'stdout': subprocess.DEVNULL, 'stderr': subprocess.DEVNULL, 'start_new_session': True}
    try:
        if os.name == 'nt':
            # No shell and no terminal program: Windows gives the process a console window of its own.
            found = installed(claude)
            if not found:
                return False, f'Not opened: {claude} was not found on PATH.'
            # A claude.cmd runs in cmd.exe, which would otherwise look for bare names such as node in the project folder.
            env = {**clean(), 'NoDefaultCurrentDirectoryInExePath': '1'}
            subprocess.Popen([found, '--name', name], cwd=folder, env=env, creationflags=subprocess.CREATE_NEW_CONSOLE)
        else:
            opener = terminal()
            if not opener:
                return False, f'{NO_WINDOW}Run: cd {shlex.quote(folder)} && {shlex.quote(claude)} --name {name}'
            inner = [sys.executable, '-I', os.path.abspath(__file__), '--run', name, folder, claude]
            distro = os.environ.get('WSL_DISTRO_NAME')
            if distro:
                if any(UNSAFE & set(part) for part in [distro, *inner]):
                    return False, f'{NO_WINDOW}A path holds one of ; & | < > ^ % ! ". Run: cd {shlex.quote(folder)} && {shlex.quote(claude)} --name {name}'
                inner = ['wsl.exe', '-d', distro, '-e', *inner]
                if os.path.isdir('/mnt/c'):
                    detached['cwd'] = '/mnt/c'  # cmd.exe warns about a Linux folder
            subprocess.Popen([*opener, *inner], env=clean(), **detached)
    except OSError as err:
        return False, f'Not opened: {err}'
    return True, f'Opened {name} in a new window.'


def run(name, folder, claude):
    os.chdir(folder)
    for key in set(os.environ) - set(clean()):
        del os.environ[key]
    # A login shell has the user's PATH, but its profile may move elsewhere, hence the cd. The window stays when claude fails.
    os.execvp('bash', ['bash', '-lic', 'cd -- "$2" && "$0" --name "$1" || read -r -p "claude failed. Press Enter to close."', claude, name, folder])


def main(args):
    if args[:1] == ['--run']:
        run(*args[1:])
    if len(args) == 1:
        config = os.path.join(os.environ.get('CLAUDE_CONFIG_DIR') or os.path.expanduser('~/.claude'), 'session-dispatcher', 'config.json')
        with open(config, encoding='utf-8') as file:
            saved = json.load(file)
        args = [args[0], saved['folders'][0], saved.get('claude') or 'claude']
    opened, said = start(*args)
    print(said)
    return 0 if opened else 1


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    sys.exit(main(sys.argv[1:]))
