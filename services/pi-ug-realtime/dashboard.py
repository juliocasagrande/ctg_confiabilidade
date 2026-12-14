"""Local, read-only web dashboard for the PI monitor; no additional packages required."""

import argparse
import csv
import json
import re
import sqlite3
import threading
import time
import webbrowser
from collections import Counter
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from monitor import BASE, summarize

STATIC = Path(__file__).resolve().parent / 'web'


def snapshot(base=BASE, stale_after=15):
    base=Path(base)
    with (base/'inventory.csv').open(encoding='utf-8-sig',newline='') as stream:
        tags=list(dict.fromkeys(row['Tag Name'] for row in csv.DictReader(stream,delimiter=';')))
    db_path=base/'events.sqlite'
    if db_path.exists():
        with closing(sqlite3.connect(db_path.resolve().as_uri()+'?mode=ro',uri=True,timeout=3)) as db:
            # One consistent read even while the collector commits a new cycle.
            db.execute('BEGIN')
            summary=summarize(db,tags)
    else:
        summary=summarize(None,tags)
    for unit in summary['units']:
        unit['site']=unit['tag'].split('_',1)[0]
        match=re.search(r'(?:^|_)UG(\d+)(?:_|$)',unit['tag'],re.IGNORECASE)
        unit['number']=int(match.group(1)) if match else None
        unit['name']=f"UG {unit['number']:02d}" if match else unit['tag']
    summary['units'].sort(key=lambda unit:(unit['site'],unit['number'] or 0,unit['tag']))
    generated=time.time()
    covered=summary['covered_until']
    summary.update(generated_at=generated,refresh_seconds=2,
                   stale_after=stale_after,
                   connection='waiting' if covered is None else
                       ('live' if generated-covered<=stale_after else 'stale'),
                   counts=dict(Counter(unit['status'] for unit in summary['units'])))
    return summary


class DashboardServer(ThreadingHTTPServer):
    daemon_threads=True

    def __init__(self, address, base=BASE, stale_after=15):
        self.base=Path(base)
        self.stale_after=stale_after
        super().__init__(address,DashboardHandler)


class DashboardHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def send_content(self, status, content_type, body):
        self.send_response(status)
        self.send_header('Content-Type',content_type)
        self.send_header('Content-Length',str(len(body)))
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Content-Security-Policy',
                         "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                         "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path=urlsplit(self.path).path
        if path=='/api/status':
            try:
                data=snapshot(self.server.base,self.server.stale_after)
            except (OSError,sqlite3.Error,KeyError):
                self.send_content(503,'application/json; charset=utf-8',json.dumps(
                    {'error':'Não foi possível ler os dados. Confira inventory.csv e events.sqlite.'},
                    ensure_ascii=False).encode('utf-8'))
                return
            self.send_content(200,'application/json; charset=utf-8',
                              json.dumps(data,ensure_ascii=False,allow_nan=False).encode('utf-8'))
            return
        assets={'/':('index.html','text/html'),
                '/style.css':('style.css','text/css'),
                '/app.js':('app.js','text/javascript'),
                '/favicon.svg':('favicon.svg','image/svg+xml')}
        if path not in assets:
            self.send_content(404,'text/plain; charset=utf-8',b'Not found')
            return
        name,content_type=assets[path]
        try:
            body=(STATIC/name).read_bytes()
        except OSError:
            self.send_content(503,'text/plain; charset=utf-8',b'Dashboard assets unavailable')
            return
        self.send_content(200,content_type+'; charset=utf-8',body)


def start_dashboard(port=8765, open_browser=True, base=BASE, stale_after=15):
    server=DashboardServer(('127.0.0.1',port),base,stale_after)
    threading.Thread(target=server.serve_forever,name='dashboard',daemon=True).start()
    url=f'http://127.0.0.1:{server.server_port}'
    print(f'Painel disponível em {url}',flush=True)
    if open_browser:
        try:
            webbrowser.open(url)
        except webbrowser.Error:
            pass
    return server


def main():
    parser=argparse.ArgumentParser(description='Painel local das unidades geradoras')
    parser.add_argument('--port',type=int,default=8765)
    parser.add_argument('--no-browser',action='store_true',help='Não abre o navegador automaticamente')
    args=parser.parse_args()
    if not 1<=args.port<=65535:
        parser.error('port deve estar entre 1 e 65535')
    try:
        server=start_dashboard(args.port,not args.no_browser)
    except OSError as error:
        parser.exit(1,f'Não foi possível abrir o painel: {error}. Tente outra porta com --port.\n')
    print('O painel acompanha o monitor.py existente. Ctrl+C encerra o painel.',flush=True)
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print('Painel encerrado.')
    finally:
        server.shutdown()
        server.server_close()


if __name__=='__main__':
    main()
