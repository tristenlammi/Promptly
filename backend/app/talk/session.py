"""One spoken conversation (WP-T2): the state machine behind ``/api/talk/ws``.

Frames in, frames and events out, over any :class:`~.protocol.Transport`.
Everything that changes the conversation's state happens in one actor task
(``_run``) fed by an inbox, so the microphone, Whisper, the reply and the
speech never race each other. The pieces around it:

* **Listening**: the microphone goes straight to Whisper's ``/live`` lane
  (:class:`~.links.LiveStt`), which says when speech starts, sends partial
  words, decides the turn is over (Smart Turn) and sends the final words.
* **Thinking**: the final words are saved as your message and the chat
  generator starts on them at once (``reply.py``, the speculative start). If
  you carry on talking before any of the answer has played, the answer is
  thrown away unheard and the two parts become one turn (whisper may split
  "...on Thursday [pause] morning" in two; T1 leaves the joining to here).
* **Speaking**: the reply is cut into pieces as it streams (``speech.py``),
  each made into speech by Kokoro, and sent at playing pace
  (:class:`~.audio.Playhead`), so the server knows how much you've heard.
* **Barge-in**: talking over it stops it, once Whisper has heard two real
  words that aren't its own voice coming back (``words.py``, the self-echo
  filter) or a backchannel like "mm", or a stop word on its own. The audio
  stops, the reply is cancelled, and the saved message is cut back to what
  you heard, marked ``voice.interrupted``.
* **Doing things** (WP-T3): a turn first goes to your command library
  (``fastpath.py``: no model when a command matches). The model gets the
  voice tools (``tools.py``); a change it asks for is held and read back
  (``ask``), and the next thing you say (or tap) answers it: a strict yes
  runs it through ``chat/approvals.py``, a bare no leaves it, anything else
  ("no, Friday") goes to the model with the change it was about to make.

The session lives in process memory (single worker, like the chat streams)
and for ``RESUME_S`` after the socket drops, so a reconnect picks it up.
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from app.auth.models import User

from . import clock as phone_clock
from . import confirm, drive, fastpath, followup, instant, links, lists, lock, readback, reply as chat, tools as voice_tools
from app.today import briefing

from .access import SPEEDS, VoicePrefs, answer_source, record_turn
from .audio import FRAME_MS, TTS_SAMPLE_RATE, Playhead, split_seq, with_seq
from .protocol import CLOSE_UNAVAILABLE, PROTOCOL_VERSION, Hello, Transport
from .speech import Piece, SpeechSplitter, heard_raw
from .words import asks_to_stop, barges_in, echo_mask, is_goodbye, just_stop_or_thanks, real_words, tokens, without_wake_word

logger = logging.getLogger("promptly.talk")

RESUME_S = 30.0
IDLE_S = 120.0
# Speech this soon after Promptly stopped talking may still be its own echo.
ECHO_TAIL_S = 1.5
# How much of what it said the echo filter compares against.
ECHO_WINDOW_WORDS = 40
INTERRUPTED_NOTHING = "…"
MODEL_FAILED = "Sorry, I couldn't get an answer just now."
# How far ahead of what's been heard speech is made. Kokoro makes a long
# sentence in ~1 s on a busy box (WP-T0), so 3 s keeps playback fed without
# spending CPU on sentences a barge-in throws away.
SPEECH_AHEAD_MS = 3000
# In the car (WP-T9): after its own question, the microphone may open again for
# this long for the answer; and a tool still running after TOOL_SAY_S says what
# it's doing, once ("Checking your calendar."), since there's no screen.
CAR_LISTEN_S = 6
TOOL_SAY_S = 2.0

_END = object()
# A Kokoro voice id, as Account -> Voice stores it (``auth/schemas.py``).
_VOICE_ID = re.compile(r"[a-z]{2}_[a-z]+")


@dataclass
class Heard:
    """One stretch of speech Whisper is hearing (its ``turn`` number)."""

    tid: int
    started: float
    over_speech: bool = False  # began while Promptly was talking
    barged: bool = False  # ...and stopped it
    real: bool = False  # a partial had words of the person's own
    speech_end: float | None = None
    endpoint_ms: int | None = None


@dataclass
class UserTurn:
    text: str
    message_id: uuid.UUID | None = None
    voice: dict[str, Any] | None = None
    speech_end: float = 0.0  # when they stopped talking (monotonic)
    endpoint_ms: int | None = None
    stt_ms: int | None = None
    typed: bool = False
    pending: bool = False  # saved, its answer held back while they say more
    commands_checked: bool = False
    # A change they were asked to confirm and answered with something else
    # ("no, Friday"): the model gets it as context (WP-T3).
    pending_action: dict[str, Any] | None = None


@dataclass
class Reply:
    turn: UserTurn
    stream: Any  # chat.stream_runner.StreamSession
    started: float
    splitter: SpeechSplitter = field(default_factory=SpeechSplitter)
    pieces: list[Piece] = field(default_factory=list)
    ranges: dict[int, list[int]] = field(default_factory=dict)  # piece -> [start_ms, end_ms]
    piece_q: asyncio.Queue = field(default_factory=asyncio.Queue)
    frames: asyncio.Queue = field(default_factory=asyncio.Queue)
    playhead: Playhead = field(default_factory=Playhead)
    release: asyncio.Event = field(default_factory=asyncio.Event)  # set = may play
    tasks: list[asyncio.Task] = field(default_factory=list)
    first_delta: float | None = None
    first_audio: float | None = None
    generated: bool = False
    message_id: uuid.UUID | None = None
    all_sent: bool = False
    played: bool = False
    cancelled: bool = False
    tts_failed: bool = False
    failed_say: str | None = None  # the model failed: say this instead
    barge_ins: int = 0
    # Heard them start talking over it -> its audio stopped (WP-T6 metrics).
    barge_in_ms: int | None = None
    pieces_started: int = 0
    fast_path: bool = False  # said without the model (a command, an answer to a yes/no)
    tool_ms: int = 0
    tool_started: dict[str, float] = field(default_factory=dict)
    ask: dict[str, Any] | None = None  # a change held for a yes in this reply
    cards: list[dict[str, Any]] = field(default_factory=list)
    unlock: bool = False  # it needs the phone unlocked
    said_tool: bool = False  # the car heard "Checking your calendar." already
    cut: dict[str, str] | None = None  # in the car: a gist of this; the rest goes to the phone

    def __post_init__(self) -> None:
        self.release.set()

    @property
    def unheard(self) -> bool:
        return self.first_audio is None

    def caption(self) -> str:
        said = " ".join(p.text for p in self.pieces)
        rest = chat_speech(self.splitter.raw[self.splitter.spoken_upto :])
        return f"{said} {rest}".strip() if said else rest

    def spoken_chars(self) -> int:
        return len(" ".join(p.text for p in self.pieces[: self.pieces_started]))

    def echo_window(self) -> str:
        """What it has said lately and is saying now: what its echo sounds like."""
        heard = self.playhead.heard_ms()
        texts = [
            p.text
            for p in self.pieces
            if p.index in self.ranges and self.ranges[p.index][0] <= heard + 1500
        ]
        words = " ".join(texts).split()
        return " ".join(words[-ECHO_WINDOW_WORDS:])

    def heard_offset(self, heard_ms: int) -> int:
        """How far into the raw reply someone hearing ``heard_ms`` got."""
        upto = 0
        for p in self.pieces:
            span = self.ranges.get(p.index)
            if span is None or span[0] >= heard_ms:
                break
            start, end = span
            if heard_ms >= end:
                upto = p.raw_end
                continue
            upto = heard_raw(self.splitter.raw, p, (heard_ms - start) / max(1, end - start))
            break
        return upto


def chat_speech(raw: str) -> str:
    from .speech import to_speech

    return to_speech(raw)


@dataclass
class Ask:
    """A question waiting for a yes: a held change (``approval``) or a command
    to run (``command``)."""

    kind: str  # "approval" | "command"
    question: str
    turn: UserTurn
    reply: Reply | None = None  # the reply that asks it
    message_id: uuid.UUID | None = None
    call_id: str | None = None
    tool: str | None = None
    arguments: dict[str, Any] | None = None
    hit: fastpath.Hit | None = None
    timer: asyncio.Task | None = None

    @property
    def approval_id(self) -> str:
        if self.kind == "approval":
            return f"{self.message_id}:{self.call_id}"
        return f"command:{self.hit.command_id if self.hit else ''}"


# Device actions a phone may be sent, by the ``hello.caps`` entry they need.
_ACTION_CAPS = {
    "set_timer": "timer", "set_alarm": "alarm", "clock": "clock", "dial": "dial", "message": "message", "open_app": "open_app", "go": "navigate",
    # The trip (WP-T9): a phone that can navigate can change its trip.
    "add_stop": "navigate", "end_trip": "navigate",
}


# Live sessions by id: for resume, and the server's live-slot count.
_SESSIONS: dict[uuid.UUID, "TalkSession"] = {}


def live_count() -> int:
    return sum(1 for s in _SESSIONS.values() if not s.ended)


def find(session_id: uuid.UUID) -> "TalkSession | None":
    s = _SESSIONS.get(session_id)
    return s if s is not None and not s.ended else None


class TalkSession:
    def __init__(
        self,
        *,
        user: User,
        hello: Hello,
        conv: chat.ConvInfo,
        prefs: VoicePrefs,
        connection: Any,
    ) -> None:
        self.id = uuid.uuid4()
        self.user = user
        self.hello = hello
        self.conv = conv
        # {provider, hosted}: the Talk header's "Answers come from ..." (WP-T6).
        self.answers: dict[str, Any] | None = None
        self.prefs = prefs
        self.connection = connection  # stands in for the request in audit rows
        self.turn_mode = hello.turn_mode or prefs.turn_mode
        # No talking over it in the car: road noise, and the car's speakers give
        # the phone no echo reference (WP-T9).
        self.interrupt_mode = "tap" if hello.device == "car" else (hello.interrupt_mode or prefs.interrupt)
        # The trip, while one is running (``drive.py``); the latest ``trip`` wins.
        self.trip: dict[str, Any] | None = drive.parse(hello.trip)
        self.clock = phone_clock.parse(hello.clock) if "clock" in hello.caps else None
        self.play_format = hello.play_format
        self.transport: Transport | None = None
        self.state = "listening"
        self.muted = False
        self.ended = False
        self.end_reason: str | None = None
        self.stt: links.LiveStt | None = None
        self.tts_http = links.tts_client()
        self.inbox: asyncio.Queue = asyncio.Queue()
        self.heard: dict[int, Heard] = {}
        self.turn: UserTurn | None = None  # the latest turn
        self.reply: Reply | None = None
        self.last_reply: Reply | None = None
        self.last_played: float = 0.0
        self.last_activity = time.monotonic()
        self._out_seq = 0
        self._in_seq: int | None = None
        self.frames_in = 0
        self._actor: asyncio.Task | None = None
        self._attached = asyncio.Event()
        self._resume_timer: asyncio.Task | None = None
        self._side: set[asyncio.Task] = set()
        self.asking: Ask | None = None
        # The last list add that ran without a yes, for "undo" (WP-T10).
        self.undoable: dict[str, Any] | None = None
        # What Macros just logged, or asked ("Which one?"), by rule: for the
        # very next words (_food).
        self.food: dict[str, Any] | None = None
        # Things this conversation found that could go to your phone, newest
        # first, and how many have gone (WP-T11, ``followup.py``).
        self.links: list[dict[str, str]] = []
        self.sent = 0
        # The phone is locked (``lock.py``): the first thing said since, and what
        # was asked that waits for an unlock.
        self.locked = bool(hello.locked) and hello.device != "car"
        self.locked_from: uuid.UUID | None = None
        self.unlocking: tuple[UserTurn, float] | None = None

    # ------------------------------------------------------------ lifecycle
    async def start(self, transport: Transport) -> None:
        """Open the live link to Whisper and say we're ready. Raises
        :class:`links.SpeechUnavailable` when there's no live speech."""
        self.stt = links.LiveStt(codec=self.hello.codec, language=_lang(self.hello.lang), on_event=self._stt_event)
        await self.stt.open()
        self.answers = await answer_source(self.conv.id)
        _SESSIONS[self.id] = self
        self._actor = asyncio.create_task(self._run(), name=f"talk-{self.id}")
        await self.attach(transport, resumed=False)
        self._warming = asyncio.create_task(instant.warm(self.user), name="talk-weather")
        logger.info("talk: session open (device=%s codec=%s play=%s)", self.hello.device, self.hello.codec, self.play_format)

    async def attach(self, transport: Transport, *, resumed: bool) -> None:
        if self._resume_timer is not None:
            self._resume_timer.cancel()
            self._resume_timer = None
        self.transport = transport
        self._attached.set()
        await self.send(
            {
                "type": "ready",
                "protocol": PROTOCOL_VERSION,
                "session_id": str(self.id),
                "conversation_id": None if self.conv.ephemeral else str(self.conv.id),
                "title": None if self.conv.ephemeral else self.conv.title,
                "resumed": resumed,
                "turn_mode": self.turn_mode,
                "interrupt_mode": self.interrupt_mode,
                "audio": {"format": self.play_format, "sample_rate": TTS_SAMPLE_RATE, "frame_ms": FRAME_MS},
                "limits": {"resume_s": int(RESUME_S), "idle_s": int(IDLE_S)},
                "answers": self.answers,
            }
        )
        await self._send_state()
        if resumed and self.reply is not None and not self.reply.cancelled:
            await self.send({"type": "reply", "text": self.reply.caption()})

    def detach(self, transport: Transport) -> None:
        """The socket went away. The conversation waits ``RESUME_S`` for it."""
        if self.transport is not transport or self.ended:
            return
        self.transport = None
        self._attached.clear()
        self.post("detached")
        self._resume_timer = asyncio.create_task(self._resume_deadline())

    async def _resume_deadline(self) -> None:
        try:
            await asyncio.sleep(RESUME_S)
        except asyncio.CancelledError:
            return
        self.post("end", reason="dropped")

    def post(self, kind: str, **data: Any) -> None:
        if not self.ended:
            self.inbox.put_nowait((kind, data))

    async def send(self, event: dict[str, Any]) -> None:
        t = self.transport
        if t is not None:
            await t.send_json(event)

    async def wait_closed(self) -> None:
        if self._actor is not None:
            try:
                await self._actor
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass

    # ------------------------------------------------------------ inputs
    async def client_audio(self, data: bytes) -> None:
        """A microphone frame: straight to Whisper (not via the inbox)."""
        parsed = split_seq(data)
        if parsed is None or self.ended:
            return
        seq, payload = parsed
        if self._in_seq is not None and seq != (self._in_seq + 1) & 0xFFFFFFFF:
            logger.debug("talk: %d microphone frame(s) missing", (seq - self._in_seq - 1) & 0xFFFFFFFF)
        self._in_seq = seq
        if self.muted or self.stt is None:
            return
        self.frames_in += 1
        await self.stt.audio(payload)

    def client_message(self, message: dict[str, Any]) -> None:
        self.post("client", message=message)

    def _stt_event(self, event: dict[str, Any]) -> None:
        self.post("stt", event=event)

    # ------------------------------------------------------------ actor
    async def _run(self) -> None:
        try:
            while not self.ended:
                try:
                    kind, data = await asyncio.wait_for(self.inbox.get(), timeout=5.0)
                except asyncio.TimeoutError:
                    await self._check_idle()
                    continue
                try:
                    await self._handle(kind, data)
                except asyncio.CancelledError:
                    raise
                except Exception:  # noqa: BLE001 - one bad event mustn't end the conversation
                    logger.exception("talk: %s event failed", kind)
                    await self._error("failed", "Sorry, something went wrong there.")
        finally:
            if not self.ended:
                await self._close("error")

    async def _handle(self, kind: str, data: dict[str, Any]) -> None:
        if kind == "stt":
            await self._on_stt(data["event"])
        elif kind == "client":
            await self._on_client(data["message"])
        elif kind == "reply_event":
            await self._on_reply_event(data["reply"], data["event"])
        elif kind == "first_audio":
            r = data["reply"]
            if r is self.reply and not r.cancelled:
                await self._set_state("speaking")
        elif kind == "piece_started":
            r = data["reply"]
            if r is self.reply and not r.cancelled:
                r.pieces_started = max(r.pieces_started, data["index"] + 1)
                await self.send({"type": "spoken", "chars": r.spoken_chars()})
        elif kind == "all_sent":
            await self._on_all_sent(data["reply"])
        elif kind == "played":
            await self._on_played(data["reply"])
        elif kind == "tts_failed":
            r = data["reply"]
            if r is self.reply and not r.tts_failed:
                r.tts_failed = True
                await self._error("speech_unavailable", None, show=links.UNAVAILABLE)
        elif kind == "detached":
            if self.stt is not None:
                await self.stt.command("reset")
            await self._forget_heard()
        elif kind == "approval_decided":
            await self._decided_elsewhere(data["decision"])
        elif kind == "tool_slow":
            await self._tool_slow(data["reply"], data["key"], data["label"])
        elif kind == "ask_expired":
            await self._ask_expired(data["ask"])
        elif kind == "end":
            await self._close(data.get("reason") or "bye")

    async def _check_idle(self) -> None:
        busy = self.reply is not None or self.heard or self.state != "listening"
        if busy or self.transport is None:
            self.last_activity = time.monotonic()
            return
        if time.monotonic() - self.last_activity >= IDLE_S:
            await self._close("idle")

    # ------------------------------------------------------------ client
    async def _on_client(self, msg: dict[str, Any]) -> None:
        kind = msg.get("type")
        if kind == "mute":
            if not self.muted:
                self.muted = True
                if self.stt is not None:
                    await self.stt.command("reset")
                await self._forget_heard()
                await self._send_state()
        elif kind == "unmute":
            if self.muted:
                self.muted = False
                self.last_activity = time.monotonic()
                await self._send_state()
        elif kind == "interrupt":
            played = msg.get("played_ms")
            played = int(played) if isinstance(played, (int, float)) and not isinstance(played, bool) and played >= 0 else None
            if self.reply is not None and not self.reply.cancelled:
                await self._barge_in(self.reply, played_ms=played)
        elif kind == "end_turn":
            if self.stt is not None:
                await self.stt.command("flush")
        elif kind == "text":
            words = " ".join(str(msg.get("words") or "").split())[:4000]
            if words:
                self.last_activity = time.monotonic()
                await self._typed(words)
        elif kind == "confirm":
            # The Yes / No buttons on the Talk screen: the same as saying it.
            said = msg.get("answer")
            if self.asking is None:
                await self._error("nothing_to_confirm", None, show="There's nothing waiting for a yes or no.")
            elif said in ("yes", "no"):
                self.last_activity = time.monotonic()
                r = self.reply
                if r is not None and not r.cancelled and not r.played:
                    await self._barge_in(r)
                await self._settle(self.asking, said == "yes", UserTurn(text=said, speech_end=time.monotonic(), typed=True))
        elif kind == "prefs":
            # A voice picked on the Talk screen (it's saved to the account
            # separately): the next thing said uses it.
            voice = msg.get("voice")
            if isinstance(voice, str) and _VOICE_ID.fullmatch(voice.strip().lower()):
                self.prefs.voice = voice.strip().lower()
            speed = msg.get("speed")
            if isinstance(speed, (int, float)) and not isinstance(speed, bool):
                self.prefs.speed = min(SPEEDS[1], max(SPEEDS[0], float(speed)))
        elif kind == "trip":
            # Where the trip is now, from the phone (WP-T9). No ``to``: it ended.
            self.trip = drive.parse(msg)
        elif kind == "clock":
            if "clock" in self.hello.caps:
                self.clock = phone_clock.parse(msg) or self.clock
        elif kind == "lock":
            if isinstance(msg.get("locked"), bool):
                await self._on_lock(msg["locked"])
        elif kind == "bye":
            await self._close("bye")
        elif kind == "hello":
            pass  # a resumed client may say hello again; the session already knows it

    # ------------------------------------------------------------ the phone's lock
    async def _on_lock(self, locked: bool) -> None:
        """The phone locked or was unlocked. A car's screen isn't a locked phone."""
        if self.hello.device == "car" or locked == self.locked:
            return
        self.locked = locked
        self.locked_from = None
        waiting, self.unlocking = self.unlocking, None
        if locked or waiting is None or time.monotonic() - waiting[1] > lock.UNLOCK_S:
            return
        # Unlocked for what they asked: answer it, in place of "unlock your phone".
        turn = waiting[0]
        self.last_activity = time.monotonic()
        r = self.reply
        if r is not None and not r.cancelled:
            await self._barge_in(r)
        if turn.message_id is not None:
            await chat.discard(None, self.conv, turn.message_id)
        again = UserTurn(text=turn.text, speech_end=time.monotonic(), typed=True)
        again.message_id = turn.message_id
        again.voice = turn.voice
        self.turn = again
        await self.send({"type": "heard", "text": again.text, "message_id": None if self.conv.ephemeral else str(again.message_id)})
        await self._answer(again)

    async def _need_unlock(self, turn: UserTurn, *, timing: UserTurn | None = None) -> None:
        """Say it needs an unlock, and remember what they asked."""
        message_id = None
        if turn.message_id is not None:
            message_id = await chat.add_reply(
                self.conv, self.user, turn.message_id, lock.UNLOCK, voice={"spoken": True, "interrupted": False, "fast_path": True}
            )
        await self._speak(lock.UNLOCK, timing or turn, message_id=message_id)
        await self._wait_for_unlock(turn)

    async def _wait_for_unlock(self, turn: UserTurn) -> None:
        self.unlocking = (turn, time.monotonic())
        await self.send({"type": "unlock", "wait_s": int(lock.UNLOCK_S)})

    async def _typed(self, words: str) -> None:
        now = time.monotonic()
        typed = UserTurn(text=words, speech_end=now, typed=True)
        if self.asking is not None:
            said = confirm.answer(words)
            if said is not None:
                r = self.reply
                if r is not None and not r.cancelled and not r.played:
                    await self._barge_in(r)
                await self._settle(self.asking, said == "yes", typed)
                return
        r = self.reply
        if r is not None and not r.cancelled:
            if r.unheard and not r.turn.typed and r.turn.message_id is not None:
                await self._join(r.turn, typed)  # more of the same turn
                return
            await self._barge_in(r)
        if is_goodbye(words):
            await self._goodbye()
            return
        await self._new_turn(typed)

    # ------------------------------------------------------------ speech
    async def _on_stt(self, ev: dict[str, Any]) -> None:
        kind = ev.get("type")
        if kind == "link_lost":
            await self._stt_lost()
            return
        if kind == "error":
            logger.info("talk: whisper reported an error (%s)", ev.get("code"))
            return
        tid = ev.get("turn")
        if not isinstance(tid, int) or self.muted:
            return
        now = time.monotonic()
        if kind == "speech_start":
            self.last_activity = now
            h = Heard(tid=tid, started=now)
            r = self.reply
            if r is not None and not r.cancelled:
                if r.unheard:
                    r.release.clear()  # hold the answer: they may be carrying on
                elif not r.played:
                    h.over_speech = True
            elif self.last_reply is not None and now - self.last_played < ECHO_TAIL_S:
                h.over_speech = True  # its own voice may still be in the room
            self.heard[tid] = h
        elif kind == "partial":
            await self._on_partial(tid, str(ev.get("text") or ""))
        elif kind == "turn_end":
            h = self.heard.get(tid) or self.heard.setdefault(tid, Heard(tid=tid, started=now))
            at, end = ev.get("at_ms"), ev.get("speech_end_ms")
            h.endpoint_ms = int(at - end) if isinstance(at, (int, float)) and isinstance(end, (int, float)) else None
            h.speech_end = now - (h.endpoint_ms or 0) / 1000
            if not h.over_speech and self.reply is None and self.state == "listening":
                await self._set_state("thinking")
        elif kind == "final":
            h = self.heard.pop(tid, None) or Heard(tid=tid, started=now)
            if h.speech_end is None:
                h.speech_end = now
            text = without_wake_word(str(ev.get("text") or ""))
            if ev.get("dropped") or not text:
                await self._nothing_heard()
            else:
                await self._on_final(h, text, now)
        elif kind == "dropped":
            self.heard.pop(tid, None)
            await self._nothing_heard()

    async def _on_partial(self, tid: int, text: str) -> None:
        h = self.heard.get(tid)
        if h is None or not text:
            return
        r = self.reply
        if h.over_speech:
            source = r if (r is not None and not r.cancelled) else self.last_reply
            spoken = source.echo_window() if source is not None else ""
            own = real_words(text, spoken)
            if not own and not asks_to_stop(text, spoken):
                return  # its own voice, or "mm": not shown, not acted on
            h.real = True
            if (
                not h.barged
                and r is not None
                and not r.cancelled
                and not r.played
                and self.interrupt_mode == "talk"
                and barges_in(text, spoken)
            ):
                h.barged = True
                await self._barge_in(r, since=h.started)
            await self.send({"type": "partial", "text": text})
            return
        if real_words(text):
            h.real = True
            if r is not None and not r.cancelled and r.unheard:
                # They carried on before hearing anything: that answer is void.
                await self._abandon(r)
        await self.send({"type": "partial", "text": text})

    async def _nothing_heard(self) -> None:
        """A turn that came to nothing (a cough, silence, noise, or speech
        forgotten on mute or a dropped connection): what was waiting on it
        goes ahead."""
        if any(h.real for h in self.heard.values()):
            return
        r = self.reply
        if r is not None and not r.cancelled:
            if not self.heard:
                r.release.set()
        elif self.turn is not None and self.turn.message_id is not None and self.turn.pending:
            # An answer was held back for speech that turned out to be nothing.
            await self._answer(self.turn)
        elif self.state == "thinking":
            await self._set_state("listening")

    async def _forget_heard(self) -> None:
        self.heard.clear()
        await self._nothing_heard()

    async def _on_final(self, h: Heard, text: str, now: float) -> None:
        self.last_activity = now
        if self.asking is not None and await self._answered(h, text):
            return
        r = self.reply
        if h.over_speech:
            if not h.barged:
                source = r if (r is not None and not r.cancelled) else self.last_reply
                spoken = source.echo_window() if source is not None else ""
                playing = r is not None and not r.cancelled and not r.played
                if playing and self.interrupt_mode == "tap":
                    return  # Tap to interrupt: speech while it talks is ignored
                if not real_words(text, spoken) and not asks_to_stop(text, spoken):
                    return  # its own echo, or a backchannel
                if playing:
                    h.barged = True
                    await self._barge_in(r, since=h.started)
            if is_goodbye(text):
                await self._goodbye()
                return
            if just_stop_or_thanks(text):
                await self._set_state("listening")
                return  # "stop", "okay, got it": it stopped, nothing to answer
        turn = UserTurn(
            text=text,
            speech_end=h.speech_end or now,
            endpoint_ms=h.endpoint_ms,
            stt_ms=int((now - (h.speech_end or now)) * 1000),
        )
        prev = self.turn
        if (
            not h.over_speech
            and prev is not None
            and not prev.typed
            and prev.message_id is not None
            and (self.reply is None or (self.reply.turn is prev and self.reply.unheard))
            and (self.reply is not None or prev.pending)
        ):
            await self._join(prev, turn)
            return
        if is_goodbye(text):
            await self._goodbye()
            return
        await self._new_turn(turn)

    # ------------------------------------------------------------ turns
    def _spoken_meta(self, turn: UserTurn) -> dict[str, Any] | None:
        if turn.typed:
            return None
        return {"spoken": True, "stt_ms": turn.stt_ms}

    async def _new_turn(self, turn: UserTurn) -> None:
        if self.asking is not None:
            # Not a yes (that was caught before here): whatever was waiting
            # doesn't happen, and these words are what they want instead.
            await self._drop_ask(self.asking, turn)
        try:
            await chat.check_quotas(self.connection, self.user)
            turn.voice = self._spoken_meta(turn)
            turn.message_id = await chat.add_user_turn(self.conv, self.user, turn.text, turn.voice)
        except chat.TurnRefused as e:
            await self._error("refused", e.say)
            await self._set_state("listening")
            return
        self.turn = turn
        await self.send({"type": "heard", "text": turn.text, "message_id": None if self.conv.ephemeral else str(turn.message_id)})
        await self._answer(turn)

    async def _join(self, prev: UserTurn, more: UserTurn) -> None:
        """They paused and carried on: one turn, one answer."""
        if self.reply is not None and not self.reply.cancelled:
            await self._abandon(self.reply)
        prev.text = f"{prev.text} {more.text}".strip()
        prev.speech_end = more.speech_end
        prev.endpoint_ms = more.endpoint_ms
        prev.stt_ms = more.stt_ms
        prev.voice = {"spoken": True, "stt_ms": more.stt_ms, "joined": True}
        prev.commands_checked = False  # the whole of it may be a command
        await chat.extend_user_turn(self.conv, self.user, prev.message_id, prev.text, prev.voice)
        await self.send({"type": "heard", "text": prev.text, "message_id": None if self.conv.ephemeral else str(prev.message_id)})
        await self._answer(prev)

    async def _answer(self, turn: UserTurn) -> None:
        """Answer a turn: from the command library if it's a command, else
        start the reply (speculatively: they may yet carry on)."""
        if any(h.real and not h.over_speech for h in self.heard.values()):
            # They're already saying more: wait for it, then answer it all.
            turn.pending = True
            return
        turn.pending = False
        self.unlocking = None
        if self.locked and self.locked_from is None:
            self.locked_from = turn.message_id
        if self._can_undo(turn):
            await self._undo(turn)
            return
        if turn.pending_action is None and briefing.asked(turn.text):
            if self.locked:
                await self._need_unlock(turn)
                return
            await self._briefing(turn)
            return
        if not turn.commands_checked and turn.pending_action is None:
            if any(not h.over_speech for h in self.heard.values()):
                # A command does something that can't be thrown away like
                # an unheard answer: wait until this sound turns out to be
                # nothing (or more of the same turn).
                turn.pending = True
                return
            turn.commands_checked = True
            try:
                hit = await fastpath.match(self.user, turn.text)
            except Exception:  # noqa: BLE001 - fail open: the model still answers
                logger.exception("talk: command matching failed")
                hit = None
            if (hit is None or hit.suggestion) and await self._instant(turn):
                return
            if (hit is None or hit.suggestion) and await self._food(turn):
                return
            if hit is not None and self.locked and hit.suggestion:
                hit = None  # a guess would say the name of one of their commands
            if hit is not None and self.locked:
                # Their own commands can read and send anything.
                await self._need_unlock(turn)
                return
            if hit is not None:
                await self._command(turn, hit)
                return
            if await self._home_phrase(turn):
                return
            if await self._home_quick(turn):
                return
        await self._start_model(turn)

    async def _instant(self, turn: UserTurn) -> bool:
        """A timer, an alarm, the weather or what's free to spend, worked out from the words
        (``instant.py``). False when it isn't plainly one of those."""
        try:
            got = await instant.answer(self.user, turn.text, caps=list(self.hello.caps), tz=self.hello.tz, away=self.in_car, clock=self.clock)
        except Exception:  # noqa: BLE001 - fail open: the model still answers
            logger.exception("talk: the instant answer failed")
            return False
        if got is None:
            return False
        if got.private and self.locked:
            await self._need_unlock(turn)
            return True
        await self._set_state("thinking")
        if got.action is not None:
            await self._device_action(got.action)
        message_id = None
        if turn.message_id is not None:
            message_id = await chat.add_reply(
                self.conv,
                self.user,
                turn.message_id,
                got.say,
                tool_calls=[{"id": voice_tools.new_call_id(), "name": got.name, "ok": got.ok, "error": None if got.ok else got.say, "meta": {"source": "instant", "spoken": True, "summary": got.say}}],
                voice={"spoken": True, "interrupted": False, "fast_path": True},
            )
        await self._speak(got.say, turn, message_id=message_id)
        if self.hello.device == "android":
            for card in got.cards:
                await self.send({"type": "card", "message_id": None if self.conv.ephemeral or message_id is None else str(message_id), **card})
        return True

    async def _food(self, turn: UserTurn) -> bool:
        """ "Log my usual breakfast": straight into Macros when it's plainly
        one of their own meals, no model (``items/kinds/meals/quick.py``)."""
        from app.chat.instant import call_of
        from app.database import SessionLocal
        from app.items.kinds.meals import quick

        held, self.food = self.food, None
        if held and time.monotonic() - held["at"] > lists.UNDO_S:
            held = None
        just, asked = (held or {}).get("logged"), (held or {}).get("asked")
        try:
            async with SessionLocal() as db:
                me = await db.get(User, self.user.id)
                if me is None or not await quick.means_food(db, me, turn.text, just=just, pending=asked):
                    return False
                if self.locked:
                    self.food = held
                    await self._need_unlock(turn)
                    return True
                said = await quick.do(db, me, turn.text, just=just, pending=asked)
        except Exception:  # noqa: BLE001 - fail open: the model still answers
            logger.exception("talk: logging food by rule failed")
            return False
        if said is None:
            return False
        await self._set_state("thinking")
        now = time.monotonic()
        self.food = {"logged": said.logged, "asked": said.pending(), "at": now}
        if said.undo:
            what = said.says.removeprefix("Logged ").rstrip(".") if len(said.actions) == 1 and said.says.startswith("Logged ") else ""
            self.undoable = {"undo": said.undo, "what": what, "at": now}
        call = call_of(said, turn.text)
        call["meta"]["spoken"] = True
        words = " ".join(x for x in (said.says, said.left) if x)
        message_id = None
        if turn.message_id is not None:
            message_id = await chat.add_reply(
                self.conv, self.user, turn.message_id, words, tool_calls=[call], voice={"spoken": True, "interrupted": False, "fast_path": True}
            )
        await self._speak(words, turn, message_id=message_id)
        return True

    async def _home_phrase(self, turn: UserTurn) -> bool:
        """ "It's morning time": the phrase of one of the home's automations
        runs it, no model (``app/home/automations.py``). False when it isn't
        exactly one automation's phrase: the model answers, and can ask."""
        from app.home import automations

        try:
            ran = await automations.said(self.user.id, turn.text, locked=self.locked)
        except Exception:  # noqa: BLE001 - fail open: the model still answers
            logger.exception("talk: the home automation phrase failed")
            return False
        if ran is None:
            return False
        ok, said = ran
        await self._set_state("thinking")
        message_id = None
        if turn.message_id is not None:
            message_id = await chat.add_reply(
                self.conv,
                self.user,
                turn.message_id,
                said,
                tool_calls=[{"id": voice_tools.new_call_id(), "name": "home_automation", "ok": ok, "error": None if ok else said, "meta": {"source": "home_phrase", "spoken": True, "summary": said}}],
                voice={"spoken": True, "interrupted": False, "fast_path": True},
            )
        await self._speak(said, turn, message_id=message_id)
        return True

    async def _home_quick(self, turn: UserTurn) -> bool:
        """ "Kitchen lights off", "pause the music": done from the home's own
        room and device names, no model (``app/home/quick.py``). False when
        it isn't one of those, or isn't certain: the model answers."""
        from app.home import assistant as home

        try:
            ran = await home.quick_command(self.user.id, turn.text)
        except Exception:  # noqa: BLE001 - fail open: the model still answers
            logger.exception("talk: the home quick command failed")
            return False
        if ran is None:
            return False
        ok, said = ran
        await self._set_state("thinking")
        message_id = None
        if turn.message_id is not None:
            message_id = await chat.add_reply(
                self.conv,
                self.user,
                turn.message_id,
                said,
                tool_calls=[{"id": voice_tools.new_call_id(), "name": "home_control", "ok": ok, "error": None if ok else said, "meta": {"source": "home_quick", "spoken": True, "summary": said}}],
                voice={"spoken": True, "interrupted": False, "fast_path": True},
            )
        await self._speak(said, turn, message_id=message_id)
        return True

    async def _briefing(self, turn: UserTurn) -> None:
        """ "Read me my day": written from Today, no model (WP-T12). In the car,
        without the email count."""
        from app.database import SessionLocal

        await self._set_state("thinking")
        try:
            async with SessionLocal() as db:
                me = await db.get(User, self.user.id)
                built = await briefing.build(db, me, car=self.in_car) if me is not None else None
            said = built["script"] if built else "I couldn't read your day just now."
        except Exception:  # noqa: BLE001 - say so, don't go quiet
            logger.exception("talk: the briefing failed")
            said = "I couldn't read your day just now."
        message_id = None
        if turn.message_id is not None:
            message_id = await chat.add_reply(
                self.conv, self.user, turn.message_id, said, voice={"spoken": True, "interrupted": False, "fast_path": True}
            )
        await self._speak(said, turn, message_id=message_id)

    def _can_undo(self, turn: UserTurn) -> bool:
        held = self.undoable
        return bool(held and time.monotonic() - held["at"] <= lists.UNDO_S and lists.is_undo(turn.text))

    async def _undo(self, turn: UserTurn) -> None:
        """ "Undo": take back the list add, without the model (owner decision 5)."""
        held, self.undoable = self.undoable, None
        await self._set_state("thinking")
        said = await lists.undo(self.user, held or {})
        message_id = None
        if turn.message_id is not None:
            message_id = await chat.add_reply(
                self.conv, self.user, turn.message_id, said, voice={"spoken": True, "interrupted": False, "fast_path": True}
            )
        await self._speak(said, turn, message_id=message_id)

    async def _start_model(self, turn: UserTurn) -> None:
        try:
            stream = await chat.start_reply(
                self.conv, self.user, turn.message_id, self.connection, talk=self._talk_info(turn)
            )
        except chat.TurnRefused as e:
            await self._error("refused", e.say)
            await self._set_state("listening")
            return
        r = Reply(turn=turn, stream=stream, started=time.monotonic())
        if self.heard:
            r.release.clear()  # speech under way: hold the answer until we know
        self.reply = r
        r.tasks = [
            asyncio.create_task(self._follow(r), name="talk-follow"),
            asyncio.create_task(self._make_speech(r), name="talk-tts"),
            asyncio.create_task(self._play(r), name="talk-play"),
        ]
        await self._set_state("thinking")

    @property
    def in_car(self) -> bool:
        return self.hello.device == "car" or self.trip is not None

    def _talk_info(self, turn: UserTurn) -> dict[str, Any]:
        """What the chat generator needs to give this turn the voice tools.
        ``said`` is this turn's own words (the "your own words" check);
        ``trip`` stays server-side: the model gets a line without coordinates."""
        caps = list(self.hello.caps)
        if self.in_car:
            caps = [c for c in caps if c not in ("dial", "message", "open_app")]
        info: dict[str, Any] = {
            "device": self.hello.device,
            "caps": caps,
            "driving": self.trip is not None,
            "trip": self.trip,
            "clock": self.clock,
            "said": turn.text[:2000],
            "tz": self.hello.tz,
            # What it found before the phone locked stays unsaid.
            "links": [] if self.locked else list(self.links),
            "sent": self.sent,
            "locked": self.locked,
            "since": str(self.locked_from) if self.locked and self.locked_from else None,
        }
        held = turn.pending_action
        if held and (not self.locked or lock.allows(held.get("tool"), held.get("arguments"))):
            info["pending"] = held
        return info

    # ------------------------------------------------------------ the fast path
    async def _command(self, turn: UserTurn, hit: fastpath.Hit) -> None:
        if hit.ask_first:
            await self._ask_command(turn, hit)
            return
        await self._run_command(turn, hit)

    async def _ask_command(self, turn: UserTurn, hit: fastpath.Hit) -> None:
        ask = Ask(kind="command", question=hit.question(), turn=turn, hit=hit)
        self.asking = ask
        ask.reply = await self._speak(ask.question, turn, message_id=None)
        await self.send(
            {
                "type": "ask",
                "question": ask.question,
                "approval_id": ask.approval_id,
                "expires_in": int(confirm.ASK_TTL_S),
                "listen_s": self._listen_s(),
            }
        )

    def _listen_s(self) -> int:
        """How long the car's microphone may open for the answer to a question."""
        return CAR_LISTEN_S if self.hello.device == "car" else 0

    async def _run_command(self, turn: UserTurn, hit: fastpath.Hit, timing: UserTurn | None = None) -> None:
        await self._set_state("thinking")
        ran = await fastpath.run(self.user, hit, turn.text)
        if ran.prompt is not None:
            # A saved prompt: ask the model that, as the / menu would.
            if ran.prompt.strip() and turn.message_id is not None:
                turn.text = ran.prompt.strip()[:4000]
                turn.voice = {**(turn.voice or {}), "command": hit.name}
                await chat.extend_user_turn(self.conv, self.user, turn.message_id, turn.text, turn.voice)
            await self._start_model(turn)
            return
        message_id = None
        if turn.message_id is not None:
            message_id = await chat.add_reply(
                self.conv,
                self.user,
                turn.message_id,
                ran.say,
                tool_calls=[ran.tool_call] if ran.tool_call else None,
                voice={"spoken": True, "interrupted": False, "fast_path": True},
            )
        await self._speak(ran.say, timing or turn, message_id=message_id)

    async def _speak(self, text: str, turn: UserTurn, *, message_id: uuid.UUID | None) -> Reply:
        """Say something that didn't come from the model (a command's reply,
        a read-back's outcome), through the same speech and playback.
        ``turn`` is what it answers: its timings go into ``talk_metrics``."""
        current = self.reply
        if current is not None and not current.cancelled:
            await self._barge_in(current)
        # Its own turn record, so nothing joins onto it or answers it again.
        said = UserTurn(
            text=turn.text,
            speech_end=turn.speech_end,
            endpoint_ms=turn.endpoint_ms,
            stt_ms=turn.stt_ms,
            typed=turn.typed,
        )
        r = Reply(turn=said, stream=None, started=time.monotonic(), fast_path=True)
        r.generated = True
        r.message_id = message_id
        for piece in [*r.splitter.feed(text), *r.splitter.finish()]:
            r.pieces.append(piece)
            r.piece_q.put_nowait(piece)
        r.piece_q.put_nowait(None)
        if self.heard:
            r.release.clear()
        self.reply = r
        r.tasks = [
            asyncio.create_task(self._make_speech(r), name="talk-tts"),
            asyncio.create_task(self._play(r), name="talk-play"),
        ]
        await self._set_state("thinking")
        await self.send(
            {
                "type": "reply",
                "text": r.caption(),
                "message_id": None if self.conv.ephemeral or message_id is None else str(message_id),
                "done": True,
            }
        )
        return r

    # ------------------------------------------------------------ yes or no
    def _own_words(self, text: str) -> str:
        """What they said, without its own voice coming back."""
        r = self.reply
        source = r if (r is not None and not r.cancelled) else self.last_reply
        spoken = source.echo_window() if source is not None else ""
        heard = tokens(text)
        mask = echo_mask(heard, tokens(spoken))
        return " ".join(w for w, echo in zip(heard, mask) if not echo)

    async def _answered(self, h: Heard, text: str) -> bool:
        """A final while a question waits: a yes or a bare no answers it,
        even said over the question (a "yes" is a backchannel otherwise).
        Anything else is a new turn, which drops the question."""
        ask = self.asking
        if ask is None:
            return False
        said = confirm.answer(self._own_words(text))
        if said is None:
            return False
        r = self.reply
        if r is not None and not r.cancelled and not r.played:
            await self._barge_in(r)
        now = time.monotonic()
        answer = UserTurn(
            text=text,
            speech_end=h.speech_end or now,
            endpoint_ms=h.endpoint_ms,
            stt_ms=int((now - (h.speech_end or now)) * 1000),
        )
        await self._settle(ask, said == "yes", answer)
        return True

    def _clear_ask(self, ask: Ask) -> None:
        if self.asking is ask:
            self.asking = None
        if ask.timer is not None:
            ask.timer.cancel()
            ask.timer = None
        if ask.kind == "approval" and ask.message_id is not None and ask.call_id:
            from app.chat import approvals

            approvals.unwatch(ask.message_id, ask.call_id)

    async def _settle(self, ask: Ask, yes: bool, answer: UserTurn | None = None) -> None:
        """Their yes or no (spoken, or the Talk screen's buttons). ``answer``
        is that yes or no, for the timings of what's said next."""
        self._clear_ask(ask)
        said_to = answer or UserTurn(text="", speech_end=time.monotonic(), typed=True)
        if yes and self.locked and (ask.kind == "command" or not lock.allows(ask.tool, ask.arguments)):
            # Asked before the phone locked, or by whoever picked it up since:
            # nothing is done, and once it's unlocked they're asked again.
            await self.send({"type": "ask_done", "approval_id": ask.approval_id, "outcome": "declined"})
            if ask.kind == "approval":
                await self._decline_quietly(ask)
            await self._need_unlock(ask.turn, timing=said_to)
            return
        if ask.kind == "command":
            await self.send({"type": "ask_done", "approval_id": ask.approval_id, "outcome": "approved" if yes else "declined"})
            if yes and ask.hit is not None:
                await self._run_command(ask.turn, ask.hit, timing=said_to)
            elif ask.hit is not None and ask.hit.suggestion:
                # "No" to a guess: answer what they really said (R-165).
                await self._start_model(ask.turn)
            else:
                await self._speak(readback.DECLINED, said_to, message_id=None)
            return
        from app.chat import approvals
        from app.database import SessionLocal

        await self._set_state("thinking")
        started = time.monotonic()
        try:
            async with SessionLocal() as db:
                me = await db.get(User, self.user.id)
                if me is None:
                    raise approvals.ApprovalError(404, "Your account is no longer available.")
                decision = await approvals.decide(db, me, ask.message_id, ask.call_id, yes, request=self.connection)
        except approvals.ApprovalError as e:
            outcome = "expired" if e.detail == approvals.EXPIRED else "failed"
            await self.send({"type": "ask_done", "approval_id": ask.approval_id, "outcome": outcome})
            say = e.detail if e.status_code != 404 else "That's gone, so nothing was done."
            await self._speak(say, said_to, message_id=None)
            return
        await self._after_decision(ask, decision, said_to, tool_ms=int((time.monotonic() - started) * 1000))

    async def _after_decision(self, ask: Ask, decision: Any, said_to: UserTurn, *, tool_ms: int | None = None) -> None:
        await self.send(
            {
                "type": "ask_done",
                "approval_id": ask.approval_id,
                "outcome": decision.outcome,
                "message_id": None if self.conv.ephemeral else str(decision.message_id),
            }
        )
        if decision.device_action:
            await self._device_action(decision.device_action)
        if decision.outcome == "approved":
            # What a yes made (an event, a note) can go to the phone after (WP-T11).
            found = followup.link_of(str(decision.call.get("name") or ""), decision.call.get("meta") or {})
            if found is not None:
                self.links = followup.remember(self.links, found)
        if decision.say:
            r = await self._speak(decision.say, said_to, message_id=None)
            r.tool_ms = tool_ms or 0

    async def _decided_elsewhere(self, decision: Any) -> None:
        """The card in the chat was tapped while Talk waited on it."""
        ask = self.asking
        if (
            ask is None
            or ask.kind != "approval"
            or ask.message_id != decision.message_id
            or ask.call_id != decision.call_id
        ):
            return
        self._clear_ask(ask)
        if decision.outcome == "expired":
            await self.send({"type": "ask_done", "approval_id": ask.approval_id, "outcome": "expired"})
            return
        await self._after_decision(ask, decision, UserTurn(text="", speech_end=time.monotonic(), typed=True))

    async def _drop_ask(self, ask: Ask, turn: UserTurn) -> None:
        """They said something other than yes or no: nothing is done, and if
        it was a change, the model hears what it was ("no, I meant Friday")."""
        self._clear_ask(ask)
        await self.send({"type": "ask_done", "approval_id": ask.approval_id, "outcome": "declined"})
        if ask.kind != "approval":
            return
        await self._decline_quietly(ask)
        turn.pending_action = {"question": ask.question, "tool": ask.tool, "arguments": ask.arguments or {}}

    def _start_ask_clock(self, ask: Ask) -> None:
        """20 seconds to answer, from when the question has been said."""
        if ask.timer is not None or self.asking is not ask:
            return

        async def _later() -> None:
            try:
                await asyncio.sleep(confirm.ASK_TTL_S)
            except asyncio.CancelledError:
                return
            self.post("ask_expired", ask=ask)

        ask.timer = asyncio.create_task(_later())

    async def _ask_expired(self, ask: Ask) -> None:
        if self.asking is not ask:
            return
        self._clear_ask(ask)
        if ask.kind == "approval":
            from app.chat import approvals
            from app.database import SessionLocal

            try:
                async with SessionLocal() as db:
                    me = await db.get(User, self.user.id)
                    if me is not None:
                        await approvals.expire(db, me, ask.message_id, ask.call_id)
            except Exception:  # noqa: BLE001 - the card's own expiry backs this up
                logger.exception("talk: couldn't mark a question expired")
        await self.send({"type": "ask_done", "approval_id": ask.approval_id, "outcome": "expired"})

    async def _decline_quietly(self, ask: Ask) -> None:
        from app.chat import approvals
        from app.database import SessionLocal

        try:
            async with SessionLocal() as db:
                me = await db.get(User, self.user.id)
                if me is not None:
                    await approvals.decide(db, me, ask.message_id, ask.call_id, False, request=self.connection, say_outcome=False)
        except Exception:  # noqa: BLE001 - expired or decided: either way, not done
            pass

    async def _device_action(self, action: dict[str, Any]) -> None:
        """Something for the phone to do, only if it said it can."""
        cap = _ACTION_CAPS.get(str(action.get("type")))
        if cap is not None and cap in self.hello.caps:
            await self.send({"type": "action", "action": action})

    async def _abandon(self, r: Reply) -> None:
        """Throw an answer away unheard (speculative start, cancelled)."""
        r.cancelled = True
        await self._stop_tasks(r)
        if self.reply is r:
            self.reply = None
        if r.stream is None:
            # Not the model's: a command's reply, or what a yes did. What it
            # said has already happened, so there's nothing to answer again.
            return
        r.turn.pending = True
        await chat.discard(r.stream, self.conv, r.turn.message_id)
        logger.info("talk: speculative answer dropped, they carried on")

    async def _barge_in(self, r: Reply, *, played_ms: int | None = None, since: float | None = None) -> None:
        """They talked over it (or pressed Stop): stop now, keep what was heard.
        ``since`` is when the speech that stopped it began, for the timings."""
        if r.cancelled:
            return
        r.cancelled = True
        heard_ms = played_ms if played_ms is not None else r.playhead.heard_ms()
        heard_ms = min(heard_ms, r.playhead.sent_ms)
        await self._stop_tasks(r)
        await self.send({"type": "stop_audio"})
        if since is not None:
            r.barge_in_ms = max(0, int((time.monotonic() - since) * 1000))
        if self.reply is r:
            self.reply = None
        r.barge_ins += 1
        await self._set_state("listening")
        cut = r.heard_offset(heard_ms)
        content = r.splitter.raw[:cut].rstrip() or INTERRUPTED_NOTHING
        message_id = r.message_id
        if not r.generated and r.stream is not None:
            message_id = await chat.stop(r.stream) or await chat.latest_reply_for(self.conv, r.turn.message_id)
        if message_id is not None:
            await chat.mark_reply(
                message_id,
                content=content,
                voice={"spoken": True, "interrupted": True, "heard_chars": 0 if content == INTERRUPTED_NOTHING else len(content)},
            )
        logger.info("talk: interrupted after %d ms of the answer", heard_ms)
        self.last_reply = r
        self.last_played = time.monotonic()
        await self._finish(r)

    async def _stop_tasks(self, r: Reply) -> None:
        current = asyncio.current_task()
        tasks = [t for t in r.tasks if t is not current and not t.done()]
        for t in tasks:
            t.cancel()
        for t in tasks:
            try:
                await t
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass

    async def _goodbye(self) -> None:
        """ "That's all", "bye": the conversation ends (the client plays its
        closing tone); nothing goes to the model."""
        await self._close("goodbye")

    # ------------------------------------------------------------ the reply
    async def _follow(self, r: Reply) -> None:
        """The chat generator's events, into the inbox."""
        try:
            async for _i, chunk in r.stream.subscribe(from_index=0):
                event = chat.parse_event(chunk)
                if event is not None:
                    self.post("reply_event", reply=r, event=event)
        except asyncio.CancelledError:
            raise

    async def _on_reply_event(self, r: Reply, ev: dict[str, Any]) -> None:
        if r is not self.reply or r.cancelled or r.generated:
            return
        if "delta" in ev:
            text = str(ev.get("delta") or "")
            if not text:
                return
            if r.first_delta is None:
                r.first_delta = time.monotonic()
            for piece in r.splitter.feed(text):
                r.pieces.append(piece)
                r.piece_q.put_nowait(piece)
            await self.send({"type": "reply", "text": r.caption()})
        elif ev.get("event") == "tool_started":
            name = str(ev.get("name") or "")
            key = str(ev.get("id") or name)
            r.tool_started[key] = time.monotonic()
            label = ev.get("label") or voice_tools.label(name) or "Working on it"
            await self.send({"type": "tool", "label": str(label)[:120], "name": name})
            if self.hello.device == "car" and not r.said_tool:
                self._later(TOOL_SAY_S, "tool_slow", reply=r, key=key, label=str(label)[:80])
        elif ev.get("event") == "tool_finished":
            await self._tool_finished(r, ev)
        elif "error" in ev and not ev.get("done"):
            r.failed_say = MODEL_FAILED
            await self._error("model", MODEL_FAILED, show=str(ev.get("error"))[:300])
        if ev.get("done"):
            r.generated = True
            mid = ev.get("message_id")
            try:
                r.message_id = uuid.UUID(str(mid)) if mid else await chat.latest_reply_for(self.conv, r.turn.message_id)
            except ValueError:
                r.message_id = None
            for piece in r.splitter.finish():
                r.pieces.append(piece)
                r.piece_q.put_nowait(piece)
            if r.cut is not None and not r.failed_say:
                # The car only got a gist: the rest goes to the phone (owner
                # decision 6), at most 3 a conversation, said once.
                line = await followup.auto_send(self.user.id, r.cut, self.sent)
                if line is not None:
                    self.sent += 1
                    if line:
                        at = r.splitter.spoken_upto
                        r.splitter._count += 1
                        extra = Piece(text=line, raw_start=at, raw_end=at, gap_ms=0, index=r.splitter._count - 1)
                        r.pieces.append(extra)
                        r.piece_q.put_nowait(extra)
            if r.failed_say and not r.pieces:
                # Nothing came back to say: say why, out loud (not saved).
                end = len(r.splitter.raw)
                piece = Piece(text=r.failed_say, raw_start=end, raw_end=end, gap_ms=0, index=0)
                r.pieces.append(piece)
                r.piece_q.put_nowait(piece)
            r.piece_q.put_nowait(None)
            if r.message_id is not None:
                await chat.mark_reply(r.message_id, voice={"spoken": True, "interrupted": False})
            await self.send(
                {
                    "type": "reply",
                    "text": r.caption(),
                    "message_id": None if self.conv.ephemeral or r.message_id is None else str(r.message_id),
                    "done": True,
                }
            )
            shown_id = None if self.conv.ephemeral or r.message_id is None else str(r.message_id)
            for card in r.cards:
                await self.send({"type": "card", "message_id": shown_id, **card})
            if r.ask is not None and r.message_id is not None:
                await self._ask_approval(r)
            elif r.unlock or (self.locked and lock.UNLOCK in r.splitter.raw):
                # (Or the model said so itself, with no tool for it.)
                await self._wait_for_unlock(r.turn)

    async def _tool_finished(self, r: Reply, ev: dict[str, Any]) -> None:
        """A tool the model ran: its time, a held change, a phone action, a card."""
        t0 = r.tool_started.pop(str(ev.get("id") or ev.get("name") or ""), None)
        if t0 is not None:
            r.tool_ms += int((time.monotonic() - t0) * 1000)
        meta = ev.get("meta") or {}
        if ev.get("error_kind") == "voice_unlock":
            r.unlock = True
            return
        if meta.get("approval") == "pending" and meta.get("native"):
            r.ask = {
                "call_id": str(ev.get("id") or ""),
                "question": str(meta.get("question") or ""),
                "tool": meta.get("tool"),
                "arguments": meta.get("arguments") if isinstance(meta.get("arguments"), dict) else {},
                "card": meta.get("card") if isinstance(meta.get("card"), dict) else None,
            }
            return
        action = meta.get("device_action")
        if ev.get("ok") and isinstance(action, dict):
            await self._device_action(action)
        if ev.get("ok"):
            found = followup.link_of(str(ev.get("name") or ""), meta)
            if found is not None:
                self.links = followup.remember(self.links, found)
                if self.hello.device == "car" and ev.get("name") in followup.CUT:
                    r.cut = found
            if isinstance(meta.get("followup"), dict):
                self.sent += 1
        back = meta.get("take_back") or meta.get("undo")  # a habit's days, else what a list got
        if ev.get("ok") and ev.get("name") in lists.QUICK and isinstance(back, dict):
            self.undoable = {"undo": back, "items": meta.get("items") or [], "title": meta.get("title"), "at": time.monotonic()}
        card = voice_tools.card_of(ev)
        if card is not None:
            r.cards.append(card)

    def _later(self, seconds: float, kind: str, **data: Any) -> None:
        async def _go() -> None:
            await asyncio.sleep(seconds)
            self.post(kind, **data)

        task = asyncio.create_task(_go())
        self._side.add(task)
        task.add_done_callback(self._side.discard)

    async def _tool_slow(self, r: Reply, key: str, label: str) -> None:
        """In the car, a tool still running after 2 s says what it's doing, once."""
        if r is not self.reply or r.cancelled or r.generated or r.said_tool or key not in r.tool_started:
            return
        r.said_tool = True
        at = r.splitter.spoken_upto
        r.splitter._count += 1  # the piece takes the next index; the reply's own text isn't touched
        piece = Piece(text=f"{label.rstrip('.')}.", raw_start=at, raw_end=at, gap_ms=150, index=r.splitter._count - 1)
        r.pieces.append(piece)
        r.piece_q.put_nowait(piece)

    async def _ask_approval(self, r: Reply) -> None:
        """The reply ended with a read-back: wait for the answer."""
        from app.chat import approvals

        held = r.ask or {}
        if self.asking is not None:
            self._clear_ask(self.asking)
        ask = Ask(
            kind="approval",
            question=held.get("question") or "",
            turn=r.turn,
            reply=r,
            message_id=r.message_id,
            call_id=held.get("call_id"),
            tool=held.get("tool"),
            arguments=held.get("arguments") or {},
        )
        self.asking = ask
        approvals.watch(ask.message_id, ask.call_id, lambda d: self.post("approval_decided", decision=d))
        await self.send(
            {
                "type": "ask",
                "question": ask.question,
                "approval_id": ask.approval_id,
                "message_id": None if self.conv.ephemeral else str(ask.message_id),
                "call_id": ask.call_id,
                "expires_in": int(confirm.ASK_TTL_S),
                "listen_s": self._listen_s(),
                **({"card": held["card"]} if held.get("card") else {}),
            }
        )
        if r.played or r.cancelled:
            self._start_ask_clock(ask)

    async def _make_speech(self, r: Reply) -> None:
        """Kokoro, piece by piece, into the frame queue."""
        produced = 0
        try:
            while True:
                piece = await r.piece_q.get()
                if piece is None:
                    break
                if r.tts_failed:
                    continue
                # Kokoro shares the CPU: don't make speech nobody may hear.
                while produced - r.playhead.heard_ms() > SPEECH_AHEAD_MS:
                    await asyncio.sleep(0.05)
                start = produced
                try:
                    async for frame in links.speak(
                        self.tts_http,
                        piece.text,
                        voice=self.prefs.voice,
                        speed=self.prefs.speed,
                        fmt=self.play_format,
                        tail_ms=piece.gap_ms,
                    ):
                        if produced == start:
                            r.ranges[piece.index] = [start, start]
                        produced += FRAME_MS
                        r.ranges[piece.index][1] = produced
                        r.frames.put_nowait((frame, piece.index))
                except links.SpeechUnavailable:
                    self.post("tts_failed", reply=r)
                    r.tts_failed = True
        finally:
            r.frames.put_nowait(_END)

    async def _play(self, r: Reply) -> None:
        """Frames to the client at playing pace (see ``audio.Playhead``)."""
        last_piece = -1
        while True:
            item = await r.frames.get()
            if item is _END:
                self.post("all_sent", reply=r)
                return
            frame, index = item
            await r.release.wait()
            await self._attached.wait()
            delay = r.playhead.send_at() - time.monotonic()
            if delay > 0:
                await asyncio.sleep(delay)
            if r.cancelled:
                return
            t = self.transport
            if t is None:
                await self._attached.wait()
                t = self.transport
            await t.send_bytes(with_seq(self._out_seq, frame))
            self._out_seq += 1
            r.playhead.sent(FRAME_MS)
            if r.first_audio is None:
                r.first_audio = time.monotonic()
                self.post("first_audio", reply=r)
            if index != last_piece:
                last_piece = index
                self.post("piece_started", reply=r, index=index)

    async def _on_all_sent(self, r: Reply) -> None:
        if r.cancelled or r.all_sent:
            return
        r.all_sent = True
        done_at = r.playhead.finished_at()
        wait = 0.0 if done_at is None else max(0.0, done_at - time.monotonic())

        async def _later() -> None:
            await asyncio.sleep(wait)
            self.post("played", reply=r)

        task = asyncio.create_task(_later())
        self._side.add(task)
        task.add_done_callback(self._side.discard)

    async def _on_played(self, r: Reply) -> None:
        if r.cancelled or r.played:
            return
        r.played = True
        self.last_reply = r
        self.last_played = time.monotonic()
        if self.reply is r:
            self.reply = None
            await self._set_state("listening")
        await self._finish(r)

    async def _finish(self, r: Reply) -> None:
        """One answered turn: its timings (no words) into ``talk_metrics``."""
        if self.asking is not None and self.asking.reply is r:
            self._start_ask_clock(self.asking)
        t = r.turn
        await record_turn(
            user_id=self.user.id,
            conversation_id=None if self.conv.ephemeral else self.conv.id,
            session_id=self.id,
            device=self.hello.device,
            endpoint_ms=t.endpoint_ms,
            stt_ms=t.stt_ms,
            ttft_ms=None if r.first_delta is None else int((r.first_delta - r.started) * 1000),
            first_audio_ms=None if r.first_audio is None else int((r.first_audio - t.speech_end) * 1000),
            barge_ins=r.barge_ins,
            fast_path=r.fast_path,
            tool_ms=r.tool_ms or None,
            barge_in_ms=r.barge_in_ms,
        )

    # ------------------------------------------------------------ helpers
    async def _set_state(self, state: str) -> None:
        if state == self.state:
            return
        self.state = state
        await self._send_state()

    async def _send_state(self) -> None:
        shown = "muted" if self.muted and self.state == "listening" else self.state
        await self.send({"type": "state", "state": shown, "muted": self.muted})

    async def _error(self, code: str, say: str | None, *, show: str | None = None) -> None:
        await self.send({"type": "error", "code": code, "say": say, "show": show or say})

    async def _stt_lost(self) -> None:
        if self.ended:
            return
        logger.info("talk: whisper link lost, reconnecting once")
        old = self.stt
        self.stt = None
        if old is not None:
            await old.close()
        fresh = links.LiveStt(codec=self.hello.codec, language=_lang(self.hello.lang), on_event=self._stt_event)
        try:
            await fresh.open()
        except links.SpeechUnavailable as e:
            await self._error("speech_unavailable", e.say)
            await self._close("speech_unavailable", code=CLOSE_UNAVAILABLE)
            return
        self.stt = fresh
        await self._forget_heard()

    async def _close(self, reason: str, *, code: int = 1000) -> None:
        if self.ended:
            return
        self.ended = True
        self.end_reason = reason
        if self._resume_timer is not None:
            self._resume_timer.cancel()
        if self.asking is not None:
            # Over before it was answered: nothing is done.
            ask = self.asking
            self._clear_ask(ask)
            if ask.kind == "approval" and not self.conv.ephemeral:
                await self._decline_quietly(ask)
        r = self.reply
        if r is not None and not r.cancelled:
            if r.unheard:
                if self.conv.ephemeral:
                    await self._abandon(r)
                else:
                    # Never heard, but asked: the chat keeps the answer.
                    r.cancelled = True
                    await self._stop_tasks(r)
            else:
                await self._barge_in(r)
        for task in list(self._side):
            task.cancel()
        if self.stt is not None:
            await self.stt.close()
        await self.tts_http.aclose()
        _SESSIONS.pop(self.id, None)
        if self.conv.ephemeral:
            # Gone before the client hears goodbye.
            try:
                await chat.forget_conversation(self.conv)
            except Exception:  # noqa: BLE001 - the sweeper gets it within the hour
                logger.exception("talk: couldn't remove a phone conversation")
        await self.send({"type": "bye", "reason": reason})
        if self.transport is not None:
            await self.transport.close(code)
        logger.info("talk: session closed (%s) after %d frames in", reason, self.frames_in)


def _lang(value: str | None) -> str | None:
    lang = (value or "").strip().lower()
    if not lang or lang == "auto":
        return None
    return lang.split("-", 1)[0][:8]
