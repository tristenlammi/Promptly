"""A pretend chat bridge: it speaks to our side the way mautrix-meta does, and
to nobody else. There is no Messenger behind it, only made-up people.

* the tests drive one inside their own process (``tests/test_bridges.py``);
* a test server (``scripts/stack.sh up <name> --with pretend-bridge``) runs it
  in the real one's place, so the screens can be tried without an account.

It is not a copy of the real one: it makes the calls the real one was seen to
make (docs/rooms-bridges.md), in the same order and with the same shapes.

Signing in takes any name. These passwords do something else: ``wrong`` is
refused, ``code`` asks for a code first, ``check`` is Meta asking for proof.
Words that do something in a chat: ``fail``, ``silence`` (never an answer),
``slow``."""
from __future__ import annotations

import asyncio
import io
import json
import math
import os
import random
import sqlite3
import struct
import time
import uuid
import wave
from contextlib import suppress
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response

DOMAIN = "promptly"
MB = 1_000_000

#: What the real one says of an ordinary Messenger chat.
CAN: dict[str, Any] = {
    "id": "pretend.fb.2026_12", "formatting": {}, "max_text_length": 20000,
    "file": {
        "m.image": {"mime_types": {"image/jpeg": 2, "image/png": 2, "image/gif": 2, "image/webp": 2}, "caption": 2, "max_size": 25 * MB},
        "m.video": {"mime_types": {"video/mp4": 2, "video/quicktime": 2, "video/webm": 2, "video/ogg": 2}, "caption": 2, "max_size": 25 * MB},
        "m.audio": {"mime_types": {"audio/mpeg": 2, "audio/mp4": 2, "audio/wav": 2}, "caption": 2, "max_size": 25 * MB},
        "m.file": {"mime_types": {"*/*": 2}, "caption": 2, "max_size": 25 * MB},
        "org.matrix.msc3245.voice": {"mime_types": {"audio/mp4": 2}, "caption": -2, "max_size": 25 * MB},
    },
    "reply": 2, "edit": 2, "edit_max_count": 5, "edit_max_age": 900, "delete": 2, "delete_max_age": 0,
    "reaction": 2, "reaction_count": 1, "typing_notifications": True, "read_receipts": True, "location_message": -1, "poll": -1,
}

PEOPLE = [
    ("Priya Raman", "+61 491 570 156"), ("Sam Whitlock", None), ("Marcus Bell", None), ("Grandma Jo", None), ("Elena Costa", "+61 491 570 157"), ("Tom Ashby", None),
    ("Aisha Karim", None), ("Ben Fowler", None), ("Chloe Nguyen", None), ("Dylan Marsh", None), ("Freya Lindqvist", None), ("George Papas", None), ("Hana Mori", None), ("Isaac Doyle", None),
]
GROUPS = [("Sunday soccer", (1, 5, 7, 9, 13)), ("Beach house 2027", (0, 4, 8, 10)), ("Year 4 parents", (2, 4, 6, 8, 11, 12))]
CHATTER = [
    "Morning!", "Did you see the weather for Saturday?", "Looks like rain again", "We could do it inside instead", "Good idea", "I'll bring the salad", "Perfect, I have drinks covered",
    "What time suits you?", "Around four?", "Four works", "Do you still have that big esky?", "I think it's in the garage", "Found it, a bit dusty", "Ha, that's fine", "Can you send me the address again?",
    "12 Banksia Street, the gate sticks a bit", "Got it, thank you", "How did the interview go?", "Really well I think, I'll hear on Friday", "Fingers crossed for you", "The kids want to know if Milo is coming",
    "Of course he is", "He'll need a bath first", "Same as the kids then", "I left my jumper at your place", "The grey one? It's on the hook by the door", "Lifesaver", "I'll pick it up on Sunday",
    "No rush", "Have you read the book I lent you?", "Halfway, don't tell me anything", "My lips are sealed", "Running ten minutes late, sorry", "No worries, I've got a table", "That was such a good night",
    "We should do it more often", "Agreed, next month?", "I'll put something in the calendar", "Did the parcel arrive?", "Just now, thank you so much",
]
LAST = [
    "Are you free for lunch on Thursday? There's a new place near the station I want to try", "Can I borrow your drill this weekend?", "Sent you the photos from Saturday", "Could you call me when you have a minute, love?",
    "See you at six then!", "Haha yes exactly", "Is the offer for the bike still on?", "Thanks for yesterday", "What was the name of that plumber?", "On my way", "Happy birthday for tomorrow!", "ok",
    "I found the keys", "Let me know about the tickets, I need to book tonight",
]
ANSWERS = ["Sounds good!", "Perfect, thank you", "Ha, I was just thinking that", "Let me check and get back to you", "Yes please", "Give me ten minutes", "That works for me", "Oh nice!"]


def picture(seed: int, w: int, h: int, *, face: bool = False) -> bytes:
    """A made-up picture: hills under a sky, or (a face) a simple figure."""
    from PIL import Image, ImageDraw

    r = random.Random(seed)
    img = Image.new("RGB", (w, h))
    d = ImageDraw.Draw(img)
    a, b = [tuple(r.randint(lo, hi) for _ in range(3)) for lo, hi in ((120, 230), (60, 170))]
    for y in range(h):
        t = y / h
        d.line([(0, y), (w, y)], fill=tuple(int(a[i] * (1 - t) + b[i] * t) for i in range(3)))
    if face:
        skin, hair, top = r.choice([(241, 206, 178), (204, 150, 112), (141, 92, 64), (250, 220, 196)]), r.choice([(46, 34, 30), (112, 72, 44), (206, 170, 110), (150, 150, 152)]), tuple(r.randint(50, 190) for _ in range(3))
        d.ellipse([w * 0.12, h * 0.72, w * 0.88, h * 1.5], fill=top)
        d.ellipse([w * 0.26, h * 0.16, w * 0.74, h * 0.72], fill=hair)
        d.ellipse([w * 0.3, h * 0.26, w * 0.7, h * 0.76], fill=skin)
    else:
        d.ellipse([w * 0.7, h * 0.12, w * 0.7 + h * 0.16, h * 0.28], fill=(255, 244, 214))
        for layer in range(3):
            base, amp, shade = h * (0.55 + 0.15 * layer), h * (0.12 - 0.03 * layer), 1 - 0.25 * layer
            phase, col = r.random() * 6, tuple(int(c * shade * 0.8) for c in b)
            d.polygon([(0, h), *[(x, base + math.sin(x / w * (5 + layer * 2) + phase) * amp) for x in range(0, w + 8, 8)], (w, h)], fill=col)
    out = io.BytesIO()
    img.save(out, "JPEG", quality=86)
    return out.getvalue()


def sound(seconds: float) -> bytes:
    out = io.BytesIO()
    with wave.open(out, "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(8000)
        f.writeframes(b"".join(struct.pack("<h", int(6000 * abs(math.sin(i / 1700)) * math.sin(i / 8))) for i in range(int(8000 * seconds))))
    return out.getvalue()


def now_ms() -> int:
    return int(time.time() * 1000)


class Pretend:
    def __init__(self, config: dict[str, Any], *, http: httpx.AsyncClient, store: Path | None = None, lively: bool = False) -> None:
        self.c, self.http, self.lively = config, http, lively
        self.id = config["appservice"]["id"]
        self.ours = config["homeserver"]["address"]
        self.as_token, self.hs_token = config["appservice"]["as_token"], config["appservice"]["hs_token"]
        self.secret = config["provisioning"]["shared_secret"]
        self.bot = f"@{config['appservice']['bot']['username']}:{DOMAIN}"
        #: user handle -> {"id", "name"}
        self.logins: dict[str, dict[str, Any]] = {}
        #: room handle -> {"user", "key", "name", "people": [...], "group", "older": [...events]}
        self.rooms: dict[str, dict[str, Any]] = {}
        self.attempts: dict[str, dict[str, Any]] = {}
        #: Finished ones: who asks again hears the end again.
        self.done: dict[str, dict[str, Any]] = {}
        #: How often somebody waited for a yes on the phone.
        self.waits = 0
        # What came from Promptly, for the tests to look at.
        self.transactions: list[dict[str, Any]] = []
        self.events: list[dict[str, Any]] = []
        self.ephemeral: list[dict[str, Any]] = []
        self.files: dict[str, bytes] = {}
        self.sign_ins = 0
        self.typed: list[str] = []
        #: ``down``: not there. ``deaf``: takes it, and the answer never comes.
        self.mode = ""
        #: What to say of a message: SUCCESS, or something else, or "" (nothing).
        self.say_of: dict[str, Any] = {"status": "SUCCESS"}
        #: What it answers when asked for older messages, instead of looking.
        self.backfill_says: tuple[int, str] | None = None
        self.reactions: dict[tuple[str, str], str] = {}
        self._n = 0
        self._store = store
        self._tasks: set[asyncio.Task[Any]] = set()
        self.app = self._app()
        self._load()

    # -------------------------------------------------------------- its own store

    def _db(self) -> sqlite3.Connection:
        assert self._store is not None
        con = sqlite3.connect(self._store)
        con.execute("PRAGMA journal_mode=WAL")
        con.execute("CREATE TABLE IF NOT EXISTS pretend (k TEXT PRIMARY KEY, v TEXT)")
        return con

    def _load(self) -> None:
        if self._store is None:
            return
        con = self._db()
        got = dict(con.execute("SELECT k, v FROM pretend").fetchall())
        con.close()
        self.logins = json.loads(got.get("logins", "{}"))
        self.rooms = json.loads(got.get("rooms", "{}"))

    def _save(self) -> None:
        if self._store is None:
            return
        con = self._db()
        with con:
            con.executemany("INSERT OR REPLACE INTO pretend VALUES (?, ?)", [("logins", json.dumps(self.logins)), ("rooms", json.dumps(self.rooms))])
        con.close()

    # -------------------------------------------------------------- to Promptly

    async def call(self, method: str, path: str, body: Any = None, *, as_: str | None = None, token: str | None = None, **query: Any) -> httpx.Response:
        """Like the real one: on "not now" it asks again, waiting longer."""
        params = {k: v for k, v in {"user_id": as_, **query}.items() if v is not None}
        r = None
        for n in range(6):
            try:
                kw = {"content": body} if isinstance(body, bytes) else {"json": body if body is not None else {}} if method != "GET" else {}
                r = await self.http.request(method, f"{self.ours}{path}", params=params, headers={"Authorization": f"Bearer {token or self.as_token}"}, **kw)
                if r.status_code not in (429, 502, 503, 504):
                    return r
            except httpx.HTTPError:
                r = None
            await asyncio.sleep(min(0.2 * 2**n, 5))
        assert r is not None, "Promptly didn't answer"
        return r

    async def must(self, method: str, path: str, body: Any = None, **kw: Any) -> dict[str, Any]:
        r = await self.call(method, path, body, **kw)
        assert r.status_code == 200, f"{method} {path}: {r.status_code} {r.text}"
        return r.json()

    def ghost(self, n: str | int) -> str:
        return f"@{self.id}_{n}:{DOMAIN}"

    def txn(self) -> str:
        self._n += 1
        return f"mautrix-go_{now_ms()}_{self._n}"

    async def upload(self, data: bytes, name: str, mime: str) -> str:
        r = await self.http.post(f"{self.ours}/_matrix/media/v3/upload", params={"filename": name}, content=data, headers={"Authorization": f"Bearer {self.as_token}", "Content-Type": mime})
        assert r.status_code == 200, r.text
        return r.json()["content_uri"]

    async def status(self, user: str, state: str, **more: Any) -> None:
        login = self.logins.get(user) or {"id": "", "name": ""}
        await self.must("POST", "/status", {"state_event": state, "timestamp": int(time.time()), "ttl": 3600, "source": "bridge", "user_id": user, "remote_id": login["id"], "remote_name": login["name"], "remote_profile": {"name": login["name"]}, **more})

    async def person(self, n: str | int, name: str, *, phone: str | None = None, face: bytes | None = None) -> str:
        who = self.ghost(n)
        await self.must("POST", "/_matrix/client/v3/register", {"username": f"{self.id}_{n}", "type": "m.login.application_service", "inhibit_login": True})
        await self.must("PUT", f"/_matrix/client/v3/profile/{who}/displayname", {"displayname": name}, as_=who)
        if face:
            url = await self.upload(face, "avatar.jpg", "image/jpeg")
            await self.must("PUT", f"/_matrix/client/v3/profile/{who}/avatar_url", {"avatar_url": url}, as_=who)
        idents = [f"tel:{phone.replace(' ', '')}"] if phone else []
        await self.must("PATCH", f"/_matrix/client/v3/profile/{who}", {"com.beeper.bridge.remote_id": str(n), "com.beeper.bridge.identifiers": idents, "com.beeper.bridge.service": self.id, "com.beeper.bridge.network": self.id, "com.beeper.bridge.is_bridge_bot": False}, as_=who)
        return who

    async def chat(self, user: str, key: str, people: list[str], *, name: str = "", group: bool = False, asks: bool = False, market: bool = False, can: dict[str, Any] | None = None, picture_: bytes | None = None) -> str:
        """Open one (again): what the real one does when a chat first shows up.
        "": it wasn't taken, and the real one tries again when more happens in it."""
        login = self.logins.get(user, {"id": "0"})
        bridge = self.about(user, key, name=name, group=group, asks=asks, market=market)
        state = [
            {"type": "m.bridge", "state_key": f"{self.id}/{key}", "content": bridge},
            {"type": "com.beeper.room_features", "state_key": "", "content": can or CAN},
            {"type": "m.room.history_visibility", "content": {"history_visibility": "shared"}},
        ]
        if picture_:
            state.append({"type": "m.room.avatar", "state_key": "", "content": {"url": await self.upload(picture_, "group.jpg", "image/jpeg")}})
        r = await self.call("POST", "/_matrix/client/v3/createRoom", {
            "visibility": "private", "name": name, "topic": "", "preset": "private_chat", "is_direct": not group, "creation_content": {"m.federate": False}, "initial_state": state,
            "invite": [user, *people], "com.beeper.initial_members": [self.bot, user, *people], "com.beeper.auto_join_invites": True, "com.beeper.local_room_id": f"!{self.id}.{key}.{login['id']}:beeper.local",
            "power_level_content_override": {"users": {self.bot: 9001}},
        })
        if r.status_code == 403:
            return ""
        assert r.status_code == 200, r.text
        room = r.json()["room_id"]
        self.rooms[room] = {"user": user, "key": key, "name": name, "people": people, "group": group, "older": []}
        self._save()
        return room

    def about(self, user: str, key: str, *, name: str = "", group: bool = False, asks: bool = False, market: bool = False) -> dict[str, Any]:
        """What it says of a chat (``m.bridge``)."""
        login = self.logins.get(user, {"id": "0"})
        info = {"bridgebot": self.bot, "creator": self.bot, "protocol": {"id": self.id, "displayname": "Pretend"}, "channel": {"id": key, "displayname": name, "fi.mau.receiver": login["id"]}, "com.beeper.room_type": "group" if group else "dm"}
        if asks:
            info["channel"]["com.beeper.message_request"] = True
        if market:
            info["network"] = {"id": "-12", "displayname": "Marketplace"}
        return info

    async def turns(self, room: str, *, asks: bool = False, market: bool = False) -> None:
        """A chat becomes a request or a Marketplace chat, or no longer is one."""
        r = self.rooms[room]
        await self.must("PUT", f"/_matrix/client/v3/rooms/{room}/state/m.bridge/{self.id}/{r['key']}", self.about(r["user"], r["key"], name=r["name"], group=r["group"], asks=asks, market=market))

    async def mutes(self, room: str, on: bool = True) -> None:
        """The person mutes it in the other app."""
        await self.must("PUT" if on else "DELETE", f"/_matrix/client/v3/pushrules/global/room/{room}", {"actions": []}, as_=self.rooms[room]["user"])

    async def cannot(self, room: str, sender: str, words: str = "Failed to transfer attachment", **more: Any) -> str:
        """Its own remark in the place of something it couldn't bring over."""
        return await self.event(room, sender, {"msgtype": "m.notice", "body": words, "m.mentions": {}, **more})

    async def event(self, room: str, sender: str, content: dict[str, Any], *, kind: str = "m.room.message", ts: int | None = None, txn: str | None = None) -> str:
        """Something happens over there. ``sender`` is a user of ours: they
        wrote it in the other app itself."""
        if sender.startswith("@u_"):
            content = {**content, "fi.mau.double_puppet_source": self.id}
        got = await self.must("PUT", f"/_matrix/client/v3/rooms/{room}/send/{kind}/{txn or self.txn()}", content, as_=sender, ts=ts or now_ms())
        return got["event_id"]

    async def says(self, room: str, sender: str, text: str, *, reply: str | None = None, you: bool = False, **kw: Any) -> str:
        c = self.text(text)
        if reply:
            c["m.relates_to"] = {"m.in_reply_to": {"event_id": reply}}
        if you:
            c["m.mentions"] = {"user_ids": [self.rooms[room]["user"]]}
        return await self.event(room, sender, c, **kw)

    @staticmethod
    def text(words: str) -> dict[str, Any]:
        return {"msgtype": "m.text", "body": words, "m.mentions": {}}

    async def file(self, data: bytes, name: str, mime: str, *, w: int = 0, h: int = 0, words: str = "", voice_ms: int = 0) -> dict[str, Any]:
        kind = {"image": "m.image", "video": "m.video", "audio": "m.audio"}.get(mime.split("/")[0], "m.file")
        c: dict[str, Any] = {"msgtype": kind, "body": words or name, "filename": name, "url": await self.upload(data, name, mime), "info": {"mimetype": mime, "size": len(data)}, "m.mentions": {}}
        if w:
            c["info"] |= {"w": w, "h": h}
        if voice_ms:
            c["info"]["duration"] = voice_ms
            c["org.matrix.msc3245.voice"] = {}
            c["org.matrix.msc1767.audio"] = {"duration": voice_ms, "waveform": [int(1024 * abs(math.sin(i / 3))) for i in range(48)]}
        return c

    async def edits(self, room: str, sender: str, target: str, text: str) -> str:
        return await self.event(room, sender, {"msgtype": "m.text", "body": f"* {text}", "m.new_content": self.text(text), "m.relates_to": {"rel_type": "m.replace", "event_id": target}})

    async def reacts(self, room: str, sender: str, target: str, emoji: str) -> str:
        return await self.event(room, sender, {"m.relates_to": {"rel_type": "m.annotation", "event_id": target, "key": emoji}}, kind="m.reaction")

    async def takes_back(self, room: str, sender: str, target: str) -> None:
        await self.must("PUT", f"/_matrix/client/v3/rooms/{room}/redact/{target}/{self.txn()}", {}, as_=sender)

    async def reads(self, room: str, who: str, target: str) -> None:
        await self.must("POST", f"/_matrix/client/v3/rooms/{room}/receipt/m.read/{target}", {}, as_=who)

    async def writes(self, room: str, who: str, on: bool = True) -> None:
        await self.must("PUT", f"/_matrix/client/v3/rooms/{room}/typing/{who}", {"typing": on, "timeout": 5000}, as_=who)

    async def history(self, room: str, events: list[dict[str, Any]], *, older: bool = False, read: bool = False, news: bool = False) -> list[str]:
        """Several at once: ``[{"sender", "type", "content", "origin_server_ts"}]``."""
        body = {"forward": not older, "send_notification": news and not older and not read, "events": events}
        if read:
            body["mark_read_by"] = self.rooms[room]["user"]
        return (await self.must("POST", f"/_matrix/client/unstable/com.beeper.backfill/rooms/{room}/batch_send", body))["event_ids"]

    def old(self, room: str, i: int, sender: str, content: dict[str, Any], ts: int, kind: str = "m.room.message") -> dict[str, Any]:
        """With the id the real one would work out: the same each time."""
        return {"sender": sender, "type": kind, "content": content, "origin_server_ts": ts, "event_id": f"$pretend_{room[1:33]}_{i}"}

    async def answered(self, event_id: str, room: str, **what: Any) -> None:
        await self.must("PUT", f"/_matrix/client/v3/rooms/{room}/send/com.beeper.message_send_status/{self.txn()}", {"network": self.id, "m.relates_to": {"rel_type": "m.reference", "event_id": event_id}, **what})

    # -------------------------------------------------------------- from Promptly

    def _spawn(self, coro: Any) -> None:
        t = asyncio.create_task(coro)
        self._tasks.add(t)
        t.add_done_callback(self._tasks.discard)

    async def settled(self) -> None:
        while self._tasks:
            await asyncio.gather(*list(self._tasks), return_exceptions=True)

    async def _handle(self, e: dict[str, Any]) -> None:
        room, content = e["room_id"], e["content"]
        if url := str(content.get("url") or ""):
            server, _, name = url.removeprefix("mxc://").partition("/")
            r = await self.call("GET", f"/_matrix/client/v1/media/download/{server}/{name}")
            if r.status_code != 200:
                await self.answered(e["event_id"], room, status="FAIL_PERMANENT", reason="m.event_not_handled", error="couldn't fetch")
                return
            self.files[url] = r.content
        words = str(content.get("body") or "").strip().lower()
        what = dict(self.say_of)
        if self.lively:
            await asyncio.sleep(6 if words == "slow" else 0.5)
            if words == "fail":
                what = {"status": "FAIL_PERMANENT", "reason": "m.event_not_handled"}
            elif words == "silence":
                what = {}
        if e["type"] == "m.reaction" and what.get("status") == "SUCCESS":
            target = content["m.relates_to"]["event_id"]
            before = self.reactions.get((e["sender"], target))
            self.reactions[(e["sender"], target)] = e["event_id"]
            if before:
                await self.takes_back(room, e["sender"], before)
        if what:
            await self.answered(e["event_id"], room, **what)
        if self.lively and what.get("status") == "SUCCESS" and e["type"] == "m.room.message" and "m.new_content" not in content:
            await self._answer(room, e["event_id"])

    async def _answer(self, room: str, event_id: str) -> None:
        r = self.rooms.get(room)
        if r is None or not r["people"]:
            return
        who = random.choice(r["people"])
        await asyncio.sleep(1.2)
        await self.reads(room, who, event_id)
        if random.random() < 0.25:
            await self.reacts(room, who, event_id, random.choice(["❤️", "👍", "😆"]))
        await self.writes(room, who)
        await asyncio.sleep(2.5)
        await self.says(room, who, random.choice(ANSWERS))
        await self.writes(room, who, False)

    # -------------------------------------------------------------- made-up chats

    async def fill(self, user: str) -> None:
        """What somebody finds after signing in: people, groups, a stranger."""
        await self.status(user, "CONNECTED")
        ghosts = []
        for i, (name, phone) in enumerate(PEOPLE):
            face = picture(100 + i, 320, 320, face=True) if i % 5 != 4 else None
            ghosts.append(await self.person(1000000 + i, name, phone=phone, face=face))
        hour = 3_600_000
        ages = [3, 1.2, 26, 20, 0.6, 30, 50, 75, 5, 100, 130, 28, 160, 9]
        for i, who in reversed(list(enumerate(ghosts))):
            room = await self.chat(user, f"t{i}", [who])
            await self._past(room, i, [user, who], now_ms() - int(ages[i] * hour), LAST[i], from_=who if i % 3 != 1 or i in (1, 13) else user, unread=2 if i in (0, 4) else 0)
        for g, (name, who) in enumerate(GROUPS):
            people = [ghosts[i] for i in who]
            room = await self.chat(user, f"g{g}", people, name=name, group=True, picture_=picture(300 + g, 320, 320) if g != 2 else None)
            await self._past(room, 40 + g, [user, *people], now_ms() - int((0.4 + g * 3) * hour), ["Who's in for ten o'clock?", "Deposit is paid!", "Does anybody have the spelling list?"][g], from_=people[0], unread=6 - g)
        stranger = await self.person(1000099, "Luca Ferri")
        for key, more in (("s0", {"asks": True}), ("m0", {"market": True})):
            if room := await self.chat(user, key, [stranger], **more):
                await self.history(room, [self.old(room, 0, stranger, self.text("Hi! Is the bookshelf still for sale?"), now_ms() - 7 * hour)])
        # An encrypted chat whose history stays over there: nothing in it.
        await self.chat(user, "e0", [await self.person(1000098, "Mina Okafor")])

    async def _past(self, room: str, seed: int, who: list[str], end: int, last: str, *, from_: str, unread: int) -> None:
        r = random.Random(seed)
        lines = [(r.choice(who), CHATTER[(seed * 7 + n) % len(CHATTER)]) for n in range(90)]
        events, ts = [], end - 90 * 1_500_000
        for n, (sender, text) in enumerate(lines):
            ts += r.randint(60_000, 1_500_000)
            events.append(self.old(room, n, sender, self.text(text), min(ts, end - (90 - n) * 1000)))
        if unread:
            for e in events[-(unread - 1):] if unread > 1 else []:
                e["sender"] = who[1 + r.randrange(len(who) - 1)]
        events.append(self.old(room, 90, from_, self.text(last), end))
        if seed in (2, 41, 0):
            for k in range(3 if seed == 2 else 1):
                w, h = [(1200, 800), (800, 1100), (1000, 1000)][k]
                events.insert(-1, self.old(room, 91 + k, who[1], await self.file(picture(500 + seed + k, w, h), f"IMG_{4210 + k}.jpg", "image/jpeg", w=w, h=h), events[-1]["origin_server_ts"] - 500))
        if seed == 3:
            events.insert(-1, self.old(room, 95, who[1], await self.file(sound(7), "voice.wav", "audio/wav", voice_ms=7000), end - 60_000))
        if seed == 4:
            events.insert(-3, self.old(room, 96, who[1], await self.file(b"%PDF-1.4\n% nothing in it\n%%EOF\n", "Tenancy form.pdf", "application/pdf"), events[-3]["origin_server_ts"] - 1000))
        first = events[-20:]
        self.rooms[room]["older"] = events[:-20]
        self._save()
        await self.history(room, first, read=not unread)
        if unread:
            await self.must("POST", f"/_matrix/client/v3/rooms/{room}/receipt/m.read/{first[-unread - 1]['event_id']}", {}, as_=self.rooms[room]["user"])
        await self.reacts(room, who[1], first[-6]["event_id"], "❤️")

    async def _later(self, user: str) -> None:
        """A little life after signing in, so there's something to see arrive."""
        for wait, i, text in ((40, 1, "Actually, tomorrow would be even better"), (75, 9, "Did you get home alright?")):
            await asyncio.sleep(wait)
            room = next((r for r, v in self.rooms.items() if v["user"] == user and v["key"] == f"t{i}"), None)
            if room is None or user not in self.logins:
                return
            await self.writes(room, self.rooms[room]["people"][0])
            await asyncio.sleep(3)
            await self.says(room, self.rooms[room]["people"][0], text)

    # -------------------------------------------------------------- its own address

    def _app(self) -> FastAPI:
        app = FastAPI()

        def no(status: int, code: str, text: str) -> JSONResponse:
            return JSONResponse({"errcode": code, "error": text}, status_code=status)

        @app.middleware("http")
        async def who_asks(request: Request, go):  # noqa: ANN001, ANN202
            if self.mode == "down":
                return no(502, "DOWN", "not there")
            want = self.hs_token if request.url.path.startswith("/_matrix/app/") else self.secret
            if request.headers.get("authorization") != f"Bearer {want}":
                return no(401, "M_UNKNOWN_TOKEN", "Invalid token")
            return await go(request)

        @app.post("/_matrix/app/v1/ping")
        async def ping() -> dict:
            return {}

        @app.put("/_matrix/app/v1/transactions/{txn}")
        async def transactions(txn: str, request: Request) -> Response:
            body = await request.json()
            self.transactions.append({"txn": txn, **body})
            self.ephemeral += body.get("ephemeral") or []
            for e in body.get("events") or []:
                known = any(x["event_id"] == e["event_id"] for x in self.events)
                self.events.append(e)
                if not known:
                    self._spawn(self._handle(e))
            if self.mode == "deaf":
                await asyncio.sleep(0.2)
                return no(504, "DEAF", "")
            return JSONResponse({})

        P = "/_matrix/provision/v3"

        @app.get(P + "/whoami")
        async def whoami(user_id: str) -> dict:
            login = self.logins.get(user_id)
            return {"network": {"displayname": "Pretend"}, "homeserver": DOMAIN, "bridge_bot": self.bot, "logins": [{"id": login["id"], "name": login["name"], "state": {"state_event": "CONNECTED"}}] if login else []}

        @app.get(P + "/login/flows")
        async def flows(user_id: str) -> dict:
            return {"flows": [{"id": i, "name": n, "description": ""} for i, n in (("facebook", "facebook.com"), ("messenger", "messenger.com"), ("messenger-lite", "Messenger iOS"), ("messenger-lite-android", "Messenger Android"))]}

        def ask(lid: str, step: str, words: str, *fields: dict, back: bool = False) -> JSONResponse:
            at = self.attempts[lid]
            at["step"], at["txn"] = step, uuid.uuid4().hex
            return JSONResponse({"login_id": lid, "type": "user_input", "step_id": f"fi.mau.meta.messengerlite.{step}", "txn_id": at["txn"], "instructions": words, "user_input": {"fields": list(fields), "can_cancel": back}})

        def who(lid: str, words: str) -> JSONResponse:
            return ask(lid, "email_password", words, {"type": "username", "id": "username", "name": "Username or email", "description": ""}, {"type": "password", "id": "password", "name": "Password", "description": ""})

        def how(lid: str) -> JSONResponse:
            return ask(lid, "mfa_type", "Choose how to finish signing in", {"type": "select", "id": "mfatype", "name": "Login method", "description": "", "options": ["Notification on another device", "Authentication app"], "default_value": "Authentication app"})

        def code(lid: str, words: str = "Enter the code from your authenticator app. (Any six numbers here.)") -> JSONResponse:
            return ask(lid, "totp", words, {"type": "2fa_code", "id": "totp_code", "name": "Authenticator code", "description": ""}, back=True)

        def phone(lid: str) -> JSONResponse:
            """A yes on their phone. As at the real one it goes on whether or
            not somebody waits, and who asks again waits for the same."""
            at = self.attempts[lid]
            at["step"], at["txn"], at["yes"] = "afad_wait", uuid.uuid4().hex, asyncio.Event()
            if self.lively:
                asyncio.get_running_loop().call_later(6, at["yes"].set)
            return JSONResponse({"login_id": lid, "type": "display_and_wait", "step_id": "fi.mau.meta.messengerlite.afad_wait", "txn_id": at["txn"], "instructions": "Check your notifications on another device", "display_and_wait": {"type": "nothing", "can_cancel": True}})

        @app.post(P + "/login/start/{flow}")
        async def start(flow: str, user_id: str) -> Response:
            if flow != "messenger-lite-android":
                return no(400, "FI.MAU.UNSUPPORTED", "The pretend Messenger only has one way in")
            lid = uuid.uuid4().hex
            self.attempts[lid] = {"user": user_id}
            return who(lid, "This is a pretend Messenger for trying things out. Don't use your real details: any name and any password will do.")

        @app.post(P + "/login/step/{lid}/{step}/cancel")
        async def other_way(lid: str, step: str, user_id: str) -> Response:
            at = self.attempts.get(lid)
            if at is None or at["user"] != user_id:
                return no(404, "M_NOT_FOUND", "Login not found")
            if at["step"] not in ("totp", "afad_wait"):
                return no(400, "M_BAD_STATE", "Step can't be cancelled")
            return how(lid)

        @app.post(P + "/login/step/{lid}/{step}/{type_}")
        async def step(lid: str, step: str, type_: str, user_id: str, request: Request) -> Response:
            if lid in self.done:
                return JSONResponse(self.done[lid])
            at = self.attempts.get(lid)
            if at is None or at["user"] != user_id:
                return no(404, "M_NOT_FOUND", "Login not found")
            if not step.endswith("." + at["step"]) or request.query_params.get("txn_id") != at["txn"]:
                return no(400, "M_BAD_STATE", "Step ID does not match")
            body = await request.json()
            if at["step"] == "afad_wait":
                self.waits += 1
                await at["yes"].wait()
                if lid in self.done:
                    return JSONResponse(self.done[lid])
                if at.get("said_no"):
                    self.attempts.pop(lid, None)
                    return no(400, "FI.MAU.META_AFAD_STOPPED", "Approval request expired or was denied")
            else:
                self.sign_ins += 1
                self.typed += [str(v) for v in body.values()]
            if at["step"] == "email_password":
                at["name"] = (body.get("username") or "").strip() or "Me"
                kind = body.get("password")
                if kind == "wrong":
                    return who(lid, "Enter your Facebook details. Incorrect username or password")
                if kind == "check":
                    del self.attempts[lid]
                    return no(400, "FI.MAU.META_CHECKPOINT_ERROR", "Checkpoint required, please check the official website or app and then try again")
                if kind == "odd":
                    del self.attempts[lid]
                    return no(500, "M_UNKNOWN", "Internal error logging in: goroutine 7")
                if kind == "site":
                    return JSONResponse({"login_id": lid, "type": "cookies", "step_id": "fi.mau.meta.inbox_cookies", "txn_id": "x", "instructions": "", "cookies": {"url": "https://www.messenger.com/", "fields": [{"id": "xs", "required": True}]}})
                if kind in ("code", "phone"):
                    return code(lid) if kind == "code" else phone(lid)
            elif at["step"] == "mfa_type":
                return code(lid) if body.get("mfatype") == "Authentication app" else phone(lid)
            elif at["step"] == "totp" and not str(body.get("totp_code") or "").isdigit():
                return code(lid, "That code was rejected. Enter the code from your authenticator app.")
            if lid not in self.attempts:
                return no(404, "M_NOT_FOUND", "Login not found")
            del self.attempts[lid]
            self.logins[user_id] = {"id": str(100000000 + int(user_id[3:9], 16)), "name": at["name"]}
            self._save()
            if self.lively:
                self._spawn(self.fill(user_id))
                self._spawn(self._later(user_id))
            self.done[lid] = {"login_id": lid, "type": "complete", "step_id": "fi.mau.meta.complete", "instructions": "", "complete": {"user_login_id": self.logins[user_id]["id"]}}
            return JSONResponse(self.done[lid])

        @app.post(P + "/login/cancel/{lid}")
        async def cancel(lid: str) -> dict:
            self.attempts.pop(lid, None)
            return {}

        @app.post(P + "/logout/{which}")
        async def logout(which: str, user_id: str) -> dict:
            if user_id in self.logins and self.mode != "stuck":
                await self.status(user_id, "LOGGED_OUT")
                del self.logins[user_id]
                for room in [r for r, v in self.rooms.items() if v["user"] == user_id]:
                    await self.call("POST", f"/_matrix/client/unstable/com.beeper.yeet/rooms/{room}/delete", {})
                    del self.rooms[room]
                self._save()
            return {}

        @app.post(P + "/backfill/{room}")
        async def backfill(room: str, user_id: str) -> Response:
            r = self.rooms.get(room)
            if r is None or r["user"] != user_id:
                return no(404, "M_NOT_FOUND", "Room not found")
            if self.lively:
                await asyncio.sleep(0.8)
            if self.backfill_says:
                status, code = self.backfill_says
                return JSONResponse({}) if status == 200 else no(status, code, "inner words")
            if not r["older"]:
                return Response(status_code=204)
            n = self.c["backfill"]["queue"]["batch_size"]
            piece, r["older"] = r["older"][-n:], r["older"][:-n]
            await self.history(room, piece, older=True)
            self._save()
            return JSONResponse({})

        @app.post("/pretend/{what}")
        async def do(what: str, request: Request) -> dict:
            """For browser tests: one of the methods above, by its name. The
            chat by its key, and people by their number."""
            b = await request.json()
            user = b.pop("user")
            if what == "set":
                self.mode = b.get("mode", self.mode)
                self.lively = b.get("lively", self.lively)
                if "backfill" in b:
                    self.backfill_says = tuple(b["backfill"]) if b["backfill"] else None
                return {}
            room = next((r for r, v in self.rooms.items() if v["user"] == user and v["key"] == b.get("chat")), "")
            who = {"me": user}.get(str(b.get("who")), self.ghost(b.get("who") or 0))
            if what == "status":
                await self.status(user, b["state"])
            elif what == "person":
                return {"id": await self.person(b["who"], b["name"], phone=b.get("phone"), face=picture(int(b["who"]), 320, 320, face=True) if b.get("face", True) else None)}
            elif what == "chat":
                return {"id": await self.chat(user, b["chat"], [self.ghost(p) for p in b["people"]], name=b.get("name", ""), group=b.get("group", False), asks=b.get("asks", False), market=b.get("market", False))}
            elif what == "says":
                return {"id": await self.says(room, who, b["text"], reply=b.get("reply"), you=b.get("you", False), ts=now_ms() - int(b.get("ago_s", 0) * 1000))}
            elif what == "photo":
                return {"id": await self.event(room, who, await self.file(picture(b.get("seed", 1), 1200, 800), "IMG_1.jpg", "image/jpeg", w=1200, h=800), ts=now_ms() - int(b.get("ago_s", 0) * 1000))}
            elif what == "cannot":
                return {"id": await self.cannot(room, who)}
            elif what == "past":
                self.rooms[room]["older"] = [self.old(room, i, who, self.text(t), now_ms() - 86_400_000 + i * 60_000) for i, t in enumerate(b["lines"])]
            elif what == "turns":
                await self.turns(room, asks=b.get("asks", False), market=b.get("market", False))
            elif what == "mutes":
                await self.mutes(room, b.get("on", True))
            elif what == "writes":
                await self.writes(room, who)
            elif what == "reads":
                await self.reads(room, who, b["target"])
            elif what == "reacts":
                return {"id": await self.reacts(room, who, b["target"], b["emoji"])}
            elif what == "seen":
                return {"events": self.events, "ephemeral": self.ephemeral, "sign_ins": self.sign_ins}
            return {}

        return app


async def main() -> None:
    """In the real one's place in a test server."""
    import uvicorn

    data = Path(os.environ.get("PRETEND_DATA", "/data"))
    while not (data / "config.yaml").exists():
        await asyncio.sleep(1)
    config = json.loads((data / "config.yaml").read_text("utf-8"))
    async with httpx.AsyncClient(timeout=60, trust_env=False) as http:
        p = Pretend(config, http=http, store=data / "bridge.db", lively=True)
        server = uvicorn.Server(uvicorn.Config(p.app, host="0.0.0.0", port=int(config["appservice"]["port"]), log_level="warning"))

        async def hello() -> None:
            await asyncio.sleep(1)
            with suppress(AssertionError):
                await p.must("GET", "/_matrix/client/versions")
                await p.must("POST", f"/_matrix/client/v1/appservice/{p.id}/ping", {"transaction_id": "hello"})
                for user in list(p.logins):
                    await p.status(user, "CONNECTED")

        p._spawn(hello())
        await server.serve()


if __name__ == "__main__":
    asyncio.run(main())
