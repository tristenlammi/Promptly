"""Talking to one Home Assistant that belongs to the person who connected it.

Promptly's screens are a dashboard for it. This reads what it has (over its
WebSocket interface) and switches the devices somebody asks for, and that is
all it can do: every message to it goes through :meth:`HomeAssistant._may`,
which lets through a short list of questions that only read, the switching of
named devices, playing music, and what one device said before now
(``history.py``). Nothing in it is ever added, removed,
renamed, moved or set up. Rooms and names are Home Assistant's own, and a
change made there shows here without a restart. Nothing it asks needs an
administrator's token.

``connection.py`` keeps one of these running for each home and hands what it
says to ``relay.py``, which checks it, keeps it and shows it.

**Trying things on a real house.** ``HOME_ONLY_ENTITIES`` (a developer's
setting, an environment variable) names the only devices that may be
switched, with commas between; ``none`` or empty is nothing at all. Not set,
which is how Promptly normally runs, there is no such limit. Reading stays.

**Music by name** is Home Assistant's own Music Assistant integration, when
it has it: its actions search, and play to its players
(https://www.home-assistant.io/integrations/music_assistant/).
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import logging
import os
import random
import re
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Iterable
from datetime import datetime
from typing import Any

import aiohttp

from . import history

logger = logging.getLogger("promptly.home.ha")

# Kinds of thing Promptly has controls for. Anything else a brand brings is
# still shown, with its name and what it says (``shown``), unless it's one of
# Home Assistant's own odds and ends (``HIDDEN``).
SHOWN = {"light", "switch", "input_boolean", "fan", "sensor", "binary_sensor", "climate", "cover", "lock", "media_player", "vacuum", "scene", "humidifier", "remote", "valve"}
HIDDEN = {
    "automation", "script", "person", "zone", "sun", "update", "tts", "stt", "conversation", "notify", "device_tracker", "weather",
    "calendar", "todo", "camera", "image", "event", "button", "number", "select", "text", "date", "time", "datetime",
    "input_number", "input_select", "input_text", "input_datetime", "input_button", "timer", "counter", "schedule", "tag",
    "wake_word", "assist_satellite", "ai_task", "geo_location", "image_processing", "homeassistant", "group", "persistent_notification",
}


def shown(domain: str) -> bool:
    return bool(domain) and domain not in HIDDEN


# What each kind of device can be asked to do -> the Home Assistant service.
SERVICES: dict[tuple[str, str], tuple[str, str]] = {
    ("fan", "speed"): ("fan", "set_percentage"),
    ("cover", "open"): ("cover", "open_cover"),
    ("cover", "close"): ("cover", "close_cover"),
    ("cover", "stop"): ("cover", "stop_cover"),
    ("cover", "position"): ("cover", "set_cover_position"),
    ("climate", "temperature"): ("climate", "set_temperature"),
    ("climate", "mode"): ("climate", "set_hvac_mode"),
    ("climate", "fan"): ("climate", "set_fan_mode"),
    ("media_player", "play"): ("media_player", "media_play"),
    ("media_player", "pause"): ("media_player", "media_pause"),
    ("media_player", "next"): ("media_player", "media_next_track"),
    ("media_player", "prev"): ("media_player", "media_previous_track"),
    ("media_player", "stop"): ("media_player", "media_stop"),
    ("media_player", "volume"): ("media_player", "volume_set"),
    ("media_player", "mute"): ("media_player", "volume_mute"),
    ("media_player", "source"): ("media_player", "select_source"),
    ("media_player", "turn_on"): ("media_player", "turn_on"),
    ("media_player", "turn_off"): ("media_player", "turn_off"),
    ("media_player", "join"): ("media_player", "join"),
    ("media_player", "unjoin"): ("media_player", "unjoin"),
    # A numbered favourite saved on the speaker in its maker's app.
    ("media_player", "preset"): ("media_player", "play_media"),
    ("fan", "oscillate"): ("fan", "oscillate"),
    ("vacuum", "start"): ("vacuum", "start"),
    ("vacuum", "pause"): ("vacuum", "pause"),
    ("vacuum", "stop"): ("vacuum", "stop"),
    ("vacuum", "dock"): ("vacuum", "return_to_base"),
    ("vacuum", "locate"): ("vacuum", "locate"),
    ("scene", "run"): ("scene", "turn_on"),
    ("valve", "open"): ("valve", "open_valve"),
    ("valve", "close"): ("valve", "close_valve"),
    ("lock", "lock"): ("lock", "lock"),
    ("lock", "unlock"): ("lock", "unlock"),
    ("light", "set"): ("light", "turn_on"),
}
# Every service that switches a device, and nothing else Home Assistant can do.
DEVICE_SERVICES = frozenset(SERVICES.values()) | {("homeassistant", a) for a in ("turn_on", "turn_off", "toggle")} | {("light", "turn_on"), ("light", "turn_off"), ("climate", "turn_on"), ("climate", "turn_off")}
ON_OFF = {"light", "switch", "input_boolean", "fan", "humidifier", "remote"}
# What a device says it can do (Home Assistant's ``supported_features`` bits),
# in our words. The page draws only these; the server refuses the rest.
CAN: dict[str, tuple[tuple[int, str], ...]] = {
    "media_player": ((1, "pause"), (4, "vol"), (8, "mute"), (16, "prev"), (32, "next"), (128, "on"), (256, "off"), (2048, "src"), (4096, "stop"), (16384, "play"), (524288, "group")),
    "climate": ((1, "temp"), (8, "fan"), (128, "off"), (256, "on")),
    "cover": ((1, "open"), (2, "close"), (4, "pos"), (8, "stop")),
    "fan": ((1, "speed"), (2, "osc")),
    "vacuum": ((4, "pause"), (8, "stop"), (16, "dock"), (512, "locate"), (8192, "start")),
}
# Brands whose speakers keep numbered favourites that can be started by number.
PRESET_BRANDS = {"wiim"}
# With nothing remembered and no word from the device, the mode to start in.
MODE_ORDER = ("auto", "heat_cool", "cool", "heat", "fan_only", "dry")


def extras(domain: str, attrs: dict[str, Any]) -> dict[str, Any]:
    """What a device's controls need beyond on and off."""

    def num(key: str) -> float | None:
        v = attrs.get(key)
        return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None

    x: dict[str, Any] = {}
    if domain == "light":
        modes = [m for m in attrs.get("supported_color_modes") or [] if isinstance(m, str)]
        if modes:
            x["modes"] = modes
        for ours, theirs in (("k", "color_temp_kelvin"), ("kmin", "min_color_temp_kelvin"), ("kmax", "max_color_temp_kelvin")):
            if num(theirs) is not None:
                x[ours] = num(theirs)
        rgb = attrs.get("rgb_color")
        if isinstance(rgb, (list, tuple)) and len(rgb) == 3:
            x["rgb"] = [int(c) for c in rgb]
    elif domain == "fan":
        if num("percentage") is not None:
            x["pct"] = num("percentage")
        if isinstance(attrs.get("oscillating"), bool):
            x["osc"] = attrs["oscillating"]
    elif domain == "cover" and num("current_position") is not None:
        x["pos"] = num("current_position")
    elif domain == "climate":
        for ours, theirs in (("target", "temperature"), ("cur", "current_temperature"), ("min", "min_temp"), ("max", "max_temp"), ("step", "target_temp_step"), ("hum", "current_humidity")):
            if num(theirs) is not None:
                x[ours] = num(theirs)
        modes = [m for m in attrs.get("hvac_modes") or [] if isinstance(m, str)]
        if modes:
            x["modes"] = modes
        fans = [m for m in attrs.get("fan_modes") or [] if isinstance(m, str)]
        if fans:
            x["fans"] = fans[:16]
        if isinstance(attrs.get("fan_mode"), str):
            x["fan"] = attrs["fan_mode"]
        # What it's doing right now (heating, cooling, idle), which isn't its mode.
        if isinstance(attrs.get("hvac_action"), str):
            x["act"] = attrs["hvac_action"]
    elif domain == "media_player":
        if num("volume_level") is not None:
            x["vol"] = round(num("volume_level") * 100)
        for ours, theirs in (("title", "media_title"), ("artist", "media_artist"), ("src", "source")):
            if isinstance(attrs.get(theirs), str) and attrs[theirs]:
                x[ours] = attrs[theirs]
        if isinstance(attrs.get("is_volume_muted"), bool):
            x["muted"] = attrs["is_volume_muted"]
        srcs = [m for m in attrs.get("source_list") or [] if isinstance(m, str)]
        if srcs:
            x["srcs"] = srcs[:40]
        members = [m for m in attrs.get("group_members") or [] if isinstance(m, str)]
        if members:
            x["members"] = members[:32]
        if isinstance(attrs.get("entity_picture"), str) and attrs["entity_picture"]:
            # Changes when the picture does; the picture itself is fetched on its own (op "art").
            x["art"] = hashlib.sha1(attrs["entity_picture"].encode()).hexdigest()[:12]
    elif domain == "vacuum" and num("battery_level") is not None:
        x["bat"] = num("battery_level")
    elif domain == "scene" and isinstance(attrs.get("entity_id"), (list, tuple)):
        # What it sets, so it can be undone (a brand's own scenes don't say).
        sets = [str(i) for i in attrs["entity_id"] if isinstance(i, str)]
        if sets:
            x["sets"] = sets[:60]
    can = can_of(domain, attrs)
    if can is not None:
        x["can"] = can
    return x


def can_of(domain: str, attrs: dict[str, Any]) -> list[str] | None:
    """What this device says it can do, or None for a kind with nothing to say."""
    table = CAN.get(domain)
    if table is None:
        return None
    bits = attrs.get("supported_features")
    bits = bits if isinstance(bits, int) and not isinstance(bits, bool) else 0
    return [name for bit, name in table if bits & bit]


def zones_of(climates: dict[str, tuple[str, list[str]]]) -> dict[str, dict[str, Any]]:
    """Ducted air con comes as one unit and a "thermostat" per zone (a zone
    only opens and closes, so its modes are just off and fan). Which is
    which, so the page shows zones under their unit and not as six air
    conditioners. ``climates`` is entity -> (set-up it came with, its modes);
    out is entity -> {"sys": the unit it belongs to, "zone": True}, and the
    unit itself -> {"sys": itself}."""
    by_entry: dict[str, list[str]] = {}
    for eid, (entry, _modes) in climates.items():
        if entry:
            by_entry.setdefault(entry, []).append(eid)
    out: dict[str, dict[str, Any]] = {}
    for ids in by_entry.values():
        if len(ids) < 2:
            continue
        ons = {eid: {m for m in climates[eid][1] if m != "off"} for eid in ids}
        units = sorted(eid for eid in ids if not ons[eid] <= {"fan_only"})
        zones = sorted(eid for eid in ids if ons[eid] <= {"fan_only"})
        if len(units) != 1 or not zones:
            continue  # two units, or nothing that's plainly a zone: leave them as they are
        out[units[0]] = {"sys": units[0]}
        for z in zones:
            out[z] = {"sys": units[0], "zone": True}
    return out


def climate_on(modes: list[str], last: str | None) -> tuple[str, str, dict[str, Any]]:
    """Turning air con on is "the way it was", not "the first mode it has":
    Home Assistant's own turn-on, where a brand hasn't written its own
    (AirTouch 5 hasn't), picks heat before cool. So: the mode it was last on
    in; with nothing remembered, the one that lets the unit decide."""
    ons = [m for m in modes if m != "off"]
    if last in ons:
        return ("climate", "set_hvac_mode", {"hvac_mode": last})
    for m in MODE_ORDER:
        if m in ons:
            return ("climate", "set_hvac_mode", {"hvac_mode": m})
    if ons:
        return ("climate", "set_hvac_mode", {"hvac_mode": ons[0]})
    return ("climate", "turn_on", {})


def brand_group(domain: str, attrs: dict[str, Any]) -> dict[str, Any] | None:
    """A brand's own "room" or "zone" of lights (Hue's grouped lights), or a
    light group made in Home Assistant: one switch for several lights. It
    isn't a device anyone has, so it gets no tile; Promptly's own rooms use
    it under the hood to turn a room's lights on and off in one go."""
    if domain != "light":
        return None
    members = attrs.get("entity_id")
    if attrs.get("is_hue_group") is True or isinstance(members, (list, tuple)):
        return {"members": sorted(str(m) for m in members or [] if isinstance(m, str)), "kind": str(attrs.get("hue_type") or "group")}
    return None


def speaker_group(attrs: dict[str, Any], model: str | None) -> bool:
    """Several speakers that play as one ("Downstairs Speakers"): kept, since
    it's something to play to, and marked as a group."""
    return isinstance(attrs.get("entity_id"), (list, tuple)) or (model or "").strip().lower() == "google cast group"


def lights_target(lights: list[str], groups: dict[str, dict[str, Any]]) -> list[str]:
    """What to switch for "all the lights in this room": the brand's own
    group when it is exactly these lights (one command, they change
    together), otherwise each light."""
    want = set(lights)
    for gid, g in sorted(groups.items()):
        if want and set(g.get("members") or []) == want:
            return [gid]
    return sorted(lights)


def lights_to_dim(entities: dict[str, dict[str, Any]], among: Iterable[str]) -> list[str]:
    """Which of a room's lights a new brightness is for: the ones that are
    on (dimming a room doesn't light its dark corners), or, with none on,
    all of them."""
    want = set(among)
    here = {eid: e for eid, e in entities.items() if eid in want and e["domain"] == "light" and e.get("state") != "unavailable"}
    return [eid for eid, e in here.items() if e.get("state") == "on"] or list(here)


# How long after Home Assistant starts a "last changed" only means "started".
SETTLING_S = 120


def stamp(raw: Any) -> float:
    """Home Assistant's time ("2026-12-28T07:01:02.345+00:00") in seconds; 0 when there is none."""
    try:
        return datetime.fromisoformat(str(raw).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


def newest(state: dict[str, Any]) -> float:
    """When Home Assistant last wrote this state."""
    return stamp(state.get("last_updated") or state.get("last_changed"))


def changed_at(raw: Any, floor: float) -> int:
    """When a device last changed, in seconds, or 0 when that isn't known:
    every device "changes" when Home Assistant starts (``floor``)."""
    at = stamp(raw)
    return int(at) if at and at - floor >= SETTLING_S else 0


def entrance(entity_id: str, attrs: dict[str, Any]) -> bool:
    """A lock, an alarm, a garage door, a gate: the server's ``relay.entrance``."""
    domain = entity_id.split(".", 1)[0]
    return domain in ("lock", "alarm_control_panel") or (domain == "cover" and attrs.get("device_class") in ("garage", "door", "gate"))


def scene_opens(attrs: dict[str, Any], entry: str, doors: dict[str, str], members: dict[str, list[str]] | None = None) -> bool:
    """Whether a scene could unlock or open something. One of Home
    Assistant's own says what it sets. A brand's doesn't: it could when that
    brand also brought a lock or an entrance."""
    sets = attrs.get("entity_id")
    if isinstance(sets, (list, tuple)) and sets:
        return any(i in doors or i.startswith(("lock.", "alarm_control_panel.")) for i in everything_in((str(i) for i in sets), members or {}))
    return bool(entry) and entry in doors.values()


def everything_in(ids: Iterable[str], members: dict[str, list[str]]) -> list[str]:
    """These, and what's in the ones that are groups, and in those."""
    out: dict[str, None] = {}
    left = list(ids)
    while left:
        eid = left.pop(0)
        if eid not in out:
            out[eid] = None
            left.extend(members.get(eid) or [])
    return list(out)


def groups_in(states: Iterable[dict[str, Any]]) -> dict[str, list[str]]:
    """Everything that is several others in one ("All garage doors", a switch
    group), and what's in it. Not scenes: they set things, and aren't them."""
    out: dict[str, list[str]] = {}
    for s in states:
        eid, inside = str(s.get("entity_id") or ""), (s.get("attributes") or {}).get("entity_id")
        if isinstance(inside, (list, tuple)) and not eid.startswith("scene."):
            out[eid] = [str(i) for i in inside if isinstance(i, str)]
    return out


def service_for(domain: str, action: str, value: Any, x: dict[str, Any] | None = None, last: str | None = None) -> tuple[str, str, dict[str, Any]] | None:
    """``(domain, service, data)`` for one of our actions, or None. ``x`` is
    the device's extras and ``last`` the mode an air con was last on in."""
    if domain == "climate" and action in ("turn_on", "turn_off"):
        modes = list((x or {}).get("modes") or [])
        if action == "turn_off":
            return ("climate", "set_hvac_mode", {"hvac_mode": "off"}) if "off" in modes else ("climate", "turn_off", {})
        return climate_on(modes, last)
    if action in ("turn_on", "turn_off", "toggle") and (domain, action) not in SERVICES:
        return ("homeassistant", action, {}) if domain in ON_OFF else None
    call = SERVICES.get((domain, action))
    if call is None:
        return None
    data: dict[str, Any] = {}
    if (domain, action) == ("light", "set") and isinstance(value, dict):
        if "bri" in value:
            data["brightness_pct"] = value["bri"]
        if "k" in value:
            data["color_temp_kelvin"] = value["k"]
        if "rgb" in value:
            data["rgb_color"] = value["rgb"]
    elif action == "speed":
        data["percentage"] = value
    elif action == "position":
        data["position"] = value
    elif action == "temperature":
        data["temperature"] = value
    elif action == "mode":
        data["hvac_mode"] = value
    elif action == "volume":
        data["volume_level"] = round(float(value) / 100, 2)
    elif action == "mute":
        data["is_volume_muted"] = bool(value)
    elif action == "source":
        data["source"] = value
    elif action == "preset":
        # WiiM: "media_player.play_media with a numeric preset ID" (its Home Assistant page).
        data["media_content_type"] = "music"
        data["media_content_id"] = str(int(value))
    elif action == "fan":
        data["fan_mode"] = value
    elif action == "oscillate":
        data["oscillating"] = bool(value)
    elif action == "join":
        data["group_members"] = [str(m) for m in value or []]
    return (call[0], call[1], data)


def ident_key(v: Any) -> str:
    """An id as two programs might each write it: case, "uuid:" and
    punctuation don't count."""
    text = str(v or "").strip().lower()
    for lead in ("wiim_", "uuid:", "urn:"):
        if text.startswith(lead):
            text = text[len(lead):]
    return re.sub(r"[^a-z0-9]", "", text)


def name_key(v: Any) -> str:
    return re.sub(r"[^a-z0-9]+", " ", str(v or "").lower()).strip()


ART_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}
ART_MAX = 300 * 1024
# Home Assistant's own housekeeping, which isn't a device in anyone's home.
NOT_DEVICES = {"sun", "backup", "hassio", "update", "analytics", "cloud", "person", "zone", "shopping_list", "tts", "stt"}
MAX_SAID = 64 * 1024 * 1024  # one message from Home Assistant (a big house's whole state)

NOT_OURS = "Promptly doesn't change anything in Home Assistant. Do that there, and it shows here."
ONLY_THESE = "This copy of Promptly is for testing: it can't switch that device."
AWAY = "Home Assistant isn't answering right now."
NO_LIGHTS = "There are no lights in that room."
NO_MUSIC = "To play music by name, add the Music Assistant integration in Home Assistant. Play, pause and volume work without it."

# The questions that only read.
READS = frozenset({
    "get_states", "subscribe_events",
    "config/area_registry/list", "config/device_registry/list", "config/entity_registry/list",
})
# …and the two that ask about one device's past (``history.py``), with all they may say.
PAST = {
    "history/history_during_period": ("entity_ids", {"start_time", "end_time", "minimal_response", "no_attributes", "significant_changes_only"}),
    "recorder/statistics_during_period": ("statistic_ids", {"start_time", "end_time", "period", "types"}),
}
PAST_DAYS = 32
MUSIC = "music_assistant"
MUSIC_READS = {(MUSIC, "search"), (MUSIC, "get_library")}
MUSIC_PLAY = (MUSIC, "play_media")
PLURAL = {"artist": "artists", "album": "albums", "track": "tracks", "playlist": "playlists", "radio": "radio"}


def only_entities() -> frozenset[str] | None:
    """``HOME_ONLY_ENTITIES``: the only devices that may be switched, or None
    for no limit. Set but empty is a limit too: nothing may be."""
    raw = os.environ.get("HOME_ONLY_ENTITIES")
    if raw is None:
        return None
    return frozenset(i for i in re.split(r"[\s,;]+", raw.strip().lower()) if re.fullmatch(r"[a-z0-9_]+\.[a-z0-9_]+", i))


def backoff(attempt: int) -> float:
    """2 s, 4 s … capped at a minute, with jitter."""
    return min(60.0, 2.0 ** min(attempt, 6)) * (0.7 + random.random() * 0.6)


# ------------------------------------------------------------------ what is one thing


def standing_for(members: dict[str, list[str]], skip: set[str], here: set[str]) -> set[str]:
    """Groups of lights that are the light: everything in them is hidden
    (Home Assistant's "Hide members"), so the group is all there is to see.
    One light in two such groups is shown by the smaller."""
    out: set[str] = set()
    covered: set[str] = set()
    groups = [g for g in members if g.startswith("light.") and g not in skip and members[g]]
    for g in sorted(groups, key=lambda g: (len(members[g]), g)):
        single = {i for i in everything_in(members[g], members) if i != g and i not in members}
        if single and not single & covered and not any(i in here and i not in skip for i in single):
            out.add(g)
            covered |= single
    return out


def speaker_ids(device: dict[str, Any], entry: dict[str, Any]) -> set[str]:
    """What tells one speaker from another: the ids and network cards Home
    Assistant's lists give it."""
    pairs = [*(device.get("identifiers") or []), *(device.get("connections") or [])]
    ids = {ident_key(p[1]) for p in pairs if isinstance(p, (list, tuple)) and len(p) == 2}
    ids.add(ident_key(entry.get("unique_id")))
    return {i for i in ids if len(i) >= 8}


# Ways to reach a speaker that aren't its maker's own.
GENERIC = {"cast": 1, "dlna_dmr": 2, "homekit_controller": 2, MUSIC: 3}


def same_speakers(players: dict[str, dict[str, Any]]) -> tuple[set[str], dict[str, str]]:
    """One speaker often comes several times: from its maker, through Cast,
    from Music Assistant. Out: the ones not to show, and for each shown one
    Music Assistant's player for it. They are the same when Home Assistant
    says they are one device, or when they carry the same id; never because
    of a name. ``players``: entity -> dev, ids, platform, hidden, can (how
    much it can do)."""
    left = sorted(players)
    hide: set[str] = set()
    music_of: dict[str, str] = {}
    while left:
        same = [left.pop(0)]
        for one in same:  # (grows as it goes: a twin's twin is one too)
            more = [o for o in left if (players[o]["dev"] and players[o]["dev"] == players[one]["dev"]) or players[o]["ids"] & players[one]["ids"]]
            same += more
            left = [o for o in left if o not in more]
        ours = [i for i in same if players[i]["platform"] == MUSIC]
        seen = [i for i in same if not players[i]["hidden"]]
        if not seen:
            continue
        best = min(seen, key=lambda i: (GENERIC.get(players[i]["platform"], 0), -players[i]["can"], i))
        # An amplifier with two zones is one device and two speakers: both stay.
        shown_ones = [i for i in seen if players[i]["platform"] == players[best]["platform"]]
        if best not in ours and len(shown_ones) > 1:
            # Which zone Music Assistant's is can't be told, so it stays one of its own.
            hide |= {i for i in seen if i not in shown_ones and i not in ours}
            music_of.update({i: i for i in ours if i in seen})
            continue
        hide |= {i for i in same if i not in shown_ones}
        if ours:
            music_of.update({i: i if i in ours else ours[0] for i in shown_ones})
    return hide, music_of


# ------------------------------------------------------------------ music


def shape_music(found: Any, kinds: list[str], limit: int) -> list[dict[str, Any]]:
    """What Music Assistant found, as a short plain list."""
    out: list[dict[str, Any]] = []
    for kind in kinds:
        items = found.get(PLURAL[kind]) if isinstance(found, dict) else None
        for item in (items if isinstance(items, list) else [])[:limit]:
            if not isinstance(item, dict) or not item.get("uri") or not item.get("name"):
                continue
            one: dict[str, Any] = {"uri": str(item["uri"]), "kind": kind, "name": str(item["name"]).strip()[:120]}
            artists = [str(a["name"]) for a in item.get("artists") or [] if isinstance(a, dict) and a.get("name")]
            if artists:
                one["artist"] = ", ".join(artists[:3])[:120]
            album = item.get("album")
            if isinstance(album, dict) and album.get("name"):
                one["album"] = str(album["name"])[:120]
            if item.get("version"):
                one["version"] = str(item["version"])[:60]
            out.append(one)
    return out


# ------------------------------------------------------------------ Home Assistant


class Refused(Exception):
    """Home Assistant doesn't take the token."""


class Away(RuntimeError):
    """It isn't answering."""


class HomeAssistant:
    """One connection, kept up until its task is cancelled."""

    def __init__(
        self,
        session: aiohttp.ClientSession,
        base: str,
        token: str,
        *,
        before: Callable[[], Awaitable[None]] | None = None,
        after: Callable[[Exception | None], None] | None = None,
        modes: dict[str, str] | None = None,
    ) -> None:
        """``before`` is asked ahead of each attempt to reach it, and raises
        when it may not be. ``after`` is told how that went. ``modes``: what
        each air con was last on in."""
        self.session, self.base, self._token = session, base, token
        self._before, self._after = before, after
        self.ws: aiohttp.ClientWebSocketResponse | None = None
        self.ready = asyncio.Event()  # connected, and everything read
        self._id = 0
        self._waiting: dict[int, asyncio.Future] = {}
        self.entities: dict[str, dict[str, Any]] = {}
        self.areas: list[dict[str, str]] = []
        # What there is to pass on: ("all", None), ("state", id), ("gone", id), ("down", None).
        self.changes: asyncio.Queue[tuple[str, str | None]] = asyncio.Queue()
        self._one_load = asyncio.Lock()
        self._since: dict[str, dict[str, Any] | None] | None = None  # what changed while everything is being read
        self._reading: asyncio.Task[None] | None = None
        self._again = False
        self._area_of: dict[str, str] = {}
        self._device_of: dict[str, str] = {}
        self._entry_of: dict[str, str] = {}  # entity -> the set-up it came with
        self._model_of: dict[str, str] = {}
        self._names: dict[str, str] = {}
        self._skip: set[str] = set()
        self._quiet: set[str] = set()  # diagnostics: only batteries, and what a room is measured by, are passed on
        self._gauges: set[str] = set()  # what the rooms' own settings say measures them
        self._stands: set[str] = set()  # groups that are the light (their members are hidden)
        self._presets: set[str] = set()  # speakers with numbered favourites
        self._zones: dict[str, dict[str, Any]] = {}
        self._doors: dict[str, str] = {}  # locks, alarms, garage doors and gates -> the set-up each came with
        self._floor = 0.0  # when Home Assistant started, near enough (see changed_at)
        self.members: dict[str, list[str]] = {}  # a group of things -> what's in it
        self.groups: dict[str, dict[str, Any]] = {}  # groups of lights: switched together, never shown
        self.music_of: dict[str, str] = {}  # speaker -> Music Assistant's player for it
        self._modes = dict(modes or {})

    # -- what may be asked of it

    def _may(self, msg: dict[str, Any]) -> None:
        """Everything sent to Home Assistant comes through here. Raises for
        whatever isn't a question that only reads, or switching or playing
        to devices that are named one by one."""
        kind = msg.get("type")
        if kind in READS or self._past(msg):
            return
        only = only_entities()
        no = RuntimeError(NOT_OURS if only is None else ONLY_THESE)
        if kind != "call_service":
            raise no
        call = (str(msg.get("domain")), str(msg.get("service")))
        data = msg.get("service_data") or {}
        if call in MUSIC_READS and msg.get("return_response") is True and "target" not in msg:
            return
        target = msg.get("target") or {}
        ids = target.get("entity_id")
        ids = [ids] if isinstance(ids, str) else list(ids) if isinstance(ids, (list, tuple)) else []
        # Only named devices: never a whole room, a label or "all", and none slipped in beside them.
        plain = bool(ids) and set(target) == {"entity_id"} and not {"entity_id", "device_id", "area_id", "floor_id", "label_id"} & set(data)
        known = self.music_of.values() if call == MUSIC_PLAY else (*self.entities, *self.groups)
        if (call not in DEVICE_SERVICES and call != MUSIC_PLAY) or not plain or not set(ids) <= set(known):
            raise no
        if only is not None and any(i not in only or i.startswith("scene.") for i in (*ids, *(data.get("group_members") or []))):
            raise no

    def _past(self, msg: dict[str, Any]) -> bool:
        """A question about the past of one device this home shows, no
        further back than a month."""
        which, may = PAST.get(str(msg.get("type")), ("", set()))
        ids = msg.get(which)
        if not which or not isinstance(ids, list) or len(ids) != 1 or ids[0] not in self.entities or not set(msg) <= {"type", which, *may}:
            return False
        try:
            start = datetime.fromisoformat(str(msg.get("start_time")))
        except ValueError:
            return False
        return start.tzinfo is not None and start.timestamp() > time.time() - PAST_DAYS * 86400

    async def ask(self, msg: dict[str, Any], timeout: float = 15.0) -> Any:
        self._may(msg)
        if self.ws is None or self.ws.closed:
            raise Away(AWAY)
        self._id += 1
        rid = self._id
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._waiting[rid] = fut
        try:
            await self.ws.send_json({"id": rid, **msg})
            answer = await asyncio.wait_for(fut, timeout=timeout)
        except (ConnectionError, asyncio.TimeoutError) as e:
            raise Away(AWAY) from e
        finally:
            self._waiting.pop(rid, None)
        if not answer.get("success"):
            raise RuntimeError(str((answer.get("error") or {}).get("message") or "Home Assistant said no.")[:200])
        return answer.get("result")

    async def call(self, domain: str, service: str, data: dict[str, Any], entities: str | list[str], timeout: float = 15.0) -> None:
        await self.ask({"type": "call_service", "domain": domain, "service": service, "service_data": data, "target": {"entity_id": entities}}, timeout)

    # -- staying connected

    async def run(self) -> None:
        attempt = 0
        while True:
            try:
                if self._before is not None:
                    await self._before()
                async with self.session.ws_connect(self.base.replace("http", "ws", 1) + "/api/websocket", heartbeat=30, max_msg_size=MAX_SAID) as ws:
                    await sign_in(ws, self._token)
                    self.ws = ws
                    reader = asyncio.create_task(self._read(ws))
                    try:
                        # Listening before looking, so nothing that changes in between is missed.
                        for event in ("state_changed", "area_registry_updated", "entity_registry_updated", "device_registry_updated"):
                            await self.ask({"type": "subscribe_events", "event_type": event})
                        await self._load()
                        self.ready.set()
                        attempt = 0
                        if self._after is not None:
                            self._after(None)
                        await reader
                    finally:
                        reader.cancel()
            except asyncio.CancelledError:
                raise
            except Exception as e:  # noqa: BLE001 - every kind of "not there"
                # What kind, and never what it said: that can hold the address.
                logger.info("a Home Assistant can't be reached: %s", type(e).__name__)
                if self._after is not None:
                    self._after(e)
            self.ws = None
            if self.ready.is_set():
                self.ready.clear()
                self.changes.put_nowait(("down", None))
            for fut in self._waiting.values():
                if not fut.done():
                    fut.set_exception(Away(AWAY))
            attempt += 1
            await asyncio.sleep(backoff(attempt))

    async def _read(self, ws: aiohttp.ClientWebSocketResponse) -> None:
        async for frame in ws:
            if frame.type != aiohttp.WSMsgType.TEXT:
                continue
            msg = json.loads(frame.data)
            if msg.get("type") == "result":
                fut = self._waiting.get(msg.get("id"))
                if fut is not None and not fut.done():
                    fut.set_result(msg)
            elif msg.get("type") == "event":
                self._event(msg.get("event") or {})

    def _event(self, event: dict[str, Any]) -> None:
        if event.get("event_type") != "state_changed":
            # Rooms, names or devices changed: read it all again, once things settle.
            self._again = True
            if self._reading is None or self._reading.done():
                self._reading = asyncio.create_task(self._read_again())
            return
        data = event.get("data") or {}
        eid = str(data.get("entity_id") or "")
        new = data.get("new_state")
        if self._since is not None:
            self._since[eid] = new
        if new is None:
            self.groups.pop(eid, None)
            if self.entities.pop(eid, None) is not None:
                self.changes.put_nowait(("gone", eid))
            return
        entity = self._entity(new)
        if entity is not None and self.entities.get(eid) != entity:
            self.entities[eid] = entity
            self.changes.put_nowait(("state", eid))

    async def _read_again(self) -> None:
        while self._again:
            await asyncio.sleep(1.5)
            self._again = False
            try:
                await self._load()
            except Exception as e:  # noqa: BLE001 - it went away; it's all read when it's back
                logger.info("reading a Home Assistant again: %s", type(e).__name__)

    async def _states(self) -> list[dict[str, Any]]:
        """Every state it has now. What changed while the answer was on its
        way has been heard already, and the newest word on each one wins."""
        self._since = {}
        try:
            states = {str(s.get("entity_id")): s for s in await self.ask({"type": "get_states"}, timeout=40) or []}
            for eid, new in self._since.items():
                if new is None:
                    states.pop(eid, None)
                elif eid not in states or newest(new) >= newest(states[eid]):
                    states[eid] = new
            return list(states.values())
        finally:
            self._since = None

    async def _load(self) -> None:
        """Everything it has."""
        async with self._one_load:
            areas = await self.ask({"type": "config/area_registry/list"}) or []
            devices = {d["id"]: d for d in await self.ask({"type": "config/device_registry/list"}) or []}
            registry = await self.ask({"type": "config/entity_registry/list"}) or []
            self._sort_out(areas, devices, registry, await self._states())

    def _sort_out(self, areas: list[dict[str, Any]], devices: dict[str, dict[str, Any]], registry: list[dict[str, Any]], states: list[dict[str, Any]]) -> None:
        """What's a device, which room it's in, and what belongs together."""
        here = {str(s.get("entity_id")): s.get("attributes") or {} for s in states}
        self.areas = []
        for a in areas:
            room = {"id": a["area_id"], "name": a["name"]}
            for ours, theirs in (("temp", "temperature_entity_id"), ("hum", "humidity_entity_id")):
                if a.get(theirs):
                    room[ours] = str(a[theirs])
            self.areas.append(room)
        self._gauges = {r[k] for r in self.areas for k in ("temp", "hum") if k in r}
        self._model_of = {i: str(d.get("model") or "") for i, d in devices.items()}
        self._area_of, self._device_of, self._entry_of, self._names = {}, {}, {}, {}
        self._skip, self._quiet, self._presets, self.groups = set(), set(), set(), {}
        speakers: dict[str, dict[str, Any]] = {}
        for e in registry:
            eid = e["entity_id"]
            device = devices.get(e.get("device_id")) or {}
            hidden = bool(e.get("hidden_by") or e.get("disabled_by"))
            if e.get("device_id"):
                self._device_of[eid] = e["device_id"]
            if e.get("config_entry_id"):
                self._entry_of[eid] = e["config_entry_id"]
            if eid in self._gauges and (hidden or e.get("entity_category")):
                self._quiet.add(eid)  # somebody chose it for a room: passed on, and not a thing of its own
            elif hidden or e.get("entity_category") == "config" or e.get("platform") in NOT_DEVICES:
                self._skip.add(eid)
            elif e.get("entity_category") == "diagnostic":
                self._quiet.add(eid)
            area = e.get("area_id") or device.get("area_id")
            if area:
                self._area_of[eid] = area
            if e.get("name"):
                self._names[eid] = e["name"]
            if eid.startswith("media_player.") and eid in here:
                bits = here[eid].get("supported_features")
                speakers[eid] = {
                    "dev": str(e.get("device_id") or ""), "ids": speaker_ids(device, e), "platform": str(e.get("platform") or ""),
                    "hidden": eid in self._skip, "can": bits.bit_count() if isinstance(bits, int) else 0,
                }
                if e.get("platform") in PRESET_BRANDS:
                    self._presets.add(eid)
        twins, self.music_of = same_speakers(speakers)
        for speaker, player in self.music_of.items():
            if player in self._area_of:
                self._area_of.setdefault(speaker, self._area_of[player])
        self._skip |= twins
        self._zones = zones_of({
            eid: (self._entry_of.get(eid, ""), [m for m in attrs.get("hvac_modes") or [] if isinstance(m, str)])
            for eid, attrs in here.items()
            if eid.startswith("climate.") and eid not in self._skip
        })
        self._floor = min((t for t in (stamp(s.get("last_changed")) for s in states) if t), default=0.0)
        self.members = groups_in(states)
        self._stands = standing_for(self.members, self._skip, set(here))
        # (Hidden ones too: a scene or a group can still open them.)
        self._doors = {eid: self._entry_of.get(eid, "") for eid, attrs in here.items() if entrance(eid, attrs)}
        self.entities = {e["id"]: e for e in (self._entity(s) for s in states) if e is not None}
        self.changes.put_nowait(("all", None))

    def _entity(self, s: dict[str, Any]) -> dict[str, Any] | None:
        eid = str(s.get("entity_id") or "")
        domain = eid.split(".", 1)[0]
        if not shown(domain) or eid in self._skip:
            return None
        attrs = s.get("attributes") or {}
        battery = attrs.get("device_class") == "battery" and domain in ("sensor", "binary_sensor")
        if eid in self._quiet and not battery and eid not in self._gauges:
            return None
        group = brand_group(domain, attrs)
        if group is not None and eid not in self._stands:
            # Not a device: kept to switch a room's lights together.
            self.groups[eid] = {**group, "area": self._area_of.get(eid, "")}
            return None
        out: dict[str, Any] = {
            "id": eid,
            "domain": domain,
            "name": self._names.get(eid) or attrs.get("friendly_name") or eid,
            "state": str(s.get("state") or ""),
        }
        if eid in self._area_of:
            out["area"] = self._area_of[eid]
        if attrs.get("unit_of_measurement"):
            out["unit"] = str(attrs["unit_of_measurement"])
        if attrs.get("device_class"):
            out["cls"] = str(attrs["device_class"])
        if domain == "sensor" and attrs.get("state_class") in ("total", "total_increasing"):
            out["tot"] = True  # a meter: what it says is how much ever, and a graph shows how much when
        if domain == "light" and isinstance(attrs.get("brightness"), (int, float)):
            out["bri"] = round(attrs["brightness"] / 255 * 100)
        if battery or eid in self._quiet:
            out["aux"] = True  # worth knowing, and not a thing in the room
        device = self._device_of.get(eid)
        if device:
            out["dev"] = device
        if domain in ("switch", "cover", "scene") and self._entry_of.get(eid):
            out["by"] = self._entry_of[eid]  # so a scene of the brand that brought a door is known to be able to open it
        if domain == "media_player" and speaker_group(attrs, self._model_of.get(device or "")):
            out["grp"] = True
        at = changed_at(s.get("last_changed"), self._floor)
        if at:
            out["at"] = at
        x = extras(domain, attrs)
        if domain == "scene":
            x["opens"] = scene_opens(attrs, self._entry_of.get(eid, ""), self._doors, self.members)
        if x.get("sets") or (eid in self.members and domain in ("switch", "cover", "lock", "valve")):
            # All of it, through any groups: the server looks for doors in here.
            inside = everything_in(self.members.get(eid) or attrs.get("entity_id") or [], self.members)
            x["sets"] = inside[:200]
            if domain != "scene" and any(i in self._doors or i.startswith("lock.") for i in inside):
                x["opens"] = True  # "All garage doors" is a garage door
        if eid in self._presets and isinstance(x.get("can"), list):
            x["can"].append("preset")
        if eid in self.music_of and isinstance(x.get("can"), list):
            x["can"].append("music")
        if domain == "climate":
            x.update(self._zones.get(eid) or {})
            state = out["state"]
            if state not in ("off", "unavailable", "unknown", ""):
                self._modes[eid] = state
            last = self._modes.get(eid)
            if last:
                x["last"] = last
        if x:
            out["x"] = x
        return out

    async def news(self) -> AsyncIterator[dict[str, Any]]:
        """Everything the rest of Promptly should hear (``relay.hear``): the
        whole picture first, then changes, a few at a time."""

        def picture() -> dict[str, Any]:
            return {"t": "snapshot", "areas": self.areas, "entities": list(self.entities.values())}

        while True:
            await self.ready.wait()
            while not self.changes.empty():  # about to say it all anyway
                self.changes.get_nowait()
            yield picture()
            while True:
                batch = [await self.changes.get()]
                await asyncio.sleep(0.1)  # let a burst arrive
                while not self.changes.empty():
                    batch.append(self.changes.get_nowait())
                kinds = {k for k, _ in batch}
                if "down" in kinds:
                    yield {"t": "down"}
                    break
                if "all" in kinds:
                    yield picture()
                    continue
                for eid in dict.fromkeys(eid for _, eid in batch if eid):  # as each one is now
                    yield {"t": "state", "e": self.entities[eid]} if eid in self.entities else {"t": "gone", "id": eid}

    # -- what a person can ask for

    async def op(self, op: str, a: dict[str, Any]) -> Any:
        """One thing (``relay.request``). Plain data out; raises
        ``RuntimeError`` with words for the person."""
        if op == "do":
            return await self._do(str(a.get("entity") or ""), str(a.get("action") or ""), a.get("value"))
        if op == "art":
            return await self._art(str(a.get("entity") or ""))
        if op == "room.lights":
            # Which lights are the room's is the server's to say (somebody may have left some out).
            lights = [i for i in a.get("entities") or [] if (self.entities.get(i) or {}).get("domain") == "light"]
            if not lights or a.get("action") not in ("turn_on", "turn_off"):
                raise RuntimeError(NO_LIGHTS)
            return await self.call("light", str(a["action"]), {}, lights_target(lights, self.groups))
        if op == "room.dim":
            lights = lights_to_dim(self.entities, a.get("entities") or [])
            bri = a.get("bri")
            if not lights or not isinstance(bri, int) or not 1 <= bri <= 100:
                raise RuntimeError(NO_LIGHTS)
            # (A light that can't be dimmed takes this as "on": Home Assistant leaves the number out for it.)
            return await self.call("light", "turn_on", {"brightness_pct": bri}, lights_target(lights, self.groups))
        if op == "history":
            entity = self.entities.get(str(a.get("entity") or ""))
            if entity is None:
                raise RuntimeError("That device isn't here any more.")
            return await history.fetch(self.ask, entity, str(a.get("range") or ""))
        if op == "music.search":
            return await self._search(str(a.get("q") or ""), [k for k in a.get("kinds") or [] if k in PLURAL], int(a.get("limit") or 5), str(a.get("entity") or ""))
        if op == "music.suggest":
            return await self._suggest(str(a.get("entity") or ""))
        if op == "music.play":
            return await self._play(str(a.get("entity") or ""), str(a.get("uri") or ""), radio=a.get("radio") is True, shuffle=a.get("shuffle") is True)
        raise RuntimeError(NOT_OURS)

    async def _do(self, entity_id: str, action: str, value: Any) -> None:
        """Switch or set one device."""
        domain = entity_id.split(".", 1)[0]
        entity = self.entities.get(entity_id)
        if entity is None:
            raise RuntimeError("That device isn't here any more.")
        if (domain, action) == ("media_player", "join"):
            # Only speakers in this home that can be grouped.
            value = [m for m in value or [] if m != entity_id and "group" in ((self.entities.get(m) or {}).get("x") or {}).get("can", [])]
            if not value:
                raise RuntimeError("Pick a speaker to group it with.")
        call = service_for(domain, action, value, entity.get("x"), self._modes.get(entity_id))
        if call is None:
            raise RuntimeError("That can't be done.")
        await self.call(*call, entity_id)

    async def _art(self, entity_id: str) -> dict[str, str]:
        """The picture of what a speaker is playing, through Home Assistant's
        own proxy (never fetched from wherever the speaker says it is)."""
        if entity_id not in self.entities or not re.fullmatch(r"media_player\.[a-z0-9_]+", entity_id):
            raise RuntimeError("That device isn't here any more.")
        async with self.session.get(
            f"{self.base}/api/media_player_proxy/{entity_id}",
            headers={"Authorization": f"Bearer {self._token}"}, allow_redirects=False, timeout=aiohttp.ClientTimeout(total=10),
        ) as r:
            kind = (r.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
            if r.status != 200 or kind not in ART_TYPES:
                raise RuntimeError("No picture.")
            body = bytearray()
            async for chunk in r.content.iter_chunked(32 * 1024):
                body += chunk
                if len(body) > ART_MAX:
                    raise RuntimeError("No picture.")
        return {"type": kind, "b64": base64.b64encode(bytes(body)).decode()}

    # -- music by name

    async def _music(self, service: str, data: dict[str, Any], entity: str) -> Any:
        """A question to Music Assistant: the one ``entity`` plays through,
        or the home's first."""
        player = self.music_of.get(entity) or next(iter(self.music_of.values()), None)
        entry = self._entry_of.get(player or "")
        if not entry:
            raise RuntimeError(NO_MUSIC)
        got = await self.ask({"type": "call_service", "domain": MUSIC, "service": service, "service_data": {"config_entry_id": entry, **data}, "return_response": True}, timeout=40)
        return (got or {}).get("response")

    async def _search(self, q: str, kinds: list[str], limit: int, entity: str) -> list[dict[str, Any]]:
        if not q.strip():
            raise RuntimeError("What should be played?")
        limit = min(max(limit, 1), 10)
        return shape_music(await self._music("search", {"name": q.strip()[:120], "media_type": kinds, "limit": limit}, entity), kinds, limit)

    async def _suggest(self, entity: str) -> list[dict[str, Any]]:
        """Something to put on when nobody said what: one of their own
        playlists, else a song of theirs, favourites first."""
        for kind, favourite in (("playlist", True), ("playlist", False), ("track", True), ("track", False)):
            got = await self._music("get_library", {"media_type": kind, "limit": 5, "order_by": "random", **({"favorite": True} if favourite else {})}, entity)
            found = shape_music({PLURAL[kind]: (got or {}).get("items")}, [kind], 5)
            if found:
                return found
        return []

    async def _play(self, entity: str, uri: str, *, radio: bool, shuffle: bool) -> None:
        player = self.music_of.get(entity)
        if player is None:
            raise RuntimeError(NO_MUSIC if not self.music_of else "Music Assistant doesn't have that speaker, so it can't play music by name.")
        data: dict[str, Any] = {"media_id": uri, "enqueue": "replace"}
        if radio:
            data["radio_mode"] = True  # a mix that goes on: its own songs and ones like them
        try:
            await self.call(*MUSIC_PLAY, {**data, **({"shuffle": True} if shuffle else {})}, player, timeout=40)
        except RuntimeError as e:
            if not shuffle or "shuffle" not in str(e):
                raise
            await self.call(*MUSIC_PLAY, data, player, timeout=40)  # a Home Assistant from before it took "shuffle"


async def sign_in(ws: aiohttp.ClientWebSocketResponse, token: str) -> None:
    """:class:`Refused` when it won't take the token; ``ValueError`` when
    it isn't Home Assistant that answers."""
    hello = await ws.receive_json(timeout=20)
    if not isinstance(hello, dict) or hello.get("type") != "auth_required":
        raise ValueError("not Home Assistant")
    await ws.send_json({"type": "auth", "access_token": token})
    if (await ws.receive_json(timeout=20)).get("type") != "auth_ok":
        raise Refused
