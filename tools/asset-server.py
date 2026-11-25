"""Local, dev-only asset generator sink. Run from the prototype root."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from time import sleep
from urllib.parse import parse_qs, urlsplit

DESTINATIONS = {
    'hero-report.png': 'assets/img/hero-report.png',
    'hero-preview.png': 'assets/img/hero-preview.png',
    'helio-demo-poster.png': 'assets/video/helio-demo-poster.png',
    'helio-demo.webm': 'assets/video/helio-demo.webm',
}

class Handler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/hold':
            sleep(25)
            self.send_response(204)
            self.end_headers()
        else:
            super().do_GET()

    def do_POST(self):
        query = urlsplit(self.path)
        name = parse_qs(query.query).get('name', [''])[0]
        length = int(self.headers.get('Content-Length', '0'))
        if query.path != '/upload' or length > 2_000_000:
            self.send_error(400)
            return
        data = self.rfile.read(length)
        if name in DESTINATIONS:
            Path(DESTINATIONS[name]).write_bytes(data)
        else:
            print(name, data.decode('utf-8', errors='replace'), flush=True)
        self.send_response(200)
        self.end_headers()

ThreadingHTTPServer(('127.0.0.1', 8769), Handler).serve_forever()
