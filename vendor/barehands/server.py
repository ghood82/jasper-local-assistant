#!/usr/bin/env python3
"""barehands server — serves the hand-tracked air-board on localhost.

localhost = a secure context, which is what lets the browser open your
camera for the tracker page. The helper binds only to loopback; access to data requires a launch token.

Endpoints:
  GET  /stage.html, /media/*   the pages + the media airlock
  POST /state                  tracker's ~45Hz scene heartbeat; the response
                               carries queued commands (the command channel)
  GET  /state                  the render page mirrors the scene from here
  POST /cmd                    board commands (your AI -> the board)
  GET  /config                 the barehands.json config (name + orbs)
  GET  /tree?orb=N             a notes orb's folder tree — read-only, JAILED
  GET  /note?f=N/<rel>         one note's text — read-only, JAILED
  GET  /props                  the media airlock as a browsable tree
  GET  /orb                    your assistant's live state (the ring reads it)

Config lives in barehands.json next to this file:
  { "name": "Assistant", "port": 8794,
    "orbs": [ { "title": "Notes", "path": "sample-notes", "kind": "notes" },
              { "title": "Props", "path": "media",        "kind": "media" } ] }

"notes" orbs may point at ANY folder of markdown (an Obsidian vault is
just a folder of markdown). The "media" orb is always the repo's ./media
folder — the airlock: the only place images/models ever stage from.

Your AI drives the ring by writing tiny files into ./state/ :
  state/state      one word: idle | listening | thinking | speaking
  state/mood.json  {"mood": "green"|"amber"|"red", "ts": <unix time>}
  state/wave.json  {"samples": [0..1 x 64], "ts": <unix time>}
Missing files are fine — the ring just idles.
"""
import json
import os
import secrets
import threading
import sys
import mimetypes
import shutil
import time
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

_DISCONNECT_ERRS = (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError)

HERE = Path(__file__).resolve().parent


def find_stage_root():
    """Evaluation assets stay under the vendor directory until explicitly enabled."""
    for cand in (
        HERE / "ui" / "stage.html",
        HERE / "stage.html",
        HERE.parent.parent / "dist" / "barehands" / "stage.html",
    ):
        if cand.is_file():
            return cand.parent
    return None


STAGE_ROOT = find_stage_root()


def load_config():
    cfg = {"name": "Assistant", "port": 8794, "orbs": []}
    try:
        cfg.update(json.loads(Path(os.environ.get("JASPER_BAREHANDS_CONFIG", str(HERE / "barehands.json"))).read_text()))
    except Exception:
        pass
    if not cfg.get("orbs"):
        cfg["orbs"] = [
            {"title": "Notes", "path": "sample-notes", "kind": "notes"},
            {"title": "Props", "path": "media", "kind": "media"},
        ]
    for orb in cfg["orbs"]:
        orb["path"] = str(Path(str(orb.get("path", ""))).expanduser())
    return cfg


CONFIG = load_config()
AUTH_TOKEN = os.environ.get("JASPER_BAREHANDS_TOKEN", "")
ALLOWED_ORIGINS = set(filter(None, os.environ.get("JASPER_BAREHANDS_ORIGINS", "").split(",")))
STATE_LOCK = threading.Lock()
STATE_TTL_SECONDS = 30
_STATE_AT = 0.0


def orb_root(i):
    """Resolve a notes orb's jail root, or None."""
    try:
        index = int(i)
        assert 0 <= index < len(CONFIG["orbs"])
        orb = CONFIG["orbs"][index]
        assert orb.get("kind") == "notes"
        p = Path(orb["path"])
        if not p.is_absolute():
            p = HERE / p
        return p.resolve()
    except Exception:
        return None


_STATE = b"{}"          # latest scene state: tracker POSTs, render GETs
_CMDS = []              # queued board commands (your AI -> tracker)
_ALLOWED = ("add_img", "add_card", "clear", "reset", "hand", "give",
            "yank", "hover", "scroll_note", "widget", "explode", "assemble")


class Handler(SimpleHTTPRequestHandler):
    timeout = 20
    protocol_version = "HTTP/1.1"

    def _request_allowed(self, *, authenticate=True):
        try:
            host = urllib.parse.urlsplit("http://" + self.headers.get("Host", ""))
            if host.hostname not in ("127.0.0.1", "localhost") or host.port != self.server.server_port:
                return False
            origin = self.headers.get("Origin", "")
            own_origins = {f"http://127.0.0.1:{self.server.server_port}", f"http://localhost:{self.server.server_port}"}
            if origin and origin not in ALLOWED_ORIGINS | own_origins:
                return False
            if not authenticate:
                return True
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
            supplied = self.headers.get("Authorization", "").removeprefix("Bearer ") or (query.get("token") or [""])[0]
            return bool(AUTH_TOKEN) and secrets.compare_digest(supplied, AUTH_TOKEN)
        except (ValueError, TypeError):
            return False

    def _reject_untrusted_request(self, *, authenticate=True):
        if self._request_allowed(authenticate=authenticate):
            return False
        self.close_connection = True
        self._json({"error": "Forbidden"}, 403)
        return True

    def end_headers(self):
        origin = self.headers.get("Origin", "")
        if origin and self._request_allowed(authenticate=False):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _drop_client(self):
        self.close_connection = True
        try:
            self.connection.close()
        except Exception:
            pass

    def copyfile(self, source, outputfile):
        try:
            shutil.copyfileobj(source, outputfile)
        except _DISCONNECT_ERRS:
            self._drop_client()

    def finish(self):
        try:
            super().finish()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError, OSError):
            self._drop_client()

    def handle_one_request(self):
        try:
            super().handle_one_request()
        except _DISCONNECT_ERRS:
            self._drop_client()

    def log_error(self, format, *args):
        msg = format % args if args else str(format)
        if any(name in msg for name in (
            "BrokenPipeError", "ConnectionResetError", "ConnectionAbortedError", "TimeoutError",
        )):
            self._drop_client()
            return
        super().log_error(format, *args)

    def do_OPTIONS(self):
        if self._reject_untrusted_request(authenticate=False):
            return
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(HERE), **k)

    def log_message(self, *a):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self._safe_write(body)

    def do_POST(self):
        global _STATE, _STATE_AT
        if self._reject_untrusted_request():
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 262144:
                self.close_connection = True
                return self._json({"error": "Invalid body size"}, 413)
            body = self.rfile.read(length)
            value = json.loads(body)
            if not isinstance(value, dict):
                raise ValueError("Body must be an object")
        except (ValueError, UnicodeDecodeError):
            self.close_connection = True
            return self._json({"error": "Invalid JSON body"}, 400)
        route = urllib.parse.urlsplit(self.path).path
        if route == "/state":
            with STATE_LOCK:
                _STATE = json.dumps(value).encode()
                _STATE_AT = time.monotonic()
                commands = _CMDS[:8]
                del _CMDS[:8]
            return self._json(commands)
        if route == "/cmd":
            try:
                cmd = value
                if cmd.get("a") not in _ALLOWED:
                    raise ValueError("Unknown command")
                if cmd["a"] in ("add_img", "hand", "give") and cmd.get("src"):
                    rel = str(cmd["src"]).removeprefix("/").removeprefix("media/")
                    media = (HERE / "media").resolve()
                    target = (media / rel).resolve()
                    if media not in target.parents or not target.is_file():
                        name = Path(rel).name.lower()
                        hits = [p.resolve() for p in media.rglob("*") if p.is_file()
                                and media in p.resolve().parents and p.name.lower() == name] if name else []
                        if len(hits) != 1:
                            raise ValueError("Not in media airlock")
                        target = hits[0]
                    cmd["src"] = "/media/" + target.relative_to(media).as_posix()
                with STATE_LOCK:
                    if len(_CMDS) >= 256:
                        return self._json({"error": "Command queue is full"}, 429)
                    _CMDS.append(cmd)
                self.send_response(204)
                self.send_header("Content-Length", "0")
                self.end_headers()
            except (ValueError, TypeError):
                self._json({"error": "Invalid board command"}, 400)
            return
        self._json({"error": "Not found"}, 404)

    def _safe_write(self, data):
        if not data or self.command == "HEAD":
            return
        try:
            self.wfile.write(data)
        except _DISCONNECT_ERRS:
            self._drop_client()

    def _send_stage_file(self, rel, body=True):
        if STAGE_ROOT is None:
            return self._json({"error": "Not found"}, 404)
        path_only = "/" + rel.lstrip("/")
        roots = [STAGE_ROOT.resolve()]
        if path_only.startswith("/barehands/vendor/three/"):
            roots = [(HERE.parent.parent / "node_modules" / "three").resolve()]
            rel = path_only[len("/barehands/vendor/three/"):]
        elif path_only.startswith("/barehands/"):
            rel = path_only[len("/barehands/"):]

        target = None
        for root in roots:
            cand = (root / rel).resolve()
            if cand.is_file() and (cand == root or root in cand.parents):
                target = cand
                break
        if target is None:
            return self._json({"error": "Not found"}, 404)
        size = target.stat().st_size
        ctype = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        if target.suffix == ".mjs":
            ctype = "text/javascript"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        if target.name == "stage.html":
            self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if not body:
            return
        try:
            with target.open("rb") as fh:
                self.copyfile(fh, self.wfile)
        except _DISCONNECT_ERRS:
            self._drop_client()

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path_only = urllib.parse.urlsplit(self.path).path
        public_asset = path_only == "/stage.html" or path_only.startswith("/barehands/")
        if self._reject_untrusted_request(authenticate=not public_asset):
            return
        if public_asset:
            self._send_stage_file(path_only.lstrip("/"), body=self.command != "HEAD")
            return
        # Remove authentication query arguments before dispatch; endpoint query
        # arguments are retained only for the bounded file/tree lookups.
        if path_only in ("/config", "/props", "/orb", "/state"):
            self.path = path_only
        if self.path == "/config":
            # the page builds its ring name + orb bloom from this
            self._json({"name": CONFIG.get("name", "Assistant"),
                        "orbs": [{"title": o.get("title", "?"),
                                  "kind": o.get("kind", "notes")}
                                 for o in CONFIG["orbs"]]})
            return
        if path_only == "/tree":
            # a notes orb's folder tree. Jailed to that orb's configured
            # folder, .md only, CLAUDE.md (AI config, not a note) excluded.
            q = urllib.parse.parse_qs(
                urllib.parse.urlparse(self.path).query)
            idx = (q.get("orb") or ["0"])[0]
            root = orb_root(idx)
            if root is None or not root.is_dir():
                self._json({"name": "?", "notes": [], "dirs": []}, 404)
                return

            def walk(d):
                out = {"name": d.name, "notes": [], "dirs": []}
                for p in sorted(d.iterdir()):
                    if p.name.startswith(".") or p.is_symlink():
                        continue
                    if p.is_dir():
                        sub = walk(p)
                        if sub["notes"] or sub["dirs"]:
                            out["dirs"].append(sub)
                    elif p.suffix == ".md" and p.name.upper() != "CLAUDE.MD":
                        # note files travel as "<orb>/<relpath>" so /note
                        # knows which jail to resolve them against
                        out["notes"].append(
                            {"title": p.stem,
                             "file": f"{int(idx)}/{p.relative_to(root)}"})
                return out
            try:
                tree = walk(root)
                tree["name"] = CONFIG["orbs"][int(idx)].get("title", tree["name"])
                self._json(tree)
            except Exception:
                self._json({"name": "?", "notes": [], "dirs": []}, 500)
            return
        if self.path == "/props":
            # the media airlock as a browsable tree — live filesystem
            # read: drop a file in media/, reopen the orb, it's there
            EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".webm",
                    ".glb", ".gltf"}
            media_root = (HERE / "media").resolve()

            def walkm(d):
                out = {"name": d.name, "items": [], "dirs": []}
                for p in sorted(d.iterdir()):
                    if p.name.startswith(".") or p.is_symlink():
                        continue
                    if p.is_dir():
                        sub = walkm(p)
                        if sub["items"] or sub["dirs"]:
                            out["dirs"].append(sub)
                    elif p.suffix.lower() in EXTS:
                        out["items"].append(str(p.relative_to(media_root)))
                return out
            try:
                tree = walkm(media_root)
                tree["name"] = "Props"
                self._json(tree)
            except Exception:
                self._json({"name": "Props", "items": [], "dirs": []}, 500)
            return
        if self.path == "/orb":
            # the ring's heartbeat: your assistant's live state, read from
            # tiny files in ./state/. Every read fails soft — no files,
            # no assistant, no problem: the ring just breathes.
            s_dir = Path(os.environ.get("JASPER_BAREHANDS_STATE_ROOT", str(HERE / "state")))
            out = {"state": "idle", "mood": "green", "wave": None}
            try:
                s = (s_dir / "state").read_text().strip().lower()
                if s in ("idle", "listening", "thinking", "speaking"):
                    out["state"] = s
            except Exception:
                pass
            try:
                m = json.loads((s_dir / "mood.json").read_text())
                if time.time() - float(m.get("ts", 0)) < 45.0:
                    out["mood"] = m.get("mood", "green")
            except Exception:
                pass
            if out["state"] == "speaking":
                try:
                    w = json.loads((s_dir / "wave.json").read_text())
                    if time.time() - float(w.get("ts", 0)) < 0.6:
                        out["wave"] = w.get("samples", [])[:64]
                except Exception:
                    pass
            self._json(out)
            return
        if self.path == "/state":
            with STATE_LOCK:
                body = _STATE if time.monotonic() - _STATE_AT < STATE_TTL_SECONDS else b"{}"
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            return self._safe_write(body)
        if path_only.startswith("/media/"):
            root = (HERE / "media").resolve()
            target = (root / urllib.parse.unquote(path_only[len("/media/"):])).resolve()
            if root not in target.parents or not target.is_file():
                return self._json({"error": "Not found"}, 404)
            body = target.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", mimetypes.guess_type(str(target))[0] or "application/octet-stream")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            return self._safe_write(body)
        if path_only != "/note":
            return self._json({"error": "Not found"}, 404)
        # one note's text: f=<orb>/<relpath>, resolved against that orb's
        # jail. Inside the root, .md only, must exist — anything else 404s.
        q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        rel = (q.get("f") or [""])[0]
        idx, _, rel = rel.partition("/")
        root = orb_root(idx)
        if root is None:
            return self._json({"error": "Not found"}, 404)
        target = (root / rel).resolve()
        if (root not in target.parents) or target.suffix != ".md" \
                or not target.is_file() or target.name.upper() == "CLAUDE.MD" or any(part.startswith(".") for part in Path(rel).parts):
            return self._json({"error": "Not found"}, 404)
        body = target.read_text(encoding="utf-8", errors="replace").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self._safe_write(body)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 64

    def handle_error(self, request, client_address):
        err = sys.exc_info()[1]
        if isinstance(err, _DISCONNECT_ERRS):
            return
        super().handle_error(request, client_address)


if __name__ == "__main__":
    if len(AUTH_TOKEN) < 32:
        raise SystemExit("JASPER_BAREHANDS_TOKEN with at least 32 characters is required")
    port = int(CONFIG.get("port", 8794))
    server = Server(("127.0.0.1", port), Handler)
    nonce = os.environ.get("JASPER_BAREHANDS_READY_NONCE", "")
    print(json.dumps({"type": "jasper-barehands-ready", "port": server.server_port, "nonce": nonce}), flush=True)
    server.serve_forever()
