#!/usr/bin/env python3
"""Cloud FAI Scout launcher: local API + three native Mac windows.

Windows (opened together):
  1. Cloud FAI Scout · 点云候选测量项   /        (existing scout view)
  2. i追溯 · 缺陷追溯                   /trace   (trace chain / evidence)
  3. 缺陷分析 · 缺陷分析                /analyze (analytics / defect intelligence)
The launcher starts one local API server and three tiny helper processes (one
native window each), which is more reliable on macOS than pywebview's multi-
window mode. Windows are placed left-to-right: scout, i追溯, 缺陷分析.
"""
from __future__ import annotations
import argparse, json, os, signal, socket, subprocess, sys, threading, time, webbrowser
from pathlib import Path

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))

WINDOWS = [
    ('Cloud FAI Scout · 点云候选测量项', '/', 1540, 940),
    ('i追溯 · 缺陷追溯', '/trace', 1540, 940),
    ('缺陷分析 · 缺陷分析', '/analyze', 1540, 940),
]
DATA = BASE / 'data'
LOG = DATA / 'launch.log'
READY = DATA / 'window_ready'


def log(msg):
    try:
        DATA.mkdir(exist_ok=True)
        with open(LOG, 'a', encoding='utf-8') as f:
            f.write(time.strftime('[%H:%M:%S] ') + str(msg) + '\n')
    except Exception:
        pass
    print(msg, flush=True)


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


def run_child(args):
    """One native window in its own process (accessory app, no extra Dock icon)."""
    import webview
    from PyObjCTools import AppHelper
    try:
        from AppKit import NSApplication
        NSApplication.sharedApplication().setActivationPolicy_(1)  # accessory
    except Exception as exc:
        log('child policy: ' + str(exc))
    url = f'http://127.0.0.1:{args.port}' + args.route
    win = webview.create_window(args.title, url, width=1540, height=940, min_size=(1180, 760),
                                background_color='#070b12', focus=True)

    def place():
        try:
            from AppKit import NSScreen, NSMakeRect, NSApplication
            screens = sorted(list(NSScreen.screens()), key=lambda sc: sc.frame().origin.x)
            ns = getattr(win, 'native', None)
            if ns is not None and screens:
                idx = max(0, min(2, int(args.screen)))
                if len(screens) >= 3:
                    scr = screens[idx]; off = 0
                elif len(screens) == 2:
                    scr = screens[idx % 2]; off = 44 if idx == 2 else 0
                else:
                    scr = screens[0]; off = idx * 44
                sf = scr.frame(); fr = ns.frame()
                fw = 1540.0; fh = 968.0  # content 1540x940 + title bar
                x = sf.origin.x + max(0, (sf.size.width - fw) / 2) + off
                top = sf.origin.y + sf.size.height - 16 - off * 0.5
                y = top - fh
                ns.setFrame_display_(NSMakeRect(x, y, fw, fh), True)
                try:
                    ns.makeKeyAndOrderFront_(None)
                except Exception:
                    try:
                        ns.orderFront_(None)
                    except Exception:
                        pass
                try:
                    NSApplication.sharedApplication().activateIgnoringOtherApps_(True)
                except Exception:
                    pass
                log('placed child %s at %s,%s size %sx%s (was %sx%s) on screen x=%s (%s screens)' % (args.screen, int(x), int(y), int(fw), int(fh), int(fr.size.width), int(fr.size.height), int(sf.origin.x), len(screens)))
        except Exception as exc:
            log('child place failed: ' + str(exc))

    def boot():
        try:
            win.events.shown.wait(20)
        except Exception:
            pass
        AppHelper.callAfter(place)
        time.sleep(1.0)
        try:
            (READY / str(args.screen)).write_text('ready', encoding='utf-8')
        except Exception:
            pass
        log('child ready: ' + args.title)

    try:
        webview.start(func=boot)
    except Exception as exc:
        log('child webview failed: ' + str(exc))
        raise


def spawn_children(port):
    """Start 3 window processes; ensure each reports ready (retry twice)."""
    try:
        for i in range(3):
            (READY / str(i)).unlink(missing_ok=True)
    except Exception:
        pass
    procs = []
    # spawn scout, analyze, then trace LAST so the main-display trace window is
    # the last activated app and stays in front at launch.
    spawn_order = [0, 2, 1]
    for i in spawn_order:
        title, path, _w, _h = WINDOWS[i]
        proc = None
        for attempt in range(3):
            try:
                cmd = [sys.executable, str(BASE / 'app.py'), '--child', '--port', str(port),
                       '--route', path, '--title', title, '--screen', str(i)]
                lf = open(LOG, 'a', encoding='utf-8')
                proc = subprocess.Popen(cmd, cwd=str(BASE), stdout=lf, stderr=lf, stdin=subprocess.DEVNULL)
                log('spawn window %s: pid %s attempt %s' % (i, proc.pid, attempt + 1))
                deadline = time.time() + 18
                ready = False
                while time.time() < deadline:
                    if (READY / str(i)).exists():
                        ready = True
                        break
                    if proc.poll() is not None:
                        break
                    time.sleep(0.25)
                if ready:
                    break
                log('window %s not ready (exit=%s); retrying' % (i, proc.poll()))
                try:
                    if proc.poll() is None:
                        proc.terminate()
                except Exception:
                    pass
                proc = None
                time.sleep(1.2)
            except Exception as exc:
                log('spawn window %s failed: %s' % (i, exc))
                proc = None
                time.sleep(1.0)
        if proc is not None:
            procs.append(proc)
        time.sleep(0.7)
    return procs


def run_launcher(args):
    port = args.port or free_port()
    base = f'http://127.0.0.1:{port}'
    url = base + '/'
    import uvicorn
    from app.server import create_app
    server = uvicorn.Server(uvicorn.Config(create_app(), host=args.host, port=port, log_level='warning', access_log=False))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    if not wait_health(port):
        print('server failed to start', file=sys.stderr)
        sys.exit(2)
    READY.mkdir(exist_ok=True)
    (DATA / 'runtime.json').write_text(json.dumps({
        'url': url,
        'urls': {'scout': url, 'trace': base + '/trace', 'analyze': base + '/analyze'},
        'pid': os.getpid(), 'native': not args.browser,
    }, ensure_ascii=False), encoding='utf-8')
    log('Cloud FAI Scout: ' + url + '  (3 windows: scout / i追溯 / 缺陷分析)')
    if args.no_open:
        try:
            while True:
                time.sleep(1)
        except KeyboardInterrupt:
            pass
        return
    if args.browser or not args.native:
        for _title, path, *_rest in WINDOWS:
            webbrowser.open(base + path)
        try:
            while True:
                time.sleep(1)
        except KeyboardInterrupt:
            pass
        return
    procs = spawn_children(port)
    log('launcher waiting for %s window processes' % len(procs))
    try:
        while any(p.poll() is None for p in procs):
            time.sleep(0.6)
    except KeyboardInterrupt:
        pass
    finally:
        for p in procs:
            if p.poll() is None:
                try:
                    p.terminate()
                except Exception:
                    pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=0)
    ap.add_argument('--host', default='127.0.0.1')
    ap.add_argument('--native', action='store_true', help='use native windows (default)')
    ap.add_argument('--browser', action='store_true', help='force system browser tabs instead of native windows')
    ap.add_argument('--no-open', action='store_true')
    ap.add_argument('--child', action='store_true', help=argparse.SUPPRESS)
    ap.add_argument('--route', default='/', help=argparse.SUPPRESS)
    ap.add_argument('--title', default='Cloud FAI Scout', help=argparse.SUPPRESS)
    ap.add_argument('--screen', type=int, default=0, help=argparse.SUPPRESS)
    args = ap.parse_args()
    if args.child:
        run_child(args)
    else:
        run_launcher(args)


if __name__ == '__main__':
    main()
