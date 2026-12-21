#!/usr/bin/env python3
"""Cloud FAI Scout launcher: local API + native Mac window (pywebview) or browser."""
from __future__ import annotations
import argparse, json, socket, sys, threading, time, webbrowser
from pathlib import Path

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))


def free_port(start=7899):
    for port in range(start, start + 80):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(('127.0.0.1', port))
                return port
            except OSError:
                continue
    raise RuntimeError('no free port')


def wait_health(port, timeout=25):
    import urllib.request
    end = time.time() + timeout
    while time.time() < end:
        try:
            with urllib.request.urlopen(f'http://127.0.0.1:{port}/healthz', timeout=1.5) as r:
                if r.status == 200:
                    return True
        except Exception:
            time.sleep(0.25)
    return False


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=0)
    ap.add_argument('--host', default='127.0.0.1')
    ap.add_argument('--native', action='store_true', help='use native pywebview window (default)')
    ap.add_argument('--browser', action='store_true', help='force system browser instead of native window')
    ap.add_argument('--no-open', action='store_true')
    args = ap.parse_args()
    port = args.port or free_port()
    url = f'http://127.0.0.1:{port}/'
    import uvicorn
    from app.server import create_app
    server = uvicorn.Server(uvicorn.Config(create_app(), host=args.host, port=port, log_level='warning', access_log=False))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    if not wait_health(port):
        print('server failed to start', file=sys.stderr)
        sys.exit(2)
    (BASE / 'data' / 'runtime.json').write_text(json.dumps({'url': url, 'pid': __import__('os').getpid(), 'native': not args.browser}, ensure_ascii=False), encoding='utf-8')
    print(f'Cloud FAI Scout: {url}', flush=True)
    if args.no_open:
        try:
            while True:
                time.sleep(1)
        except KeyboardInterrupt:
            pass
        return
    if not args.browser:
        try:
            import webview
            webview.create_window('Cloud FAI Scout', url, width=1500, height=960, min_size=(1180, 760), background_color='#0b0f14')
            webview.start()
            return
        except Exception as exc:
            print('native window unavailable, falling back to browser:', exc, file=sys.stderr)
    webbrowser.open(url)
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
