"""Localhost page for the dispatcher mod. Holds no logic: each request goes to the mod over stdio."""
import json
import os
import queue
import secrets
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = secrets.token_urlsafe(16)
ACTIONS = ('view', 'on', 'off', 'pass', 'new', 'send', 'office', 'desk')
FIELDS = {'send': ('to', 'text'), 'office': ('to',)}  # what each needs in its body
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


class Handler(BaseHTTPRequestHandler):
    timeout = 10

    def log_message(self, *args):
        pass

    def local(self):
        # A rebound DNS name reaches 127.0.0.1 but carries its own Host.
        return self.headers.get('Host') == f'127.0.0.1:{self.server.server_address[1]}'

    def reply(self, code, kind, text):
        body = text.encode()
        self.send_response(code)
        self.send_header('Content-Type', f'{kind}; charset=utf-8')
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
        self.reply(200, 'application/json', ask(request))


def main():
    sys.stdin.reconfigure(encoding='utf-8')
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=read_replies, daemon=True).start()
    # The token rides in the fragment, which the browser never sends in a request line.
    print(json.dumps({'url': f'http://127.0.0.1:{server.server_address[1]}/#{TOKEN}'}), flush=True)
    server.serve_forever()


if __name__ == '__main__':
    main()
