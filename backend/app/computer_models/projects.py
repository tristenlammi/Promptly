"""Projects, from away: the Promptly desktop app on a person's computer, shown
in their own Promptly (``/api/computer-models/projects``, ``…/ui``).

Projects is a side of that app. This only carries it: its page, and
what its page and the computer say to each other, over the line the computer
already holds open (``link.py``). Nothing of it is read, kept or logged here.

* **Only the owner.** A computer is only ever looked up by the signed-in person
  it belongs to, admins included.
* **The computer decides too.** The person turned this on there, and says yes
  once to each device: there, or on a device that computer already let in. A
  device proves itself to the computer with a key of its own, so a stolen
  Promptly password alone opens nothing.
* **The page is a guest.** It comes from the computer, so it runs in a frame
  with no origin of its own (``sandbox``): it can't reach Promptly's sign-in,
  storage or API. The files hold the app and nothing of the person's.

The page's socket::

    page -> {"token"|"ticket","computer"}              who, and which computer
    page <-> pc   {"t":"data","s","more"?}             passed on as it is
    srv  -> {"t":"close","why"}                        the computer ended it
    page -> {"t":"seen","on":bool}                     the person is looking
    either side -> {"t":"ping"} / {"t":"pong"}
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import re
import time
import uuid
from collections import OrderedDict
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response, WebSocket, WebSocketDisconnect, status
from fastapi.security import HTTPAuthorizationCredentials

from app.auth.deps import get_current_user, settings
from app.auth.models import User
from app.database import SessionLocal

from . import link, service

logger = logging.getLogger("promptly.computer_models.projects")

router = APIRouter()

MAX_PAGES = 20  # open at once, for one computer: each device has one for its list and one for the project it shows
# What may wait for a page that takes it slower than the computer sends it.
MAX_WAITING = 24 * 1024 * 1024
MAX_WAITING_IN_ALL = 128 * 1024 * 1024  # for every page on this server
RECHECK_S = 60.0
FILE_S = 60.0
MAX_FILE = 6 * 1024 * 1024
MAX_COMING = 32 * 1024 * 1024  # of files on their way, on this server
MAX_FILES_AT_ONCE = 200
# The app's files, kept in memory so each opening isn't the home's upload.
KEEP_FILES = 32 * 1024 * 1024
NEWS_MOST, NEWS_WINDOW_S = 30, 600.0
ASKS_MOST = 5  # of "let me in", in the same time

CLOSE_OFFLINE = 4404

_BUILD = re.compile(r"^[0-9a-f]{8,64}$")
_PATH = re.compile(r"^(away\.html|assets/[A-Za-z0-9_][A-Za-z0-9._\-]{0,150})$")
_HOST = re.compile(r"^[A-Za-z0-9.\-]+(:\d{1,5})?$")
_THREAD = re.compile(r"^[A-Za-z0-9\-]{1,64}$")
_TYPES = {
    "html": "text/html; charset=utf-8",
    "js": "text/javascript; charset=utf-8",
    "css": "text/css; charset=utf-8",
    "json": "application/json",
    "svg": "image/svg+xml",
    "png": "image/png",
    "webp": "image/webp",
    "woff": "font/woff",
    "woff2": "font/woff2",
    "ttf": "font/ttf",
    "wasm": "application/wasm",
}


def build_of(raw: Any) -> str | None:
    """The app's build when a computer says its projects may be opened."""
    build = raw.get("build")
    return build if raw.get("on") is True and isinstance(build, str) and _BUILD.match(build) else None


# ------------------------------------------------------------------ the page's connection


@dataclass
class _Held:
    """What is in memory for somebody slower than it came, whoever's it is."""

    pages: int = 0
    files: int = 0


_held = _Held()


@dataclass
class Page:
    """One open page, as the computer's line sees it."""

    id: str
    out: asyncio.Queue = field(default_factory=asyncio.Queue)
    waiting: int = 0
    seen: bool = False
    over: bool = False

    def put(self, msg: dict[str, Any], size: int) -> bool:
        if self.over:
            return True
        self.waiting += size
        _held.pages += size
        if self.waiting > MAX_WAITING or _held.pages > MAX_WAITING_IN_ALL:
            self.end("slow")
            return False
        self.out.put_nowait((msg, size))
        return True

    def taken(self, size: int) -> None:
        self.waiting -= size
        _held.pages -= size

    def end(self, why: str) -> None:
        if not self.over:
            self.over = True
            self.out.put_nowait(({"t": "close", "why": why}, 0))


async def heard(line: link.Line, msg: dict[str, Any]) -> None:
    """What a computer said that is about projects."""
    t = msg["t"]
    if t == "projects":
        line.projects = build_of(msg)
        if line.projects is None:
            for page in list(line.pages.values()):
                page.end("off")
    elif t in ("data", "close"):
        page = line.pages.get(str(msg.get("id")))
        if page is None:
            return
        if t == "close":
            page.end(link._text(msg.get("why"), 20) or "ended")
        elif isinstance(msg.get("s"), str):
            out: dict[str, Any] = {"t": "data", "s": msg["s"]}
            if msg.get("more") is True:
                out["more"] = True
            if not page.put(out, len(msg["s"])):
                await line.send({"t": "close", "id": page.id})
    elif t == "file":
        waiting = line.files.get(str(msg.get("id")))
        if waiting is not None:
            waiting.put_nowait(msg)
    elif t == "news":
        await _news(line, msg)
    elif t == "asks":
        await _asks(line, msg)


def gone(line: link.Line) -> None:
    """The line ended: so do the pages on it."""
    for page in list(line.pages.values()):
        page.end("offline")
    for waiting in line.files.values():
        waiting.put_nowait(None)


def _close_code(why: str) -> int:
    return CLOSE_OFFLINE if why in ("offline", "off") else 1000


@dataclass
class Who:
    user_id: uuid.UUID
    token_version: int
    sid: str | None


async def _sign_in(token: str) -> Who:
    """As the HTTP API would have it; raises HTTPException."""
    from app.auth.deps import _get_singleton_user, _resolve_custom_user
    from app.auth.utils import decode_token

    async with SessionLocal() as db:
        if settings.SINGLE_USER_MODE:
            user, sid = await _get_singleton_user(db), None
        else:
            user = await _resolve_custom_user(HTTPAuthorizationCredentials(scheme="Bearer", credentials=token), db)
            sid = decode_token(token, expected_type="access").get("sid")
        if user.must_change_password or not service.may_have(user):
            raise HTTPException(status.HTTP_403_FORBIDDEN)
        return Who(user.id, int(user.token_version or 0), sid if isinstance(sid, str) else None)


async def _who(first: dict[str, Any]) -> Who:
    """By the access token of a page, or by a ticket the desktop app got on its own line (``borrow.py``)."""
    if "ticket" not in first:
        return await _sign_in(str(first["token"]))
    from . import borrow

    who = borrow.redeem(str(first["ticket"]))
    if who is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED)
    if not await _still(who):
        raise HTTPException(status.HTTP_403_FORBIDDEN)
    return who


async def _still(who: Who) -> bool:
    """Signed out, disabled or with a new password meanwhile: the page ends. (Its
    access token running out is no reason: the page would only fetch another.)"""
    from app.auth.revoked_sessions import session_revoked

    async with SessionLocal() as db:
        user = await db.get(User, who.user_id)
        if user is None or not service.may_have(user) or int(user.token_version or 0) != who.token_version:
            return False
    return not await session_revoked(who.sid)


def _mine(user_id: uuid.UUID, computer: Any) -> link.Line | None:
    return next((x for x in link.of(user_id) if str(x.link_id) == str(computer) and x.projects), None)


@router.websocket("/projects/ws")
async def page_socket(ws: WebSocket) -> None:
    """Where a page talks with one of the person's computers."""
    await ws.accept()
    try:
        raw = await asyncio.wait_for(ws.receive_text(), timeout=link.HELLO_S)
        first = json.loads(raw) if len(raw) <= 8192 else None
        who = await _who(first)
    except (asyncio.TimeoutError, WebSocketDisconnect, ValueError, KeyError, TypeError, RuntimeError):
        await link._close(ws, link.CLOSE_BAD)
        return
    except HTTPException as e:
        await link._close(ws, link.CLOSE_REVOKED if e.status_code == 403 else link.CLOSE_BAD)
        return
    line = _mine(who.user_id, first.get("computer"))
    if line is None:
        await link._close(ws, CLOSE_OFFLINE)
        return
    if len(line.pages) >= MAX_PAGES:
        await link._close(ws, link.CLOSE_BUSY)
        return
    page = Page(uuid.uuid4().hex)
    line.pages[page.id] = page
    reader = asyncio.create_task(_read(ws, line, page))
    try:
        await line.send({"t": "open", "id": page.id})
        await _write(ws, page, who, reader)
    except (WebSocketDisconnect, RuntimeError):
        pass
    except Exception:  # noqa: BLE001
        logger.exception("a projects page failed")
    finally:
        reader.cancel()
        line.pages.pop(page.id, None)
        page.taken(page.waiting)
        if not page.over:
            try:
                await asyncio.shield(line.send({"t": "close", "id": page.id}))
            except Exception:  # noqa: BLE001 - a dead line has ended it anyway
                pass
        await link._close(ws, 1000)


async def _write(ws: WebSocket, page: Page, who: Who, reader: asyncio.Task) -> None:
    checked = time.monotonic()
    while not reader.done():
        try:
            msg, size = await asyncio.wait_for(page.out.get(), timeout=link.PING_S)
        except asyncio.TimeoutError:
            msg, size = {"t": "ping"}, 0
        page.taken(size)
        if time.monotonic() - checked > RECHECK_S:
            checked = time.monotonic()
            if not await _still(who):
                await link._close(ws, link.CLOSE_BAD)
                return
        await ws.send_text(json.dumps(msg, separators=(",", ":"), ensure_ascii=False))
        if msg["t"] == "close":
            await link._close(ws, _close_code(msg["why"]))
            return


async def _read(ws: WebSocket, line: link.Line, page: Page) -> None:
    try:
        while not page.over:
            raw = await asyncio.wait_for(ws.receive_text(), timeout=link.SILENT_S)
            if len(raw) > link.MAX_FRAME:
                break
            msg = json.loads(raw)
            t = msg.get("t")
            if t == "data" and isinstance(msg.get("s"), str):
                out: dict[str, Any] = {"t": "data", "id": page.id, "s": msg["s"]}
                if msg.get("more") is True:
                    out["more"] = True
                await line.send(out)
            elif t == "seen":
                page.seen = msg.get("on") is True
            elif t == "ping":
                page.put({"t": "pong"}, 0)
    except (WebSocketDisconnect, asyncio.TimeoutError, ValueError, AttributeError, RuntimeError):
        pass
    except Exception:  # noqa: BLE001 - the line failed; its own end says so
        logger.debug("a projects page stopped being read", exc_info=True)
    finally:
        page.out.put_nowait(({"t": "ping"}, 0))  # wakes the writer, which then sees the end


# ------------------------------------------------------------------ the app's own files


def _ticket(link_id: uuid.UUID) -> str:
    """In the address of the app's files, which a frame without an origin asks
    for without any sign-in. It opens those files and nothing else."""
    mac = hmac.new(settings.SECRET_KEY.encode(), f"projects-ui:{link_id}".encode(), hashlib.sha256)
    return f"{link_id}.{mac.hexdigest()[:40]}"


def _ticket_of(ticket: str) -> uuid.UUID | None:
    try:
        link_id = uuid.UUID(ticket.partition(".")[0])
    except ValueError:
        return None
    return link_id if hmac.compare_digest(ticket.encode(), _ticket(link_id).encode()) else None


_files: OrderedDict[tuple[uuid.UUID, str, str], bytes] = OrderedDict()


def reset() -> None:
    """Tests."""
    _files.clear()


def _keep(key: tuple[uuid.UUID, str, str], body: bytes) -> None:
    _files[key] = body
    while sum(map(len, _files.values())) > KEEP_FILES:
        _files.popitem(last=False)


async def _fetch(line: link.Line, path: str) -> bytes | None:
    """One of the app's files from the computer, gzipped as it came."""
    import base64

    if len(line.files) >= MAX_FILES_AT_ONCE:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE)
    ask, queue = uuid.uuid4().hex, asyncio.Queue()
    line.files[ask] = queue
    size = 0
    try:
        # One limit for all of it, so that a file can't be held here by trickling in.
        async with asyncio.timeout(FILE_S):
            await line.send({"t": "file", "id": ask, "path": path})
            parts: list[str] = []
            while True:
                msg = await queue.get()
                if msg is None or msg.get("ok") is not True or not isinstance(msg.get("s"), str):
                    return None
                parts.append(msg["s"])
                size += len(msg["s"])
                _held.files += len(msg["s"])
                if size > MAX_FILE or _held.files > MAX_COMING:
                    return None
                if msg.get("more") is not True:
                    return base64.b64decode("".join(parts), validate=True)
    except ValueError:
        return None
    except HTTPException:
        raise
    except Exception:  # noqa: BLE001 - too slow, or the line went away
        raise HTTPException(status.HTTP_504_GATEWAY_TIMEOUT) from None
    finally:
        _held.files -= size
        line.files.pop(ask, None)


def _policy(request: Request) -> str:
    # In a frame without an origin some browsers take 'self' for nobody, so the
    # host is named as well.
    host = request.headers.get("host") or ""
    here = f"'self' https://{host}" if _HOST.match(host) else "'self'"
    return (
        "sandbox allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox; "
        f"default-src 'none'; script-src {here}; style-src {here} 'unsafe-inline'; img-src {here} data: blob:; "
        f"font-src {here} data:; media-src data: blob:; worker-src {here} blob:; connect-src 'none'; "
        "form-action 'none'; base-uri 'none'; frame-ancestors 'self'"
    )


@router.get("/ui/{ticket}/{build}/{path:path}")
async def app_file(ticket: str, build: str, path: str, request: Request) -> Response:
    link_id = _ticket_of(ticket)
    if link_id is None or not _BUILD.match(build) or not _PATH.match(path):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    # Only inside Promptly's own page, never as a page of its own.
    if request.headers.get("sec-fetch-dest") == "document":
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    line = link.online(link_id)
    if line is None or line.projects != build:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
    key = (link_id, build, path)
    body = _files.get(key)
    if body is None:
        body = await _fetch(line, path)
        if body is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Not found")
        _keep(key, body)
    else:
        _files.move_to_end(key)
    html = path.endswith(".html")
    return Response(
        content=body,
        media_type=_TYPES.get(path.rpartition(".")[2].lower(), "application/octet-stream"),
        headers={
            "Content-Encoding": "gzip",
            "Cache-Control": "no-store" if html else "private, max-age=31536000, immutable",
            "Content-Security-Policy": _policy(request),
            "X-Content-Type-Options": "nosniff",
            "Referrer-Policy": "no-referrer",
            # The frame has no origin, so its own files are another's to it.
            "Access-Control-Allow-Origin": "*",
            "Cross-Origin-Resource-Policy": "cross-origin",
        },
    )


def open_now(user_id: uuid.UUID) -> list[dict[str, Any]]:
    """The person's computers whose projects can be opened now."""
    return [
        {"id": str(x.link_id), "name": x.name, "page": f"/api/computer-models/ui/{_ticket(x.link_id)}/{x.projects}/away.html"}
        for x in sorted(link.of(user_id), key=lambda x: (x.name, str(x.link_id)))
        if x.projects
    ]


async def not_now(user_id: uuid.UUID) -> list[dict[str, Any]]:
    """Their other computers, and since when each is gone. ``seen`` is empty for one that is
    connected but doesn't let its projects be opened."""
    from sqlalchemy import select

    from .models import ComputerLink

    async with SessionLocal() as db:
        rows = (await db.execute(select(ComputerLink).where(ComputerLink.user_id == user_id).order_by(ComputerLink.name, ComputerLink.id))).scalars().all()
    lines = {x.link_id: x for x in link.of(user_id)}
    return [
        {"id": str(r.id), "name": r.name, "seen": None if r.id in lines or r.last_seen_at is None else r.last_seen_at.isoformat()}
        for r in rows
        if not (r.id in lines and lines[r.id].projects)
    ]


@router.get("/projects")
async def open_computers(user: User = Depends(get_current_user)) -> dict[str, Any]:
    if not service.may_have(user):
        return {"computers": [], "asleep": []}
    return {"computers": open_now(user.id), "asleep": await not_now(user.id)}


# ------------------------------------------------------------------ news

# ``answered`` says nothing: the question it once told of is no longer open.
_SAID = {
    "needs_you": "An agent is waiting for your answer.",
    "finished": "The work is done.",
    "failed": "It stopped before it was finished.",
}


async def _news(line: link.Line, msg: dict[str, Any]) -> None:
    """What a computer has to tell its owner, as a notification. The sentence is
    ours; the computer only says which one, and what it is about."""
    from app.notifications.dispatch import notify_user

    kind = str(msg.get("kind"))
    body, thread = _SAID.get(kind), msg.get("thread")
    if kind == "answered" and line.projects is not None and isinstance(thread, str) and _THREAD.match(thread):
        from app.bell import dealt

        await dealt(line.user_id, f"projects:{thread}")
        return
    if body is None or line.projects is None or not isinstance(thread, str) or not _THREAD.match(thread):
        return
    if any(p.seen for p in line.pages.values()):
        return  # they are looking at it
    now = time.monotonic()
    line.news = [t for t in line.news if now - t < NEWS_WINDOW_S]
    if len(line.news) >= NEWS_MOST:
        return
    line.news.append(now)
    title, project = link._text(msg.get("title"), 80), link._text(msg.get("project"), 60)
    await notify_user(
        user_id=line.user_id,
        category="projects",
        title=title or project or "Projects",
        body=f"{project}: {body[0].lower()}{body[1:]}" if project and title else body,
        url=f"/projects?computer={line.link_id}&thread={thread}",
        tag=f"projects:{thread}",
        extra={"kind": kind},
        # Something waits for them: the phone is woken for it.
        urgency="high" if msg.get("kind") == "needs_you" else None,
    )


async def _asks(line: link.Line, msg: dict[str, Any]) -> None:
    """A device wants to be let in at a computer: its owner is told wherever they are, so that
    they needn't go there. The yes is given to the computer itself, by a device it knows
    (``frontend/src/projects``); nothing said here lets anybody in."""
    from app.notifications.dispatch import notify_user

    if line.projects is None:
        return
    now = time.monotonic()
    line.asked = [t for t in line.asked if now - t < NEWS_WINDOW_S]
    if len(line.asked) >= ASKS_MOST:
        return
    line.asked.append(now)
    name = link._text(msg.get("name"), 60) or "A device"
    await notify_user(
        user_id=line.user_id,
        category="projects",
        title=f"{name} wants to open your projects",
        body=f"On {line.name}. If that is you, tap to compare the number and let it in.",
        url="/projects",
        tag=f"projects-asks:{line.link_id}",
        # The computer stops asking after five minutes.
        until=datetime.now(timezone.utc) + timedelta(minutes=5),
        urgency="high",
    )
