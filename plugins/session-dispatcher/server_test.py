"""Plays the mod's side of the pipe against server.py. Run: python3 -I server_test.py"""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import threading
import urllib.error
import urllib.request
from unittest import mock

server = subprocess.Popen(
    [sys.executable, '-I', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'server.py')],
    stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
)
seen, slow = [], []


def peer():
    for line in server.stdout:
        seen.append(json.loads(line))
        if seen[-1].get('text') == 'slow':
            slow.append(seen[-1]['n'])
            continue
        server.stdin.write(json.dumps({'note': 'ok', 'n': seen[-1]['n']}) + '\n')
        server.stdin.flush()


def status(path, token=None, host=None, post=True, body=b''):
    req = urllib.request.Request(base + path, data=body if post else None)
    if token:
        req.add_header('X-Token', token)
    if host:
        req.add_header('Host', host)
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            return res.status
    except urllib.error.HTTPError as err:
        return err.code


url = json.loads(server.stdout.readline())['url']
base, secret = url.split('/#')
threading.Thread(target=peer, daemon=True).start()

assert base.startswith('http://127.0.0.1:')
assert status('/', post=False) == 200
assert status('/view', token=secret) == 200
assert status('/off', token=secret) == 200
assert status('/off') == 403
assert status('/shots') == 403 and status('/shot', body=b'{"name": "x"}') == 403
assert status('/off', token='wrong') == 403
assert status('/off', token=secret, host='evil.example') == 403
assert status('/', host='evil.example', post=False) == 403
assert status('/', host='127.0.0.1.evil.example:80', post=False) == 403
assert status('/', host='localhost:5000', post=False) == 200  # a forwarded port, as in VS Code Remote
assert status('/rm', token=secret) == 404
assert status('/off', token=secret, post=False) == 404
bare = lambda: [{key: value for key, value in one.items() if key != 'n'} for one in seen]
assert bare() == [{'action': 'view'}, {'action': 'off'}], seen

message = {'to': 'a', 'text': 'two\nlines — ok'}
assert status('/send', token=secret, body=json.dumps(message).encode()) == 200
assert bare()[-1] == {'action': 'send', **message}, seen[-1]
for bad in (b'', b'not json', b'[]', b'{"to": "a"}', b'{"to": 1, "text": "x"}', b'{"to":"a","text":"' + b'x' * 9000 + b'"}'):
    assert status('/send', token=secret, body=bad) == 400, bad[:40]
assert status('/send', body=json.dumps(message).encode()) == 403
assert len(seen) == 3, seen
assert status('/office', token=secret, body=b'{"to": "a"}') == 200
assert bare()[-1] == {'action': 'office', 'to': 'a'}, seen[-1]
assert status('/office', token=secret) == 400

held = []
late = threading.Thread(target=lambda: held.append(status('/send', token=secret, body=b'{"to": "a", "text": "slow"}')))
late.start()
while not slow:
    pass
assert status('/view', token=secret) == 200 and held == [], 'a slow message does not hold up the page'
server.stdin.write(json.dumps({'note': 'ok', 'n': slow[0]}) + '\n')
server.stdin.flush()
late.join(timeout=10)
assert held == [200], held

server.stdin.close()
assert server.wait(timeout=10) == 0  # EOF ends it
# Only screenshots can be fetched: no other file, no link that leads elsewhere.
spec = importlib.util.spec_from_file_location('page_server', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'server.py'))
page = importlib.util.module_from_spec(spec)
spec.loader.exec_module(page)
with tempfile.TemporaryDirectory() as folder:
    for i, name in enumerate(['Screenshot 1.png', 'Screenshot 2.jpg', 'taxes.png', 'Screenshot notes.txt', *(f'Screenshot old {n}.png' for n in range(12))]):
        with open(f'{folder}/{name}', 'w') as file:
            file.write('x')
        os.utime(f'{folder}/{name}', (1000 - i, 1000 - i))
    os.symlink('/etc/hosts', f'{folder}/Screenshot link.png')
    page.shot_folder = lambda: folder
    names = [one['name'] for one in page.shots()]
    assert names[:2] == ['Screenshot 1.png', 'Screenshot 2.jpg'] and len(names) == 12, names
    assert not {'taxes.png', 'Screenshot notes.txt', 'Screenshot link.png'} & set(names), names

    # Over HTTP, against a folder made here: a CI machine may have none.
    web = page.ThreadingHTTPServer(('127.0.0.1', 0), page.Handler)
    threading.Thread(target=web.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{web.server_address[1]}'
    shot = lambda name: status('/shot', token=page.TOKEN, body=json.dumps({'name': name}).encode())
    assert shot('Screenshot 1.png') == 200
    for name in ('../../etc/hosts', '/etc/hosts', f'{folder}/Screenshot 1.png', f'../{os.path.basename(folder)}/Screenshot 1.png',
                 'taxes.png', 'Screenshot link.png'):
        assert shot(name) == 404, name
    # No folder: an error in words for any name, and no file.
    page.shot_folder = lambda: os.path.join(folder, 'none')
    with urllib.request.urlopen(urllib.request.Request(f'{base}/shot', data=b'{"name": "../../etc/hosts"}', headers={'X-Token': page.TOKEN}), timeout=10) as res:
        assert list(json.load(res)) == ['error']
    web.shutdown()
    web.server_close()
# Where screenshots are looked for, per system (simulated).
spec.loader.exec_module(page)
with tempfile.TemporaryDirectory() as pictures:
    os.mkdir(os.path.join(pictures, 'Screenshots'))
    for system, env, answers in (
        ('win32', {}, {'powershell.exe': pictures}),
        ('linux', {'WSL_DISTRO_NAME': 'Ubuntu'}, {'powershell.exe': 'C:\\Users\\dev\\OneDrive\\Pictures', 'wslpath': pictures}),
        ('linux', {}, {'xdg-user-dir': pictures}),
    ):
        page.pictures_folder.cache_clear()
        with mock.patch.object(page.sys, 'platform', system), mock.patch.dict(os.environ, env, clear=not env and system == 'linux'), \
             mock.patch.object(page, 'said', lambda *argv: answers.get(argv[0], '')):
            if not env:
                os.environ.pop('WSL_DISTRO_NAME', None)
            assert page.shot_folder() == os.path.join(pictures, 'Screenshots'), (system, env)
    # WSL without a Screenshots folder: the Windows Pictures folder, not the Linux Desktop.
    page.pictures_folder.cache_clear()
    bare = os.path.join(pictures, 'Screenshots')
    with mock.patch.object(page.sys, 'platform', 'linux'), mock.patch.dict(os.environ, {'WSL_DISTRO_NAME': 'Ubuntu'}), \
         mock.patch.object(page, 'said', lambda *argv: bare):
        assert page.shot_folder() == bare
    # No tool answers: the home folders.
    page.pictures_folder.cache_clear()
    with mock.patch.object(page.sys, 'platform', 'linux'), mock.patch.object(page, 'said', lambda *argv: ''):
        assert page.pictures_folder() == os.path.expanduser('~/Pictures')
print('server.py ok', file=sys.stderr)
