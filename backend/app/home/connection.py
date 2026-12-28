"""Connecting a home to the Home Assistant somebody already runs.

They type its address and an access token into Promptly, and this server
connects to it itself: nothing to install, no terminal. It may be on the
same machine, elsewhere on the home's network, or at an https address
somewhere else. One task for each home keeps the connection (``ha.py``) and
passes on what it hears (``relay.py``); it comes back by itself after either
side restarts.

**Nothing in it is ever changed**: ``ha.py`` refuses everything but reading
it and switching its devices. Disconnecting forgets the token and what was
known about the devices, and tells Home Assistant nothing.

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

**A new address or token** makes the old permissions void: an automation
allowed to open something was allowed for the doors of what was connected
then (``pin.take_back``).
"""
from __future__ import annotations

import asyncio
import ipaddress
import logging
import re
import socket
import ssl
import uuid
from typing import Any
from urllib.parse import urlsplit

import aiohttp
from aiohttp.abc import AbstractResolver
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.net.internal_hosts import INTERNAL_HOSTS, may_reach_private_network
from app.net.safe_fetch import UnsafeURLError, _ip_is_blocked, assert_url_is_safe

from . import ha, ours, relay
from .models import Home, HomeBox

logger = logging.getLogger("promptly.home.connection")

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
WRONG_TOKEN = "Home Assistant doesn't accept that token. It may have been deleted there. Make a new one and paste it here."
BANNED = "Home Assistant is refusing this server, most likely after too many wrong tries. Look for a banned address in Home Assistant, then try again."
BAD_CERT = "The security certificate at that address isn't one Promptly can trust (it may be home-made, out of date or for another name), so your token wasn't sent. Use its plain http:// address on your own network, or an address with a proper certificate."
NOT_HTTPS = "That address starts with https://, but Home Assistant doesn't answer that way there. On your own network it's usually http://."
PLAIN = "That address is on the internet, so it has to start with https://. Over http:// anyone on the way could read your token."
MOVED = "Home Assistant sends Promptly on to another address. Type that one instead."
BACK_SOON = "Home Assistant went away. It may be restarting: Promptly keeps trying, and everything comes back by itself."
IN_FRONT = "Something in front of Home Assistant turned Promptly away. If it's behind a reverse proxy, Home Assistant has to be told to trust that proxy. Its own address on your network works without that."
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
    if isinstance(e, ha.Refused):
        return WRONG_TOKEN
    if isinstance(e, _Moved):
        return MOVED
    if isinstance(e, (aiohttp.ClientConnectorCertificateError, aiohttp.ClientSSLError, ssl.SSLError)):
        why = getattr(e, "certificate_error", None) or getattr(e, "os_error", None) or e
        return BAD_CERT if isinstance(why, (ssl.SSLCertVerificationError, ssl.CertificateError)) else NOT_HTTPS
    if isinstance(e, aiohttp.WSServerHandshakeError):
        return BANNED if e.status == 403 else IN_FRONT if e.status == 400 else NOT_THERE.format(host=_host(address)) if e.status >= 500 else NOT_IT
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
    except (aiohttp.ClientError, asyncio.TimeoutError, OSError) as e:  # first: a bad certificate is a ValueError too
        raise Trouble(_words(e, address)) from None
    except (TypeError, ValueError):  # it answered, with something else
        raise Trouble(NOT_IT) from None


# ------------------------------------------------------------------ keeping them connected

_running: dict[uuid.UUID, asyncio.Task[None]] = {}
_trouble: dict[uuid.UUID, str] = {}


def trouble(box_id: uuid.UUID) -> str | None:
    """Why this one isn't connected right now, in words."""
    return _trouble.get(box_id)


def waits(box_id: uuid.UUID) -> bool:
    """Whether it stopped trying: only a new token puts that right."""
    return _trouble.get(box_id) in (WRONG_TOKEN, LOST_KEY)


async def _open(box_id: uuid.UUID) -> tuple[uuid.UUID, str, str, bool, dict[str, str]] | None:
    """``(home, address, token, may be on the local network, air con modes)``.
    Its own short session."""
    from app.auth.utils import decrypt_secret
    from app.database import SessionLocal

    async with SessionLocal() as db:
        box = await db.get(HomeBox, box_id)
        if box is None:
            return None
        user = await db.get(User, box.user_id) if box.user_id is not None else None
        try:
            token = decrypt_secret(box.token_encrypted) or ""
        except ValueError:
            token = ""
        saved = (box.snapshot or {}).get("entities")
        modes = {e["id"]: str(e["x"]["last"]) for e in saved or [] if isinstance(e, dict) and isinstance(e.get("x"), dict) and e["x"].get("last")}
        private = user is not None and not user.disabled and may_reach_private_network(user)
        return box.home_id, box.address, token, private, modes


async def _keep(box_id: uuid.UUID) -> None:
    """Hold one connected, until it's stopped."""
    got = await _open(box_id)
    if got is None:
        return
    home_id, address, token, private, modes = got
    if not token:
        _say(box_id, home_id, LOST_KEY)
        return
    refused, been = asyncio.Event(), asyncio.Event()
    resolver = _Checked(address, private)

    async def before() -> None:
        if refused.is_set():
            # Trying on would only get this server banned by it. A new token
            # starts this afresh.
            await asyncio.Event().wait()
        # Asked again every time: an admin can take back who may reach the network.
        now = await _open(box_id)
        resolver.private = now is not None and now[3]
        await asyncio.to_thread(_check, address, resolver.private)

    def after(e: Exception | None) -> None:
        if e is None:
            been.set()
        elif isinstance(e, ha.Refused):
            refused.set()
        words = None if e is None else _words(e, address)
        gone = words == NOT_THERE.format(host=_host(address))
        _say(box_id, home_id, BACK_SOON if gone and been.is_set() else words)

    async with _session(resolver) as session:
        there = ha.HomeAssistant(session, address, token, before=before, after=after, modes=modes)
        live = await relay.join(box_id, home_id, there.op)
        reading = asyncio.create_task(there.run())
        try:
            async for msg in there.news():
                await relay.hear(live, msg)
        finally:
            reading.cancel()
            await asyncio.gather(reading, return_exceptions=True)
            await relay.leave(live)


def _say(box_id: uuid.UUID, home_id: uuid.UUID, words: str | None) -> None:
    if words == _trouble.get(box_id):
        return
    if words is None:
        _trouble.pop(box_id, None)
    else:
        _trouble[box_id] = words
    relay.bump(home_id)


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
                logger.error("a home's Home Assistant stopped being read: %s", type(e).__name__)
                await asyncio.sleep(30)

    _running[box_id] = asyncio.create_task(run(), name=f"home_{box_id}")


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
            ids = (await db.execute(select(HomeBox.id))).scalars().all() if await enabled(db) else []
        for box_id in ids:
            start(box_id)
    except Exception as e:  # noqa: BLE001 - never the reason the server doesn't start
        logger.error("connecting to people's Home Assistants: %s", type(e).__name__)


async def stop_all() -> None:
    await asyncio.gather(*(stop(b) for b in list(_running)))


# ------------------------------------------------------------------ connecting and letting go


async def connect(db: AsyncSession, home_id: uuid.UUID, user: User, address: str, token: str) -> HomeBox:
    """Keep one that :func:`try_out` was happy with. Commits nothing."""
    from app.auth.utils import encrypt_secret

    home = await db.get(Home, home_id)
    box = HomeBox(home_id=home_id, address=address, token_encrypted=encrypt_secret(token), user_id=user.id, ours=ours.carried(home.kept if home is not None else None))
    db.add(box)
    await db.flush()
    return box


async def change(db: AsyncSession, box: HomeBox, user: User, address: str, token: str) -> None:
    """A new address or token. Commits nothing."""
    from app.auth.utils import encrypt_secret

    from . import pin

    box.address, box.token_encrypted, box.user_id = address, encrypt_secret(token), user.id
    await pin.take_back(db, box.home_id)
    await db.flush()


async def forget(db: AsyncSession, box: HomeBox) -> None:
    """Let it go: the token and everything known about its devices. Home
    Assistant is told nothing. (What Promptly was told about them stays with
    the home: which is a door, what a room's card shows.) Commits nothing;
    :func:`stop` after."""
    from . import pin

    await pin.take_back(db, box.home_id)
    home = await db.get(Home, box.home_id)
    if home is not None:
        home.kept = box.ours
    await db.delete(box)
    await db.flush()
