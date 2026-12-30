"""The Matrix server a bridge talks to: only the calls it makes.

Not a Matrix server for anybody else. It is mounted under ``/api/internal/``,
which nginx refuses, and every call needs that bridge's own token.
"""
from __future__ import annotations

import hmac
import json
import logging
import time
import traceback
from collections.abc import AsyncIterator
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.bridges import ids, inbound, media, outbound
from app.bridges.kinds import KINDS, Kind
from app.bridges.models import BridgeEvent, BridgeMember, BridgePerson
from app.bridges.setup import DOMAIN, bot, installed, token
from app.database import SessionLocal

logger = logging.getLogger("promptly.bridges.homeserver")

router = APIRouter()
C = "/{app}/_matrix/client/{v}"


class MatrixError(Exception):
    def __init__(self, status: int, code: str, text: str) -> None:
        self.status, self.code, self.text = status, code, text


async def matrix_error(_: Request, e: MatrixError) -> JSONResponse:
    return JSONResponse({"errcode": e.code, "error": e.text}, status_code=e.status)


class Caller:
    """Which bridge calls, and as whom (``?user_id=``, else its bot)."""

    def __init__(self, app: str, request: Request) -> None:
        kind = KINDS.get(app)
        if kind is None or not installed():
            raise MatrixError(404, "M_NOT_FOUND", "No such bridge")
        given = request.headers.get("authorization", "")
        if not given.lower().startswith("bearer "):
            raise MatrixError(401, "M_MISSING_TOKEN", "Missing access token")
        if not hmac.compare_digest(given[7:].strip().encode(), token(kind, "as").encode()):
            raise MatrixError(401, "M_UNKNOWN_TOKEN", "Unknown access token")
        self.kind: Kind = kind
        self.bot = f"@{bot(kind)}:{DOMAIN}"
        self.user = request.query_params.get("user_id") or self.bot
        local = self.user[1:].partition(":")
        if not self.user.startswith("@") or local[2] != DOMAIN or not (
            self.user == self.bot or local[0].startswith((f"{kind.id}_", "u_"))
        ):
            raise MatrixError(403, "M_EXCLUSIVE", "Not one of this bridge's people")


By = Annotated[Caller, Depends(Caller)]


async def _session() -> AsyncIterator[AsyncSession]:
    """Refused: a plain answer, which the bridge takes as final. Anything that
    went wrong on our side is "try again in a moment" (503): it does, for some
    minutes, so a short stop of the database loses nothing."""
    async with SessionLocal() as db:
        try:
            yield db
        except MatrixError:
            raise
        except inbound.Refused as e:
            raise MatrixError(403, "M_FORBIDDEN", str(e)) from e
        except Exception as e:
            # Not the exception's own words: they may hold somebody's message.
            at = next((f for f in reversed(traceback.extract_tb(e.__traceback__)) if "/app/" in f.filename), None)
            logger.error("a bridge's call failed: %s at %s:%s", type(e).__name__, at.filename if at else "?", at.lineno if at else "?")
            raise MatrixError(503, "M_UNKNOWN", "Try again in a moment") from e


Db = Annotated[AsyncSession, Depends(_session)]


async def _json(request: Request) -> dict[str, Any]:
    try:
        # The database takes no zero characters.
        got = json.loads((await request.body()).replace(b"\\u0000", b"") or b"{}")
    except ValueError as e:
        raise MatrixError(400, "M_NOT_JSON", "Not JSON") from e
    return got if isinstance(got, dict) else {}


Body = Annotated[dict[str, Any], Depends(_json)]


@router.get("/{app}/_matrix/client/versions")
async def versions(by: By) -> dict[str, Any]:
    return {
        "versions": ["v1.1", "v1.4", "v1.7", "v1.11"],
        "unstable_features": {
            # History arrives in one piece, with ids that are the same each time.
            "com.beeper.batch_sending": True,
            "com.beeper.room_create_autojoin_invites": True,
            "com.beeper.arbitrary_member_change": True,
            "com.beeper.room_yeeting": True,
            # How else somebody is known there (a phone number, a name).
            "com.beeper.arbitrary_profile_meta": True,
        },
    }


@router.get(C + "/account/whoami")
async def whoami(v: str, by: By) -> dict[str, Any]:
    return {"user_id": by.user}


@router.get(C + "/capabilities")
async def capabilities(v: str, by: By) -> dict[str, Any]:
    return {"capabilities": {"m.room_versions": {"default": "10", "available": {"10": "stable"}}}}


@router.post(C + "/register")
async def register(v: str, by: By, request: Request) -> dict[str, Any]:
    body = await request.json()
    return {"user_id": f"@{body.get('username', '')}:{DOMAIN}"}


@router.post(C + "/appservice/{appservice}/ping")
async def ping(v: str, appservice: str, by: By, request: Request) -> dict[str, Any]:
    """The bridge asks whether we reach it too."""
    body = await request.json()
    began = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=10, trust_env=False) as http:
            r = await http.post(
                f"{by.kind.url}/_matrix/app/v1/ping",
                json={"transaction_id": body.get("transaction_id")},
                headers={"Authorization": f"Bearer {token(by.kind, 'hs')}"},
            )
    except httpx.HTTPError as e:
        raise MatrixError(502, "M_CONNECTION_FAILED", "Couldn't reach the bridge") from e
    if r.status_code != 200:
        raise MatrixError(502, "M_BAD_STATUS", f"The bridge answered {r.status_code}")
    return {"duration_ms": int((time.monotonic() - began) * 1000)}


# ------------------------------------------------------------------ people


@router.get(C + "/profile/{who}")
async def get_profile(v: str, who: str, by: By, db: Db) -> dict[str, Any]:
    p = (await db.execute(select(BridgePerson).where(BridgePerson.app == by.kind.id, BridgePerson.handle == who))).scalar_one_or_none()
    if p is None:
        if who == by.bot:
            return {"displayname": by.kind.name}
        raise MatrixError(404, "M_NOT_FOUND", "Nobody by that name")
    return {**(p.extra or {}), "displayname": p.name, "avatar_url": p.avatar_mxc}


@router.get(C + "/profile/{who}/{field}")
async def get_profile_field(v: str, who: str, field: str, by: By, db: Db) -> dict[str, Any]:
    return {field: (await get_profile(v, who, by, db)).get(field)}


async def _set_profile(by: Caller, who: str, changes: dict[str, Any], db: AsyncSession) -> dict[str, Any]:
    if who != by.user:
        raise MatrixError(403, "M_FORBIDDEN", "Not theirs to change")
    # Its bot and our own people have no profile here to change.
    if who.startswith(f"@{by.kind.id}_"):
        await inbound.profile(db, by.kind.id, who, changes)
    return {}


@router.put(C + "/profile/{who}/{field}")
async def set_profile_field(v: str, who: str, field: str, by: By, body: Body, db: Db) -> dict[str, Any]:
    return await _set_profile(by, who, {field: body.get(field)}, db)


@router.put(C + "/profile/{who}")
@router.patch(C + "/profile/{who}")
async def set_profile(v: str, who: str, by: By, body: Body, db: Db) -> dict[str, Any]:
    return await _set_profile(by, who, body, db)


# ------------------------------------------------------------------ chats


@router.post(C + "/createRoom")
async def create_room(v: str, by: By, body: Body, db: Db) -> dict[str, Any]:
    return {"room_id": await inbound.create_chat(db, by.kind.id, body)}


@router.post(C + "/join/{room}")
@router.post(C + "/rooms/{room}/join")
async def join(v: str, room: str, by: By, db: Db) -> dict[str, Any]:
    if by.user.startswith(f"@{by.kind.id}_"):
        await inbound.put_state(db, by.kind.id, room, "m.room.member", by.user, {"membership": "join"})
    return {"room_id": room}


@router.post(C + "/rooms/{room}/{what}")
async def membership(v: str, room: str, what: str, by: By, body: Body, db: Db) -> dict[str, Any]:
    """Somebody comes or goes, and read marks."""
    app = by.kind.id
    if what == "read_markers":
        if event_id := body.get("m.read") or body.get("m.fully_read"):
            await inbound.read(db, app, room, by.user, str(event_id))
        return {}
    who = by.user if what == "leave" else str(body.get("user_id") or "")
    if what not in ("invite", "leave", "kick", "ban", "unban", "forget"):
        raise MatrixError(404, "M_UNRECOGNIZED", "Not something this server does")
    if what in ("unban", "forget") or not who.startswith(f"@{app}_"):
        # Leaving is never somebody of ours: the chat stays until they say so.
        return {}
    await inbound.put_state(db, app, room, "m.room.member", who, {"membership": "invite" if what == "invite" else "leave"})
    return {}


@router.post(C + "/rooms/{room}/receipt/{what}/{event}")
async def receipt(v: str, room: str, what: str, event: str, by: By, db: Db) -> dict[str, Any]:
    if what in ("m.read", "m.read.private", "m.fully_read"):
        await inbound.read(db, by.kind.id, room, by.user, event)
    return {}


@router.put(C + "/rooms/{room}/typing/{who}")
async def typing(v: str, room: str, who: str, by: By, body: Body, db: Db) -> dict[str, Any]:
    await inbound.typing(db, by.kind.id, room, by.user, bool(body.get("typing")))
    return {}


@router.post(C + "/com.beeper.yeet/rooms/{room}/delete")
async def delete_room(v: str, room: str, by: By, db: Db) -> dict[str, Any]:
    await inbound.close_chat(db, by.kind.id, room)
    return {}


@router.get(C + "/joined_rooms")
async def joined_rooms(v: str, by: By) -> dict[str, Any]:
    return {"joined_rooms": []}


async def _here(db: AsyncSession, by: Caller, room: str) -> dict[str, str]:
    chat, _room = await inbound.chat_of(db, by.kind.id, room)
    q = select(BridgePerson.handle, BridgePerson.name).join(BridgeMember, BridgeMember.person_id == BridgePerson.id).where(BridgeMember.room_id == chat.room_id)
    return {by.bot: by.kind.name, ids.user_handle(chat.user_id): "", **{h: n for h, n in (await db.execute(q)).all()}}


@router.get(C + "/rooms/{room}/joined_members")
async def joined_members(v: str, room: str, by: By, db: Db) -> dict[str, Any]:
    return {"joined": {h: {"display_name": n} for h, n in (await _here(db, by, room)).items()}}


@router.get(C + "/rooms/{room}/members")
async def members(v: str, room: str, by: By, db: Db) -> dict[str, Any]:
    return {"chunk": [_state(room, by, "m.room.member", h, {"membership": "join", "displayname": n}) for h, n in (await _here(db, by, room)).items()]}


def _state(room: str, by: Caller, kind: str, key: str, content: dict[str, Any]) -> dict[str, Any]:
    return {"type": kind, "state_key": key, "content": content, "room_id": room, "sender": by.bot, "event_id": ids.event_of(room, kind, key), "origin_server_ts": 0}


def _created(by: Caller) -> dict[str, Any]:
    return {"creator": by.bot, "room_version": "10"}


@router.get(C + "/rooms/{room}/state")
async def all_state(v: str, room: str, by: By, db: Db) -> list[dict[str, Any]]:
    chat, _room = await inbound.chat_of(db, by.kind.id, room)
    out = [_state(room, by, "m.room.create", "", _created(by))]
    out += [_state(room, by, kind, key, content) for kind, by_key in (chat.state or {}).items() if not kind.startswith("_") for key, content in by_key.items()]
    return out + (await members(v, room, by, db))["chunk"]


@router.get(C + "/rooms/{room}/state/{kind}/{key:path}")
@router.get(C + "/rooms/{room}/state/{kind}")
async def get_state(v: str, room: str, kind: str, by: By, db: Db, key: str = "", format: str = "") -> Any:  # noqa: A002
    chat, _room = await inbound.chat_of(db, by.kind.id, room)
    content = (chat.state.get(kind) or {}).get(key) if not kind.startswith("_") else None
    if content is None and kind == "m.room.member" and key in await _here(db, by, room):
        content = {"membership": "join"}
    if content is None and kind == "m.room.power_levels":
        # It asks for this and the next before it changes who is in a chat, and
        # leaves everybody as they were without. Nothing here goes by them.
        content = {"users": {by.bot: 9001}, "users_default": 0, "events_default": 0, "state_default": 50, "events": {}}
    if content is None and kind == "m.room.create":
        content = _created(by)
    if content is None:
        raise MatrixError(404, "M_NOT_FOUND", "Not set")
    return _state(room, by, kind, key, content) if format == "event" else content


@router.put(C + "/rooms/{room}/state/{kind}/{key:path}")
@router.put(C + "/rooms/{room}/state/{kind}")
async def put_state(v: str, room: str, kind: str, by: By, body: Body, db: Db, key: str = "") -> dict[str, Any]:
    await inbound.put_state(db, by.kind.id, room, kind, key, body)
    return {"event_id": ids.event_of(room, kind, key, str(time.time_ns()))}


# ------------------------------------------------------------------ messages


@router.put(C + "/rooms/{room}/send/{kind}/{txn}")
async def send(v: str, room: str, kind: str, txn: str, by: By, body: Body, db: Db, ts: int | None = None) -> dict[str, Any]:
    app = by.kind.id
    event_id = ids.event_of(app, room, by.user, txn)
    if kind == "com.beeper.message_send_status":
        await outbound.heard(db, app, body)
        return {"event_id": event_id}
    if kind == "m.room.redaction":
        await inbound.redact(db, app, room, by.user, str(body.get("redacts") or ""), event_id)
        return {"event_id": event_id}
    return {"event_id": await inbound.send(db, app, room, by.user, kind, event_id, ts or time.time() * 1000, body)}


@router.put(C + "/rooms/{room}/redact/{event}/{txn}")
async def redact(v: str, room: str, event: str, txn: str, by: By, db: Db) -> dict[str, Any]:
    event_id = ids.event_of(by.kind.id, room, by.user, "redact", event, txn)
    await inbound.redact(db, by.kind.id, room, by.user, event, event_id)
    return {"event_id": event_id}


@router.post(C + "/com.beeper.backfill/rooms/{room}/batch_send")
async def batch_send(v: str, room: str, by: By, body: Body, db: Db) -> dict[str, Any]:
    return {"event_ids": await inbound.batch(db, by.kind.id, room, body)}


@router.get(C + "/rooms/{room}/event/{event}")
async def get_event(v: str, room: str, event: str, by: By, db: Db) -> dict[str, Any]:
    chat, _room = await inbound.chat_of(db, by.kind.id, room)
    ev = await db.get(BridgeEvent, event)
    if ev is None or ev.room_id != chat.room_id:
        raise MatrixError(404, "M_NOT_FOUND", "No such event")
    return {"type": "m.room.message", "event_id": event, "room_id": room, "sender": by.bot, "origin_server_ts": int(ev.created_at.timestamp() * 1000), "content": {}}


# ------------------------------------------------------------------ files


@router.get(C + "/media/config")
async def media_config(v: str, by: By) -> dict[str, Any]:
    return {"m.upload.size": media.MOST}


@router.post("/{app}/_matrix/media/{v}/upload")
async def upload(v: str, by: By, request: Request, db: Db, filename: str = "") -> dict[str, Any]:
    try:
        row = await media.receive(db, by.kind.id, request.stream(), filename, request.headers.get("content-type", ""))
    except media.TooBig as e:
        raise MatrixError(413, "M_TOO_LARGE", "Too big") from e
    return {"content_uri": media.mxc(row.id)}


@router.get(C + "/media/download/{server}/{name}")
async def download(v: str, server: str, name: str, by: By, db: Db) -> Response:
    """A file somebody sends from here, for the bridge to take across."""
    got = await media.outgoing(db, by.kind.id, name) if server == DOMAIN else None
    if got is None:
        raise MatrixError(404, "M_NOT_FOUND", "No such file")
    path, mime, data = got
    return Response(data, media_type=mime) if data is not None else FileResponse(path, media_type=mime)


# ------------------------------------------------------------------ odds and ends


@router.put(C + "/pushrules/global/room/{room}")
@router.delete(C + "/pushrules/global/room/{room}")
async def mute(v: str, room: str, by: By, request: Request, db: Db) -> dict[str, Any]:
    """One of our people muted a chat over there, or no longer."""
    await inbound.muted(db, by.kind.id, room, by.user, request.method == "PUT")
    return {}


@router.put(C + "/user/{who}/{rest:path}")
async def put_account_data(v: str, who: str, rest: str, by: By) -> dict[str, Any]:
    """Its own notes on our people (unread flags, tags): not kept, because how
    chats look here is chosen here."""
    return {}


@router.get(C + "/user/{who}/{rest:path}")
async def get_account_data(v: str, who: str, rest: str, by: By) -> dict[str, Any]:
    raise MatrixError(404, "M_NOT_FOUND", "Nothing kept")


@router.post("/{app}/status")
async def bridge_status(by: By, body: Body, db: Db) -> dict[str, Any]:
    """How somebody's account is doing. (No words from it are logged.)"""
    await inbound.status(db, by.kind.id, body)
    return {}


@router.api_route("/{app}/_matrix/{rest:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def not_here(rest: str, by: By, request: Request) -> None:
    logger.info("%s asked for something this server doesn't do: %s %s", by.kind.id, request.method, "/".join(p for p in rest.split("/") if not p.startswith(("!", "@", "$", "%")))[:120])
    raise MatrixError(404, "M_UNRECOGNIZED", "Not something this server does")
