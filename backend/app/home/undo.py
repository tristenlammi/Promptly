"""Putting lights back: "Undo" after a scene, or after a room or the whole
home was switched or dimmed.

Before one of those is sent, what it might change is noted here (in memory,
for a minute) and the page gets a token for it. Undo compares that with how
things are now and sets only what differs.

It never unlocks, opens, or starts anything: only lights, fans, and plugs
that say they are plugs are put back. A plain switch isn't (it can be wired
to a gate), nor anything somebody said is a door, and neither is a blind, an air con or a speaker.
"""
from __future__ import annotations

import asyncio
import secrets
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from . import relay

KEEP_S = 60.0
MAX_KEPT = 200
MAX_THINGS = 80

Before = dict[str, dict[str, Any]]


@dataclass
class Kept:
    home_id: uuid.UUID
    user_id: uuid.UUID
    boxes: dict[uuid.UUID, Before]
    at: float = field(default_factory=time.monotonic)


_kept: dict[str, Kept] = {}


def reset() -> None:
    """Tests."""
    _kept.clear()


def undoable(e: dict[str, Any]) -> bool:
    if e.get("state") not in ("on", "off") or relay.entrance(e):
        return False
    return e.get("domain") in ("light", "fan") or (e.get("domain") == "switch" and e.get("cls") == "outlet")


def note(live: relay.Link, which: set[str] | None = None, area: str | None = None) -> Before:
    """How things are now: the ones in ``which``, else the lights in a room,
    else every light on the box."""
    out: Before = {}
    for eid, e in live.entities.items():
        if not undoable(e):
            continue
        if which is not None:
            if eid not in which:
                continue
        elif e["domain"] != "light" or (area is not None and e.get("area") != area):
            continue
        out[eid] = e  # an entity is replaced when it changes, never edited
        if len(out) >= MAX_THINGS:
            break
    return out


def before_scene(live: relay.Link, scene: dict[str, Any]) -> Before:
    """What a scene might change: what it says it sets, else its room's
    lights, else (a brand's scene with no room) every light."""
    sets = (scene.get("x") or {}).get("sets")
    if isinstance(sets, list) and sets:
        return note(live, which=set(sets))
    return note(live, area=str(scene["area"]) if scene.get("area") else None)


def keep(home_id: uuid.UUID, user_id: uuid.UUID, boxes: dict[uuid.UUID, Before]) -> str | None:
    """A token for putting these back, or None when there's nothing to."""
    boxes = {b: was for b, was in boxes.items() if was}
    if not boxes:
        return None
    now = time.monotonic()
    for token in [t for t, k in _kept.items() if now - k.at > KEEP_S]:
        _kept.pop(token, None)
    while len(_kept) >= MAX_KEPT:
        _kept.pop(next(iter(_kept)))
    token = secrets.token_urlsafe(12)
    _kept[token] = Kept(home_id, user_id, boxes)
    return token


def take(token: str, home_id: uuid.UUID, user_id: uuid.UUID) -> Kept | None:
    """What a token is for: once, and only for the person it was given to."""
    kept = _kept.get(token)
    if kept is None or kept.home_id != home_id or kept.user_id != user_id or time.monotonic() - kept.at > KEEP_S:
        return None
    return _kept.pop(token)


def step_back(was: dict[str, Any], now: dict[str, Any]) -> tuple[str, Any] | None:
    """``(action, value)`` that puts one thing back, or None if it's as it was."""
    wx, nx = was.get("x") or {}, now.get("x") or {}
    if was["state"] == "off":
        return None if now.get("state") == "off" else ("turn_off", None)
    if was["domain"] == "fan" and isinstance(wx.get("pct"), (int, float)) and wx["pct"] > 0:
        return None if now.get("state") == "on" and nx.get("pct") == wx["pct"] else ("speed", int(wx["pct"]))
    if was["domain"] == "light":
        # A light in a white mode also reports a colour: its warmth is the truth.
        look = {"k": int(wx["k"])} if wx.get("k") else {"rgb": wx["rgb"]} if wx.get("rgb") else {}
        value = {**({"bri": max(1, int(was["bri"]))} if isinstance(was.get("bri"), int) else {}), **look}
        same = now.get("state") == "on" and now.get("bri") == was.get("bri") and nx.get("k") == wx.get("k") and nx.get("rgb") == wx.get("rgb")
        if same:
            return None
        return ("set", value) if value else ("turn_on", None)
    return None if now.get("state") == "on" else ("turn_on", None)


async def put_back(kept: Kept) -> tuple[int, int]:
    """``(put back, wouldn't go)``. Holds no database connection."""
    asks = []
    for box_id, was in kept.boxes.items():
        live = relay.link(box_id)
        if live is None or not live.got_snapshot or live.home_id != kept.home_id:
            asks.extend(_nothing() for _ in was)
            continue
        for eid, before in was.items():
            now = live.entities.get(eid)
            step = step_back(before, now) if now is not None and undoable(before) and not relay.entrance(now) else None
            if step is not None:
                asks.append(relay.request(box_id, "do", {"entity": eid, "action": step[0], "value": step[1]}))
    done = await asyncio.gather(*asks, return_exceptions=True)
    failed = sum(isinstance(d, BaseException) for d in done)
    return len(done) - failed, failed


async def _nothing() -> None:
    raise relay.BoxOffline()
