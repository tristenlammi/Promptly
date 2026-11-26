"""A preview at an address of its own.

The boxed preview (``preview.py``) serves somebody's app from Promptly's own
address, so the browser is told to give the page no origin at all. That keeps
it away from the owner's session, and it also takes away the app's own
storage, cookies, service worker and sign-in. Here the app gets an origin of
its own instead:

    https://<label>.<preview domain>/        on a real server (an admin sets the domain)
    http://<label>.localhost:<port>/         on a local install (browsers send any
                                             ``*.localhost`` name to this machine)

The app is at the root of that origin and nothing is taken from the page: its
storage, its cookies and its service worker are its own. What keeps it away
from Promptly is the browser's same-origin rule, and these, in plain steps:

1. **Promptly's cookies never get there.** Every cookie Promptly sets is
   host-only (no ``Domain``): the browser sends it to Promptly's own host and
   to no other name, not even one below it. If a ``COOKIE_DOMAIN`` that covers
   the preview address were ever configured, this mode refuses to work
   (:func:`cookie_problem`). What does arrive in a ``Cookie`` header here is
   the app's own; anything named like one of Promptly's is taken out before
   the app sees it all the same.
2. **A preview host is never Promptly.** A request whose ``Host`` is a preview
   name is answered here, by :class:`PreviewHostMiddleware`, before any route:
   no page, no API, no session code. So there is nothing of Promptly's at that
   origin for the app to call "same-origin".
3. **Promptly's API refuses the app.** A page at the preview origin that calls
   ``/api`` on Promptly's address is another origin to it: its cookies are
   ``SameSite=Strict`` and are not sent, and the CORS list never has a preview
   origin in it.
4. **The label is an address, not a key.** A name is seen by resolvers and on
   the wire, so the label alone opens nothing. The owner's signed-in page asks
   for a one-time ticket (``POST /api/projects/{id}/preview/ticket``) and opens
   ``/__promptly/enter?t=<ticket>`` on the preview's address; that sets an
   ``HttpOnly`` host-only cookie there and goes on to the app. Every other
   request without that cookie gets a plain page saying to open the preview
   from Promptly. Tickets are used once and run out in a minute; the cookie is
   worth nothing once the preview is stopped, replaced or run out.
5. **The app cannot set a cookie for a wider name through this server.**
   ``Domain`` is taken off every ``Set-Cookie`` of the app's, so its cookies
   are host-only on its own label. (A script of the app can still write
   ``document.cookie`` with a parent domain itself where the browser allows
   it: see "what this does not do" in OVERVIEW.md.)
6. The app cannot steer the web server in front (``X-Accel-*``), switch on
   HSTS for the name, clear the site's cookies from under Promptly
   (``Clear-Site-Data: "cookies"`` reaches the whole registrable domain), or
   forbid its own frame.

Lifetimes are the preview's: ``preview.forget`` drops the label, the tickets
and the cookies with the key.

The seam for several services: ``<label>-<port>.<domain>`` already parses
(:func:`parse_host` gives ``service``), and is answered 404 until a preview
knows more than one port.
"""
from __future__ import annotations

import hashlib
import hmac
import html
import json
import logging
import re
import secrets
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

from starlette.requests import Request
from starlette.responses import Response
from starlette.types import ASGIApp, Receive, Scope, Send
from starlette.websockets import WebSocket

from . import preview

logger = logging.getLogger("promptly.projects.preview")

RESERVED = "/__promptly/"
ENTER = RESERVED + "enter"
PING = RESERVED + "ping"
# The cookie that says a browser was let in. ``__Host-`` makes the browser itself refuse it
# unless it is host-only, Secure and for the whole path; browsers only take that prefix over
# https, so a local preview (http://<label>.localhost) uses the plain name.
COOKIE = "promptly-preview"
HOST_COOKIE = "__Host-" + COOKIE
TICKET_S = 60.0
MAX_TICKETS = 16
MAX_SESSIONS = 8

_HOST = re.compile(r"^(pv[a-z2-7]{52})(?:-([0-9]{1,5}))?\.([a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?)$")
_NONCE = re.compile(r"^[A-Za-z0-9]{8,64}$")
# What makes this server's answer to a ping its own: made when the process starts.
_SECRET = secrets.token_bytes(32)


@dataclass(frozen=True)
class Where:
    """A preview host, taken apart."""

    label: str
    # ``<label>-<port>``: one service of several. Parsed; not served yet.
    service: int | None
    # Everything after the label, without a port: ``localhost`` or the preview domain.
    suffix: str
    # The host as the browser wrote it (lowercase, with its port if it gave one).
    authority: str


def parse_host(raw: Any) -> Where | None:
    """None: not a preview host (the request is Promptly's own)."""
    if isinstance(raw, (bytes, bytearray)):
        raw = bytes(raw).decode("latin-1")
    if not isinstance(raw, str) or len(raw) > 300:
        return None
    authority = raw.strip().lower()
    name, _, port = authority.rpartition(":")
    if not name or not port.isdigit():
        name = authority
    m = _HOST.match(name.rstrip("."))
    if m is None:
        return None
    return Where(m.group(1), int(m.group(2)) if m.group(2) else None, m.group(3), authority)


# ------------------------------------------------------------------ the preview domain (an admin's setting)

_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
_DOMAIN = re.compile(rf"^\*\.((?:{_LABEL}\.)+[a-z](?:[a-z0-9-]{{0,61}}[a-z0-9])?)(?::([0-9]{{1,5}}))?$")


def clean_domain(typed: str) -> str | None:
    """``*.preview.example.org`` (optionally ``:port``), tidied; None for
    nothing. Raises ``ValueError`` with plain words otherwise."""
    value = (typed or "").strip().lower().rstrip(".")
    if not value:
        return None
    for lead in ("https://", "http://"):
        value = value.removeprefix(lead)
    value = value.rstrip("/")
    m = _DOMAIN.match(value)
    if m is None or len(m.group(1)) > 180:
        raise ValueError("Write it as *.preview.example.org: a star, a dot, then a domain name you own.")
    if m.group(2) and not (1 <= int(m.group(2)) <= 65535):
        raise ValueError("That port is not a port.")
    if m.group(1) == "localhost" or m.group(1).endswith(".localhost"):
        raise ValueError("Nothing needs setting for localhost: it already works on this computer.")
    return value


def suffix_of(domain: str | None) -> str | None:
    """``*.preview.example.org:8443`` -> ``preview.example.org``."""
    if not domain:
        return None
    return domain.removeprefix("*.").split(":", 1)[0]


_TTL_S = 15.0
_domain: dict[str, Any] = {"until": 0.0, "value": None}


def invalidate() -> None:
    _domain["until"] = 0.0


async def domain() -> str | None:
    """The preview domain an admin set, or None. Read from the settings row at
    most every few seconds; saving it calls :func:`invalidate`."""
    now = time.monotonic()
    if now < float(_domain["until"]):
        return _domain["value"]
    from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings
    from app.database import SessionLocal

    try:
        async with SessionLocal() as db:
            row = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
            value = getattr(row, "projects_preview_domain", None) if row is not None else None
    except Exception:  # noqa: BLE001 - when it can't be read, only localhost is a preview address
        logger.exception("reading the preview address failed")
        return None
    _domain["value"] = value or None
    _domain["until"] = now + _TTL_S
    return _domain["value"]


def cookie_problem(suffix: str | None) -> str | None:
    """Plain words when Promptly's own cookies would reach a preview address,
    else None.

    Promptly sets every cookie host-only, and there is no setting that widens
    them. This is here so that one can never be added quietly: a
    ``COOKIE_DOMAIN`` in the settings that covers the preview address (the
    browser sends a ``Domain=example.org`` cookie to every name under
    example.org) switches the own-address mode off, everywhere."""
    from app.config import get_settings

    wide = str(getattr(get_settings(), "COOKIE_DOMAIN", "") or "").strip().lstrip(".").lower()
    if not wide:
        return None
    for name in ("localhost", suffix):
        if name and (name == wide or name.endswith("." + wide)):
            return (
                f"Promptly's own sign-in cookie is set for the whole of {wide} (COOKIE_DOMAIN), and a preview at an address under it "
                "would be sent that cookie. Previews stay boxed until COOKIE_DOMAIN is removed or the preview address is moved to another domain."
            )
    return None


async def allowed_host(where: Where) -> bool:
    """Whether a preview may be shown at this host: under ``localhost``, or
    under the domain an admin set; and never while Promptly's cookies would
    reach it."""
    mine = suffix_of(await domain())
    if cookie_problem(mine) is not None:
        return False
    return where.suffix == "localhost" or (mine is not None and where.suffix == mine)


# ------------------------------------------------------------------ "does this address reach this Promptly?"


def proof(nonce: str) -> str:
    return hmac.new(_SECRET, nonce.encode(), hashlib.sha256).hexdigest()[:32]


def probe() -> dict[str, str]:
    """What the owner's page needs to try an address: a label nobody has, a
    nonce, and what this server (and no other) answers to it."""
    nonce = secrets.token_hex(12)
    return {"label": preview.new_label(), "nonce": nonce, "proof": proof(nonce)}


def _ping(request: Request) -> Response:
    """Answered on any host shaped like a preview's, set up or not: an admin
    tries a domain before saving it. It says nothing but that this is the
    Promptly the nonce came from."""
    nonce = request.query_params.get("n") or ""
    headers = {"Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer"}
    if request.method not in ("GET", "HEAD") or not _NONCE.match(nonce):
        return Response("", status_code=400, media_type="text/plain", headers=headers)
    return Response(json.dumps({"promptly_preview": True, "proof": proof(nonce)}), media_type="application/json", headers=headers)


# ------------------------------------------------------------------ tickets and the cookie


@dataclass
class Session:
    """A browser that was let in. ``embedded``: it came in inside Promptly's
    page at a different site (see :func:`_enter`)."""

    embedded: bool
    made: float


def _digest(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def ticket(pv: preview.Preview) -> str:
    """A one-time way in, for the owner's page to open. Good for a minute."""
    now = time.monotonic()
    for old in [d for d, until in pv.tickets.items() if until < now]:
        pv.tickets.pop(old, None)
    while len(pv.tickets) >= MAX_TICKETS:
        pv.tickets.pop(next(iter(pv.tickets)))
    made = secrets.token_urlsafe(32)
    pv.tickets[_digest(made)] = now + TICKET_S
    return made


def spend(pv: preview.Preview, given: str | None) -> bool:
    """Use a ticket up. True once, for a ticket of this preview that has not run out."""
    if not isinstance(given, str) or not (20 <= len(given) <= 100):
        return False
    until = pv.tickets.pop(_digest(given), None)
    return until is not None and until >= time.monotonic()


def let_in(pv: preview.Preview, *, embedded: bool) -> str:
    """A new cookie value for a browser that showed a ticket."""
    while len(pv.sessions) >= MAX_SESSIONS:
        pv.sessions.pop(next(iter(pv.sessions)))
    value = secrets.token_urlsafe(32)
    pv.sessions[_digest(value)] = Session(embedded=embedded, made=time.time())
    return value


def _pairs(cookie_headers: list[str]) -> list[tuple[str, str]]:
    out: list[tuple[str, str]] = []
    for header in cookie_headers:
        for piece in header.split(";"):
            name, eq, value = piece.strip().partition("=")
            if eq and name:
                out.append((name.strip(), value.strip()))
    return out


def session_of(pv: preview.Preview, cookie_headers: list[str]) -> Session | None:
    """The way in this request shows, if it shows one of this preview's."""
    for name, value in _pairs(cookie_headers):
        if name in (COOKIE, HOST_COOKIE) and 20 <= len(value) <= 100:
            found = pv.sessions.get(_digest(value))
            if found is not None:
                return found
    return None


def _ours(name: str) -> bool:
    """A cookie name that is Promptly's, at a preview address or at its own."""
    low = name.lower()
    for lead in ("__host-", "__secure-"):
        low = low.removeprefix(lead)
    return low.startswith("promptly")


def app_cookies(cookie_headers: list[str]) -> str:
    """The ``Cookie`` header the app gets: its own cookies, and none of Promptly's."""
    return "; ".join(f"{name}={value}" for name, value in _pairs(cookie_headers) if not _ours(name))


def app_set_cookie(value: str, *, embedded: bool) -> str | None:
    """One ``Set-Cookie`` of the app's, as the browser gets it.

    * ``Domain`` comes off, always: the cookie is then host-only on the
      preview's own label, whatever the app asked for. It cannot reach a
      sibling preview, the parent domain, or Promptly.
    * A cookie named like one of Promptly's is dropped (the app does not get to
      write over the cookie that lets the browser in).
    * ``__Host-`` and ``__Secure-`` names go through untouched. With ``Domain``
      off they are exactly what those prefixes demand, and the browser enforces
      the rest (Secure, and https for the prefix) as it would for the app
      anywhere; renaming them would break the app that reads them back.
    * In a frame inside Promptly at a different site, a browser treats the
      app's cookies as third-party: ``SameSite=Lax`` (the default) ones are not
      stored or sent at all. There they become
      ``SameSite=None; Secure; Partitioned``: kept, and only ever sent inside
      Promptly's page (the partition), not to the app opened anywhere else.
    """
    pieces = [p.strip() for p in value.split(";")]
    name = pieces[0].partition("=")[0].strip()
    if not name or "=" not in pieces[0] or _ours(name):
        return None
    out = [pieces[0]]
    for attr in pieces[1:]:
        key = attr.partition("=")[0].strip().lower()
        if not key or key == "domain":
            continue
        if embedded and key in ("samesite", "secure", "partitioned"):
            continue
        out.append(attr)
    if embedded:
        out += ["SameSite=None", "Secure", "Partitioned"]
    return "; ".join(out)


# ------------------------------------------------------------------ what crosses, each way

_DROP = preview._DROP - {"cookie", "origin", "referer"}
_DROP_PREFIX = ("x-forwarded-", "cf-")


def _is_own(value: str, where: Where) -> bool:
    try:
        return urlsplit(value).netloc.lower() == where.authority
    except ValueError:
        return False


def request_headers(pv: preview.Preview, request: Request, where: Where) -> list[list[str]]:
    """What of the browser's request goes on to the app, at an address of its own.

    The app's own cookies and its own ``Authorization`` do (Promptly never
    sends either to this host). Where the request came from is told to the app
    the way it would see it running by itself: its own pages are
    ``http://localhost:<port>``; another site's stays that other site, so the
    app's own guards against forged requests still work."""
    headers = request.headers
    app = f"http://localhost:{pv.port}" if pv.port else None
    out: list[list[str]] = []
    size = 0
    cookie = app_cookies(headers.getlist("cookie"))
    for name, value in headers.items():
        low = name.lower()
        if low in _DROP or low.startswith(_DROP_PREFIX) or not preview._TOKEN.match(name):
            continue
        if low == "cookie":
            value, cookie = cookie, ""
            if not value:
                continue
        elif low == "origin":
            if _is_own(value, where):
                if app is None:
                    continue
                value = app
        elif low == "referer":
            if app is None or not _is_own(value, where):
                continue
            parts = urlsplit(value)
            value = app + (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
        if any(ord(c) < 0x20 and c != "\t" or ord(c) == 0x7F for c in value) or len(value) > 8000:
            continue
        size += len(name) + len(value) + 4
        if size > 24_000 or len(out) >= 80:
            break
        out.append([name, value])
    return out


_NEVER_BACK = frozenset(
    {
        "connection", "keep-alive", "transfer-encoding", "upgrade", "te", "trailer", "proxy-authenticate", "proxy-connection",
        "content-length", "set-cookie2", "strict-transport-security", "alt-svc", "public-key-pins", "public-key-pins-report-only",
        "expect-ct", "x-robots-tag", "x-frame-options", "x-sendfile",
    }
)  # fmt: skip
_NEVER_BACK_PREFIX = ("x-accel-", "x-lighttpd-", "x-forwarded-")
_QUIET_REFERRER = ("no-referrer", "same-origin")


def _without_frame_rule(policy: str) -> str:
    """The app's own content policy, minus who may frame it: the Preview tab
    is another site to it, and has to be able to."""
    kept = [d.strip() for d in policy.split(";") if d.strip() and d.strip().split(None, 1)[0].lower() != "frame-ancestors"]
    return "; ".join(kept)


def _clear_site_data(value: str) -> str:
    """Storage and caches are the origin's own. ``"cookies"`` (and ``"*"``)
    reach every name under the registrable domain, Promptly's included when
    the preview domain is under its own, so those two are taken out."""
    kept = [d.strip() for d in value.split(",") if d.strip().strip('"').lower() not in ("cookies", "*", "")]
    return ", ".join(kept)


def response_headers(pv: preview.Preview, raw: Any, session: Session) -> list[tuple[str, str]]:
    """What of the app's answer goes on to the browser, at an address of its
    own: nearly all of it (its own content policy, caching, CORS and cookies
    are its own business now), as a list, since ``Set-Cookie`` comes many
    times."""
    out: list[tuple[str, str]] = []
    referrer = "same-origin"
    cached = False
    for pair in (raw if isinstance(raw, list) else [])[:150]:
        if not (isinstance(pair, list) and len(pair) == 2 and isinstance(pair[0], str) and isinstance(pair[1], str)):
            continue
        name, value = pair[0].strip(), pair[1].strip()
        low = name.lower()
        if not preview._TOKEN.match(name) or len(value) > 8000 or any(ord(c) < 0x20 and c != "\t" or ord(c) == 0x7F for c in value):
            continue
        try:
            value.encode("latin-1")
        except UnicodeEncodeError:
            continue
        if low in _NEVER_BACK or low.startswith(_NEVER_BACK_PREFIX):
            continue
        if low == "set-cookie":
            value = app_set_cookie(value, embedded=session.embedded) or ""
        elif low == "location":
            m = preview._LOCAL.match(value)
            if m and pv.port and (m.group(1) or "80") == str(pv.port):
                value = m.group(2) or "/"
        elif low == "content-security-policy":
            value = _without_frame_rule(value)
        elif low == "clear-site-data":
            value = _clear_site_data(value)
        elif low == "referrer-policy":
            # Toward the app's own pages it may say what it likes; nothing of the address goes outside.
            last = value.split(",")[-1].strip().lower()
            if last in _QUIET_REFERRER:
                referrer = last
            continue
        elif low == "cache-control":
            cached = True
        if value:
            out.append((name, value))
    if not cached:
        # Otherwise a browser guesses, and shows an old page after a change.
        out.append(("Cache-Control", "no-cache"))
    out.append(("Referrer-Policy", referrer))
    out.append(("X-Robots-Tag", "noindex, nofollow"))
    return out


# ------------------------------------------------------------------ this server's own answers there

_PLAIN = {
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
    # The page below and nothing else: no loads, one inline script and one inline style.
    "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
}
NOT_OPEN = "This preview isn't open. Open it from the project's Preview tab."
NOT_LET_IN = "Open this preview from Promptly: the project's Preview tab, or its Open in a new tab button. The address by itself doesn't open it."


def _say(request: Request | None, status: int, words: str, *, retry: bool = False, gate: str | None = None) -> Response:
    """A plain answer of this server's own at a preview address. ``gate``:
    tell the page around the frame (Promptly's Preview tab) why nothing is
    shown, so it can fall back to the boxed preview. The message says only
    that; anybody may hear it."""
    headers = dict(_PLAIN)
    if retry:
        headers["Retry-After"] = "2"
    if request is not None and request.method == "GET" and "text/html" in (request.headers.get("accept") or ""):
        again = '<meta http-equiv="refresh" content="2">' if retry else ""
        tell = f'<script>if (window.parent !== window) window.parent.postMessage({{promptlyPreview: "{gate}"}}, "*");</script>' if gate else ""
        page = (
            f'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">{again}'
            "<title>Preview</title>"
            '<body style="font:15px/1.5 system-ui,sans-serif;color:#444;background:#faf9f7;margin:0;display:grid;place-items:center;min-height:100vh">'
            f'<p style="max-width:32rem;padding:1.5rem;text-align:center">{html.escape(words)}</p>{tell}'
        )
        return Response(page, status_code=status, media_type="text/html; charset=utf-8", headers=headers)
    return Response(words, status_code=status, media_type="text/plain; charset=utf-8", headers=headers)


def _safe_to(to: str | None) -> str:
    """Where to go once let in: a path of the app's, never another place."""
    if not to or not to.startswith("/") or to.startswith(("//", "/\\")) or to.startswith(RESERVED) or len(to) > preview.MAX_TARGET:
        return "/"
    if any(not (0x21 <= ord(c) <= 0x7E) for c in to):
        return "/"
    return to


def _enter(pv: preview.Preview, request: Request, where: Where) -> Response:
    """The owner's page sends the browser here with a one-time ticket; it
    leaves with the cookie and goes on to the app.

    Two kinds of cookie, by where the browser says it is (``Sec-Fetch-*`` are
    the browser's own words; a page cannot set them):

    * in a tab of its own, or framed by a page of the same site (the preview
      domain is under Promptly's own): ``SameSite=Lax``;
    * framed by Promptly at a *different* site (always so locally: ``localhost``
      and ``<label>.localhost`` are two sites): the browser calls every cookie
      here third-party, and keeps only ``SameSite=None; Secure; Partitioned``
      ones, which are sent inside Promptly's page and nowhere else.
    """
    if request.method != "GET":
        return _say(request, 405, "That kind of request can't be sent here.")
    to = _safe_to(request.query_params.get("to"))
    known = session_of(pv, request.headers.getlist("cookie"))
    if not spend(pv, request.query_params.get("t")):
        if known is not None:
            # The same address again (back, reload): already in.
            return Response(status_code=303, headers={**_PLAIN, "Location": to})
        return _say(request, 403, "This way in has been used or has run out. Open the preview from Promptly again.", gate="ticket")
    embedded = (request.headers.get("sec-fetch-dest") or "").lower() in ("iframe", "frame", "embed", "object", "fencedframe") and (request.headers.get("sec-fetch-site") or "").lower() == "cross-site"
    value = let_in(pv, embedded=embedded)
    name = COOKIE if where.suffix == "localhost" else HOST_COOKIE
    cookie = f"{name}={value}; Path=/; HttpOnly; Secure; " + ("SameSite=None; Partitioned" if embedded else "SameSite=Lax")
    return Response(status_code=303, headers={**_PLAIN, "Location": to, "Set-Cookie": cookie})


async def answer(request: Request, where: Where) -> Response:
    """One request at a preview host. Nothing of Promptly's is reachable from here."""
    path = str(request.scope.get("path") or "")
    if path == PING:
        return _ping(request)
    if where.service is not None or not await allowed_host(where):
        return _say(request, 404, NOT_OPEN, gate="closed")
    pv = preview.find_label(where.label)
    if pv is None or not await preview.still_allowed(pv):
        return _say(request, 404, NOT_OPEN, gate="closed")
    if path == ENTER:
        return _enter(pv, request, where)
    if path.startswith(RESERVED):
        return _say(request, 404, "Nothing to show at that address.")
    session = session_of(pv, request.headers.getlist("cookie"))
    if session is None:
        return _say(request, 403, NOT_LET_IN, gate="cookie")
    target = preview.root_target(request.scope)
    if target is None:
        return _say(request, 400, "That address can't be asked of a preview.")
    return await preview.carry(
        pv, request, target, headers=request_headers(pv, request, where), shape=lambda raw: response_headers(pv, raw, session), say=_say
    )


async def socket(ws: WebSocket, where: Where) -> None:
    """A WebSocket of the app at its own address: the same way in, then the same pipe."""
    pv = preview.find_label(where.label) if where.service is None and await allowed_host(where) else None
    if pv is not None and not await preview.still_allowed(pv):
        pv = None
    path = str(ws.scope.get("path") or "")
    if pv is None or path.startswith(RESERVED) or session_of(pv, ws.headers.getlist("cookie")) is None:
        await ws.close(code=1008)
        return
    cookie = app_cookies(ws.headers.getlist("cookie"))
    extra = [["Cookie", cookie]] if cookie and len(cookie) < 8000 and cookie.isprintable() else []
    await preview.pipe(ws, pv, preview.root_target(ws.scope), extra)


# ------------------------------------------------------------------ the frame around it, on Promptly's own address
#
# Promptly's pages carry a content policy that lets them frame and call only
# Promptly itself, and the web server that sets it cannot know the preview
# domain (an admin's setting). So the Preview tab does not frame the preview's
# address directly. It frames this small page of Promptly's own
# (``/api/projects/preview-frame?h=<the preview's host>``), which carries a
# policy of its own that names exactly that one host, and which frames the
# preview inside itself. Promptly's own policy stays as tight as it was.
#
# The page has no secrets in it and reads no session: the ticket comes in the
# address's fragment (which is never sent to a server or written to a log),
# straight from the owner's page to this one's script. A host that is not a
# preview's under ``localhost`` or the set domain gets no page.

FRAME_PATH = "/preview-frame"
_FRAME_JS = """(function () {
  if (window.parent === window) return;
  var body = document.body, host = body.dataset.host;
  var origin = (body.dataset.local === "1" ? location.protocol : "https:") + "//" + host;
  var said = new URLSearchParams(location.hash.slice(1));
  function up(message) { window.parent.postMessage(message, location.origin); }
  var nonce = said.get("ping");
  if (nonce !== null) {
    if (!/^[A-Za-z0-9]{8,64}$/.test(nonce)) return;
    fetch(origin + "/__promptly/ping?n=" + nonce, { credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { up({ promptlyPreview: "ping", nonce: nonce, proof: j && j.promptly_preview === true ? String(j.proof) : null }); })
      .catch(function () { up({ promptlyPreview: "ping", nonce: nonce, proof: null }); });
    return;
  }
  if (body.dataset.show !== "1") return;
  var frame = document.createElement("iframe");
  frame.title = "Preview";
  frame.referrerPolicy = "no-referrer";
  frame.src = origin + "/__promptly/enter?t=" + encodeURIComponent(said.get("t") || "") + "&to=" + encodeURIComponent(said.get("to") || "/");
  window.addEventListener("message", function (e) {
    if (e.origin !== origin || e.source !== frame.contentWindow) return;
    var what = e.data && e.data.promptlyPreview;
    if (what === "cookie" || what === "ticket" || what === "closed") up({ promptlyPreview: what });
  });
  body.appendChild(frame);
})();"""


async def frame_page(request: Request) -> Response:
    """The page of Promptly's own that frames one preview's address (or, with
    ``try=1``, only asks an address whether it reaches this Promptly: an admin
    trying a domain before saving it. Nothing is framed then)."""
    plain = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'self'"}
    where = parse_host(request.query_params.get("h"))
    trying = request.query_params.get("try") == "1"
    if where is None or where.service is not None or not re.fullmatch(r"[a-z0-9.-]+(?::[0-9]{1,5})?", where.authority):
        return Response("That is not a preview's address.", status_code=400, media_type="text/plain; charset=utf-8", headers=plain)
    if not trying and not await allowed_host(where):
        return Response("That is not a preview's address.", status_code=400, media_type="text/plain; charset=utf-8", headers=plain)
    local = where.suffix == "localhost"
    sources = f"http://{where.authority} https://{where.authority}" if local else f"https://{where.authority}"
    nonce = secrets.token_urlsafe(16)
    policy = (
        f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; connect-src {sources}; "
        + ("" if trying else f"frame-src {sources}; ")
        + "frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
    )
    page = (
        '<!doctype html><meta charset="utf-8"><title>Preview</title>'
        "<style>html,body{margin:0;height:100%;background:#fff}iframe{display:block;border:0;width:100%;height:100%}</style>"
        f'<body data-host="{html.escape(where.authority, quote=True)}" data-local="{"1" if local else "0"}" data-show="{"0" if trying else "1"}">'
        f'<script nonce="{nonce}">{_FRAME_JS}</script>'
    )
    return Response(page, media_type="text/html; charset=utf-8", headers={**plain, "Content-Security-Policy": policy})


class PreviewHostMiddleware:
    """Requests whose ``Host`` is a preview's are answered here and go no
    further: at such a host there is no Promptly at all. Every other request
    passes straight through."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] not in ("http", "websocket"):
            await self.app(scope, receive, send)
            return
        host = next((v for k, v in scope.get("headers") or [] if k == b"host"), None)
        where = parse_host(host)
        if where is None:
            await self.app(scope, receive, send)
            return
        if scope["type"] == "websocket":
            await socket(WebSocket(scope, receive, send), where)
            return
        request = Request(scope, receive)
        response = await answer(request, where)
        await response(scope, receive, send)


def reset() -> None:
    """Tests."""
    invalidate()


__all__ = [
    "COOKIE", "ENTER", "FRAME_PATH", "HOST_COOKIE", "PING", "PreviewHostMiddleware", "frame_page", "Session", "Where", "allowed_host", "answer", "app_cookies", "app_set_cookie",
    "clean_domain", "cookie_problem", "domain", "invalidate", "let_in", "parse_host", "probe", "proof", "request_headers", "response_headers",
    "session_of", "spend", "suffix_of", "ticket",
]  # fmt: skip
