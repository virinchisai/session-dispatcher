"""Simulates Windows, Linux and WSL: no window is opened. Run: python3 -I terminal_test.py"""
import importlib.util
import json
import os
import subprocess
import tempfile
from unittest import mock

spec = importlib.util.spec_from_file_location('terminal', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'terminal.py'))
terminal = importlib.util.module_from_spec(spec)
spec.loader.exec_module(terminal)


def opened(folder, *, system='posix', env=None, has=(), claude='/c/claude', name='worker-7'):
    calls = []
    env = {'CLAUDECODE': '1', 'KEEP': 'x', **(env or {})}
    with mock.patch.object(terminal.shutil, 'which', lambda one: one if one in has else None), \
         mock.patch.object(terminal.subprocess, 'Popen', lambda argv, **more: calls.append((argv, more))), \
         mock.patch.object(terminal.subprocess, 'CREATE_NEW_CONSOLE', 16, create=True), \
         mock.patch.dict(os.environ, env, clear=True):
        with mock.patch.object(terminal.os, 'name', system):
            ok, said = terminal.start(name, folder, claude)
    for _, more in calls:
        assert 'CLAUDECODE' not in more['env'] and more['env']['KEEP'] == 'x' and not more.get('shell')
    return ok, said, calls


with tempfile.TemporaryDirectory() as top:
    hostile = os.path.join(top, "it's $(x) `y` ;&")
    os.mkdir(hostile)
    plain = os.path.join(top, 'my project')
    os.mkdir(plain)

    # Windows: claude itself with a new console; the folder is only the working directory.
    binary = os.path.join(top, 'claude.exe')
    open(binary, 'w').close()
    ok, _, [(argv, more)] = opened(hostile, system='nt', claude='claude', env={'PATH': os.pathsep.join(['.', top])})
    assert ok and argv == [binary, '--name', 'worker-7'] and more['cwd'] == hostile and more['creationflags'] == 16
    assert more['env']['NoDefaultCurrentDirectoryInExePath'] == '1'

    # A claude in the current folder or a relative PATH entry is never started.
    here = os.getcwd()
    os.chdir(top)
    ok, said, calls = opened(plain, system='nt', claude='claude', env={'PATH': os.pathsep.join(['.', ''])})
    os.chdir(here)
    assert not ok and not calls and 'not found' in said, said

    # Linux: each part is its own argument.
    for found, flags in (('gnome-terminal', ['--']), ('konsole', ['-e']), ('xfce4-terminal', ['-x']), ('kitty', [])):
        ok, _, [(argv, more)] = opened(hostile, env={'DISPLAY': ':0'}, has=[found])
        assert ok and argv[:1 + len(flags)] == [found, *flags] and argv[-4:] == ['--run', 'worker-7', hostile, '/c/claude'], argv
        assert more['start_new_session'] and more['stdout'] == subprocess.DEVNULL

    # No display or no terminal: the command to run by hand.
    for env, has in (({}, ['xterm']), ({'WAYLAND_DISPLAY': 'w'}, [])):
        ok, said, calls = opened(plain, env=env, has=has)
        assert not ok and not calls and "cd '" in said and '--name worker-7' in said, said

    # WSL: a Windows window that runs wsl.exe; what Windows would parse is refused.
    wsl = {'WSL_DISTRO_NAME': 'Ubuntu'}
    for has, head in ((['wt.exe', 'cmd.exe'], ['wt.exe', '-w', 'new']), (['cmd.exe'], ['cmd.exe', '/c', 'start', ''])):
        ok, _, [(argv, _more)] = opened(plain, env=wsl, has=has)
        assert ok and argv[:len(head) + 4] == [*head, 'wsl.exe', '-d', 'Ubuntu', '-e'] and argv[-2:] == [plain, '/c/claude'], argv
    ok, said, calls = opened(hostile, env=wsl, has=['wt.exe'])
    assert not ok and not calls and 'Run: cd' in said

    # Only generated names, only folders that are there.
    assert not opened(plain, name='x; rm -rf /', env={'DISPLAY': ':0'}, has=['xterm'])[2]
    assert not opened(plain + '-gone', env={'DISPLAY': ':0'}, has=['xterm'])[2]

    # Inside the window: the path and name are arguments of the script, never part of it.
    with mock.patch.object(terminal.os, 'execvp') as execvp, mock.patch.object(terminal.os, 'chdir') as chdir, mock.patch.dict(os.environ):
        terminal.run('worker-7', hostile, "/o'dd/claude")
    chdir.assert_called_once_with(hostile)
    assert execvp.call_args[0][1][3:] == ["/o'dd/claude", 'worker-7', hostile] and 'cd -- "$2"' in execvp.call_args[0][1][2]

    # The skill passes only the name: the rest comes from config.json.
    os.makedirs(os.path.join(top, 'session-dispatcher'))
    with open(os.path.join(top, 'session-dispatcher', 'config.json'), 'w', encoding='utf-8') as file:
        json.dump({'folders': [plain], 'claude': 'claude'}, file)
    with mock.patch.dict(os.environ, {'CLAUDE_CONFIG_DIR': top}), mock.patch.object(terminal, 'start', return_value=(True, 'ok')) as start:
        assert terminal.main(['worker-9']) == 0
    start.assert_called_once_with('worker-9', plain, 'claude')

print('ok')
