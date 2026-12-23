"""Plays the mod's side of the pipe against server.py. Run: /usr/bin/python3 -I server_test.py"""
import json
import os
import subprocess
import sys
import threading
import urllib.error
import urllib.request

server = subprocess.Popen(
    ['/usr/bin/python3', '-I', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'server.py')],
    stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
)
seen = []


def peer():
    for line in server.stdout:
        seen.append(json.loads(line))
        server.stdin.write(json.dumps({'note': 'ok'}) + '\n')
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
assert status('/off', token='wrong') == 403
assert status('/off', token=secret, host='evil.example') == 403
assert status('/', host='evil.example', post=False) == 403
assert status('/rm', token=secret) == 404
assert status('/off', token=secret, post=False) == 404
assert seen == [{'action': 'view'}, {'action': 'off'}], seen

message = {'to': 'a', 'text': 'two\nlines — ok'}
assert status('/send', token=secret, body=json.dumps(message).encode()) == 200
assert seen[-1] == {'action': 'send', **message}, seen[-1]
for bad in (b'', b'not json', b'[]', b'{"to": "a"}', b'{"to": 1, "text": "x"}', b'{"to":"a","text":"' + b'x' * 9000 + b'"}'):
    assert status('/send', token=secret, body=bad) == 400, bad[:40]
assert status('/send', body=json.dumps(message).encode()) == 403
assert len(seen) == 3, seen
assert status('/activity', token=secret, body=b'{"to": "a"}') == 200
assert seen[-1] == {'action': 'activity', 'to': 'a'}, seen[-1]
assert status('/activity', token=secret) == 400

server.stdin.close()
assert server.wait(timeout=10) == 0  # EOF ends it
print('server.py ok', file=sys.stderr)
