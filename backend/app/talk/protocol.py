"""The ``/api/talk/ws`` protocol (WP-T2), and the transport seam.

Connect
    ``/api/talk/ws?conversation_id=<uuid>&resume=<session_id>`` (both optional).
    Signed in by, in order: an ``Authorization: Basic`` app password with the
    ``assistant`` scope (the phone), an ``Authorization: Bearer`` access token
    (native clients), or a one-use Talk ticket from ``POST /api/talk/ticket``,
    sent as the ``promptly_talk`` cookie that call sets (browsers, which can't
    put headers on a WebSocket) or as ``?ticket=``.
    ``conversation_id`` must be your own chat, else the socket closes 4404 (the
    same as one that doesn't exist). It's ignored on the phone, whose
    conversations aren't saved.

Client -> server, JSON text
    ``hello {codec: pcm16|opus, sample_rate, play: pcm16|opus, device:
    web|android|car, caps: [...], tz, lang, turn_mode: hands_free|tap,
    interrupt_mode: talk|tap, trip?}`` first, within 10 s.
    ``mute``, ``unmute``, ``interrupt {played_ms?}`` (stop it talking; say how
    much you played if you know), ``end_turn`` (tap to talk: I've finished),
    ``confirm {answer: yes|no}`` (the Yes / No buttons under a question),
    ``text {words}`` (Type instead), ``prefs {voice?, speed?}`` (a voice
    picked mid-conversation: used from the next thing it says), ``ping {t}``
    (answered at once with ``pong {t}``, to time the connection), ``bye``,
    ``trip {to, arrive_at, left_s, left_m, delay_min, next_stop?, lat?, lon?,
    shape?}`` (phase 2: the trip now, sent any time, the latest wins; the
    position and road are for the server's own look-ups, never the model's).
    ``clock {timers: [{id, label, left_s, paused, ringing}], alarms: [{id,
    label, hour, minute, days, next, ringing}]}`` (what's in Promptly's clock on
    the phone, in ``hello`` and at every change, with the ``clock`` cap),
    ``lock {locked}`` (the phone locked or was unlocked: while it's locked only
    what ``lock.py`` lists is done; ``hello.locked`` says how it starts).
    ``device: car`` always means tap to interrupt.
Client -> server, binary
    4-byte big-endian sequence number + one Opus packet, or PCM16 mono 16 kHz.

Server -> client, JSON text
    ``ready {session_id, conversation_id, resumed, audio: {format, sample_rate,
    frame_ms}, limits, answers: {provider, hosted} | null}`` (where answers are
    worked out, for the header's note), ``state {state: listening|thinking|speaking|muted,
    muted}``, ``partial {text}`` (your words so far), ``heard {text,
    message_id}`` (what was taken as your turn), ``reply {text, message_id?}``
    (its words so far, cleaned for speech), ``spoken {chars}`` (how much of
    ``reply.text`` has started playing), ``tool {label, name}`` (a tool is
    running: "Checking your calendar"), ``card {kind, message_id, meta}``
    (something to look at from a tool: a map, photos, an event link, or
    ``rows [{at, day, title}]`` and ``more`` for what's on),
    ``ask {question, approval_id, message_id?, call_id?, expires_in,
    listen_s}`` (``listen_s``: how long the car's microphone may open again for
    the answer once the question has been said, 6 in the car, else 0) (a
    change or a command waiting for a yes: answer by saying it, or with
    ``confirm``; a held change is also a card in the chat, and tapping that
    decides it too; ``card {to, text, short}`` comes with it when words will be
    sent: who to, all of them, and a short question to show above),
    ``ask_done {approval_id, outcome:
    approved|declined|failed|expired}``, ``unlock {wait_s}`` (what they asked
    needs the phone unlocked: it's answered by itself if ``lock {locked:
    false}`` comes within that time), ``action {action: {type, ...}}``
    (for the phone, only kinds its ``hello.caps`` listed: ``set_timer
    {seconds, label?}``, ``set_alarm {hour, minute, label?, days?}``,
    ``clock {do, id, seconds?}`` (``clock.py``), ``dial
    {name?, number?}``, ``message {name?, number?, text?}``, ``open_app
    {app}``, ``go {stop: {lat, lon, name}}`` for ``navigate``, and on a trip
    ``add_stop {stop}`` and ``end_trip``; the same
    shapes ``/api/assistant`` returns), ``stop_audio``,
    ``error {code, say, show}``, ``bye {reason}``.
Server -> client, binary
    4-byte sequence number + one 20 ms frame of speech at 24 kHz (an Opus
    packet, or 960 bytes of PCM16 mono), sent at playing pace.

Close codes: 4400 bad hello, 4401 not signed in, 4403 Talk isn't on for you,
4404 no such conversation, 4429 too many people talking, 4503 speech or model
not available.

``TalkSession`` (``session.py``) only sees a :class:`Transport`, so another
carrier (a LiveKit participant, later) is an adapter, not a rewrite.
"""
from __future__ import annotations

import asyncio
from typing import Any, Literal, Protocol

from pydantic import BaseModel, Field, field_validator

PROTOCOL_VERSION = 1

CLOSE_BAD_HELLO = 4400
CLOSE_UNAUTHORIZED = 4401
CLOSE_FORBIDDEN = 4403
CLOSE_NOT_FOUND = 4404
CLOSE_BUSY = 4429
CLOSE_UNAVAILABLE = 4503

DEVICES = ("web", "android", "car")
CAPS = ("timer", "alarm", "clock", "dial", "message", "open_app", "navigate")


class Hello(BaseModel):
    type: Literal["hello"] = "hello"
    codec: Literal["pcm16", "opus"] = "pcm16"
    sample_rate: int = 16_000
    play: Literal["pcm16", "opus"] | None = None
    device: Literal["web", "android", "car"] = "web"
    caps: list[str] = Field(default_factory=list, max_length=16)
    tz: str | None = None
    lang: str | None = None
    turn_mode: Literal["hands_free", "tap"] | None = None
    interrupt_mode: Literal["talk", "tap"] | None = None
    trip: dict[str, Any] | None = None
    # What's in Promptly's own clock on the phone (``clock.py``); ``clock`` at each change.
    clock: dict[str, Any] | None = None
    # The phone is locked right now (``lock.py``); ``lock`` says when that changes.
    locked: bool = False

    @field_validator("lang", mode="before")
    @classmethod
    def _plain_lang(cls, v: Any) -> str | None:
        # Android 14+ adds regional preferences to the language tag
        # ("en-AU-u-fw-mon-mu-celsius"). Only the language is used, so keep
        # the language and region and never refuse the hello over the rest.
        if not isinstance(v, str) or not v.strip():
            return None
        tag = v.strip().replace("_", "-")
        for ext in ("-u-", "-x-", "-t-"):
            tag = tag.split(ext, 1)[0]
        return tag[:16] or None

    @field_validator("tz", mode="before")
    @classmethod
    def _plain_tz(cls, v: Any) -> str | None:
        # A zone name too long to be real is ignored rather than refused.
        if not isinstance(v, str) or not v.strip() or len(v) > 64:
            return None
        return v.strip()

    @field_validator("caps")
    @classmethod
    def _known_caps(cls, v: list[str]) -> list[str]:
        return [c for c in dict.fromkeys(v) if c in CAPS]

    @field_validator("sample_rate")
    @classmethod
    def _rate(cls, v: int) -> int:
        if v != 16_000:
            raise ValueError("Talk listens at 16 kHz")
        return v

    @property
    def phone(self) -> bool:
        return self.device in ("android", "car")

    @property
    def play_format(self) -> str:
        return self.play or self.codec


class Transport(Protocol):
    """Where a Talk session's events and speech go."""

    async def send_json(self, data: dict[str, Any]) -> None: ...

    async def send_bytes(self, data: bytes) -> None: ...

    async def close(self, code: int = 1000) -> None: ...


class WebSocketTransport:
    """A Starlette WebSocket as a Transport. One send at a time (speech frames
    and events come from different tasks); a closed socket swallows sends."""

    def __init__(self, ws) -> None:  # noqa: ANN001 - starlette.websockets.WebSocket
        self.ws = ws
        self._lock = asyncio.Lock()
        self.closed = False

    async def send_json(self, data: dict[str, Any]) -> None:
        if self.closed:
            return
        try:
            async with self._lock:
                await self.ws.send_json(data)
        except Exception:  # noqa: BLE001 - the receive loop notices the drop
            self.closed = True

    async def send_bytes(self, data: bytes) -> None:
        if self.closed:
            return
        try:
            async with self._lock:
                await self.ws.send_bytes(data)
        except Exception:  # noqa: BLE001
            self.closed = True

    async def close(self, code: int = 1000) -> None:
        if self.closed:
            return
        self.closed = True
        try:
            async with self._lock:
                await self.ws.close(code=code)
        except Exception:  # noqa: BLE001
            pass
