"""What Promptly itself knows about a box's devices, on top of what the box
says (``home_boxes.ours``, one small JSON object per box):

* **doors**: devices somebody said are a door. Many garage doors and gates
  are wired as a plain switch, which nothing in Home Assistant gives away.
  One that's marked is an entrance everywhere (``relay.entrance``).
* **names, rooms and their order**, for a Home Assistant that isn't ours
  (``own.py``): those are chosen in Promptly and never written into it. The
  rooms start as Home Assistant's own; the rest is what changed since.

Everything that reads a home's devices gets them through here (``relay.py``
dresses what comes in, and what was last heard), so nothing has to remember
to look.
"""
from __future__ import annotations

import uuid
from typing import Any

# What "This is a door" can be said of. (A lock is one already.)
MARKABLE = frozenset({"switch", "input_boolean", "cover"})
ENTRANCES = frozenset({"garage", "door", "gate"})
MAX_SETS = 200  # as many as a scene says it sets (the connector's cap)
MAX_ROOMS = 300


def _strings(raw: Any) -> dict[str, str]:
    return {k: v for k, v in raw.items() if isinstance(k, str) and isinstance(v, str)} if isinstance(raw, dict) else {}


def read(raw: Any) -> dict[str, Any]:
    """The stored object, with every part there."""
    raw = raw if isinstance(raw, dict) else {}
    return {
        "doors": [d for d in raw.get("doors") or [] if isinstance(d, str)],
        "names": _strings(raw.get("names")),
        "place": _strings(raw.get("place")),  # device -> room, "" for none
        "rooms": _strings(raw.get("rooms")),  # a room of Home Assistant's -> what it's called here
        "added": [{"id": a["id"], "name": a["name"]} for a in raw.get("added") or [] if isinstance(a, dict) and isinstance(a.get("id"), str) and isinstance(a.get("name"), str)],
        "gone": _strings(raw.get("gone")),  # room -> the one it went into, "" for none
        "order": [i for i in raw.get("order") or [] if isinstance(i, str)],
    }


def plain_entrance(e: dict[str, Any]) -> bool:
    """What Home Assistant itself says is one, or is several of them."""
    domain, x = e.get("domain"), e.get("x") or {}
    if domain in ("lock", "alarm_control_panel") or (domain == "cover" and e.get("cls") in ENTRANCES):
        return True
    return domain in ("switch", "cover", "valve") and x.get("opens") is True


def doors_among(o: dict[str, Any], entities: dict[str, dict[str, Any]]) -> set[str]:
    """Every entrance on the box: known ones, marked ones, and a group that
    has one of those in it."""
    marked = set(o["doors"])
    out = {i for i, e in entities.items() if plain_entrance(e) or i in marked}
    # (Marked ones count even while the box doesn't mention them: a scene may.)
    out |= marked
    return out | {i for i, e in entities.items() if e.get("domain") in MARKABLE and out & set((e.get("x") or {}).get("sets") or [])}


def room_of(o: dict[str, Any], area: str) -> str:
    """Where a room is now: itself, the room it was merged into, or nowhere."""
    seen: set[str] = set()
    while area in o["gone"] and area not in seen:
        seen.add(area)
        area = o["gone"][area]
    return "" if area in seen else area


def dress(o: dict[str, Any], e: dict[str, Any], doors: set[str], entities: dict[str, dict[str, Any]]) -> dict[str, Any]:
    """One device as Promptly shows and treats it. ``doors``:
    :func:`doors_among`. Never changes ``e``."""
    eid, domain = str(e.get("id")), e.get("domain")
    out = dict(e)
    if eid in o["names"]:
        out["name"] = o["names"][eid]
    area = room_of(o, o["place"].get(eid, str(e.get("area") or "")))
    out.pop("area", None)
    if area:
        out["area"] = area
    if domain == "scene":
        x = dict(e.get("x") or {})
        sets = [i for i in x.get("sets") or [] if isinstance(i, str)]
        inside = sorted(doors & set(sets))
        marked = [entities[i] for i in o["doors"] if i in entities]
        if inside or "opens" not in x and doors:
            # (A box too old to say, in a home with an entrance: any scene could.)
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
    return out


def dress_all(o: dict[str, Any], entities: dict[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    doors = doors_among(o, entities)
    return {i: dress(o, e, doors, entities) for i, e in entities.items()}


def rooms(o: dict[str, Any], areas: list[dict[str, str]]) -> list[dict[str, str]]:
    """The home's rooms: Home Assistant's, renamed and with the ones that
    went left out, then the ones made here; in the order somebody chose."""
    out = [{"id": a["id"], "name": o["rooms"].get(a["id"], a["name"])} for a in areas if a["id"] not in o["gone"]]
    have = {a["id"] for a in out}
    out += [{"id": a["id"], "name": o["rooms"].get(a["id"], a["name"])} for a in o["added"] if a["id"] not in o["gone"] and a["id"] not in have]
    at = {i: n for n, i in enumerate(o["order"])}
    return sorted(out, key=lambda a: at.get(a["id"], len(at)))  # (stable: the rest stay as they were)


# ------------------------------------------------------------------ changing it


def mark_door(raw: Any, entity_id: str, on: bool) -> dict[str, Any]:
    o = read(raw)
    o["doors"] = sorted({*o["doors"], entity_id} if on else {d for d in o["doors"] if d != entity_id})
    return o


def add_room(raw: Any, areas: list[dict[str, str]], name: str) -> tuple[dict[str, Any], dict[str, str]]:
    """A new room, or the one that's already called that."""
    o = read(raw)
    for a in rooms(o, areas):
        if a["name"].strip().lower() == name.strip().lower():
            return o, a
    if len(o["added"]) >= MAX_ROOMS:
        raise ValueError("That's the most rooms a home can have.")
    made = {"id": f"p_{uuid.uuid4().hex[:12]}", "name": name.strip()}
    o["added"].append(made)
    return o, made


def rename_room(raw: Any, area: str, name: str) -> dict[str, Any]:
    o = read(raw)
    o["rooms"][area] = name.strip()
    return o


def drop_room(raw: Any, area: str, into: str = "") -> dict[str, Any]:
    """A room goes: its devices to ``into``, or to no room."""
    o = read(raw)
    o["gone"][area] = into
    return o


def order_rooms(raw: Any, order: list[str]) -> dict[str, Any]:
    o = read(raw)
    o["order"] = list(dict.fromkeys(order))[:MAX_ROOMS]
    return o


def place(raw: Any, entity_ids: list[str], area: str) -> dict[str, Any]:
    o = read(raw)
    o["place"].update({i: area for i in entity_ids})
    return o


def rename(raw: Any, entity_id: str, name: str) -> dict[str, Any]:
    o = read(raw)
    o["names"][entity_id] = name.strip()
    return o
