"""What Promptly keeps about a home's devices itself, on top of what Home
Assistant says (``home_boxes.ours``, one small JSON object). None of it is
ever written into Home Assistant.

* **doors**: devices somebody said are a door. Many garage doors and gates
  are wired as a plain switch, which nothing in Home Assistant gives away.
  One that's marked is an entrance everywhere (``relay.entrance``).
* **order**: the order the rooms come in.
* **shows**: what the numbers on the page come from, picked by whoever looks
  after the home and the same for everyone (the assistant too): a room's
  temperature and humidity, the speaker and air con its card stands for,
  which lights its lamp switches; and for the whole home the temperature in
  the facts, which lights and doors count, and what the headline doesn't
  warn about.

Nobody's pick is guessed. Until somebody chooses, a room's temperature is
the one Home Assistant's own room setting names, else the only one there is;
with several it's none, and the page says so while customising
(``several``). A pick whose device is gone stays the pick: the page says it
isn't answering, and nothing takes its place. Lights and warnings are the
other way round, kept as what was left *out*, so a new lamp or a new smoke
alarm counts by itself.

And one thing it says differently: a TV, a speaker or a receiver that Home
Assistant can't reach is **off**. Most drop off the network when they're
switched off, so that's all it means (:func:`asleep`).

Everything that reads a home's devices gets them through here (``relay.py``
dresses what comes in, and what was last heard), so nothing has to remember
to look.
"""
from __future__ import annotations

import re
from typing import Any

# What "This is a door" can be said of. (A lock is one already.)
MARKABLE = frozenset({"switch", "input_boolean", "cover"})
ENTRANCES = frozenset({"garage", "door", "gate"})
MAX_SETS = 200  # as many as a scene says it sets (the connector's cap)
MAX_ROOMS = 300
MAX_OUT = 200
# What a room's card and the facts can be told to show: one device each…
ROOM_PICKS = ("temp", "hum", "speaker", "air")
HOME_PICKS = ("temp",)
# …and what can be left out.
ROOM_OUT = ("lights_out",)
HOME_OUT = ("lights_out", "doors_out", "quiet")
_ENTITY = re.compile(r"[a-z0-9_]{1,32}\.[a-z0-9_]{1,160}")


def _part(raw: Any, picks: tuple[str, ...], outs: tuple[str, ...]) -> dict[str, Any]:
    raw = raw if isinstance(raw, dict) else {}
    out: dict[str, Any] = {k: raw[k] for k in picks if isinstance(raw.get(k), str)}
    out.update({k: [i for i in raw[k] if isinstance(i, str)] for k in outs if isinstance(raw.get(k), list) and raw[k]})
    return out


def read(raw: Any) -> dict[str, Any]:
    """The stored object, with every part there. ``rooms``: room -> its picks
    ("" is "nothing"; a pick nobody made isn't there)."""
    raw = raw if isinstance(raw, dict) else {}
    shows = raw.get("shows") if isinstance(raw.get("shows"), dict) else {}
    rooms_said = shows.get("rooms") if isinstance(shows.get("rooms"), dict) else {}
    return {
        "doors": [d for d in raw.get("doors") or [] if isinstance(d, str)],
        "order": [i for i in raw.get("order") or [] if isinstance(i, str)],
        "shows": {
            "rooms": {r: part for r, v in rooms_said.items() if (part := _part(v, ROOM_PICKS, ROOM_OUT))},
            "home": _part(shows.get("home"), HOME_PICKS, HOME_OUT),
        },
    }


def plain_entrance(e: dict[str, Any]) -> bool:
    """What Home Assistant itself says is one, or is several of them."""
    domain, x = e.get("domain"), e.get("x") or {}
    if domain in ("lock", "alarm_control_panel") or (domain == "cover" and e.get("cls") in ENTRANCES):
        return True
    return domain in ("switch", "cover", "valve") and x.get("opens") is True


def markable(o: dict[str, Any], e: dict[str, Any]) -> bool:
    """Whether "This is a door" is a switch somebody can turn on or off here."""
    return e.get("domain") in MARKABLE and not plain_entrance(e) and (e.get("door") is not True or e.get("id") in o["doors"])


def doors_among(o: dict[str, Any], entities: dict[str, dict[str, Any]]) -> set[str]:
    """Every entrance in the home: known ones, marked ones, and a group that
    has one of those in it."""
    marked = set(o["doors"])
    out = {i for i, e in entities.items() if plain_entrance(e) or i in marked}
    # (Marked ones count even while Home Assistant doesn't mention them: a scene may.)
    out |= marked
    return out | {i for i, e in entities.items() if e.get("domain") in MARKABLE and out & set((e.get("x") or {}).get("sets") or [])}


def asleep(e: dict[str, Any]) -> bool:
    """A TV or a speaker that's off, and so far off that Home Assistant can't
    reach it: nothing here can switch it on. Not something to warn about."""
    return e.get("asleep") is True


def dress(o: dict[str, Any], e: dict[str, Any], doors: set[str], entities: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """One device as Promptly shows and treats it. ``doors``:
    :func:`doors_among`. Never changes ``e``."""
    eid, domain = str(e.get("id")), e.get("domain")
    out = dict(e)
    if domain == "scene":
        x = dict(e.get("x") or {})
        sets = [i for i in x.get("sets") or [] if isinstance(i, str)]
        inside = sorted(doors & set(sets))
        marked = [entities[i] for i in o["doors"] if i in entities]
        if inside:
            x["opens"] = True
        elif marked and not sets and (not e.get("by") or any(m.get("by") == e["by"] for m in marked)):
            x["opens"] = True  # a brand's own scene doesn't say what it sets, and that brand has a door here
        elif doors and len(sets) >= MAX_SETS:
            x["opens"] = True
        out["x"] = x
        if x.get("opens") is True:
            out["doors"] = inside
    elif eid in doors and domain not in ("lock", "alarm_control_panel"):
        out["door"] = True
    elif domain == "light" and eid in (o["shows"]["rooms"].get(str(e.get("area") or "")) or {}).get("lights_out", ()):
        out["apart"] = True  # its room's lamp leaves it alone
    elif domain == "media_player" and e.get("state") in ("unavailable", "unknown", ""):
        out["state"] = "off"
        if e.get("state") == "unavailable":
            out["asleep"] = True
    return out


def dress_all(o: dict[str, Any], entities: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    doors = doors_among(o, entities)
    return {i: dress(o, e, doors, entities) for i, e in entities.items()}


def rooms(o: dict[str, Any], areas: list[dict[str, str]]) -> list[dict[str, str]]:
    """The home's rooms, in the order somebody chose."""
    at = {i: n for n, i in enumerate(o["order"])}
    return sorted(areas, key=lambda a: at.get(a["id"], len(at)))  # (stable: the rest stay as they were)


def fits(pick: str, e: dict[str, Any]) -> bool:
    """Whether a device can be what a value comes from."""
    domain, x = e.get("domain"), e.get("x") or {}
    if pick == "temp":
        return (domain == "sensor" and e.get("cls") == "temperature") or (domain == "climate" and "cur" in x)
    if pick == "hum":
        return (domain == "sensor" and e.get("cls") == "humidity") or (domain == "climate" and "hum" in x)
    if pick == "speaker":
        return domain == "media_player"
    if pick == "air":
        return domain == "climate"
    if pick == "lights_out":
        return domain == "light"
    if pick == "doors_out":
        return plain_entrance(e) or e.get("door") is True
    return warns(e)


# What the headline speaks up about by itself, besides doors and batteries.
DANGER = frozenset({"smoke", "gas", "carbon_monoxide", "moisture"})


def warns(e: dict[str, Any]) -> bool:
    return e.get("cls") == "battery" or (e.get("domain") == "binary_sensor" and e.get("cls") in DANGER) or plain_entrance(e) or e.get("door") is True


def shows(o: dict[str, Any], areas: list[dict[str, str]], entities: list[dict[str, Any]]) -> dict[str, Any]:
    """Where each number comes from now: ``{"rooms": {room: {...}}, "home":
    {...}}``. A pick is a device's id, or None for nothing. ``chosen``: the
    ones somebody picked. ``several``: the ones that show nothing because
    there's more than one it could be."""

    def settle(said: dict[str, Any], picks: tuple[str, ...], outs: tuple[str, ...], among: list[dict[str, Any]], area: dict[str, str]) -> dict[str, Any]:
        out: dict[str, Any] = {"chosen": [k for k in picks if k in said], "several": []}
        for k in picks:
            if k in said:
                out[k] = said[k] or None
                continue
            if area.get(k):
                out[k] = area[k]  # Home Assistant's own setting for the room
                continue
            could = [str(e["id"]) for e in among if fits(k, e) and not e.get("aux")]
            out[k] = could[0] if len(could) == 1 else None
            if len(could) > 1:
                out["several"].append(k)
        for k in outs:
            out[k] = list(said.get(k) or [])
        return out

    said = o["shows"]
    return {
        "rooms": {a["id"]: settle(said["rooms"].get(a["id"]) or {}, ROOM_PICKS, ROOM_OUT, [e for e in entities if e.get("area") == a["id"]], a) for a in areas},
        "home": settle(said["home"], HOME_PICKS, HOME_OUT, entities, {}),
    }


def carried(raw: Any) -> dict[str, Any]:
    """What the next Home Assistant this home connects starts with: all of
    it, except what isn't warned about. That was said of the doors and
    alarms of the one that went, so these warn until somebody says so again."""
    o = read(raw)
    for k in ("doors_out", "quiet"):
        o["shows"]["home"].pop(k, None)
    return o


# ------------------------------------------------------------------ changing it


def mark_door(raw: Any, entity_id: str, on: bool) -> dict[str, Any]:
    o = read(raw)
    o["doors"] = sorted({*o["doors"], entity_id} if on else {d for d in o["doors"] if d != entity_id})
    return o


def order_rooms(raw: Any, order: list[str]) -> dict[str, Any]:
    o = read(raw)
    o["order"] = list(dict.fromkeys(order))[:MAX_ROOMS]
    return o


def choose(raw: Any, area: str, what: str, value: Any) -> dict[str, Any]:
    """One value of a room's card (``area`` "" is the whole home's). For a
    pick: a device's id, "" for nothing, None for "as it comes". For what's
    left out: the list of ids. Raises ``ValueError`` for anything else."""
    o = read(raw)
    picks, outs = (ROOM_PICKS, ROOM_OUT) if area else (HOME_PICKS, HOME_OUT)
    part = dict(o["shows"]["rooms"].get(area) or {}) if area else dict(o["shows"]["home"])
    if what in picks and (value is None or value == "" or (isinstance(value, str) and _ENTITY.fullmatch(value))):
        part.pop(what, None)
        if value is not None:
            part[what] = value
    elif what in outs and isinstance(value, list) and len(value) <= MAX_OUT and all(isinstance(i, str) and _ENTITY.fullmatch(i) for i in value):
        part[what] = sorted(set(value))
    else:
        raise ValueError("That can't be chosen.")
    if area:
        o["shows"]["rooms"][area] = part
    else:
        o["shows"]["home"] = part
    return read(o)
