"""Signing in and out of another app, by the bridge's own steps.

A bridge says step by step what it wants ("user_input": these fields,
"display_and_wait": show this and wait, …). They are passed on as they are, so
a new app needs no screen of its own. What a person types goes straight
through: it isn't written down, logged or sent back, not even in an error."""
from __future__ import annotations

import json
import logging
import uuid
from typing import Any

import httpx
from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.rooms.models import Room

from . import backup, ids, inbound, modes
from .kinds import KINDS, Kind
from .models import BridgeChat, BridgeJoin
from .setup import token

logger = logging.getLogger("promptly.bridges.provision")

#: Signing in is over after this long (the bridge allows 30 minutes).
STEPS_LAST = 25 * 60
#: Showing a code and waiting for the phone takes a while.
WAIT_S = 120


class Refusal(Exception):
    """The bridge said no, in its own words."""

    def __init__(self, code: str, text: str) -> None:
        self.code, self.text = code, text


def _away(kind: Kind) -> HTTPException:
    return HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=f"The part of Promptly that talks to {kind.name} isn't answering. Try again in a minute.")


async def _ask(kind: Kind, user_id: uuid.UUID, method: str, path: str, *, body: dict[str, Any] | None = None, query: dict[str, str] | None = None, timeout: float = 45) -> tuple[int, dict[str, Any]]:
    """One question, once. It is never repeated by itself: a second try at
    signing in is the person's to make."""
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(timeout, connect=5), trust_env=False) as http:
            r = await http.request(
                method, f"{kind.url}/_matrix/provision/v3/{path}", params={"user_id": ids.user_handle(user_id), **(query or {})}, json=body,
                headers={"Authorization": f"Bearer {token(kind, 'provision')}"},
            )
    except httpx.HTTPError:
        # Its text could name the address asked for; what was typed is in none.
        raise _away(kind) from None
    try:
        got = r.json() if r.content else {}
    except json.JSONDecodeError:
        got = {}
    if r.status_code >= 400:
        raise Refusal(str(got.get("errcode") or r.status_code), str(got.get("error") or "")[:400])
    return r.status_code, got if isinstance(got, dict) else {}


# ------------------------------------------------------------------ in


def _key(user_id: uuid.UUID, app: str) -> str:
    return f"promptly:bridge-login:{app}:{user_id}"


_INPUTS = {"password": "password", "2fa_code": "code", "captcha_code": "code", "phone_number": "tel", "email": "email", "username": "username", "select": "select"}


def _step_out(kind: Kind, got: dict[str, Any]) -> dict[str, Any]:
    """A step as the page draws it."""
    what = str(got.get("type") or "")
    out: dict[str, Any] = {"type": what, "words": str(got.get("instructions") or "")[:1000]}
    p = got.get(what) or {}
    if what == "user_input":
        out["fields"] = [
            {
                "id": str(f.get("id")),
                "kind": _INPUTS.get(str(f.get("type")), "text"),
                "name": str(f.get("name") or f.get("id")),
                "hint": str(f.get("description") or ""),
                "optional": bool(f.get("optional")),
                "options": [o if isinstance(o, dict) else {"value": o, "label": o} for o in f.get("options") or []],
            }
            for f in p.get("fields") or []
        ]
        out["pictures"] = [f"data:{(a.get('info') or {}).get('mimetype') or 'image/png'};base64,{a['content']}" for a in p.get("attachments") or [] if a.get("content") and str((a.get("info") or {}).get("mimetype") or "image/").startswith("image/")]
    elif what == "cookies":
        out["site"] = str(p.get("url") or "")
        out["fields"] = [{"id": str(f.get("id")), "kind": "password", "name": str(f.get("id")), "hint": "", "optional": not f.get("required"), "options": []} for f in p.get("fields") or []]
    elif what == "display_and_wait":
        out["show"] = {"kind": str(p.get("type") or "nothing"), "data": str(p.get("data") or ""), "picture": p.get("image_url") if str(p.get("image_url") or "").startswith("data:image/") else None}
    elif what != "complete":
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=f"{kind.name} asks for something this page can't do yet. Try another way in.")
    return out


async def ways(kind: Kind, user_id: uuid.UUID) -> list[dict[str, str]]:
    """The ways in the bridge has, the plainest first."""
    try:
        _s, got = await _ask(kind, user_id, "GET", "login/flows", timeout=10)
    except Refusal as e:
        raise _away(kind) from e
    order = {f: i for i, f in enumerate(kind.flows)}
    flows = sorted((f for f in got.get("flows") or [] if f.get("id") and f["id"] not in kind.not_offered), key=lambda f: order.get(f["id"], len(order)))
    return [{"id": str(f["id"]), "name": kind.flow_names.get(f["id"]) or str(f.get("name") or f["id"])} for f in flows]


async def begin(db: AsyncSession, kind: Kind, user: User, way: str) -> dict[str, Any]:
    from app.redis_client import redis

    await stop(kind, user.id)
    if way not in {w["id"] for w in await ways(kind, user.id)}:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="No such way in")
    query = {}
    try:
        # Signing in again renews the sign-in there is; it isn't a second one.
        _s, who = await _ask(kind, user.id, "GET", "whoami", timeout=10)
        if logins := who.get("logins"):
            query = {"login_id": str(logins[0]["id"])}
        _s, got = await _ask(kind, user.id, "POST", f"login/start/{way}", body={}, query=query)
    except Refusal as e:
        raise _said(kind, e) from None
    out = _step_out(kind, got)
    await redis.set(_key(user.id, kind.id), json.dumps({"login": got.get("login_id"), "step": got.get("step_id"), "type": got.get("type"), "txn": got.get("txn_id")}), ex=STEPS_LAST)
    return out


async def go_on(db: AsyncSession, kind: Kind, user: User, values: dict[str, str]) -> dict[str, Any]:
    """The answer to the step they're at. ``values`` lives as long as this
    call does."""
    from app.redis_client import redis

    raw = await redis.get(_key(user.id, kind.id))
    if raw is None:
        raise HTTPException(status_code=status.HTTP_410_GONE, detail="That took too long. Start again.")
    at = json.loads(raw)
    query = {"txn_id": at["txn"]} if at.get("txn") else {}
    try:
        _s, got = await _ask(kind, user.id, "POST", f"login/step/{at['login']}/{at['step']}/{at['type']}", body=values if at["type"] in ("user_input", "cookies") else {}, query=query, timeout=WAIT_S)
    except Refusal as e:
        # The bridge gives a sign-in up after a refusal, and so do we. It is
        # for the person to try again, never for us.
        await redis.delete(_key(user.id, kind.id))
        raise _said(kind, e) from None
    if got.get("type") == "complete":
        await redis.delete(_key(user.id, kind.id))
        acc = await inbound.account_for(db, user.id, kind.id)
        fresh = acc.state == "off" or not acc.remote_id
        acc.state, acc.told_at = "on", None
        acc.remote_id = str((got.get("complete") or {}).get("user_login_id") or acc.remote_id)[:200]
        if fresh:
            from datetime import UTC, datetime

            acc.connected_at = datetime.now(UTC)
        await modes.prefs(db, user.id)
        await db.commit()
        await inbound.tell(db, [user.id], {"type": "apps"})
        return {"type": "complete", "words": ""}
    out = _step_out(kind, got)
    await redis.set(_key(user.id, kind.id), json.dumps({**at, "step": got.get("step_id"), "type": got.get("type"), "txn": got.get("txn_id")}), ex=STEPS_LAST)
    return out


def _said(kind: Kind, e: Refusal) -> HTTPException:
    logger.info("%s: signing in was refused (%s)", kind.id, e.code)
    return HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=e.text or f"{kind.name} didn't accept that.")


async def stop(kind: Kind, user_id: uuid.UUID) -> None:
    """Leave signing in half way."""
    from app.redis_client import redis

    raw = await redis.getdel(_key(user_id, kind.id))
    if raw is None:
        return
    try:
        await _ask(kind, user_id, "POST", f"login/cancel/{json.loads(raw)['login']}", timeout=10)
    except (Refusal, HTTPException):
        pass  # it ends by itself after half an hour


# ------------------------------------------------------------------ out


async def disconnect(db: AsyncSession, kind: Kind, user: User, *, forget: bool) -> None:
    """Sign out over there, have the bridge drop its sign-in, and check that
    it did. ``forget``: the chats here go too."""
    acc = await modes.account(db, user.id, kind.id)
    if acc is None:
        return
    was = acc.state
    acc.state = "off"
    await db.commit()
    try:
        await _ask(kind, user.id, "POST", "logout/all", body={}, timeout=60)
        _s, who = await _ask(kind, user.id, "GET", "whoami", timeout=10)
        gone = not who.get("logins")
    except (Refusal, HTTPException):
        gone = False
    if not gone:
        # Not done until it is: say so rather than pretend.
        acc = await modes.account(db, user.id, kind.id)
        if acc is not None:
            acc.state = was
            await db.commit()
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=f"Couldn't sign out of {kind.name} just now, so you're still connected. Try again in a minute.")
    backup.forget(kind.id)
    if forget:
        await forget_chats(db, user.id, kind.id)
        acc = await modes.account(db, user.id, kind.id)
        if acc is not None:
            await db.delete(acc)
    await db.commit()
    await inbound.tell(db, [user.id], {"type": "apps"})


def _leaving(kind: Kind) -> str:
    return f"promptly:bridge-leaving:{kind.id}"


async def leave_all(db: AsyncSession, user_id: uuid.UUID) -> None:
    """The account here is being deleted: everything of other apps goes with
    it, and the bridge signs them out (as soon as it answers)."""
    from app.redis_client import redis

    for acc in await modes.accounts(db, user_id):
        await redis.sadd(_leaving(KINDS[acc.app]), str(user_id))
        await forget_chats(db, user_id, acc.app)


async def finish_leaving(kind: Kind) -> None:
    from app.redis_client import redis

    for who in await redis.smembers(_leaving(kind)):
        uid = uuid.UUID(who.decode() if isinstance(who, bytes) else who)
        try:
            await _ask(kind, uid, "POST", "logout/all", body={}, timeout=60)
            _s, left = await _ask(kind, uid, "GET", "whoami", timeout=10)
        except (Refusal, HTTPException):
            return  # later
        if not left.get("logins"):
            backup.forget(kind.id)
            await redis.srem(_leaving(kind), who)


async def forget_chats(db: AsyncSession, user_id: uuid.UUID, app: str) -> None:
    """One person's chats of one app, with everything in them."""
    from app.rooms.service import remove_room_files

    rooms = (await db.execute(select(BridgeChat).where(BridgeChat.user_id == user_id, BridgeChat.app == app))).scalars().all()
    gone = [c.room_id for c in rooms]
    from .media import drop_face

    for c in rooms:
        drop_face(c.avatar)
    for r in (await db.execute(select(Room).where(Room.id.in_(gone)))).scalars():
        await db.delete(r)
    await db.flush()
    # A person with one chat left isn't "joined" any more.
    for j in (await db.execute(select(BridgeJoin).where(BridgeJoin.user_id == user_id))).scalars().all():
        if not (await db.scalar(select(BridgeJoin.room_id).where(BridgeJoin.user_id == user_id, BridgeJoin.person_key == j.person_key, BridgeJoin.room_id != j.room_id).limit(1))):
            await db.delete(j)
    await db.commit()
    for rid in gone:
        remove_room_files(rid)


# ------------------------------------------------------------------ further back


async def older(db: AsyncSession, chat: BridgeChat, kind: Kind) -> bool:
    """Ask for one more piece of this chat's past, because the person scrolled
    up to the end of what is here. True: something came."""
    first = chat.first_seq
    acc = await modes.account(db, chat.user_id, chat.app)
    if chat.no_older or acc is None or acc.state != "on":
        return False
    owner, room_id = chat.user_id, chat.room_id
    await db.commit()  # the answer comes in by another door (``batch_send``)
    try:
        code, _got = await _ask(kind, owner, "POST", f"backfill/{ids.room_handle(room_id)}", body={}, timeout=30)
    except Refusal as e:
        logger.info("%s: no older messages (%s)", kind.id, e.code)
        return False
    chat = await db.get(BridgeChat, room_id, populate_existing=True)  # type: ignore[assignment]
    came = chat is not None and chat.first_seq < first
    if chat is not None and (code == 204 or not came):
        chat.no_older = True
        await db.commit()
    return came
