"""Localhost page for the dispatcher mod. Holds no logic: each request goes to the mod over stdio."""
import functools
import json
import os
import queue
import re
import secrets
import subprocess
import sys
import threading
import unicodedata
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = secrets.token_urlsafe(16)
ACTIONS = ('view', 'on', 'off', 'pass', 'new', 'send', 'office', 'desk', 'work', 'post', 'study', 'shots', 'shot')
FIELDS = {'send': ('to', 'text'), 'office': ('to',), 'study': ('to',), 'shot': ('name',), 'post': ('thread', 'agent', 'sum')}  # what each needs in its body
MAX_BODY = 8192
PIPE = threading.Lock()
WAITING = {}  # request number: where its reply goes
sent = 0
WAIT = {'send': 20, 'other': 75}  # seconds; a start can take a minute

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'page.html'), encoding='utf-8') as file:
    PAGE = file.read()


def read_replies():
    for line in sys.stdin:
        reply = json.loads(line)
        waiting = WAITING.pop(reply.pop('n', None), None)
        if waiting:  # else it comes too late
            waiting.put(reply)
    os._exit(0)  # the mod is gone


def ask(request):
    """One request line out, and the reply with the same number back. A slow one does not hold up the others."""
    global sent
    reply = queue.Queue()
    with PIPE:
        sent += 1
        number = sent
        WAITING[number] = reply
        print(json.dumps({**request, 'n': number}), flush=True)
    try:
        return json.dumps(reply.get(timeout=WAIT['send' if request['action'] == 'send' else 'other']))
    except queue.Empty:
        WAITING.pop(number, None)
        return json.dumps({'error': 'No answer from the session behind this page. A message may or may not have arrived. If this goes on, run the command again for a new link.'})


PICTURES = {'.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp'}
SHOT = re.compile(r'(screenshot|screen shot|cleanshot|bildschirmfoto|capture d.écran|captura de pantalla|schermafbeelding|istantanea|スクリーンショット)', re.I)


def said(*argv):
    """What a system tool answers, or '' when it is not there or fails."""
    try:
        ran = subprocess.run(argv, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=15)
    except (OSError, subprocess.SubprocessError):
        return ''
    return ran.stdout.strip() if ran.returncode == 0 else ''


@functools.lru_cache(maxsize=None)
def pictures_folder():
    """The Pictures folder, which Windows may keep in OneDrive and Linux may name in the user's language."""
    wsl = os.environ.get('WSL_DISTRO_NAME')
    if wsl or sys.platform == 'win32':  # in WSL the screenshots are taken on the Windows side
        folder = said('powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
                      "[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Environment]::GetFolderPath('MyPictures')")
        if wsl and folder:
            folder = said('wslpath', '-u', folder)
    else:
        folder = said('xdg-user-dir', 'PICTURES')
    return folder or os.path.expanduser('~/Pictures')


def shot_folder():
    """Where screenshots are saved: on macOS its own setting; elsewhere Pictures/Screenshots; else the Desktop."""
    if sys.platform != 'darwin':
        folder = os.path.join(pictures_folder(), 'Screenshots')
        if os.path.isdir(folder):
            return folder
        # WSL: the Linux Desktop holds no screenshots, so stay on the Windows side.
        return pictures_folder() if os.environ.get('WSL_DISTRO_NAME') else os.path.expanduser('~/Desktop')
    try:
        ran = subprocess.run(['/usr/bin/defaults', 'read', 'com.apple.screencapture', 'location'], capture_output=True, text=True, timeout=5)
        folder = os.path.expanduser(ran.stdout.strip())
        if ran.returncode == 0 and os.path.isdir(folder):
            return folder
    except (OSError, subprocess.SubprocessError):
        pass
    return os.path.expanduser('~/Desktop')


def shots():
    """The newest screenshots. Nothing else in that folder can be asked for."""
    found = []
    with os.scandir(shot_folder()) as files:
        for one in files:
            # macOS writes accents in names as separate characters
            if (SHOT.match(unicodedata.normalize('NFC', one.name)) and os.path.splitext(one.name)[1].lower() in PICTURES
                    and one.is_file(follow_symlinks=False)):
                found.append({'name': one.name, 'path': one.path, 'at': one.stat().st_mtime * 1000})
    return sorted(found, key=lambda one: -one['at'])[:12]


class Handler(BaseHTTPRequestHandler):
    timeout = 10

    def log_message(self, *args):
        pass

    def local(self):
        # A rebound DNS name reaches 127.0.0.1 but carries its own Host. VS Code Remote forwards from another port.
        return re.fullmatch(r'(127\.0\.0\.1|localhost):\d+', self.headers.get('Host', '')) is not None

    def reply(self, code, kind, text):
        self.give(code, f'{kind}; charset=utf-8', text.encode())

    def give(self, code, kind, body):
        self.send_response(code)
        self.send_header('Content-Type', kind)
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self.local():
            return self.reply(403, 'text/plain', 'forbidden')
        if self.path != '/':
            return self.reply(404, 'text/plain', 'not found')
        self.reply(200, 'text/html', PAGE)

    def do_POST(self):
        # The custom header forces a preflight from other sites, which gets no CORS answer.
        token = self.headers.get('X-Token', '')
        if not self.local() or not secrets.compare_digest(token.encode(), TOKEN.encode()):
            return self.reply(403, 'text/plain', 'forbidden')
        action = self.path[1:]
        if action not in ACTIONS:
            return self.reply(404, 'text/plain', 'not found')
        request = {'action': action}
        if action in FIELDS:
            try:
                length = int(self.headers.get('Content-Length', '0'))
                body = self.rfile.read(max(0, min(length, 65536)))
                if length > MAX_BODY:
                    raise ValueError('too long')
                data = json.loads(body)
                for key in FIELDS[action]:
                    request[key] = data[key]
                    if not isinstance(request[key], str):
                        raise ValueError('not text')
            except (ValueError, KeyError, TypeError):
                return self.reply(400, 'text/plain', 'bad request')
        if action in ('shots', 'shot'):
            return self.pictures(request.get('name'))
        self.reply(200, 'application/json', ask(request))

    def pictures(self, name):
        try:
            if name is None:
                return self.reply(200, 'application/json', json.dumps({'shots': shots()}))
            path = next((one['path'] for one in shots() if one['name'] == name), None)
            if not path:
                return self.reply(404, 'text/plain', 'not found')
            with open(path, 'rb') as file:
                body = file.read()
        except OSError as err:
            return self.reply(200, 'application/json', json.dumps({'error': f'Cannot read the screenshot folder {err.filename}: {err.strerror}'}))
        self.give(200, PICTURES[os.path.splitext(path)[1].lower()], body)


def main():
    sys.stdin.reconfigure(encoding='utf-8')
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=read_replies, daemon=True).start()
    # The token rides in the fragment, which the browser never sends in a request line.
    print(json.dumps({'url': f'http://127.0.0.1:{server.server_address[1]}/#{TOKEN}'}), flush=True)
    server.serve_forever()


if __name__ == '__main__':
    main()
