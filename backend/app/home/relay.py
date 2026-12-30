"""What each home's Home Assistant last said, and the one way to ask it.

``connection.py`` holds the connections; each joins here (:func:`join`) with
a way to ask it for something, and passes on what it hears (:func:`hear`).
This module checks and keeps that, dresses it with what Promptly knows
itself (``ours.py``), says what may be done with a device, and tells the
page when something changed. All in this process's memory (one uvicorn
worker, see CLAUDE.md). No database connection is held meanwhile: the few
reads and writes use their own short sessions. In here, and in the
addresses, a connected Home Assistant is a **box**.

What's heard, each a dict with a ``t``::

    {"t":"snapshot","areas":[{"id","name","temp"?,"hum"?}],"entities":[Entity...]}
    {"t":"state","e":Entity}     one entity changed
    {"t":"gone","id":"light.x"}  one entity removed
    {"t":"down"}                 it went away (restarting, or the network); a
                                 snapshot follows when it's back

    area "temp"/"hum": the sensors the room's own settings in Home Assistant name.
    Entity = {"id","domain","name","state","area"?,"unit"?,"cls"?,"bri"?,"x"?,
              "dev"?: its device (several entities can be one device),
              "grp"?: true for several speakers that play as one,
              "aux"?: true for what's worth knowing and isn't a thing in the
                      room (a battery, a hidden sensor a room is measured by),
              "tot"?: true for a meter, which only goes up (kWh, litres)}
    x (what a device's controls need; all optional) holds, among others:
      "can":   what it says it can do ("play","next","vol","src","group",
               "temp","fan","pos","stop","start","dock","preset","music"…).
               When a device sends this, anything not in it is refused here.
      air con: "modes","target","cur","min","max","step","fans","fan","act",
               "last" (the mode it was last on in), and for ducted systems
               "zone": true with "sys": the unit's entity ("sys" on the unit too).
      speakers: "vol","title","artist","src","srcs","muted","members" (the
               speakers playing together, itself first), "art" (changes when
               the picture does; the picture is asked for with op "art").

What can be asked (:func:`request`): ``do`` (switch one device), ``art`` (the
picture of what a speaker is playing), ``room.lights`` and ``room.dim`` (these
lights in one go), ``history`` (what one device said before now, see
``history.py``), ``music.search``, ``music.suggest``, ``music.play``.
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any

from . import ours
from .ha import HIDDEN, Away

logger = logging.getLogger("promptly.home.relay")

CALL_S = 8.0
# Searching for music can mean asking a service on the internet.
MUSIC_S = 45.0
MAX_ENTITIES = 3000
MAX_AREAS = 300

# What a page may be shown: any kind of device but Home Assistant's own odds
# and ends. One we have no controls for is shown with its name and what it
# says. And what a tap on a tile may switch.
_DOMAIN = re.compile(r"^[a-z][a-z0-9_]{0,31}$")
SWITCHABLE = frozenset({"light", "switch", "input_boolean", "fan", "humidifier", "remote"})
# What each kind of device can be asked to do, and the value that goes with it.
_ON_OFF = frozenset({"turn_on", "turn_off", "toggle"})
ACTIONS: dict[str, frozenset[str]] = {
    "light": _ON_OFF | {"set"},
    "switch": _ON_OFF,
    "input_boolean": _ON_OFF,
    "humidifier": _ON_OFF,
    "remote": _ON_OFF,
    "fan": _ON_OFF | {"speed", "oscillate"},
    "cover": frozenset({"open", "close", "stop", "position"}),
    "valve": frozenset({"open", "close"}),
    # On is "the way it was last on" (``ha.climate_on``), never "its first mode".
    "climate": frozenset({"turn_on", "turn_off", "temperature", "mode", "fan"}),
    "media_player": frozenset({"turn_on", "turn_off", "play", "pause", "stop", "next", "prev", "volume", "mute", "source", "join", "unjoin", "preset"}),
    "lock": frozenset({"lock", "unlock"}),
    "vacuum": frozenset({"start", "pause", "stop", "dock", "locate"}),
    "scene": frozenset({"run"}),
}
# What a device must say it can do (``x.can``) for an action to go through.
# Checked only when the device says what it can do at all.
NEEDS: dict[tuple[str, str], str] = {
    ("media_player", "turn_on"): "on", ("media_player", "turn_off"): "off", ("media_player", "play"): "play",
    ("media_player", "pause"): "pause", ("media_player", "stop"): "stop", ("media_player", "next"): "next",
    ("media_player", "prev"): "prev", ("media_player", "volume"): "vol", ("media_player", "mute"): "mute",
    ("media_player", "source"): "src", ("media_player", "join"): "group", ("media_player", "unjoin"): "group",
    ("climate", "temperature"): "temp", ("climate", "fan"): "fan",
    ("cover", "open"): "open", ("cover", "close"): "close", ("cover", "stop"): "stop", ("cover", "position"): "pos",
    ("fan", "speed"): "speed", ("fan", "oscillate"): "osc",
    ("vacuum", "start"): "start", ("vacuum", "pause"): "pause", ("vacuum", "stop"): "stop", ("vacuum", "dock"): "dock", ("vacuum", "locate"): "locate",
}
# Sensors never stop talking: a page is told of their news this often at most.
SENSORS_S = 10.0
# Extras an entity may carry (``x``), by kind of value.
_X_NUM = frozenset({"k", "kmin", "kmax", "pct", "pos", "target", "cur", "min", "max", "step", "vol", "hum", "bat"})
_X_TEXT = {"title": 120, "artist": 120, "src": 60, "fan": 24, "act": 24, "last": 24, "art": 16, "sys": 200}
# (``opens``: a scene that sets a lock or an entrance, or could, or a group with one in it.)
_X_BOOL = frozenset({"muted", "osc", "zone", "opens"})
# name -> (most items, longest item)
_X_LISTS = {"modes": (16, 24), "colours": (16, 24), "fans": (16, 24), "can": (24, 16), "srcs": (40, 60), "members": (32, 200), "sets": (ours.MAX_SETS, 200)}
ART_TYPES = frozenset({"image/jpeg", "image/png", "image/webp", "image/gif"})
ART_MAX = 300 * 1024


def ask_first(entity: dict[str, Any]) -> bool:
    """Something that lets a person in, or keeps one out: a lock, a garage
    door, a gate, an alarm, or a scene that sets one. The page asks "are you
    sure?" before it opens one, and so must anything else that acts for a
    person (an assistant, an automation made by voice)."""
    return entrance(entity) or (entity.get("domain") == "scene" and (entity.get("x") or {}).get("opens") is True)


def entrance(entity: dict[str, Any]) -> bool:
    """A lock, an alarm, a garage door, a gate, or something somebody said is
    a door (``door``: ``ours.py`` puts it on)."""
    return ours.plain_entrance(entity) or entity.get("door") is True


def needs_confirm(entity: dict[str, Any], action: str) -> bool:
    """Doing this could let someone in: the page asks first, and a home with
    a PIN asks for that (``pin.py``). Never locking or closing.

    A door wired as a plain switch is most often a button: a short pulse that
    starts the door whichever way it goes, so on and off can both open it.
    Both ask."""
    domain = entity.get("domain")
    if domain == "scene":
        return action == "run" and ask_first(entity)
    if not entrance(entity):
        return False
    if domain == "lock":
        return action == "unlock"
    if domain in ("cover", "valve"):
        return action in ("open", "position")
    return action in _ON_OFF


def switchable(entity: dict[str, Any]) -> bool:
    """A tap on its tile may switch it."""
    return entity.get("domain") in SWITCHABLE and not entrance(entity)


def can_do(entity: dict[str, Any], action: str) -> bool:
    """Whether this device says it can do this. One that doesn't say what it
    can do is taken at its word. A TV that's off and out of reach can do
    nothing (Home Assistant would say yes, and nothing would happen)."""
    if ours.asleep(entity):
        return False
    can = (entity.get("x") or {}).get("can")
    if (entity.get("domain"), action) == ("media_player", "preset"):
        # A numbered favourite saved on the speaker: only one that says it has them (a WiiM).
        return isinstance(can, list) and "preset" in can
    need = NEEDS.get((str(entity.get("domain")), action))
    return need is None or not isinstance(can, list) or need in can


def cant(entity: dict[str, Any]) -> str:
    """Why not (:func:`can_do`), in words."""
    if ours.asleep(entity):
        return f"{entity.get('name') or 'It'} is off. Switch it on with its own button or remote, then it can be used from here."
    return "This device can't do that."


def already(entity: dict[str, Any], action: str) -> bool:
    """It's asked to stop, and it's off: that's done."""
    return ours.asleep(entity) and action in ("turn_off", "pause", "stop")


def clean_value(domain: str, action: str, value: Any, entity: dict[str, Any], others: dict[str, dict[str, Any]] | None = None) -> Any:
    """The value for an action, checked; raises ValueError when it won't do.
    ``others`` is everything else in the home (for grouping speakers)."""
    num = isinstance(value, (int, float)) and not isinstance(value, bool)
    x = entity.get("x") or {}
    if (domain, action) in (("media_player", "mute"), ("fan", "oscillate")):
        if not isinstance(value, bool):
            raise ValueError("on or off")
        return value
    if (domain, action) == ("media_player", "preset"):
        if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= 20:
            raise ValueError("a preset from 1 to 20")
        return value
    if (domain, action) == ("media_player", "source"):
        if not isinstance(value, str) or value not in (x.get("srcs") or []):
            raise ValueError("one of its sources")
        return value
    if (domain, action) == ("climate", "fan"):
        if not isinstance(value, str) or value not in (x.get("fans") or []):
            raise ValueError("one of its fan speeds")
        return value
    if (domain, action) == ("media_player", "join"):
        # Speakers in the same home that can be grouped, and not itself.
        ids = [v for v in value if isinstance(v, str)] if isinstance(value, list) else []
        ok = [
            i for i in dict.fromkeys(ids[:16])
            if i != entity.get("id") and (others or {}).get(i, {}).get("domain") == "media_player" and can_do((others or {})[i], "join")
        ]
        if not ok or len(ok) != len(set(ids)):
            raise ValueError("speakers in this home that can be grouped")
        return ok
    if (domain, action) in (("fan", "speed"), ("cover", "position"), ("media_player", "volume")):
        if not num or not 0 <= value <= 100:
            raise ValueError("0 to 100")
        return int(value)
    if (domain, action) == ("climate", "temperature"):
        low = x.get("min") if isinstance(x.get("min"), (int, float)) else -50
        high = x.get("max") if isinstance(x.get("max"), (int, float)) else 100
        if not num or not low <= value <= high:
            raise ValueError("a temperature it can be set to")
        return float(value)
    if (domain, action) == ("climate", "mode"):
        modes = x.get("modes") or []
        if not isinstance(value, str) or value not in modes:
            raise ValueError("one of its modes")
        return value
    if (domain, action) == ("light", "set"):
        if not isinstance(value, dict):
            raise ValueError("what to set")
        out: dict[str, Any] = {}
        bri, k, rgb = value.get("bri"), value.get("k"), value.get("rgb")
        if isinstance(bri, (int, float)) and not isinstance(bri, bool) and 1 <= bri <= 100:
            out["bri"] = int(bri)
        if isinstance(k, (int, float)) and not isinstance(k, bool) and 1000 <= k <= 12000:
            out["k"] = int(k)
        if isinstance(rgb, list) and len(rgb) == 3 and all(isinstance(c, int) and not isinstance(c, bool) and 0 <= c <= 255 for c in rgb):
            out["rgb"] = rgb
        if not out:
            raise ValueError("a brightness, warmth or colour")
        return out
    return None


@dataclass
class Link:
    box_id: uuid.UUID
    home_id: uuid.UUID
    # Asks Home Assistant for one thing (``ha.HomeAssistant.op``).
    ask: Callable[[str, dict[str, Any]], Awaitable[Any]]
    entities: dict[str, dict[str, Any]] = field(default_factory=dict)
    areas: list[dict[str, str]] = field(default_factory=list)
    # As Home Assistant said them (``entities`` and ``areas`` are these, dressed: ``ours.py``).
    raw: dict[str, dict[str, Any]] = field(default_factory=dict)
    raw_areas: list[dict[str, str]] = field(default_factory=list)
    ours: dict[str, Any] = field(default_factory=lambda: ours.read(None))
    doors: set[str] = field(default_factory=set)
    told: float = -1e9  # when a sensor's news last went to the page
    telling: asyncio.TimerHandle | None = None
    # A device that stopped answering: (what it was, since when), for when it's back.
    away: dict[str, tuple[str, int | None]] = field(default_factory=dict)
    # It's connected and has said what it has: what's here is how things are.
    got_snapshot: bool = False

    def dress(self) -> None:
        self.doors = ours.doors_among(self.ours, self.raw)
        self.entities = {i: ours.dress(self.ours, e, self.doors, self.raw) for i, e in self.raw.items()}
        self.areas = ours.rooms(self.ours, self.raw_areas)


_links: dict[uuid.UUID, Link] = {}
# A home's revision: goes up whenever anything a page shows may have changed.
_revs: dict[uuid.UUID, int] = {}


def reset() -> None:
    """Tests."""
    _links.clear()
    _revs.clear()


def bump(home_id: uuid.UUID | None) -> None:
    if home_id is not None:
        _revs[home_id] = _revs.get(home_id, 0) + 1


def rev(home_id: uuid.UUID) -> int:
    return _revs.get(home_id, 0)


def ready(box_id: uuid.UUID) -> Link | None:
    """The one whose devices are as they are now, or None."""
    live = _links.get(box_id)
    return live if live is not None and live.got_snapshot else None


# ------------------------------------------------------------------ cleaning


def _text(v: Any, limit: int) -> str:
    return str(v)[:limit] if isinstance(v, (str, int, float)) and not isinstance(v, bool) else ""


def clean_entity(raw: Any) -> dict[str, Any] | None:
    """Only the fields we know, at sizes we choose: Home Assistant is
    someone's own and what it sends is shown to people."""
    if not isinstance(raw, dict):
        return None
    eid = _text(raw.get("id"), 200)
    domain = _text(raw.get("domain"), 32)
    if not eid or "." not in eid or not _DOMAIN.match(domain) or domain in HIDDEN or eid.split(".", 1)[0] != domain:
        return None
    out: dict[str, Any] = {
        "id": eid,
        "domain": domain,
        "name": _text(raw.get("name"), 120) or eid,
        "state": _text(raw.get("state"), 64),
    }
    # (``by``: the brand's set-up it came with.)
    for key, limit in (("area", 64), ("unit", 16), ("cls", 32), ("dev", 64), ("by", 64)):
        v = _text(raw.get(key), limit)
        if v:
            out[key] = v
    for key in ("grp", "aux", "tot"):
        if raw.get(key) is True:
            out[key] = True
    bri = raw.get("bri")
    if isinstance(bri, (int, float)) and not isinstance(bri, bool) and 0 <= bri <= 100:
        out["bri"] = int(bri)
    at = raw.get("at")
    if isinstance(at, (int, float)) and not isinstance(at, bool) and at > 1_500_000_000:
        out["at"] = min(int(at), int(time.time()))
    x = _clean_x(raw.get("x"))
    if x:
        out["x"] = x
    return out


_AWAY = ("unavailable", "unknown", "")


def since(live: Link, old: dict[str, Any] | None, new: dict[str, Any]) -> None:
    """When ``new`` last changed (``at``, in seconds), put right. It's
    left out when all it knows is that it started; then
    it's what we already had, if the device is as we knew it. For one that
    isn't answering it's since when. One that comes back from that in the
    state it left in hasn't changed; in another state, nobody knows when,
    and it says nothing."""
    eid, state = new["id"], new["state"]
    if state in _AWAY and old is not None and old["state"] not in _AWAY:
        live.away[eid] = (old["state"], old.get("at"))
    if state not in _AWAY and old is not None and old["state"] in _AWAY:
        was = live.away.pop(eid, None)
        new.pop("at", None)
        if was is not None and was[0] == state and was[1]:
            new["at"] = was[1]
    elif "at" not in new and old is not None and old["state"] == state and old.get("at"):
        new["at"] = old["at"]


def _clean_x(raw: Any) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if not isinstance(raw, dict):
        return out
    for key, v in raw.items():
        if key in _X_NUM and isinstance(v, (int, float)) and not isinstance(v, bool) and -100_000 <= v <= 100_000:
            out[key] = round(v, 2)
        elif key in _X_TEXT and isinstance(v, str) and v:
            out[key] = v[: _X_TEXT[key]]
        elif key in _X_BOOL and isinstance(v, bool):
            out[key] = v
        elif key in _X_LISTS and isinstance(v, list):
            most, longest = _X_LISTS[key]
            out[key] = [str(i)[:longest] for i in v[:most] if isinstance(i, (str, int)) and not isinstance(i, bool)]
        elif key == "rgb" and isinstance(v, list) and len(v) == 3 and all(isinstance(c, int) and 0 <= c <= 255 for c in v):
            out[key] = v
    return out


def _clean_areas(raw: Any) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    for a in raw if isinstance(raw, list) else []:
        if isinstance(a, dict) and _text(a.get("id"), 64) and _text(a.get("name"), 80):
            out.append({"id": _text(a["id"], 64), "name": _text(a["name"], 80), **{k: _text(a[k], 200) for k in ("temp", "hum") if _text(a.get(k), 200)}})
        if len(out) >= MAX_AREAS:
            break
    return out


# ------------------------------------------------------------------ the page's side


def view(box: Any) -> tuple[bool, list[dict[str, Any]], list[dict[str, str]]]:
    """``(live, entities, areas)`` for one ``HomeBox``. Live when it's
    connected and has said what it has; otherwise what it last said
    (``HomeBox.snapshot``), which can be looked at but not switched."""
    live = ready(box.id)
    if live is not None:
        return True, list(live.entities.values()), list(live.areas)
    saved = box.snapshot if isinstance(box.snapshot, dict) else {}
    entities = {str(e["id"]): e for e in saved.get("entities") or [] if isinstance(e, dict) and e.get("id")}
    areas = [a for a in saved.get("areas") or [] if isinstance(a, dict) and a.get("id") and a.get("name")]
    known = ours.read(box.ours)
    return False, list(ours.dress_all(known, entities).values()), ours.rooms(known, areas)


def redress(box_id: uuid.UUID, known: Any) -> None:
    """What Promptly knows about this home's devices changed (it's saved)."""
    live = _links.get(box_id)
    if live is None:
        return
    live.ours = ours.read(known)
    live.dress()
    bump(live.home_id)


def lights_in(live: Link, area: str) -> list[str]:
    """The lights a room's lamp switches: all of them, but for the ones left out."""
    return [i for i, e in live.entities.items() if e.get("domain") == "light" and e.get("area") == area and not e.get("apart")]


def all_lights(live: Link) -> list[str]:
    """What "all the lights" means: every one, but for those left out of
    their room or of the home's own count."""
    out = set(live.ours["shows"]["home"].get("lights_out") or [])
    return [i for i, e in live.entities.items() if e.get("domain") == "light" and not e.get("apart") and i not in out]


class BoxOffline(Exception):
    pass


class BoxSaidNo(Exception):
    pass


async def request(box_id: uuid.UUID, op: str, args: dict[str, Any] | None = None, *, timeout: float = CALL_S) -> Any:
    """Ask for one thing and wait for the answer."""
    live = _links.get(box_id)
    if live is None:
        raise BoxOffline()
    try:
        return await asyncio.wait_for(live.ask(op, args or {}), timeout=timeout)
    except (asyncio.TimeoutError, Away) as e:
        raise BoxOffline() from e
    except RuntimeError as e:
        raise BoxSaidNo(_text(str(e), 300) or "That didn't work.") from e
    except Exception as e:  # noqa: BLE001 - never what it said: that can hold the address
        logger.warning("asking a Home Assistant to %s: %s", op, type(e).__name__)
        raise BoxOffline() from e


# ------------------------------------------------------------------ Home Assistant's side


async def _save(box_id: uuid.UUID, *, snapshot: dict[str, Any] | None = None) -> None:
    from app.database import SessionLocal

    from .models import HomeBox

    try:
        async with SessionLocal() as db:
            box = await db.get(HomeBox, box_id)
            if box is None:
                return
            box.last_seen_at = datetime.now(timezone.utc)
            if snapshot is not None:
                box.snapshot = snapshot
            await db.commit()
    except Exception:  # noqa: BLE001 - a missed "last seen" must not drop the connection
        logger.exception("saving what a home last said failed")


async def _before(live: Link) -> dict[str, dict[str, Any]]:
    """Its devices as last heard, by id; and what Promptly knows about them,
    read once it can be found, so a door marked meanwhile isn't missed. Its
    own short session."""
    from app.database import SessionLocal

    from .models import HomeBox

    async with SessionLocal() as db:
        box = await db.get(HomeBox, live.box_id)
        live.ours = ours.read(box.ours if box is not None else None)
        saved = box.snapshot if box is not None else None
    return {e["id"]: e for e in (saved or {}).get("entities") or [] if isinstance(e, dict) and isinstance(e.get("id"), str) and isinstance(e.get("state"), str)}


def _snapshot_of(live: Link) -> dict[str, Any]:
    return {"entities": list(live.raw.values()), "areas": live.raw_areas, "at": datetime.now(timezone.utc).isoformat()}


async def join(box_id: uuid.UUID, home_id: uuid.UUID, ask: Callable[[str, dict[str, Any]], Awaitable[Any]]) -> Link:
    """A connection starts. What it last had is there until it speaks."""
    live = Link(box_id=box_id, home_id=home_id, ask=ask)
    _links[box_id] = live
    live.raw = await _before(live)
    return live


async def leave(live: Link) -> None:
    """…and ends: what it had is kept, to look at."""
    if live.telling is not None:
        live.telling.cancel()
    if _links.get(live.box_id) is live:
        _links.pop(live.box_id, None)
    if live.got_snapshot:
        live.got_snapshot = False
        await _save(live.box_id, snapshot=_snapshot_of(live))
    bump(live.home_id)


def _way_in(e: dict[str, Any]) -> tuple[Any, ...]:
    """What makes a device an entrance, or part of one."""
    x = e.get("x") or {}
    return e.get("cls"), x.get("opens"), x.get("sets")


def _soon(live: Link) -> None:
    """A sensor has news: now, or once the last news is old enough."""
    if live.telling is not None:
        return
    left = live.told + SENSORS_S - time.monotonic()

    def tell_now() -> None:
        live.telling, live.told = None, time.monotonic()
        bump(live.home_id)

    if left <= 0:
        tell_now()
    else:
        live.telling = asyncio.get_running_loop().call_later(left, tell_now)


async def _changed(live: Link, old: dict[str, Any] | None, new: dict[str, Any]) -> None:
    """An automation may be waiting for exactly this change."""
    if old is not None and old.get("state") != new.get("state"):
        from . import automations

        await automations.on_state(live.home_id, live.box_id, old, new)


async def hear(live: Link, msg: dict[str, Any]) -> None:
    """What Home Assistant said (the shapes at the top)."""
    t = msg.get("t")
    if t == "snapshot":
        first = not live.got_snapshot
        before = live.raw
        entities: dict[str, dict[str, Any]] = {}
        for raw in msg.get("entities") if isinstance(msg.get("entities"), list) else []:
            e = clean_entity(raw)
            if e is not None:
                entities[e["id"]] = e
            if len(entities) >= MAX_ENTITIES:
                break
        for e in entities.values():
            since(live, before.get(e["id"]), e)
        live.raw, live.raw_areas = entities, _clean_areas(msg.get("areas"))
        live.dress()
        live.got_snapshot = True
        bump(live.home_id)
        if first:  # kept, so a crash before a clean goodbye still leaves the list
            await _save(live.box_id, snapshot=_snapshot_of(live))
        else:  # read again while connected: a change it brought is news like any other
            for e in entities.values():
                await _changed(live, before.get(e["id"]), e)
    elif t == "state":
        e = clean_entity(msg.get("e"))
        if e is not None and (e["id"] in live.raw or len(live.raw) < MAX_ENTITIES):
            old = live.raw.get(e["id"])
            since(live, old, e)
            if old != e:
                live.raw[e["id"]] = e
                if old is None or _way_in(old) != _way_in(e):
                    live.dress()  # which scenes open something may have changed
                else:
                    live.entities[e["id"]] = ours.dress(live.ours, e, live.doors, live.raw)
                if e["domain"] == "sensor":
                    _soon(live)
                else:
                    bump(live.home_id)
                await _changed(live, old, e)
    elif t == "down":
        # What we hold is last time's picture, to look at and not to switch.
        if live.got_snapshot:
            await _save(live.box_id, snapshot=_snapshot_of(live))
            live.got_snapshot = False
            bump(live.home_id)
    elif t == "gone":
        gone = _text(msg.get("id"), 200)
        live.raw.pop(gone, None)
        if live.entities.pop(gone, None) is not None:
            bump(live.home_id)
