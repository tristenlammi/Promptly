"""The live preview: the owner sees the project running, inside Promptly.

The app (a dev server an agent started, or a folder of pages) runs **inside
the project's sandbox** on the owner's computer and stays there: no port is
opened on that computer or its network. A page of the app is fetched by the
runner's helper from the sandbox's own loopback and comes here over the line
the runner already holds (``preview.fetch`` / ``preview.read``, pulled a piece
at a time). This module is the server's end: which previews are open, who may
see one, and what crosses in each direction.

**Why it is safe to show somebody's app from this server's own address.**
Promptly is one origin behind one port. A page served from that origin
normally runs *as* Promptly: it could read the session and call the API as
the person signed in. So a previewed page is never served as an ordinary
page of this origin:

* every answer from the preview route carries
  ``Content-Security-Policy: sandbox ...`` with no ``allow-same-origin``. The
  browser then gives the page an **opaque origin**: no cookies, no
  ``localStorage``, no service worker, and no way to read anything of
  Promptly's, whether it is shown in the Preview tab's frame or opened in a
  tab of its own. The frame itself is sandboxed the same way, a second time;
* a preview is reached by a **key in the path**, not by the session. The key
  is long, random, made when the preview is opened, given only to the
  project's owner (signed in, through the ordinary API), and stops working
  when the preview is stopped, replaced, left unused for two hours, or twelve
  hours old. A sandboxed page sends no cookies, so there is nothing else the
  route could go by, and nothing of the owner's rides along;
* what the browser sends is cleaned before it goes to the app: Promptly's
  cookies and its ``Authorization`` never do, nor where the request came from;
* what the app sends back is an allow-list: it cannot set a cookie on this
  origin, loosen the sandbox, or hand the web server in front an instruction
  (``X-Accel-Redirect``).

Kept in this process's memory (one uvicorn worker, see CLAUDE.md), like the
lines to the runners: a server restart closes every preview.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import hashlib
import html
import logging
import re
import secrets
import time
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import quote

from starlette.requests import Request
from starlette.responses import Response, StreamingResponse
from starlette.websockets import WebSocket, WebSocketDisconnect

from app.background import spawn

from . import events, preview_ws, relay, scrub

logger = logging.getLogger("promptly.projects.preview")

PREFIX = "/api/projects/pv/"
_KEY = re.compile(r"^[A-Za-z0-9_-]{32,64}$")

# A preview nobody has loaded anything from for this long is closed...
IDLE_S = 2 * 3600.0
# ...and none lives longer than this, however busy.
MAX_AGE_S = 12 * 3600.0
# One piece of a body, either way. The runner's limit is the same.
PIECE = 256 * 1024
MAX_REQUEST_BODY = 32 * 1024 * 1024
MAX_TARGET = 8000
# Requests of one preview being started at the runner at once, and responses
# (or sockets) open at once. The runner's line carries 64 requests in all,
# and a project's agents need room on it too.
MAX_STARTING = 12
MAX_OPEN = 24
MAX_SOCKETS = 6
READ_WAIT_MS = 15_000
# A plain response that is still going after this long is ended (an event
# stream reconnects by itself).
MAX_RESPONSE_S = 30 * 60.0
OPEN_WAIT_S = 20
MAX_PREVIEWS = 200
# How often previews that ran out are looked for (and their apps stopped on the computer).
SWEEP_S = 300.0

# What every answer from the preview route says, whatever the app said.
SANDBOX = "sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads allow-pointer-lock"
ISOLATION = {
    "Content-Security-Policy": f"{SANDBOX}; frame-ancestors 'self'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    # A sandboxed page has no origin, so its own scripts, styles and fonts are
    # "cross-origin" loads of this route. No credentials are ever allowed.
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "*",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "X-Robots-Tag": "noindex, nofollow",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), display-capture=(), payment=(), usb=()",
}

# Of what the app answers, only these go on to the browser (and ``X-`` headers of its own, with exceptions).
_PASS = frozenset(
    {
        "content-type", "content-encoding", "content-language", "content-disposition", "content-range", "accept-ranges",
        "cache-control", "etag", "last-modified", "expires", "vary", "age", "pragma", "retry-after", "server-timing",
        "sourcemap", "allow",
    }
)  # fmt: skip
_NEVER_X = ("x-accel-", "x-forwarded-", "x-frame-options", "x-xss-protection", "x-content-type-options", "x-real-ip", "x-robots-tag", "x-sendfile", "x-lighttpd-", "x-content-security-policy", "x-webkit-csp")

# Of what the browser sends, these never go on to the app.
_DROP = frozenset(
    {
        "host", "cookie", "connection", "keep-alive", "proxy-authorization", "proxy-connection", "te", "trailer",
        "transfer-encoding", "upgrade", "content-length", "expect", "origin", "referer", "forwarded", "via",
        "x-real-ip", "true-client-ip", "cdn-loop", "x-request-id",
        "sec-websocket-key", "sec-websocket-version", "sec-websocket-extensions", "sec-websocket-protocol", "sec-websocket-accept",
    }
)  # fmt: skip
_DROP_PREFIX = ("x-forwarded-", "cf-", "sec-fetch-")
_TOKEN = re.compile(r"^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$")
_LOCAL = re.compile(r"^https?://(?:localhost|127\.0\.0\.1|\[::1\])(?::(\d{1,5}))?(/.*)?$", re.I)

TOOL_NAMES = ("preview_start", "preview_stop")


@dataclass
class Preview:
    project_id: uuid.UUID
    user_id: uuid.UUID
    runner_id: uuid.UUID
    folder_id: str
    key: str
    # The runner's own name for it: a request for a preview it has since replaced is refused there.
    runner_preview: str
    mode: str
    port: int | None = None
    static_dir: str | None = None
    by_command: bool = False
    # The app was told the path prefix it is shown under (its command used
    # PROMPTLY_PREVIEW_BASE), so it expects requests *with* that prefix, the way
    # a dev server given a base path does. Otherwise the prefix is taken off and
    # the app sees paths from ``/``.
    keep_prefix: bool = False
    opened: float = field(default_factory=time.time)
    born: float = field(default_factory=time.monotonic)
    used: float = field(default_factory=time.monotonic)
    starting: int = 0
    open: int = 0
    sockets: int = 0
    # When its owner was last seen to be allowed to use Projects.
    checked: float = field(default_factory=time.monotonic)
    # Its address of its own (``preview_origin.py``): the first label of the host it is
    # shown at, the one-time tickets not yet used (digest -> runs out at) and the browsers
    # let in (digest of their cookie -> what was said when they came in). All die with it.
    label: str = ""
    tickets: dict[str, float] = field(default_factory=dict)
    sessions: dict[str, Any] = field(default_factory=dict)
    # Set when this server lets go of it (stopped, replaced, run out): its live sockets end with it.
    closed: asyncio.Event = field(default_factory=asyncio.Event)

    @property
    def base(self) -> str:
        return f"{PREFIX}{self.key}/"


_by_project: dict[uuid.UUID, Preview] = {}
_by_key: dict[str, Preview] = {}
_by_label: dict[str, Preview] = {}
# Previews that ran out here, whose app may still be running on the computer:
# the sweeper tells the computer to stop it. One per project at most.
_stale: dict[uuid.UUID, Preview] = {}


def reset() -> None:
    """Tests."""
    for pv in _by_project.values():
        pv.closed.set()
    _by_project.clear()
    _by_key.clear()
    _by_label.clear()
    _stale.clear()


def _digest(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


def new_key() -> str:
    return secrets.token_urlsafe(32)


LABEL = re.compile(r"^pv[a-z2-7]{52}$")


def new_label() -> str:
    """The first label of a preview's own address: ``pv`` and 256 random bits
    in lowercase letters and digits (54 characters; a DNS label holds 63, which
    leaves room for ``-<port>`` when a project has several services). Made
    beside the key, not from it: a name is looked up by resolvers and is seen
    on the wire when a secure connection is opened, so it is treated as an
    address, never as the thing that lets somebody in, and knowing it says
    nothing about the key."""
    return "pv" + base64.b32encode(secrets.token_bytes(32)).decode().lower().rstrip("=")


def find_label(label: str) -> Preview | None:
    """The open preview shown at this label, or None (as :func:`find`)."""
    if not isinstance(label, str) or not LABEL.match(label):
        return None
    pv = _by_label.get(label)
    if pv is None:
        return None
    if _expired(pv):
        _expire(pv)
        return None
    return pv


def of_project(project_id: uuid.UUID) -> Preview | None:
    pv = _by_project.get(project_id)
    if pv is not None and _expired(pv):
        _expire(pv)
        return None
    return pv


def _expired(pv: Preview) -> bool:
    now = time.monotonic()
    return now - pv.used > IDLE_S or now - pv.born > MAX_AGE_S


def _expire(pv: Preview) -> None:
    """It ran out: its key stops working now, and the sweeper stops its app on the computer."""
    if _by_project.get(pv.project_id) is pv:
        forget(pv.project_id)
    else:
        pv.closed.set()
    if pv.project_id in _stale or len(_stale) < MAX_PREVIEWS:
        _stale[pv.project_id] = pv


def find(key: str) -> Preview | None:
    """The open preview this key is for, or None. A key that is the wrong
    shape, unknown, stopped or run out all look the same from outside."""
    if not isinstance(key, str) or not _KEY.match(key):
        return None
    pv = _by_key.get(_digest(key))
    if pv is None or not secrets.compare_digest(pv.key, key):
        return None
    if _expired(pv):
        _expire(pv)
        return None
    return pv


def forget_all() -> None:
    """Projects was switched off: every preview's key stops working now."""
    for project_id in list(_by_project):
        forget(project_id)


# How often a preview in use looks again at whether its owner may still use Projects.
RECHECK_S = 60.0


async def still_allowed(pv: Preview) -> bool:
    """Whether the preview's owner may use Projects right now (the feature is
    on, the account is an admin's and is in good standing). Looked up at most
    once a minute per preview, with a short session of its own; a no forgets
    the preview. So a key does not outlive its owner's access by more than
    that minute, whoever holds it."""
    now = time.monotonic()
    if now - pv.checked < RECHECK_S:
        return True
    from app.auth.models import User
    from app.database import SessionLocal

    from . import access

    try:
        async with SessionLocal() as db:
            owner = await db.get(User, pv.user_id)
            ok = owner is not None and getattr(owner, "is_active", True) is not False and await access.allowed(db, owner)
    except Exception:  # noqa: BLE001 - when in doubt, nothing is shown
        logger.exception("checking a preview's owner failed")
        return False
    if not ok:
        forget(pv.project_id)
        return False
    pv.checked = now
    return True


def forget(project_id: uuid.UUID) -> Preview | None:
    """This server's record of a project's preview goes: its key stops working now."""
    pv = _by_project.pop(project_id, None)
    if pv is not None:
        _by_key.pop(_digest(pv.key), None)
        # Its own address goes with it, and so does every browser's way in.
        _by_label.pop(pv.label, None)
        pv.tickets.clear()
        pv.sessions.clear()
        # Its sockets close now, whoever holds them.
        pv.closed.set()
        events.publish(pv.user_id, {"type": "preview", "project": str(project_id), "open": False})
    return pv


async def sweep() -> int:
    """Previews that ran out are let go of here, and the computer is told to
    stop each one's app, so nothing goes on running in the sandbox for a
    preview nobody can reach. How many were stopped there."""
    for pv in [v for v in list(_by_project.values()) if _expired(v)]:
        _expire(pv)
    todo = list(_stale.values())
    _stale.clear()
    stopped = 0
    for pv in todo:
        # A newer one is open for that project (the computer replaced the old one itself), or the computer is away.
        if pv.project_id in _by_project or not relay.online(pv.runner_id):
            continue
        try:
            said = await relay.request(pv.runner_id, pv.user_id, "preview.status", {}, folder=pv.folder_id, timeout=15)
            there = said.get("preview") if isinstance(said, dict) else None
            # Only the very preview that ran out: never one started since.
            if not isinstance(there, dict) or there.get("preview") != pv.runner_preview or pv.project_id in _by_project:
                continue
            await relay.request(pv.runner_id, pv.user_id, "preview.close", {}, folder=pv.folder_id, timeout=30)
            stopped += 1
        except (relay.RunnerSaidNo, relay.RunnerOffline, relay.RunnerTimeout, relay.NotYours, ValueError):
            continue
    return stopped


_sweeper: asyncio.Task | None = None


async def _sweep_forever() -> None:
    while True:
        await asyncio.sleep(SWEEP_S)
        try:
            await sweep()
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001
            logger.error("preview sweep failed: %s", type(e).__name__)


def start_sweeper() -> None:
    """Server start. In this process, because the previews live here."""
    global _sweeper
    if _sweeper is None or _sweeper.done():
        _sweeper = spawn(_sweep_forever(), name="proj-preview-sweep")


async def stop_sweeper() -> None:
    global _sweeper
    task, _sweeper = _sweeper, None
    if task is not None and not task.done():
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


def remember(
    project_id: uuid.UUID, user_id: uuid.UUID, runner_id: uuid.UUID, folder_id: str, key: str, answer: Any, *, keep_prefix: bool = False
) -> Preview | None:
    """A preview the runner has just opened. ``answer`` is a computer talking:
    only what is the right shape is kept."""
    if not isinstance(answer, dict):
        return None
    name = answer.get("preview")
    mode = answer.get("mode")
    port = answer.get("port")
    if not isinstance(name, str) or not (1 <= len(name) <= 64) or mode not in ("port", "static"):
        return None
    if mode == "port" and not (isinstance(port, int) and not isinstance(port, bool) and 1024 <= port <= 65535):
        return None
    forget(project_id)
    if len(_by_project) >= MAX_PREVIEWS:
        for stale in [v for v in _by_project.values() if _expired(v)]:
            _expire(stale)
        if len(_by_project) >= MAX_PREVIEWS:
            return None
    static_dir = answer.get("static_dir")
    pv = Preview(
        project_id=project_id,
        user_id=user_id,
        runner_id=runner_id,
        folder_id=folder_id,
        key=key,
        runner_preview=name,
        mode=mode,
        port=port if mode == "port" else None,
        static_dir=static_dir[:400] if mode == "static" and isinstance(static_dir, str) else None,
        by_command=isinstance(answer.get("running"), bool),
        keep_prefix=keep_prefix and mode == "port",
        label=new_label(),
    )
    _by_project[project_id] = pv
    _by_key[_digest(key)] = pv
    _by_label[pv.label] = pv
    events.publish(user_id, {"type": "preview", "project": str(project_id), "open": True})
    return pv


# ------------------------------------------------------------------ talking to the runner


class Problem(Exception):
    """Why a piece of a preview can't be shown: a status and plain words."""

    def __init__(self, status: int, words: str, *, retry: bool = False) -> None:
        super().__init__(words)
        self.status, self.words, self.retry = status, words, retry


def _problem(pv: Preview, e: Exception) -> Problem:
    if isinstance(e, relay.RunnerSaidNo):
        if e.code == "no_preview":
            # The runner has no such preview any more (stopped there, or the sandbox went away).
            # (Only this one: a socket of one that was since replaced must not take the new one with it.)
            if _by_project.get(pv.project_id) is pv:
                forget(pv.project_id)
            return Problem(410, "This preview has stopped. Start it again from the project's Preview tab.")
        if e.code == "not_listening":
            where = f"port {pv.port}" if pv.port else "that port"
            return Problem(502, f"Nothing is answering on {where} in the sandbox yet. If the app is still starting, this page shows it as soon as it is up.", retry=True)
        if e.code == "paused":
            return Problem(503, relay.PAUSED_ON_PC)
        if e.code == "halted":
            return Problem(503, relay.HALTED_ON_PC)
        if e.code == "busy":
            return Problem(503, "Too much of the preview is loading at once. Try again in a moment.", retry=True)
        if e.code == "refused":
            return Problem(400, "That address can't be asked of a preview.")
        if e.code == "too_big":
            return Problem(413, "That is too much to send to the app in one go.")
        if e.code == "timeout":
            return Problem(504, "The app took too long to answer.")
        if e.code == "no_stream":
            return Problem(502, "The app closed the connection.")
        if e.code == "unknown_op":
            return Problem(501, "Promptly Desktop on your computer is too old to show a preview. Update it.")
        return Problem(502, "The app's answer could not be read.")
    if isinstance(e, relay.RunnerTimeout):
        return Problem(504, "Your computer took too long to answer.")
    if isinstance(e, relay.RunnerOffline):
        return Problem(503, "Your computer is away, so the preview can't be shown. It comes back when the computer is connected again.", retry=True)
    return Problem(502, "The preview can't be shown right now.")


async def _ask(pv: Preview, op: str, args: dict[str, Any], *, timeout: float) -> dict[str, Any]:
    """One request about this preview to its computer, as its owner. Raises :class:`Problem`."""
    try:
        call = await relay.start(pv.runner_id, pv.user_id, op, {"preview": pv.runner_preview, **args}, folder=pv.folder_id)
        got = await call.result(timeout=timeout)
    except (relay.RunnerSaidNo, relay.RunnerTimeout, relay.RunnerOffline) as e:
        raise _problem(pv, e) from e
    except (relay.NotYours, ValueError) as e:
        raise Problem(502, "The preview can't be shown right now.") from e
    if not isinstance(got, dict):
        raise Problem(502, "The app's answer could not be read.")
    return got


def _drop_later(pv: Preview, stream: Any) -> None:
    """Tell the runner a response is not wanted any more. Nobody waits for it."""
    if not isinstance(stream, str) or not stream:
        return

    async def _go() -> None:
        try:
            await _ask(pv, "preview.drop", {"stream": stream}, timeout=10)
        except Exception:  # noqa: BLE001 - it closes by itself there if this is lost
            pass

    spawn(_go(), name="proj-preview-drop")


def _bytes(got: dict[str, Any]) -> bytes:
    raw = got.get("body")
    if raw in (None, ""):
        return b""
    if not isinstance(raw, str) or len(raw) > PIECE * 4 // 3 + 16:
        raise Problem(502, "The app's answer could not be read.")
    try:
        return base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError) as e:
        raise Problem(502, "The app's answer could not be read.") from e


# ------------------------------------------------------------------ what crosses, each way


def target_of(scope: dict[str, Any], key: str, *, keep_prefix: bool = False) -> str | None:
    """The path and query to ask the app for, exactly as the browser wrote
    them (still percent-encoded). None: not something a preview is asked.
    ``keep_prefix``: the app knows the prefix it is shown under and is asked
    for the whole path; otherwise the prefix is taken off."""
    path = _raw_path(scope)
    head = PREFIX + key
    if not path.startswith(head):
        return None
    rest = path[len(head) :] or "/"
    return _target(rest, scope, head if keep_prefix else "")


def _raw_path(scope: dict[str, Any]) -> str:
    raw = scope.get("raw_path")
    if isinstance(raw, (bytes, bytearray)):
        return bytes(raw).decode("latin-1").split("?", 1)[0]
    return quote(str(scope.get("path", "")), safe="/%:@!$&'()*+,;=-._~")


def _target(rest: str, scope: dict[str, Any], head: str = "") -> str | None:
    if not rest.startswith("/") or rest.startswith("//") or rest.startswith("/\\"):
        return None
    query = scope.get("query_string") or b""
    full = head + rest + ("?" + bytes(query).decode("latin-1") if query else "")
    if len(full) > MAX_TARGET or any(not (0x21 <= ord(c) <= 0x7E) for c in full):
        return None
    return full


def root_target(scope: dict[str, Any]) -> str | None:
    """As :func:`target_of`, for a preview at an address of its own: the app
    is at the root there, so the path is asked for as it is."""
    return _target(_raw_path(scope) or "/", scope)


def request_headers(pv: Preview, headers: Any, method: str) -> list[list[str]]:
    """What of the browser's request goes on to the app.

    Never Promptly's cookies or sign-in, never where the request came from or
    through. An ``Authorization`` header goes on only when the browser itself
    says the request was made by a page with no origin of this site's (the
    sandboxed app: ``Sec-Fetch-Site: cross-site``), so one that a page of
    Promptly's own attached can never reach the app."""
    from_app = (headers.get("sec-fetch-site") or "").lower() == "cross-site"
    out: list[list[str]] = []
    size = 0
    for name, value in headers.items():
        low = name.lower()
        if low in _DROP or low.startswith(_DROP_PREFIX) or not _TOKEN.match(name):
            continue
        if low == "authorization" and not from_app:
            continue
        if any(ord(c) < 0x20 and c != "\t" or ord(c) == 0x7F for c in value) or len(value) > 8000:
            continue
        size += len(name) + len(value) + 4
        if size > 24_000 or len(out) >= 80:
            break
        out.append([name, value])
    if pv.port and method not in ("GET", "HEAD"):
        # To the app this is a request from its own page.
        out.append(["Origin", f"http://localhost:{pv.port}"])
    return out


def _location(pv: Preview, value: str) -> str:
    """A redirect inside the app stays inside the preview."""
    base = pv.base
    if value.startswith("/") and not value.startswith("//"):
        return value if value.startswith(base) else base[:-1] + value
    m = _LOCAL.match(value)
    if m and pv.port and (m.group(1) or "80") == str(pv.port):
        return base[:-1] + (m.group(2) or "/")
    return value


def response_headers(pv: Preview, raw: Any) -> dict[str, str]:
    """What of the app's answer goes on to the browser: an allow-list, then
    this route's own headers on top, which the app cannot change."""
    out: dict[str, str] = {}
    pairs = raw if isinstance(raw, list) else []
    for pair in pairs[:100]:
        if not (isinstance(pair, list) and len(pair) == 2 and isinstance(pair[0], str) and isinstance(pair[1], str)):
            continue
        name, value = pair[0].strip(), pair[1].strip()
        low = name.lower()
        if not _TOKEN.match(name) or len(value) > 8000 or any(ord(c) < 0x20 and c != "\t" or ord(c) == 0x7F for c in value):
            continue
        try:
            value.encode("latin-1")
        except UnicodeEncodeError:
            continue
        if low == "location":
            out["Location"] = _location(pv, value)
        elif low in _PASS or (low.startswith("x-") and not low.startswith(_NEVER_X)):
            out[name] = value
    if not any(k.lower() == "cache-control" for k in out):
        # Otherwise a browser guesses, and shows an old page after a change.
        out["Cache-Control"] = "no-cache"
    out.update(ISOLATION)
    return out


def _wants_page(request: Request) -> bool:
    return request.method == "GET" and "text/html" in (request.headers.get("accept") or "")


def _say(request: Request | None, status: int, words: str, *, retry: bool = False) -> Response:
    """A plain answer of this route's own, under the same isolation as any other."""
    headers = {**ISOLATION, "Cache-Control": "no-store"}
    if retry:
        headers["Retry-After"] = "2"
    if request is not None and _wants_page(request):
        again = '<meta http-equiv="refresh" content="2">' if retry else ""
        page = (
            f'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">{again}'
            "<title>Preview</title>"
            '<body style="font:15px/1.5 system-ui,sans-serif;color:#444;background:#faf9f7;margin:0;display:grid;place-items:center;min-height:100vh">'
            f'<p style="max-width:32rem;padding:1.5rem;text-align:center">{html.escape(words)}</p>'
        )
        return Response(page, status_code=status, media_type="text/html; charset=utf-8", headers=headers)
    return Response(words, status_code=status, media_type="text/plain; charset=utf-8", headers=headers)


def _preflight(request: Request) -> Response:
    """A sandboxed page's own request to its own app counts as cross-origin, so
    the browser asks first. Answered here; the app is not bothered with it."""
    asked = request.headers.get("access-control-request-headers") or ""
    headers = {
        **ISOLATION,
        "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": asked if re.fullmatch(r"[A-Za-z0-9,\- ]{0,1000}", asked) else "",
        "Access-Control-Max-Age": "600",
        "Cache-Control": "no-store",
    }
    return Response(status_code=204, headers=headers)


# ------------------------------------------------------------------ the route


async def _send(pv: Preview, request: Request, target: str, headers: list[list[str]]) -> dict[str, Any]:
    """The whole request to the app, its body in pieces: the app's first answer."""
    method = request.method
    declared = request.headers.get("content-length")
    stream = request.stream().__aiter__()
    held = bytearray()
    ended = False

    async def take(n: int) -> bytes:
        nonlocal ended
        while len(held) < n and not ended:
            try:
                held.extend(await stream.__anext__())
            except StopAsyncIteration:
                ended = True
            if len(held) > MAX_REQUEST_BODY:
                raise Problem(413, "That is too much to send to the app in one go.")
        piece = bytes(held[:n])
        del held[:n]
        return piece

    if declared is not None and declared.isdigit():
        total = int(declared)
        if total > MAX_REQUEST_BODY:
            raise Problem(413, "That is too much to send to the app in one go.")
    else:
        # No length said: all of it is read first (up to the limit), so the app is told one.
        await take(MAX_REQUEST_BODY + 1)
        total = len(held)
    first = await take(min(total, PIECE))
    sent = len(first)
    args: dict[str, Any] = {"method": method, "path": target, "headers": headers, "length": total}
    if first:
        args["body"] = base64.b64encode(first).decode()
    if sent < total:
        args["more"] = True
    got = await _ask(pv, "preview.fetch", args, timeout=60)
    upstream = got.get("stream")
    while sent < total:
        piece = await take(min(total - sent, PIECE))
        if not piece:
            _drop_later(pv, upstream)
            raise Problem(400, "The request ended before all of it had arrived.")
        sent += len(piece)
        got = await _ask(pv, "preview.write", {"stream": upstream, "body": base64.b64encode(piece).decode(), "end": sent == total}, timeout=60)
    return got


async def serve(request: Request, key: str) -> Response:
    """One request for a piece of a preview. Whoever holds the key gets the
    app's answer; nobody gets anything else of this server's."""
    pv = find(key)
    if pv is None or not await still_allowed(pv):
        return _say(request, 404, "This preview isn't open. Open it from the project's Preview tab.")
    target = target_of(request.scope, key, keep_prefix=pv.keep_prefix)
    if target is None:
        return _say(request, 400, "That address can't be asked of a preview.")
    if request.method == "OPTIONS" and "access-control-request-method" in request.headers:
        return _preflight(request)
    return await carry(pv, request, target, headers=request_headers(pv, request.headers, request.method), shape=lambda raw: response_headers(pv, raw), say=_say)


def _answer(status: int, headers: Any, body: Any = None) -> Response:
    """``headers`` is a dict, or a list of pairs when a name may come twice (``Set-Cookie``)."""
    plain = body is None or isinstance(body, bytes)
    if isinstance(headers, dict):
        return Response(body, status_code=status, headers=headers) if plain else StreamingResponse(body, status_code=status, headers=headers)
    resp = Response(body, status_code=status) if plain else StreamingResponse(body, status_code=status)
    taken = {name.lower() for name, _v in headers}
    resp.raw_headers = [h for h in resp.raw_headers if h[0].decode("latin-1") not in taken] + [(name.lower().encode("latin-1"), value.encode("latin-1")) for name, value in headers]
    return resp


async def carry(pv: Preview, request: Request, target: str, *, headers: list[list[str]], shape: Any, say: Any) -> Response:
    """The request goes to the app and its answer comes back. ``headers`` is
    what of the request goes on, ``shape`` turns the app's headers into what
    the browser gets, ``say`` is this server's own plain answer; the three
    differ between the boxed address and an address of its own."""
    if request.method not in ("GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"):
        return say(request, 405, "That kind of request can't be sent to a preview.")
    if pv.starting >= MAX_STARTING or pv.open >= MAX_OPEN:
        return say(request, 503, "Too much of the preview is loading at once. Try again in a moment.", retry=True)
    pv.used = time.monotonic()
    pv.starting += 1
    try:
        got = await _send(pv, request, target, headers)
        status = got.get("status")
        if not isinstance(status, int) or isinstance(status, bool) or not (200 <= status <= 599):
            _drop_later(pv, got.get("stream"))
            raise Problem(502, "The app's answer could not be read.")
        first = _bytes(got)
    except Problem as e:
        return say(request, e.status, e.words, retry=e.retry)
    finally:
        pv.starting -= 1
    back = shape(got.get("headers"))
    bodiless = request.method == "HEAD" or status in (204, 304)
    upstream = got.get("stream") if isinstance(got.get("stream"), str) else None
    if got.get("done") is True or bodiless or upstream is None:
        if not got.get("done"):
            _drop_later(pv, upstream)
        if bodiless:
            return _answer(status, back)
        return _answer(status, back, first)

    async def rest() -> AsyncIterator[bytes]:
        # Counted from the moment the body is really being sent: a browser that left before
        # then never starts this (the runner closes what it was holding by itself).
        done = False
        until = time.monotonic() + MAX_RESPONSE_S
        pv.open += 1
        try:
            if first:
                yield first
            while not done and time.monotonic() < until and not pv.closed.is_set():
                more = await _ask(pv, "preview.read", {"stream": upstream, "wait_ms": READ_WAIT_MS}, timeout=READ_WAIT_MS / 1000 + 25)
                done = more.get("done") is True
                piece = _bytes(more)
                pv.used = time.monotonic()
                if piece:
                    yield piece
        except Problem:
            # Cut short: the browser sees the response end early.
            done = True
        finally:
            pv.open -= 1
            if not done:
                _drop_later(pv, upstream)

    return _answer(status, back, rest())


async def tunnel(ws: WebSocket, key: str) -> None:
    """A WebSocket of the previewed app (its live reload), passed through.

    The browser's socket ends here; the app's is inside the sandbox, reached
    as raw bytes through the runner, so this end speaks the protocol to it."""
    pv = find(key)
    if pv is not None and not await still_allowed(pv):
        pv = None
    target = target_of(ws.scope, key, keep_prefix=pv.keep_prefix) if pv is not None else None
    await pipe(ws, pv, target)


async def pipe(ws: WebSocket, pv: Preview | None, target: str | None, extra: list[list[str]] | None = None) -> None:
    """The socket itself, once it is known whose it is. ``extra``: headers of
    the app's own that go with the opening request (its cookies, at an address
    of its own)."""
    if pv is None or target is None or pv.mode != "port" or pv.sockets >= MAX_SOCKETS or pv.closed.is_set():
        await ws.close(code=1008)
        return
    offered = [p for p in (ws.scope.get("subprotocols") or []) if isinstance(p, str) and _TOKEN.match(p)][:8]
    ws_key = preview_ws.new_key()
    headers = [["Sec-WebSocket-Key", ws_key], ["Sec-WebSocket-Version", "13"], ["Origin", f"http://localhost:{pv.port}"]]
    if offered:
        headers.append(["Sec-WebSocket-Protocol", ", ".join(offered)])
    agent = ws.headers.get("user-agent")
    if agent and len(agent) < 400 and agent.isprintable():
        headers.append(["User-Agent", agent])
    headers.extend(extra or [])
    pv.used = time.monotonic()
    pv.sockets += 1
    upstream: Any = None
    try:
        try:
            got = await _ask(pv, "preview.fetch", {"method": "GET", "path": target, "headers": headers, "upgrade": True, "wait_s": 15}, timeout=40)
        except Problem:
            await ws.close(code=1013)
            return
        upstream = got.get("stream")
        said = {str(h[0]).lower(): str(h[1]) for h in got.get("headers") or [] if isinstance(h, list) and len(h) == 2}
        chosen = said.get("sec-websocket-protocol")
        fine = (
            got.get("status") == 101
            and got.get("upgraded") is True
            and isinstance(upstream, str)
            and said.get("sec-websocket-accept") == preview_ws.accept_for(ws_key)
            and "sec-websocket-extensions" not in said
            and (chosen is None or chosen in offered)
        )
        if not fine:
            await ws.close(code=1011)
            return
        await ws.accept(subprotocol=chosen)
        reader = preview_ws.Reader()
        writing = asyncio.Lock()
        closed = False

        async def to_app(data: bytes, *, end: bool = False) -> None:
            async with writing:
                for at in range(0, max(len(data), 1), PIECE):
                    piece = data[at : at + PIECE]
                    last = at + PIECE >= len(data)
                    await _ask(pv, "preview.write", {"stream": upstream, "body": base64.b64encode(piece).decode(), "end": end and last}, timeout=30)

        async def down() -> int:
            """App to browser. Returns the close code to give the browser."""
            nonlocal closed
            pending: list[tuple[int, bytes]] = list(reader.feed(_bytes(got)))
            while True:
                for opcode, payload in pending:
                    if opcode == preview_ws.TEXT:
                        await ws.send_text(payload.decode("utf-8", "replace"))
                    elif opcode == preview_ws.BINARY:
                        await ws.send_bytes(payload)
                    elif opcode == preview_ws.PING:
                        await to_app(preview_ws.frame(preview_ws.PONG, payload))
                    elif opcode == preview_ws.CLOSE:
                        closed = True
                        code = int.from_bytes(payload[:2], "big") if len(payload) >= 2 else 1000
                        return code if 1000 <= code <= 4999 and code not in (1005, 1006, 1015) else 1000
                # Each round: the preview is still open, has not run out, and its owner may still use it.
                if not await _still_on(pv):
                    return GOING_AWAY
                more = await _ask(pv, "preview.read", {"stream": upstream, "wait_ms": READ_WAIT_MS}, timeout=READ_WAIT_MS / 1000 + 25)
                piece = _bytes(more)
                if piece:
                    # Only what really crossed counts as use: an idle socket does not keep a preview open.
                    pv.used = time.monotonic()
                pending = reader.feed(piece)
                if more.get("done") is True and not any(op == preview_ws.CLOSE for op, _ in pending):
                    pending.append((preview_ws.CLOSE, b"\x03\xe9"))

        async def up() -> None:
            """Browser to app, until the browser goes."""
            while True:
                msg = await ws.receive()
                if msg["type"] == "websocket.disconnect":
                    return
                if not await _still_on(pv):
                    return
                pv.used = time.monotonic()
                if msg.get("text") is not None:
                    await to_app(preview_ws.frame(preview_ws.TEXT, msg["text"].encode()))
                elif msg.get("bytes") is not None:
                    if len(msg["bytes"]) > preview_ws.MAX_MESSAGE:
                        return
                    await to_app(preview_ws.frame(preview_ws.BINARY, msg["bytes"]))

        downward, upward = asyncio.ensure_future(down()), asyncio.ensure_future(up())
        # The preview being let go of here (stopped, replaced, run out, Projects switched off) ends the socket at once.
        stopping = asyncio.ensure_future(pv.closed.wait())
        try:
            await asyncio.wait({downward, upward, stopping}, return_when=asyncio.FIRST_COMPLETED)
            code = GOING_AWAY
            if downward.done() and not downward.cancelled() and downward.exception() is None:
                code = downward.result()
            elif downward.done() and isinstance(downward.exception(), preview_ws.Broken):
                code = 1002
            try:
                await ws.close(code=code)
            except (RuntimeError, WebSocketDisconnect):
                pass
        finally:
            for task in (downward, upward, stopping):
                task.cancel()
            await asyncio.gather(downward, upward, stopping, return_exceptions=True)
            if not closed:
                try:
                    await to_app(preview_ws.close_frame(1001), end=True)
                except Exception:  # noqa: BLE001 - the drop below closes it anyway
                    pass
            _drop_later(pv, upstream)
            upstream = None
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        pv.sockets -= 1
        _drop_later(pv, upstream)


GOING_AWAY = 1001


async def _still_on(pv: Preview) -> bool:
    """Whether a live socket of this preview may go on: not let go of, not run
    out (idle, or past its age from when it was opened), and its owner may
    still use Projects (looked up at most once a minute)."""
    if pv.closed.is_set():
        return False
    if _expired(pv):
        _expire(pv)
        return False
    return await still_allowed(pv)


# ------------------------------------------------------------------ the owner's side


def _clean_log(raw: Any) -> str:
    hidden, _n = scrub.text(str(raw)[-4000:]) if isinstance(raw, str) else ("", 0)
    return hidden


def _shown(pv: Preview, said: Any) -> dict[str, Any]:
    """An open preview as its owner's page is told about it. The key is in
    ``url``: this is only ever returned to the project's owner."""
    said = said if isinstance(said, dict) else {}
    return {
        "url": pv.base,
        "mode": pv.mode,
        "port": pv.port,
        "static_dir": pv.static_dir,
        "listening": said.get("listening") is not False,
        "running": said.get("running") if isinstance(said.get("running"), bool) else None,
        "exit": said.get("exit") if isinstance(said.get("exit"), int) and not isinstance(said.get("exit"), bool) else None,
        "log": _clean_log(said.get("log")),
        "opened_at": pv.opened,
        "sandbox": SANDBOX.removeprefix("sandbox "),
        # Its address of its own: the label, and the path to open there (an app that was told
        # its path prefix is asked for whole paths at either address). The page puts the two
        # together with where it is itself; nothing is let in by the label alone.
        "own": {"label": pv.label, "path": pv.base if pv.keep_prefix else "/"},
    }


def _ports(raw: Any) -> list[int]:
    found = [p for p in (raw if isinstance(raw, list) else []) if isinstance(p, int) and not isinstance(p, bool) and 1024 <= p <= 65535]
    return sorted(set(found))[:20]


async def _status(project: Any, user_id: uuid.UUID) -> dict[str, Any] | None:
    """What the computer says is open and listening. None: it couldn't be asked."""
    try:
        got = await relay.request(project.runner_id, user_id, "preview.status", {}, folder=project.folder_id, timeout=15)
    except (relay.RunnerSaidNo, relay.RunnerOffline, relay.RunnerTimeout, relay.NotYours, ValueError):
        return None
    return got if isinstance(got, dict) else None


async def state(project: Any, user_id: uuid.UUID) -> dict[str, Any]:
    """What the Preview tab shows: the open preview (if any) and the ports
    something is listening on in the sandbox."""
    pv = of_project(project.id)
    online = relay.online(project.runner_id)
    if not online:
        return {"computer_online": False, "preview": _shown(pv, None) if pv is not None else None, "ports": []}
    said = await _status(project, user_id)
    there = said.get("preview") if said is not None and isinstance(said.get("preview"), dict) else None
    if said is not None:
        if pv is not None and (there is None or there.get("preview") != pv.runner_preview):
            # The computer no longer has it (stopped there, or its sandbox went away).
            forget(project.id)
            pv = None
        elif pv is None and there is not None:
            # One this server knows nothing of (it restarted): its key is gone, so it is stopped.
            try:
                await relay.request(project.runner_id, user_id, "preview.close", {}, folder=project.folder_id, timeout=30)
            except (relay.RunnerSaidNo, relay.RunnerOffline, relay.RunnerTimeout, relay.NotYours, ValueError):
                pass
            there = None
    ports = _ports(said.get("ports")) if said is not None else []
    return {"computer_online": True, "preview": _shown(pv, there) if pv is not None else None, "ports": [p for p in ports if pv is None or p != pv.port]}


class Refused(Exception):
    def __init__(self, status: int, words: str) -> None:
        super().__init__(words)
        self.status, self.words = status, words


async def start(project: Any, user_id: uuid.UUID, *, port: int | None = None, static_dir: str | None = None) -> dict[str, Any]:
    """The owner asks for a preview from the page: a port something already
    listens on, or a folder of pages. (Starting an app with a command is for
    the project's agent: ``preview_start``.)"""
    if project.runner_id is None or not relay.online(project.runner_id):
        raise Refused(409, "Your computer is away, so a preview can't be started. It can be once the computer is connected again.")
    key = new_key()
    args: dict[str, Any] = {"base": f"{PREFIX}{key}/", "wait_s": OPEN_WAIT_S}
    if static_dir is not None:
        args["static_dir"] = static_dir
    else:
        args["port"] = port
    # The runner replaces whatever was open, so the old key is of no more use.
    forget(project.id)
    try:
        got = await relay.request(project.runner_id, user_id, "preview.open", args, folder=project.folder_id, timeout=320)
    except relay.RunnerSaidNo as e:
        if e.code in ("paused", "halted"):
            raise Refused(409, relay.PAUSED_ON_PC if e.code == "paused" else relay.HALTED_ON_PC) from e
        if e.code == "unknown_op":
            raise Refused(409, "Promptly Desktop on your computer is too old to show a preview. Update it, then try again.") from e
        hidden, _n = scrub.text(e.error)
        raise Refused(422 if e.code in ("refused", "outside", "not_found") else 409, hidden or "The preview couldn't be started.") from e
    except (relay.RunnerOffline, relay.RunnerTimeout) as e:
        raise Refused(409, "Your computer didn't answer, so the preview wasn't started. Try again.") from e
    except relay.NotYours as e:
        raise Refused(404, "Not found.") from e
    pv = remember(project.id, user_id, project.runner_id, project.folder_id, key, got)
    if pv is None:
        raise Refused(409, "The preview couldn't be started. Try again.")
    return _shown(pv, got)


async def close(project: Any, user_id: uuid.UUID) -> bool:
    """Stop a project's preview: its key stops working here at once, and the
    computer is told to stop the app it started for it."""
    had = forget(project.id) is not None
    if project.runner_id is not None and relay.online(project.runner_id):
        try:
            got = await relay.request(project.runner_id, user_id, "preview.close", {}, folder=project.folder_id, timeout=30)
            had = had or (isinstance(got, dict) and got.get("closed") is True)
        except (relay.RunnerSaidNo, relay.RunnerOffline, relay.RunnerTimeout, relay.NotYours, ValueError):
            pass
    return had


# ------------------------------------------------------------------ the agent's two tools
#
# ``preview_start`` and ``preview_stop`` each become one request to the runner
# (``preview.open`` / ``preview.close``), sent by the engine like any other
# tool's. These two hooks are what the engine calls around that request: the
# key is made here and goes to the runner only (as the path prefix the app is
# shown under), never to the model, and what the model is told has no key in it.


BASE_VAR = "PROMPTLY_PREVIEW_BASE"


def before_tool(run: Any, name: str, args: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """The runner's arguments for the tool, and what :func:`after_tool` needs
    to remember the preview by (None for stop): its key, and whether the app
    was told its path prefix."""
    if name != "preview_start":
        return {}, None
    key = new_key()
    out: dict[str, Any] = {"base": f"{PREFIX}{key}/", "wait_s": int(args.get("wait_s") or OPEN_WAIT_S)}
    for k in ("command", "port", "static_dir"):
        if args.get(k) is not None:
            out[k] = args[k]
    # An app whose command uses the variable knows its prefix and is asked for whole paths
    # (what a dev server given a base path expects); the model may say otherwise.
    keep = args.get("keep_base") if isinstance(args.get("keep_base"), bool) else BASE_VAR in str(args.get("command") or "")
    # The one before stops working now: the runner replaces it whatever happens next.
    forget(run.project_id)
    return out, {"key": key, "keep_prefix": bool(keep)}


def after_tool(run: Any, name: str, made: dict[str, Any] | None, ok: bool, data: dict[str, Any], *, replay: bool = False) -> tuple[bool, dict[str, Any]]:
    """What the model is told, and this server's record put right."""
    if name == "preview_stop":
        forget(run.project_id)
        return (True, {"stopped": bool(data.get("closed"))}) if ok else (ok, data)
    if not ok:
        return ok, data
    if replay or made is None or run.runner_id is None:
        # Answered from the computer's records after an interruption: the app, if it is
        # still up, was started for a preview address that no longer exists.
        return False, {"error": "The work was interrupted while the preview was starting, so it is not being shown. Call preview_start again.", "code": "interrupted"}
    pv = remember(run.project_id, run.user_id, run.runner_id, run.folder_id, made["key"], data, keep_prefix=made["keep_prefix"])
    if pv is None:
        return False, {"error": "The preview couldn't be started. Try again.", "code": "preview_failed"}
    told: dict[str, Any] = {
        "open": True,
        "showing": f"port {pv.port}" if pv.mode == "port" else f"the folder {pv.static_dir or '(the project folder)'}",
        "listening": data.get("listening") is not False,
        "note": "The owner can see it in the Preview tab of the project's page. It stays up after this call. Call preview_stop to stop it.",
    }
    if isinstance(data.get("running"), bool):
        told["running"] = data["running"]
    if pv.mode == "port":
        told["paths"] = "The app is asked for whole paths, prefix included." if pv.keep_prefix else "The prefix is taken off: the app is asked for paths from /."
    if data.get("log"):
        told["log"] = _clean_log(str(data["log"])[-2000:])
    if data.get("listening") is False:
        told["note"] = "Nothing is listening on that port yet. The owner sees the app as soon as it is. " + told["note"]
    return True, told


__all__ = [
    "ISOLATION", "PREFIX", "SANDBOX", "TOOL_NAMES", "Preview", "Problem", "Refused",
    "after_tool", "before_tool", "carry", "close", "find", "find_label", "forget", "new_label", "of_project", "pipe", "remember",
    "request_headers", "reset", "response_headers", "root_target", "serve", "start", "state", "target_of", "tunnel",
]  # fmt: skip
