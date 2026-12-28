"""A Home Assistant somebody already has.

They type its address and an access token into Promptly, and this server
connects to it itself: no box, no terminal. It runs the very connector a box
runs (``box_connector.py``, a copy of ``home-box/connector/promptly_box.py``)
inside this process, one for each such home, and joins it to ``relay.py``
with a line in memory. To everything above the relay it's a box like any
other whose Home Assistant isn't ours (``mine`` false).

**Nothing in it is ever changed.** The connector refuses everything but
reading it and switching its devices. The names, rooms and order somebody
picks in Promptly are kept in Promptly (``ours.py``). Disconnecting forgets
the token and what was known about the devices, and tells Home Assistant
nothing.

**The token** is as good as the person's own sign-in to their home. It's
sealed in the database (``encrypt_secret``), opened only to connect, never
sent to a browser, and never in a log line or an error.

**Where it may be.** The rule for every address a person can make this
server call: one on the local network only for an admin, or somebody an
admin allowed (``may_reach_private_network``), asked again on every attempt;
never Promptly's own services or a cloud's metadata address. Names are
looked up and checked by the connection itself (:class:`_Checked`), so an
address that changes after the check gets nowhere, and it never follows Home
Assistant to another address. Over the internet only https will do.
"""
from __future__ import annotations

import asyncio
import ipaddress
import json
import logging
import re
import socket
import ssl
import uuid
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlsplit

import aiohttp
from aiohttp.abc import AbstractResolver
from fastapi import WebSocketDisconnect
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.net.internal_hosts import INTERNAL_HOSTS, may_reach_private_network
from app.net.safe_fetch import UnsafeURLError, _ip_is_blocked, assert_url_is_safe

from . import box_connector, codes, relay
from .models import HomeBox, HomeOwn

logger = logging.getLogger("promptly.home.own")

LABEL = "Somebody's own Home Assistant"
NAME = "Home Assistant"
TRY_S = 15.0
# A long-lived token is a JWT of a couple of hundred letters.
_TOKEN = re.compile(r"\A[A-Za-z0-9_.\-]{20,4000}\Z")

NO_ADDRESS = "Type Home Assistant's address, like http://192.168.1.20:8123."
NO_TOKEN = "That isn't a whole token. Copy it again: it's one long line of letters and numbers."
THIS_COMPUTER = "“localhost” only works on the computer it's typed on. Use Home Assistant's address on your network, like http://192.168.1.20:8123."
NOT_ALLOWED = "That address is on this server's own network. An admin has to allow your account to reach it first (Admin, Users)."
NOT_THERE = "Promptly couldn't reach anything at {host}. Check the address, and that Home Assistant is running."
NO_NAME = "Promptly couldn't find “{host}”. Try its number instead, like http://192.168.1.20:8123. In Home Assistant it's under Settings, System, Network."
NOT_IT = "There's something at that address, but it isn't Home Assistant."
WRONG_TOKEN = "Home Assistant doesn't accept that token. Make a new one and paste it here."
BANNED = "Home Assistant is refusing this server, most likely after too many wrong tries. Look for a banned address in Home Assistant, then try again."
BAD_CERT = "The security certificate at that address isn't one Promptly can trust (it may be home-made, out of date or for another name), so your token wasn't sent. Use its plain http:// address on your own network, or an address with a proper certificate."
PLAIN = "That address is on the internet, so it has to start with https://. Over http:// anyone on the way could read your token."
MOVED = "Home Assistant sends Promptly on to another address. Type that one instead."
LOST_KEY = "Promptly can't read the saved token any more. Paste a new one."


class Trouble(Exception):
    """Why it can't be connected, in words for the person."""


# ------------------------------------------------------------------ the address


def tidy(typed: str) -> str:
    """The address as it's kept: ``http://192.168.1.20:8123``. Takes what
    people paste (a whole page's address, or only the number)."""
    text = "".join(str(typed or "").split())
    if not text:
        raise Trouble(NO_ADDRESS)
    bare = "://" not in text
    try:
        parts = urlsplit(f"http://{text}" if bare else text)
        port = parts.port
    except ValueError:
        raise Trouble(NO_ADDRESS) from None
    host = (parts.hostname or "").strip(".")
    if parts.scheme not in ("http", "https") or not host or len(host) > 200 or parts.username or parts.password or not re.fullmatch(r"[A-Za-z0-9.:_-]+", host):
        raise Trouble(NO_ADDRESS)
    if port is None and bare:
        port = 8123  # what it answers on, unless somebody changed that
    shown = f"[{host}]" if ":" in host else host.lower()
    return f"{parts.scheme}://{shown}" + (f":{port}" if port else "")


def _host(address: str) -> str:
    return (urlsplit(address).hostname or "").lower()


def _this(ip: Any) -> bool:
    """This server itself: its own services answer there."""
    return ip.is_loopback or ip.is_unspecified


def _here(host: str) -> bool:
    try:
        return _this(ipaddress.ip_address(host))
    except ValueError:
        return host == "localhost" or host.endswith(".localhost")


def _check(address: str, private: bool) -> None:
    """:class:`Trouble` unless this server may call it (looks the name up,
    so off the event loop)."""
    host = _host(address)
    if _here(host):
        raise Trouble(THIS_COMPUTER)
    try:
        assert_url_is_safe(address, allow_private=private, deny_hosts=INTERNAL_HOSTS)
    except UnsafeURLError as e:
        if e.reason == "dns_failure":
            raise Trouble(NO_NAME.format(host=host)) from None
        if e.reason.startswith("blocked_ip"):
            raise Trouble(NOT_ALLOWED) from None
        raise Trouble(NOT_IT) from None
    if address.startswith("http://") and any(not _ip_is_blocked(ip)[0] for ip in _addresses(host)):
        raise Trouble(PLAIN)


def _addresses(host: str) -> list[Any]:
    try:
        return [ipaddress.ip_address(host)]
    except ValueError:
        pass
    try:
        return [ipaddress.ip_address(i[4][0]) for i in socket.getaddrinfo(host, None, type=socket.SOCK_STREAM)]
    except (OSError, ValueError):
        return []


class _Checked(AbstractResolver):
    """Looks a name up for the connection itself, and gives only addresses
    this server may call: a name can't pass the check and then point elsewhere."""

    def __init__(self, address: str, private: bool) -> None:
        self.address, self.private = address, private

    async def resolve(self, host: str, port: int = 0, family: socket.AddressFamily = socket.AF_INET) -> list[Any]:
        loop = asyncio.get_running_loop()
        try:
            await asyncio.to_thread(_check, self.address, self.private)
            found = await loop.getaddrinfo(host, port, type=socket.SOCK_STREAM, family=socket.AF_UNSPEC)
        except (Trouble, OSError) as e:
            raise OSError("not an address this server calls") from e
        out = []
        for fam, _t, proto, _c, addr in found:
            ip = ipaddress.ip_address(addr[0])
            plain = self.address.startswith("http://")
            if _this(ip) or ip.is_link_local or (_ip_is_blocked(ip)[0] and not self.private) or (plain and not _ip_is_blocked(ip)[0]):
                continue
            out.append({"hostname": host, "host": addr[0], "port": port, "family": fam, "proto": proto, "flags": socket.AI_NUMERICHOST})
        if not out:
            raise OSError("not an address this server calls")
        return out

    async def close(self) -> None:
        return None


class _Moved(aiohttp.ClientError):
    pass


def _session(resolver: _Checked) -> aiohttp.ClientSession:
    async def stay(*_a: Any) -> None:
        raise _Moved()

    trace = aiohttp.TraceConfig()
    trace.on_request_redirect.append(stay)
    return aiohttp.ClientSession(
        connector=aiohttp.TCPConnector(resolver=resolver, ttl_dns_cache=60),
        timeout=aiohttp.ClientTimeout(total=None, sock_connect=TRY_S),
        trace_configs=[trace],
        trust_env=False,
    )


def _words(e: BaseException, address: str) -> str:
    """What went wrong, for the person. Never the error itself: some hold the
    address with everything in it."""
    if isinstance(e, Trouble):
        return str(e)
    if isinstance(e, box_connector.Refused):
        return WRONG_TOKEN
    if isinstance(e, _Moved):
        return MOVED
    if isinstance(e, (aiohttp.ClientConnectorCertificateError, aiohttp.ClientSSLError, ssl.SSLError)):
        return BAD_CERT
    if isinstance(e, aiohttp.WSServerHandshakeError):
        return BANNED if e.status == 403 else NOT_THERE.format(host=_host(address)) if e.status >= 500 else NOT_IT
    if isinstance(e, (aiohttp.ClientConnectorError, asyncio.TimeoutError, OSError, aiohttp.ServerDisconnectedError)):
        return NOT_THERE.format(host=_host(address))
    return "Home Assistant can't be reached right now."


async def try_out(address: str, token: str, *, private: bool) -> None:
    """Sign in once, and leave. :class:`Trouble` says why it didn't work."""
    if not _TOKEN.match(token):
        raise Trouble(NO_TOKEN)
    await asyncio.to_thread(_check, address, private)
    try:
        async with asyncio.timeout(TRY_S), _session(_Checked(address, private)) as session:
            async with session.ws_connect(address.replace("http", "ws", 1) + "/api/websocket", max_msg_size=1024 * 1024) as ws:
                hello = await ws.receive_json()
                if not isinstance(hello, dict) or hello.get("type") != "auth_required":
                    raise Trouble(NOT_IT)
                await ws.send_json({"type": "auth", "access_token": token})
                if (await ws.receive_json()).get("type") != "auth_ok":
                    raise Trouble(WRONG_TOKEN)
    except Trouble:
        raise
    except (TypeError, ValueError):  # it answered, with something else
        raise Trouble(NOT_IT) from None
    except (aiohttp.ClientError, asyncio.TimeoutError, OSError) as e:
        raise Trouble(_words(e, address)) from None


# ------------------------------------------------------------------ the line


class _End:
    """One end of a line in memory: what ``relay.carry`` asks of a WebSocket,
    and what the connector asks of its own."""

    def __init__(self, inbox: asyncio.Queue, outbox: asyncio.Queue) -> None:
        self.inbox, self.outbox = inbox, outbox
        self.closed = False
        self.close_code: int | None = None

    # -- the server's end
    async def send_text(self, text: str) -> None:
        if self.closed:
            raise RuntimeError("closed")
        self.outbox.put_nowait(text)

    async def receive_text(self) -> str:
        text = await self.inbox.get()
        if text is None:
            raise WebSocketDisconnect()
        return text

    async def close(self, code: int = 1000) -> None:
        if not self.closed:
            self.closed, self.close_code = True, code
            self.outbox.put_nowait(None)
            self.inbox.put_nowait(None)

    # -- the connector's end
    async def send_json(self, msg: dict[str, Any]) -> None:
        await self.send_text(json.dumps(msg, separators=(",", ":")))

    async def receive(self, timeout: float | None = None) -> Any:
        text = await asyncio.wait_for(self.inbox.get(), timeout=timeout)
        kind = aiohttp.WSMsgType.CLOSED if text is None else aiohttp.WSMsgType.TEXT
        return aiohttp.WSMessage(kind, text, None)


def line() -> tuple[_End, _End]:
    a: asyncio.Queue = asyncio.Queue()
    b: asyncio.Queue = asyncio.Queue()
    return _End(a, b), _End(b, a)


# ------------------------------------------------------------------ keeping them connected

_running: dict[uuid.UUID, asyncio.Task[None]] = {}
_trouble: dict[uuid.UUID, str] = {}
_let_go: set[uuid.UUID] = set()  # forgotten, and still to be hung up on


def trouble(box_id: uuid.UUID) -> str | None:
    """Why this one isn't connected right now, in words."""
    return _trouble.get(box_id)


async def _open(box_id: uuid.UUID) -> tuple[str, str, bool, dict[str, str]] | None:
    """``(address, token, may be on the local network, air con modes)``.
    Its own short session."""
    from app.auth.utils import decrypt_secret
    from app.database import SessionLocal

    async with SessionLocal() as db:
        row = await db.get(HomeOwn, box_id)
        if row is None:
            return None
        user = await db.get(User, row.user_id) if row.user_id is not None else None
        box = await db.get(HomeBox, box_id)
        try:
            token = decrypt_secret(row.token_encrypted) or ""
        except ValueError:
            token = ""
        saved = (box.snapshot or {}).get("entities") if box is not None else None
        modes = {e["id"]: str(e["x"]["last"]) for e in saved or [] if isinstance(e, dict) and isinstance(e.get("x"), dict) and e["x"].get("last")}
        private = user is not None and not user.disabled and may_reach_private_network(user)
        return row.address, token, private, modes


async def _keep(box_id: uuid.UUID) -> None:
    """Hold one connected, until it's stopped."""
    got = await _open(box_id)
    if got is None:
        return
    address, token, private, modes = got
    if not token:
        _say(box_id, LOST_KEY)
        return
    stopped = asyncio.Event()
    resolver = _Checked(address, private)

    async def before() -> None:
        # Asked again every time: an admin can take back who may reach the network.
        now = await _open(box_id)
        while now is None or stopped.is_set():
            # Gone, or it won't take the token: trying on would only get this
            # server banned by it. A new token starts this afresh.
            await asyncio.sleep(3600)
        resolver.private = now[2]
        await asyncio.to_thread(_check, address, resolver.private)

    def after(e: Exception | None) -> None:
        if isinstance(e, box_connector.Refused):
            stopped.set()
        _say(box_id, None if e is None else _words(e, address))

    async with _session(resolver) as session:
        ha = box_connector.HomeAssistant(session, box_connector.Own(address, token, before, after, modes))
        reading = asyncio.create_task(ha.run())
        try:
            while True:
                await ha.ready.wait()
                await _carry(box_id, session, ha)
                await asyncio.sleep(1)
        finally:
            reading.cancel()
            await asyncio.gather(reading, return_exceptions=True)


async def _carry(box_id: uuid.UUID, session: aiohttp.ClientSession, ha: Any) -> None:
    from app.database import SessionLocal

    async with SessionLocal() as db:
        box = await db.get(HomeBox, box_id)
        if box is None or box.home_id is None:
            return
        home_id = box.home_id
    ours, theirs = line()
    box_side = asyncio.create_task(box_connector.Server(session, {"server": "", "box": str(box_id), "key": ""}, ha)._serve(theirs))  # type: ignore[arg-type]
    try:
        await relay.carry(ours, box_id, home_id, box_connector.VERSION)
    finally:
        await ours.close()
        await theirs.close()
        box_side.cancel()
        await asyncio.gather(box_side, return_exceptions=True)


def _say(box_id: uuid.UUID, words: str | None) -> None:
    if words == _trouble.get(box_id):
        return
    if words is None:
        _trouble.pop(box_id, None)
    else:
        _trouble[box_id] = words
    live = relay.link(box_id)
    if live is not None:
        relay.bump(live.home_id)
    else:
        _bump_soon(box_id)


def _bump_soon(box_id: uuid.UUID) -> None:
    async def run() -> None:
        from app.database import SessionLocal

        async with SessionLocal() as db:
            box = await db.get(HomeBox, box_id)
            relay.bump(box.home_id if box is not None else None)

    from app.background import spawn

    spawn(run(), name=f"home_own_news_{box_id}")


def start(box_id: uuid.UUID) -> None:
    old = _running.get(box_id)
    if old is not None and not old.done():
        return

    async def run() -> None:
        while True:
            try:
                await _keep(box_id)
                return
            except asyncio.CancelledError:
                raise
            except Exception as e:  # noqa: BLE001 - what it was, not what it said
                logger.error("a home's own Home Assistant stopped being read: %s", type(e).__name__)
                await asyncio.sleep(30)

    _running[box_id] = asyncio.create_task(run(), name=f"home_own_{box_id}")


async def stop(box_id: uuid.UUID) -> None:
    task = _running.pop(box_id, None)
    if task is not None:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    _trouble.pop(box_id, None)


async def start_all() -> None:
    """At start-up, and when Home is turned on. Never raises."""
    from app.database import SessionLocal

    from .router import enabled

    try:
        async with SessionLocal() as db:
            ids = (await db.execute(select(HomeOwn.box_id))).scalars().all() if await enabled(db) else []
        for box_id in ids:
            start(box_id)
    except Exception as e:  # noqa: BLE001 - never the reason the server doesn't start
        logger.error("connecting people's own Home Assistants: %s", type(e).__name__)


async def stop_all() -> None:
    await asyncio.gather(*(stop(b) for b in list(_running)))


# ------------------------------------------------------------------ connecting and letting go


async def connect(db: AsyncSession, home_id: uuid.UUID, user: User, address: str, token: str) -> HomeBox:
    """Keep one that :func:`try_out` was happy with. Commits nothing."""
    from app.auth.utils import encrypt_secret

    # (No box ever dials in with this key: nobody has it.)
    box = HomeBox(label=LABEL, name=NAME, key_hash=codes.digest(codes.new_key()), home_id=home_id, claimed_by=user.id, claimed_at=datetime.now(timezone.utc))
    db.add(box)
    await db.flush()
    db.add(HomeOwn(box_id=box.id, home_id=home_id, address=address, token_encrypted=encrypt_secret(token), user_id=user.id))
    await db.flush()
    return box


async def change(db: AsyncSession, row: HomeOwn, user: User, address: str, token: str) -> None:
    """A new address or token for the same one. Commits nothing."""
    from app.auth.utils import encrypt_secret

    row.address, row.token_encrypted, row.user_id = address, encrypt_secret(token), user.id
    await db.flush()


async def is_own(db: AsyncSession, box_id: uuid.UUID) -> bool:
    return await db.get(HomeOwn, box_id) is not None


async def hang_up(box_id: uuid.UUID) -> bool:
    """After the commit that forgot it. False when it wasn't one of these."""
    if box_id not in _let_go:
        return False
    _let_go.discard(box_id)
    await stop(box_id)
    return True


async def forget(db: AsyncSession, box: HomeBox) -> None:
    """Let one go: the token and everything known about its devices. Asks
    Home Assistant for nothing. Commits nothing; :func:`hang_up` after."""
    _let_go.add(box.id)
    row = await db.get(HomeOwn, box.id)
    if row is not None:
        await db.delete(row)
        await db.flush()
    await db.delete(box)
    await db.flush()
