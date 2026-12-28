"""Promptly Home box connector.

Runs on the box in someone's home, next to Home Assistant. It keeps two
lines open:

* to **Home Assistant** on the box (its WebSocket API), to know the home's
  devices and switch them; and
* **out** to the Promptly server (``/api/home/box/ws``), so nothing has to be
  opened on the home's router.

It turns what Home Assistant says into the plain entities the server expects
(see ``backend/app/home/relay.py`` for the protocol) and does what the server
asks. Both lines reconnect by themselves, each on its own.

Configuration, in this order:

* ``PROMPTLY_SETUP``: the setup string from Admin → Home ("pbox1.…"), or the
  ``setup`` option in ``/data/options.json`` (a Home Assistant add-on's
  options).
* Music (optional): ``MUSIC_URL``, where the box's music service (Music
  Assistant, out of sight like Home Assistant) answers. With it, a home can
  link a streaming service and ask for music by name. The connector sets a
  fresh one up by itself and keeps its sign-in in ``DATA_DIR``.
  ``MUSIC_BIND`` (optional): the one address Music Assistant's own page
  should answer on, when the connector reaches it there (``127.0.0.1`` where
  both share the computer's network). Speakers never use that page: they
  fetch music from its other port.
* Home Assistant: as an add-on (``SUPERVISOR_TOKEN`` is set) it uses the
  Supervisor's proxy and needs nothing else. Otherwise ``HA_URL`` (default
  ``http://homeassistant:8123``) and ``HA_TOKEN``; with no token it sets up a
  fresh Home Assistant by itself (owner account, a long-lived token) and
  keeps the token in ``DATA_DIR`` (default ``/data``).
* ``HOME_ONLY_ENTITIES`` (developers, testing on a real house): the only
  devices that may be switched, as entity ids with commas between. Set and
  empty, or ``none``: nothing at all. Not set: no such limit.
* ``HA_OPEN_PORT`` (optional): the port to show the bundled Home Assistant's
  own screens on when somebody in the home asks for that (:class:`Door`).

**Somebody's own Home Assistant** (reached with ``HA_TOKEN``, or with a token
typed into Promptly, which runs this same file inside its server:
``backend/app/home/own.py``, :class:`Own`) is only ever read, and its devices
switched. Nothing in it is added, removed, renamed, moved or set: every
question to it goes through :meth:`HomeAssistant._may`, which lets through
what is known to only read, and the switching of a device.

``backend/app/home/box_connector.py`` is a copy of this file (the backend's
image is built from its own folder). ``home-box/sync.sh`` makes it, and a test
fails when they differ.
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import ipaddress
import json
import logging
import os
import random
import re
import secrets
import signal
import socket
import time
from collections.abc import Awaitable, Callable, Collection, Iterable
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

import aiohttp

VERSION = "0.10.0"
log = logging.getLogger("promptly-box")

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
ART_TYPES = {"image/jpeg", "image/png", "image/webp", "image/gif"}
ART_MAX = 300 * 1024

# "Add by brand": the ones offered first. (id, name, note). Everything else
# Home Assistant can set up is found by searching.
BRANDS: list[tuple[str, str, str]] = [
    ("hue", "Philips Hue", "Needs the Hue Bridge. You'll press the button on it."),
    ("lifx", "LIFX", ""),
    ("tplink", "TP-Link Kasa and Tapo", ""),
    ("shelly", "Shelly", ""),
    ("wiz", "WiZ", ""),
    ("tuya", "Tuya and Smart Life", "Works through Tuya's cloud: you sign in to your Tuya account."),
    ("sonos", "Sonos", ""),
    ("cast", "Google Cast and Chromecast", ""),
    ("esphome", "ESPHome", ""),
    ("matter", "Matter", "Needs a Matter server on the box, which isn't set up yet."),
    ("wiim", "WiiM", ""),
    ("airtouch5", "AirTouch 5", ""),
]
# Set-up steps that aren't a device in anyone's home, or that Promptly does itself.
NOT_BRANDS = {"sun", "backup", "hassio", "cloud", "analytics", "mobile_app", "person", "zone", "homeassistant", "onboarding", "go2rtc", "radio_browser", "shopping_list", "met", "google_translate"}
# Home Assistant's general-purpose tools: they fetch an address, open a
# database, read a file or look around the network for whoever sets them up.
# None is a device in anyone's home, and on a box that shares a computer with
# other things (this server's own box does) they'd let anyone in the home
# reach those things. Never offered, and never started.
NOT_BRANDS |= {
    "scrape", "sql", "file", "local_file", "ping", "generic", "mjpeg", "ffmpeg", "command_line", "rest",
    "systemmonitor", "filesize", "folder_watcher", "downloader", "dnsip", "cert_expiry", "local_ip",
    "imap", "feedreader", "caldav", "webdav", "ftp", "telnet", "tcp", "nmap_tracker", "wake_on_lan",
    "shell_command", "python_script", "webhook",
}
SECRET_NAMES = ("password", "token", "api_key", "apikey", "secret", "passcode", "access_key", "pin", "psk")
# Home Assistant's own housekeeping, which isn't a device in anyone's home.
NOT_DEVICES = {"sun", "backup", "hassio", "update", "analytics", "cloud", "person", "zone", "shopping_list", "tts", "stt"}
# How a set-up can start without anyone asking for it: something on the
# network announced itself. An entry that came this way and that nobody
# chose doesn't stay in the home (see ``uninvited``).
NETWORK_SOURCES = {"zeroconf", "ssdp", "dhcp", "homekit", "usb", "bluetooth"}
# What a device mainly is, when it has several parts: the first of these it has.
KIND_ORDER = ("light", "climate", "media_player", "vacuum", "cover", "lock", "fan", "humidifier", "valve", "switch", "input_boolean", "remote", "scene", "binary_sensor", "sensor")

# Our own words for steps people actually meet, over Home Assistant's.
# (brand, step) -> title / text / button. Anything not here uses its wording.
OUR_STEPS: dict[tuple[str, str], dict[str, str]] = {
    ("hue", "link"): {
        "title": "Link your Hue bridge",
        "text": "Press the big round button on top of your Hue bridge, then tap \"I've pressed it\" within 30 seconds.",
        "button": "I've pressed it",
    },
    ("hue", "init"): {"title": "Which Hue bridge?"},
    ("hue", "manual"): {"title": "Your Hue bridge's address"},
    ("wiim", "user"): {"title": "Your WiiM's address", "text": "Type the address your WiiM has on your network. The WiiM Home app shows it: open the speaker's settings, then Speaker Info, and look for IP."},
    ("wiim", "discovery_confirm"): {"title": "Add this WiiM?"},
    ("airtouch5", "user"): {"title": "Your AirTouch 5's address", "text": "Type the address your AirTouch 5 console has on your network. Your router's list of connected devices shows it, usually as AirTouch5."},
}
# (brand or "*", error code) -> what went wrong, in plain words.
OUR_ERRORS: dict[tuple[str, str], str] = {
    ("hue", "register_failed"): "The bridge didn't see its button pressed. Press it, then tap \"I've pressed it\" within 30 seconds.",
    ("hue", "linking"): "The bridge didn't answer. Check it has power and is on your network, then try again.",
    ("*", "cannot_connect"): "Couldn't reach it. Check it's switched on and on the same network, and that the address is right.",
    ("*", "invalid_auth"): "That sign-in wasn't accepted. Check the details and try again.",
    ("*", "invalid_host"): "That doesn't look like an address. It's usually something like 192.168.1.20.",
    ("*", "timeout_connect"): "It took too long to answer. Check it's switched on and close enough to your router, then try again.",
    ("*", "already_configured"): "This is already added to your home.",
    ("*", "unknown"): "Something went wrong. Try again.",
}
ELSEWHERE = "This brand signs you in on its maker's own website, which Promptly doesn't support yet."
# (brand or "*", reason) -> why a set-up stopped.
OUR_STOPS: dict[tuple[str, str], str] = {
    ("hue", "no_bridges"): "No Hue bridge was found on your network. Check it has power and is plugged into your router.",
    ("hue", "discover_timeout"): "Looking for a Hue bridge took too long. Check it has power and is plugged into your router.",
    ("hue", "all_configured"): "Every Hue bridge on your network is already added.",
    ("hue", "not_hue_bridge"): "That address isn't a Hue bridge.",
    ("*", "already_configured"): "This is already added to your home.",
    ("*", "already_in_progress"): "This is already being added. Look under \"Found on your network\".",
    ("*", "no_devices_found"): "Nothing was found on your network. Check it's switched on and on the same network as this home.",
    ("*", "single_instance_allowed"): "This is already added, and there can only be one.",
    ("*", "cannot_connect"): "Couldn't reach it. Check it's switched on and on the same network.",
    ("*", "unknown"): "Something went wrong. Try again.",
    # Brands that sign in on their maker's own website (and need a developer
    # account behind it): said plainly, not left as a dead end.
    ("*", "missing_credentials"): ELSEWHERE,
    ("*", "missing_configuration"): ELSEWHERE,
    ("*", "oauth_error"): ELSEWHERE,
    ("*", "oauth_unauthorized"): ELSEWHERE,
    ("*", "oauth_failed"): ELSEWHERE,
    ("*", "oauth_timeout"): ELSEWHERE,
    ("*", "authorize_url_timeout"): ELSEWHERE,
    ("*", "no_url_available"): ELSEWHERE,
    ("*", "cloud_not_connected"): "This brand needs a paid cloud service, which Promptly doesn't use. It isn't supported yet.",
    ("*", "not_supported"): "This one isn't supported yet.",
}
CANT_PLACE = "This device can't be renamed or put in a room: it doesn't tell Promptly enough about itself."
# Steps that send someone off to make a developer account with the maker
# (Google Nest's "create a Cloud Project"): the same "not supported yet".
DEVELOPER_STEPS = {"create_cloud_project", "cloud_project", "device_project", "pubsub", "pick_implementation"}
# Home Assistant's label -> ours, where its word means nothing to most people.
OUR_LABELS = {"Host": "Address", "IP address": "Address", "IP Address": "Address", "Hostname or IP address": "Address"}
CLIENT_ID = "http://promptly-box.local/"
DATA_DIR = Path(os.environ.get("DATA_DIR", "/data"))

NOT_OURS = "This is your own Home Assistant, so Promptly doesn't change anything in it. Do that in Home Assistant, and it shows here."
ONLY_THESE = "This copy of Promptly is for testing: it can't switch that device."
# Questions that only read. Anything else asked of a Home Assistant Promptly
# didn't set up is refused, unless it switches a device.
READS = frozenset({
    "get_states", "get_config", "http/config", "subscribe_events", "integration/descriptions", "frontend/get_translations",
    "config/area_registry/list", "config/device_registry/list", "config/entity_registry/list", "config_entries/flow/progress",
})
# What the server may ask of a Home Assistant that isn't ours, and in a test
# that is limited to a few devices.
FOR_THEIRS = frozenset({"do", "art", "brands", "entries.list", "room.lights", "room.dim", "note.clear"})
FOR_A_TEST = frozenset({"do", "art", "brands", "entries.list", "flows.found", "music.status"})


def only_entities() -> frozenset[str] | None:
    """``HOME_ONLY_ENTITIES``: the only devices that may be switched, or None
    for no limit. Set but empty is a limit too: nothing may be."""
    raw = os.environ.get("HOME_ONLY_ENTITIES")
    if raw is None:
        return None
    return frozenset(i for i in re.split(r"[\s,;]+", raw.strip().lower()) if re.fullmatch(r"[a-z0-9_]+\.[a-z0-9_]+", i))
# Close codes the server uses to say "don't keep trying like this".
CLOSE_BAD, CLOSE_REVOKED = 4401, 4403


# ------------------------------------------------------------------ configuration


# This server's own box (bundled with Promptly's deployment): always this id,
# and it proves itself with the deployment's HOME_BOX_SECRET, not a setup
# string. The same value as backend/app/home/builtin.py::BOX_ID.
BUILTIN_BOX = "b0000000-0000-4000-8000-00000000b0c5"


def read_setup() -> dict[str, str]:
    if "PROMPTLY_BUILTIN_KEY" in os.environ:
        key = os.environ["PROMPTLY_BUILTIN_KEY"].strip()
        server = os.environ.get("PROMPTLY_SERVER", "").strip().rstrip("/")
        if len(key) < 16 or not server:
            raise SystemExit("HOME_BOX_SECRET isn't set in .env. Run Promptly's update script: it makes one.")
        # Exactly where it's told: inside the deployment, or this machine's own port.
        return {"server": server, "box": BUILTIN_BOX, "key": key}
    raw = os.environ.get("PROMPTLY_SETUP", "").strip()
    options = DATA_DIR / "options.json"
    if not raw and options.exists():
        raw = str(json.loads(options.read_text()).get("setup") or "").strip()
    if not raw.startswith("pbox1."):
        raise SystemExit("No setup string. Paste the one from Promptly: Admin → Home → Prepare a box.")
    body = raw[len("pbox1.") :]
    try:
        cfg = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
        setup = {"server": str(cfg["s"]).rstrip("/"), "box": str(cfg["b"]), "key": str(cfg["k"])}
    except Exception as e:  # noqa: BLE001
        raise SystemExit("That setup string is damaged. Copy it again from Admin → Home.") from e
    setup["server"] = server_from_here(os.environ.get("PROMPTLY_SERVER", "").strip() or setup["server"], in_container=Path("/.dockerenv").exists())
    return setup


def server_from_here(server: str, *, in_container: bool) -> str:
    """Promptly on this same computer is "localhost" to the person who
    prepared the box, but not to a container: from in there it's the host."""
    if not in_container:
        return server
    for local in ("//localhost", "//127.0.0.1", "//[::1]"):
        if local in server:
            return server.replace(local, "//" + os.environ.get("PROMPTLY_HOST_NAME", "host.docker.internal"), 1)
    return server


def backoff(attempt: int) -> float:
    """1 s, 2 s, 4 s … capped at a minute, with jitter so a street of boxes
    doesn't come back in step after an outage."""
    return min(60.0, 2.0 ** min(attempt, 6)) * (0.7 + random.random() * 0.6)


# ------------------------------------------------------------------ plain shapes
#
# Pure functions: Home Assistant's answers in, what Promptly shows out.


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


def our_words(table: dict[tuple[str, str], str], brand: str, code: str) -> str | None:
    return table.get((brand, code)) or table.get(("*", code))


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


def lights_to_dim(entities: dict[str, dict[str, Any]], area: str | None) -> list[str]:
    """Which of a room's lights a new brightness is for: the ones that are
    on (dimming a room doesn't light its dark corners), or, with none on,
    all of them."""
    here = {eid: e for eid, e in entities.items() if e["domain"] == "light" and (area is None or e.get("area") == area) and e.get("state") != "unavailable"}
    return [eid for eid, e in here.items() if e.get("state") == "on"] or list(here)


# How long after Home Assistant starts a "last changed" only means "started".
SETTLING_S = 120


def stamp(raw: Any) -> float:
    """Home Assistant's time ("2026-12-28T07:01:02.345+00:00") in seconds; 0 when there is none."""
    try:
        return datetime.fromisoformat(str(raw).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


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


def devices_of(entry_id: str, devices: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [d for d in devices if d.get("config_entry_id") == entry_id or entry_id in (d.get("config_entries") or [])]


def _shown_entity(e: dict[str, Any]) -> bool:
    return (
        shown(str(e.get("entity_id") or "").split(".", 1)[0])
        and not e.get("hidden_by")
        and not e.get("disabled_by")
        and e.get("entity_category") not in ("config", "diagnostic")
        and e.get("platform") not in NOT_DEVICES
    )


def brought(entry_id: str, devices: list[dict[str, Any]], registry: list[dict[str, Any]], groups: set[str], areas: dict[str, str]) -> dict[str, Any]:
    """What a finished set-up brought into the home, for a one-line summary
    ("1 light in Lounge Room") instead of a form per device.

    Left out: bridges and hubs (nothing of theirs to show), the brand's own
    rooms and zones (``groups``; Home Assistant lists Hue's as devices), and
    anything with nothing to show. ``areas`` is id -> name."""
    by_device: dict[str, list[str]] = {}
    for e in registry:
        # (A scene isn't a device: Hue hangs its scenes on its own "rooms".)
        if e.get("device_id") and e.get("entity_id") not in groups and _shown_entity(e) and not str(e["entity_id"]).startswith("scene."):
            by_device.setdefault(e["device_id"], []).append(str(e["entity_id"]).split(".", 1)[0])
    things: list[dict[str, Any]] = []
    for d in devices_of(entry_id, devices):
        kinds = by_device.get(d["id"]) or []
        if not kinds:
            continue
        kind = next((k for k in KIND_ORDER if k in kinds), kinds[0])
        things.append({"device_id": d["id"], "name": d.get("name_by_user") or d.get("name") or "Device", "kind": kind, "area": d.get("area_id") or ""})
    counts: dict[tuple[str, str], int] = {}
    for t in things:
        key = (t["kind"], areas.get(t["area"], "") if t["area"] else "")
        counts[key] = counts.get(key, 0) + 1
    summary = [{"n": n, "kind": kind, "room": room} for (kind, room), n in sorted(counts.items(), key=lambda kv: (kv[0][1] == "", kv[0][1].lower(), kv[0][0]))]
    return {"things": things[:60], "summary": summary[:20], "loose": sum(1 for t in things if not t["area"])}


def uninvited(entries: list[dict[str, Any]], chosen: set[str]) -> list[dict[str, Any]]:
    """Set-ups that are in the home though nobody chose them: they came from
    something announcing itself on the network, and no one tapped Add.
    Nothing joins a home by itself, so these go back to "Found on your
    network"."""
    return [
        e for e in entries
        if e.get("source") in NETWORK_SOURCES and e.get("domain") not in NOT_BRANDS and e.get("entry_id") not in chosen
    ]


def first_chosen(entries: list[dict[str, Any]], devices: list[dict[str, Any]], onboarded_at: float | None) -> set[str]:
    """The first time this rule runs on a home that already exists: which
    set-ups count as chosen. Everything, except what appeared on its own.

    Home Assistant only sets a found device up without asking while it is
    still being set up itself, so "on its own" is: came from the network,
    before (or as) the box finished its own first start, and nobody has since
    named any of it or put it in a room. Without knowing when that was
    (``onboarded_at`` is None), everything is kept."""
    chosen: set[str] = set()
    for e in entries:
        touched = any(d.get("name_by_user") or d.get("area_id") for d in devices_of(str(e.get("entry_id")), devices))
        early = onboarded_at is not None and float(e.get("created_at") or 0) <= onboarded_at + 30
        if not (e.get("source") in NETWORK_SOURCES and early and not touched):
            chosen.add(str(e.get("entry_id")))
    return chosen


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


def flat_brands(descriptions: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Home Assistant groups some brands under a maker ("Philips" holds
    "hue"): one flat table, by the id a set-up is started with."""
    out: dict[str, dict[str, Any]] = {}
    for part in ("core", "custom"):
        for group in ("integration", "helper"):
            for domain, info in ((descriptions.get(part) or {}).get(group) or {}).items():
                if not isinstance(info, dict):
                    continue
                inner = info.get("integrations")
                if isinstance(inner, dict):
                    for d, i in inner.items():
                        if isinstance(i, dict):
                            out[d] = {"domain": d, **i, "name": i.get("name") or info.get("name") or d}
                if "config_flow" in info or not isinstance(inner, dict):
                    # Some names live in Home Assistant's translations, not here.
                    out.setdefault(domain, {"domain": domain, **{k: v for k, v in info.items() if k != "integrations"}, "name": info.get("name") or domain.replace("_", " ").capitalize()})
    return out


def can_start(brand: str, manifests: dict[str, dict[str, Any]], can_set_up: set[str]) -> bool:
    """May a set-up for this brand be started? Only what "Add a device"
    itself offers: the well-known brands, and what a search can find. The
    page only ever asks for those; anything else asking is turned away."""
    if brand not in can_set_up or brand in NOT_BRANDS:
        return False
    if brand in {b[0] for b in BRANDS}:
        return True
    return (manifests.get(brand) or {}).get("integration_type") not in ("system", "entity", "helper")


def brands_for(manifests: dict[str, dict[str, Any]], can_set_up: set[str], q: str) -> list[dict[str, Any]]:
    """The brands offered: the well-known ones first; with a search, every
    brand this Home Assistant can set up whose name matches."""
    out: list[dict[str, Any]] = []
    q = q.strip().lower()

    def one(domain: str, name: str, note: str, featured: bool) -> dict[str, Any]:
        m = manifests.get(domain) or {}
        cloud = str(m.get("iot_class") or "").startswith("cloud")
        return {"id": domain, "name": name, "note": note, "cloud": cloud, "featured": featured}

    featured = {b[0] for b in BRANDS}
    for domain, name, note in BRANDS:
        if can_start(domain, manifests, can_set_up) and (not q or q in name.lower() or q in domain):
            out.append(one(domain, name, note, True))
    if q:
        rest = [
            one(d, str((manifests.get(d) or {}).get("name") or d), "", False)
            for d in can_set_up
            if d not in featured and can_start(d, manifests, can_set_up)
            and (q in d or q in str((manifests.get(d) or {}).get("name") or "").lower())
        ]
        out += sorted(rest, key=lambda b: b["name"].lower())[:40]
    return out


def _fill(text: str, values: dict[str, Any] | None) -> str:
    """Home Assistant's "{name}" placeholders, without str.format's risks."""
    for k, v in (values or {}).items():
        text = text.replace("{" + str(k) + "}", str(v))
    return text


def _say(text: str, values: dict[str, Any] | None = None) -> str:
    """Home Assistant's wording, made ours: placeholders filled, pictures
    and link targets dropped, and its own name swapped for Promptly's (the
    person never meets Home Assistant)."""
    text = _fill(text or "", values)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = text.replace("Home Assistant", "Promptly")
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def found_one(flow: dict[str, Any], manifests: dict[str, dict[str, Any]], words: dict[str, str]) -> dict[str, Any]:
    brand = str(flow.get("handler") or "")
    brand_name = str((manifests.get(brand) or {}).get("name") or brand)
    places = (flow.get("context") or {}).get("title_placeholders") or {}
    title = words.get(f"component.{brand}.config.flow_title")
    name = _say(title, places) if title else str(places.get("name") or places.get("host") or "")
    return {"flow": flow.get("flow_id"), "brand": brand, "brand_name": brand_name, "name": name.strip() or brand_name}


def shape_field(f: dict[str, Any], label: str, hint: str) -> dict[str, Any]:
    """One field of a Home Assistant form, as something to draw."""
    name = str(f.get("name") or "")
    label = OUR_LABELS.get(label, label) or ("Address" if name == "host" else name.replace("_", " ").capitalize())
    out: dict[str, Any] = {"name": name, "label": label, "required": bool(f.get("required")), "type": "unsupported"}
    if hint:
        out["hint"] = hint
    default = f.get("default")
    suggested = (f.get("description") or {}).get("suggested_value") if isinstance(f.get("description"), dict) else None
    if suggested is not None:
        default = suggested
    secret = any(part in name.lower() for part in SECRET_NAMES)

    def options(raw: Any) -> list[dict[str, str]]:
        opts = []
        for o in raw or []:
            if isinstance(o, dict):
                opts.append({"value": str(o.get("value")), "label": str(o.get("label") or o.get("value"))})
            elif isinstance(o, (list, tuple)) and len(o) == 2:
                opts.append({"value": str(o[0]), "label": str(o[1])})
            else:
                opts.append({"value": str(o), "label": str(o)})
        return opts

    sel = f.get("selector") if isinstance(f.get("selector"), dict) else None
    kind = str(f.get("type") or "")
    if sel:
        key = next(iter(sel), "")
        conf = sel.get(key) or {}
        if key == "text":
            out["type"] = "password" if conf.get("type") == "password" or secret else "text"
        elif key == "number":
            out["type"] = "number"
            for k in ("min", "max", "step"):
                if isinstance(conf.get(k), (int, float)):
                    out[k] = conf[k]
        elif key == "boolean":
            out["type"] = "bool"
        elif key == "select":
            out["type"] = "multiselect" if conf.get("multiple") else "select"
            out["options"] = options(conf.get("options"))
    elif kind == "string":
        out["type"] = "password" if secret else "text"
    elif kind in ("integer", "float", "positive_int"):
        out["type"] = "number"
        for ours, theirs in (("min", "valueMin"), ("max", "valueMax")):
            if isinstance(f.get(theirs), (int, float)):
                out[ours] = f[theirs]
        if kind != "float":
            out["step"] = 1
    elif kind == "boolean":
        out["type"] = "bool"
    elif kind == "select":
        out["type"] = "select"
        out["options"] = options(f.get("options"))
    elif kind == "multi_select":
        out["type"] = "multiselect"
        raw = f.get("options")
        out["options"] = options(list(raw.items()) if isinstance(raw, dict) else raw)
    if default is not None and out["type"] != "password" and isinstance(default, (str, int, float, bool, list)):
        out["default"] = default
    return out


def shape_flow(r: dict[str, Any], words: dict[str, str], brand_name: str) -> dict[str, Any]:
    """One answer from a Home Assistant set-up flow, as a step to show.

    kind: form (fields to fill, or none: "press the button, then Continue"),
    menu (pick one), wait (it's working: ask again), done, stopped (with the
    reason in words), elsewhere (needs a sign-in on the maker's own site:
    not supported yet).
    """
    brand = str(r.get("handler") or "")
    step = str(r.get("step_id") or "")
    base = f"component.{brand}.config"
    places = r.get("description_placeholders") or {}
    out: dict[str, Any] = {"flow": r.get("flow_id"), "brand": brand, "brand_name": brand_name, "step": step}
    kind = r.get("type")
    if kind == "create_entry":
        entry = r.get("result") if isinstance(r.get("result"), dict) else {}
        out.update(kind="done", title=str(r.get("title") or entry.get("title") or brand_name), entry_id=entry.get("entry_id"))
        return out
    if kind == "abort":
        reason = str(r.get("reason") or "")
        text = our_words(OUR_STOPS, brand, reason) or words.get(f"{base}.abort.{reason}") or "This couldn't be added."
        out.update(kind="stopped", reason=reason, text=_say(text, places))
        return out
    if kind in ("external", "external_done") or (kind in ("form", "menu") and step in DEVELOPER_STEPS):
        out.update(kind="elsewhere", text=ELSEWHERE)
        return out
    if kind in ("show_progress", "show_progress_done"):
        action = str(r.get("progress_action") or "")
        out.update(kind="wait", text=_say(words.get(f"{base}.progress.{action}") or "Working on it…", places))
        return out
    ours = OUR_STEPS.get((brand, step)) or {}
    out["title"] = _say(ours.get("title") or words.get(f"{base}.step.{step}.title") or brand_name, places)
    described = ours.get("text") or words.get(f"{base}.step.{step}.description")
    if described:
        out["text"] = _say(described, places)
    if kind == "menu":
        raw = r.get("menu_options")
        ids = list(raw.keys()) if isinstance(raw, dict) else list(raw or [])
        out.update(kind="menu", options=[
            {"value": str(i), "label": _say((raw.get(i) if isinstance(raw, dict) else None) or words.get(f"{base}.step.{step}.menu_options.{i}") or str(i).replace("_", " ").capitalize(), places)}
            for i in ids
        ])
        return out
    fields = [
        shape_field(f, words.get(f"{base}.step.{step}.data.{f.get('name')}") or "", words.get(f"{base}.step.{step}.data_description.{f.get('name')}") or "")
        for f in r.get("data_schema") or []
        if isinstance(f, dict) and f.get("type") != "constant"
    ]
    errors = {}
    for field, code in (r.get("errors") or {}).items():
        errors[str(field)] = _say(our_words(OUR_ERRORS, brand, str(code)) or words.get(f"{base}.error.{code}") or str(code).replace("_", " ").capitalize(), places)
    out.update(kind="form", fields=fields, errors=errors, last=bool(r.get("last_step")))
    if ours.get("button"):
        out["button"] = ours["button"]
    return out


# ------------------------------------------------------------------ Home Assistant


class Refused(RuntimeError):
    """Home Assistant doesn't take the token."""


@dataclass
class Own:
    """Somebody's own Home Assistant, connected from Promptly's screen: where
    it is, and the token they made for it. Nothing about it is written down
    here."""

    base: str
    token: str = field(repr=False)
    # Asked before each attempt to reach it. Raises when it may not be.
    before: Callable[[], Awaitable[None]]
    # Told how that went: None, or what went wrong.
    after: Callable[[Exception | None], None]
    # What each air con was last on in, from last time.
    modes: dict[str, str] = field(default_factory=dict)


class HomeAssistant:
    def __init__(self, session: aiohttp.ClientSession, own: Own | None = None) -> None:
        self.session = session
        self.own = own
        self.supervised = own is None and bool(os.environ.get("SUPERVISOR_TOKEN"))
        self.base = own.base if own is not None else "http://supervisor/core" if self.supervised else os.environ.get("HA_URL", "http://homeassistant:8123").rstrip("/")
        # Reached with a token somebody gave: their Home Assistant, not ours.
        self.given = own is not None or (not self.supervised and bool(os.environ.get("HA_TOKEN")))
        self.members: dict[str, list[str]] = {}  # a group of things -> what's in it
        self.door: Door | None = None
        self.ws: aiohttp.ClientWebSocketResponse | None = None
        self.ready = asyncio.Event()
        self._id = 0
        self._waiting: dict[int, asyncio.Future] = {}
        self.entities: dict[str, dict[str, Any]] = {}
        self.areas: list[dict[str, str]] = []
        self._area_of: dict[str, str] = {}  # entity -> area id
        self._skip: set[str] = set()
        self._names: dict[str, str] = {}
        # Told to the server: ("snapshot", None) | ("state", id) | ("gone", id)
        self.changes: asyncio.Queue = asyncio.Queue()
        self._resnap: asyncio.Task | None = None
        self._words: dict[str, dict[str, str]] = {}
        self._manifests: dict[str, dict[str, Any]] = {}
        # A brand's own rooms and zones of lights: entity -> {members, kind}.
        self.groups: dict[str, dict[str, Any]] = {}
        self._device_of: dict[str, str] = {}  # entity -> device
        self._model_of: dict[str, str] = {}  # device -> model
        self._presets: set[str] = set()  # speakers with numbered favourites
        # For the music service: each speaker as its maker knows it, the brands
        # the home's speakers came with, and which speakers it can play to.
        self.speakers: dict[str, dict[str, Any]] = {}
        self.speaker_brands: set[str] = set()
        self.music_of: dict[str, str] = {}  # entity -> the music service's player
        self.music: Music | None = None
        self._entry_of: dict[str, str] = {}  # entity -> the set-up it came with
        self._zones: dict[str, dict[str, Any]] = {}  # air-con units and their zones
        self._doors: dict[str, str] = {}  # locks, alarms, garage doors and gates -> the set-up each came with
        self._floor = 0.0  # when Home Assistant started, near enough (see changed_at)
        self.mine: bool | None = None  # Promptly set this Home Assistant up itself (see _whose)
        # The mode each air con was last on in, so "on" means "as it was" (last_modes.json).
        self._last_mode: dict[str, str] | None = dict(own.modes) if own is not None else None
        # Just made its own account on a fresh Home Assistant.
        self._fresh = False
        # Set-ups someone chose, and what to tell them once (policy.json).
        self._policy: dict[str, Any] | None = None
        self._steps: list[list[float]] = []  # [started, ended or 0] of each answer sent to a set-up
        self._enforcing = False

    # -- signing in

    @property
    def ws_url(self) -> str:
        return ("ws://supervisor/core/websocket") if self.supervised else self.base.replace("http", "ws", 1) + "/api/websocket"

    async def token(self) -> str:
        if self.own is not None:
            return self.own.token
        if self.supervised:
            return os.environ["SUPERVISOR_TOKEN"]
        if os.environ.get("HA_TOKEN"):
            return os.environ["HA_TOKEN"]
        saved = DATA_DIR / "ha_token"
        if saved.exists():
            return saved.read_text().strip()
        token = await self._first_run()
        self._fresh = True
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        saved.write_text(token)
        saved.chmod(0o600)
        return token

    async def _first_run(self) -> str:
        """A Home Assistant nobody has opened: make its owner account and a
        long-lived token, and finish its welcome steps, so no one ever has
        to see its own screens."""
        async with self.session.get(f"{self.base}/api/onboarding") as r:
            steps = await r.json() if r.status == 200 else []
        if not any(s.get("step") == "user" and not s.get("done") for s in steps):
            raise RuntimeError(
                "This Home Assistant is already set up and the box has no token for it. "
                "Give the connector HA_TOKEN (a long-lived access token), or start from a fresh Home Assistant."
            )
        log.info("setting up a fresh Home Assistant")
        password = secrets.token_urlsafe(24)
        owner = {"client_id": CLIENT_ID, "name": "Promptly", "username": "promptly", "password": password, "language": "en"}
        async with self.session.post(f"{self.base}/api/onboarding/users", json=owner) as r:
            r.raise_for_status()
            code = (await r.json())["auth_code"]
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        keep = DATA_DIR / "ha_owner.json"  # for whoever prepared the box, should they ever need HA's own screens
        keep.write_text(json.dumps({"username": "promptly", "password": password}))
        keep.chmod(0o600)
        form = {"grant_type": "authorization_code", "code": code, "client_id": CLIENT_ID}
        async with self.session.post(f"{self.base}/auth/token", data=form) as r:
            r.raise_for_status()
            access = (await r.json())["access_token"]
        auth = {"Authorization": f"Bearer {access}"}
        for step, body in (("core_config", {}), ("analytics", {}), ("integration", {"client_id": CLIENT_ID, "redirect_uri": CLIENT_ID})):
            async with self.session.post(f"{self.base}/api/onboarding/{step}", json=body, headers=auth) as r:
                if r.status >= 400:
                    log.warning("welcome step %s said %s", step, r.status)
        async with self.session.ws_connect(self.ws_url, max_msg_size=0) as ws:
            await ws.receive_json()
            await ws.send_json({"type": "auth", "access_token": access})
            if (await ws.receive_json()).get("type") != "auth_ok":
                raise RuntimeError("Home Assistant refused its own new account")
            await ws.send_json({"id": 1, "type": "auth/long_lived_access_token", "client_name": "Promptly box", "lifespan": 3650})
            answer = await ws.receive_json()
            if not answer.get("success"):
                raise RuntimeError("Home Assistant wouldn't make a token")
            return str(answer["result"])

    # -- what may be asked of it

    def _may(self, msg: dict[str, Any]) -> None:
        """Everything sent to Home Assistant's line comes through here. One
        that Promptly set up may be told anything. Somebody's own, and any
        during a test that is limited to a few devices, is only read, and its
        devices switched. Raises for the rest."""
        kind = str(msg.get("type") or "")
        only = only_entities()
        if kind in READS or (self.mine is True and only is None):
            return
        if kind != "call_service":
            raise RuntimeError(NOT_OURS if only is None else ONLY_THESE)
        call = (str(msg.get("domain")), str(msg.get("service")))
        data = msg.get("service_data") or {}
        target = msg.get("target") or {}
        ids = target.get("entity_id")
        ids = [ids] if isinstance(ids, str) else list(ids) if isinstance(ids, (list, tuple)) else []
        # Only named devices: never a whole room, a label or "all", and none slipped in beside them.
        plain = bool(ids) and set(target) == {"entity_id"} and not {"entity_id", "device_id", "area_id", "floor_id", "label_id"} & set(data)
        if call not in DEVICE_SERVICES or not plain or not all(i in self.entities or i in self.groups for i in ids):
            raise RuntimeError(NOT_OURS if only is None else ONLY_THESE)
        if only is not None:
            touched = [*ids, *(data.get("group_members") or [])]
            if any(i not in only or i.startswith("scene.") for i in touched):
                raise RuntimeError(ONLY_THESE)

    # -- talking

    async def ask(self, msg: dict[str, Any], timeout: float = 15.0) -> Any:
        self._may(msg)
        if self.ws is None or self.ws.closed:
            raise RuntimeError("Home Assistant isn't running on the box yet.")
        self._id += 1
        rid = self._id
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._waiting[rid] = fut
        try:
            await self.ws.send_json({"id": rid, **msg})
            answer = await asyncio.wait_for(fut, timeout=timeout)
        finally:
            self._waiting.pop(rid, None)
        if not answer.get("success"):
            raise RuntimeError(str((answer.get("error") or {}).get("message") or "Home Assistant said no."))
        return answer.get("result")

    async def run(self) -> None:
        attempt = 0
        while True:
            try:
                if self.own is not None:
                    await self.own.before()
                token = await self.token()
                async with self.session.ws_connect(self.ws_url, heartbeat=30, max_msg_size=0) as ws:
                    await ws.receive_json(timeout=20)  # auth_required
                    await ws.send_json({"type": "auth", "access_token": token})
                    if (await ws.receive_json(timeout=20)).get("type") != "auth_ok":
                        raise Refused("Home Assistant refused the box's token")
                    self.ws = ws
                    reader = asyncio.create_task(self._read(ws))
                    try:
                        await self._whose()
                        if await self._restart_to_listen():
                            try:  # it goes away now; the loop comes back for it
                                await asyncio.wait_for(asyncio.shield(reader), timeout=90)
                                continue
                            except asyncio.TimeoutError:
                                log.warning("Home Assistant didn't restart; carrying on without it looking for devices")
                        await self._enforce()
                        await self._no_rooms_of_its_own()
                        await self._load()
                        for event in ("state_changed", "area_registry_updated", "entity_registry_updated", "device_registry_updated"):
                            await self.ask({"type": "subscribe_events", "event_type": event})
                        await self._check_listening()
                        self.ready.set()
                        attempt = 0
                        if self.own is not None:
                            self.own.after(None)
                        log.info("Home Assistant: %d devices in %d rooms", len(self.entities), len(self.areas))
                        await reader
                    finally:
                        reader.cancel()
            except asyncio.CancelledError:
                raise
            except Exception as e:  # noqa: BLE001
                # (Somebody's own: its address stays out of the server's log.)
                log.warning("Home Assistant line: %s", type(e).__name__ if self.own is not None else e)
                if self.own is not None:
                    self.own.after(e)
            self.ws = None
            if self.ready.is_set():
                # The server should know its picture is stale until we're back.
                self.changes.put_nowait(("down", None))
            self.ready.clear()
            for fut in self._waiting.values():
                if not fut.done():
                    fut.set_exception(RuntimeError("Home Assistant went away."))
            attempt += 1
            await asyncio.sleep(backoff(attempt))

    async def _whose(self) -> None:
        """Whether Promptly set this Home Assistant up itself, so it may be
        emptied when its box leaves a home. Yes when the connector made its
        owner account (it has the token from that), or, inside Home
        Assistant's own system, when there was nothing in it the first time
        we looked. Never one that was reached with someone's own token."""
        if self.mine is not None:
            return
        if self.given:
            self.mine = False
        elif not self.supervised:
            self.mine = (DATA_DIR / "ha_token").exists()
        else:
            saved = DATA_DIR / "whose.json"
            try:
                self.mine = json.loads(saved.read_text()).get("mine") is True
            except (OSError, ValueError, AttributeError):
                self.mine = await self.op("entries.list", {}) == []
                DATA_DIR.mkdir(parents=True, exist_ok=True)
                saved.write_text(json.dumps({"mine": self.mine}))

    async def _restart_to_listen(self) -> bool:
        """Bundled with Promptly, a fresh Home Assistant starts without
        looking for devices (``home-box/ha_config.py``): until it has its
        account, it would set up whatever it found without asking. Now that
        it has one, restart it once so it starts looking."""
        # Only a Home Assistant this box set up itself, and not over and over.
        if self.supervised or self.mine is not True or only_entities() is not None:
            return False
        tries = DATA_DIR / "listen_restarts"
        try:
            n = int(tries.read_text().strip() or 0) if tries.exists() else 0
        except (OSError, ValueError):
            n = 0
        if n >= 3:
            return False
        try:
            config = await self.ask({"type": "get_config"})
            if "zeroconf" in ((config or {}).get("components") or []):
                return False
            try:
                tries.write_text(str(n + 1))
            except OSError:
                return False
            log.info("restarting Home Assistant once, so it starts looking for devices")
            await self.ask({"type": "call_service", "domain": "homeassistant", "service": "restart", "service_data": {}}, timeout=4)
        except Exception as e:  # noqa: BLE001 - it may go before it answers
            log.info("restart asked (%s)", e)
        return True

    async def _no_rooms_of_its_own(self) -> None:
        """A fresh Home Assistant comes with three rooms of its own (Living
        Room, Kitchen, Bedroom). Rooms are made in Promptly, or come with a
        brand's devices: a new home starts with none."""
        if not self._fresh or self.mine is not True or only_entities() is not None:
            return
        self._fresh = False
        try:
            for a in await self.ask({"type": "config/area_registry/list"}) or []:
                await self.ask({"type": "config/area_registry/delete", "area_id": a["area_id"]})
        except Exception as e:  # noqa: BLE001
            log.warning("clearing the starter rooms: %s", e)

    # -- nothing joins a home by itself

    def _policy_path(self) -> Path:
        return DATA_DIR / "policy.json"

    def _save_policy(self) -> None:
        if self._policy is None:
            return
        try:
            DATA_DIR.mkdir(parents=True, exist_ok=True)
            tmp = self._policy_path().with_suffix(".tmp")
            tmp.write_text(json.dumps({**self._policy, "chosen": sorted(self._policy["chosen"])}))
            tmp.replace(self._policy_path())
        except OSError as e:
            log.warning("couldn't save what was chosen: %s", e)

    def note(self) -> dict[str, Any] | None:
        return (self._policy or {}).get("note") or None

    def _chose(self, entry_id: Any) -> None:
        if entry_id and self._policy is not None:
            self._policy["chosen"].add(str(entry_id))
            self._save_policy()

    async def _enforce(self) -> None:
        """Take out set-ups nobody chose (``uninvited``), so what was found
        goes back to "Found on your network", and note it to say once."""
        if self._enforcing or any(not ended for _, ended in self._steps):
            return
        if self.supervised or self.mine is not True or only_entities() is not None:
            return  # somebody's own Home Assistant: what they add there is theirs
        self._enforcing = True
        try:
            entries = await self.rest("GET", "/config/config_entries/entry") or []
            devices = await self.ask({"type": "config/device_registry/list"}) or []
            if self._policy is None:
                path = self._policy_path()
                if path.exists():
                    try:
                        saved = json.loads(path.read_text())
                        self._policy = {"chosen": set(saved.get("chosen") or []), "note": saved.get("note")}
                    except (OSError, ValueError):
                        self._policy = None
                if self._policy is None:
                    token = DATA_DIR / "ha_token"
                    self._policy = {"chosen": first_chosen(entries, devices, token.stat().st_mtime if token.exists() else None), "note": None}
                    self._save_policy()
            chosen: set[str] = self._policy["chosen"]
            knew = len(chosen)
            # Chosen a moment ago, in a step whose answer we never saw (it timed out).
            for e in uninvited(entries, chosen):
                made = float(e.get("created_at") or 0)
                if any(start - 2 <= made <= (end or time.time()) + 90 for start, end in self._steps):
                    chosen.add(str(e["entry_id"]))
                # Added by somebody in Home Assistant's own screens, which are open to them.
                if self.door is not None and self.door.was_open(made):
                    chosen.add(str(e["entry_id"]))
            out = uninvited(entries, chosen)
            if len(chosen) != knew:
                self._save_policy()
            if not out:
                return
            registry = await self.ask({"type": "config/entity_registry/list"}) or []
            names = await self.brand_names()
            n, kinds = 0, set()
            for e in out:
                mine = {d["id"] for d in devices_of(str(e["entry_id"]), devices)}
                for r in registry:
                    domain = str(r.get("entity_id") or "").split(".", 1)[0]
                    if r.get("device_id") in mine and _shown_entity(r) and domain not in ("sensor", "binary_sensor"):
                        n += 1
                        kinds.add(domain)
                try:
                    await self.rest("DELETE", f"/config/config_entries/entry/{e['entry_id']}")
                    log.info("%s appeared on its own: back to \"Found on your network\"", e.get("domain"))
                except RuntimeError as err:
                    log.warning("couldn't take out %s: %s", e.get("domain"), err)
            old = self._policy.get("note") or {}
            brands = sorted({*(old.get("brands") or []), *(str((names.get(e["domain"]) or {}).get("name") or e["domain"]) for e in out)})
            self._policy["note"] = {
                "n": int(old.get("n") or 0) + n,
                "what": "speakers" if kinds <= {"media_player"} and (old.get("what") in (None, "speakers")) else "devices",
                "brands": brands[:6],
            }
            self._save_policy()
        except Exception as e:  # noqa: BLE001 - never at the cost of the line
            log.warning("checking what was chosen: %s", e)
        finally:
            self._enforcing = False

    async def _check_listening(self) -> None:
        """Home Assistant falls back to its built-in web settings (every
        address, port 8123) if it can't use the ones it was given, e.g. the
        port is taken. Bundled with Promptly on a Linux host that would put
        its own screens on the home network: say so, loudly."""
        if self.supervised or self.given:
            return
        try:
            got = await self.ask({"type": "http/config"})
        except Exception:  # noqa: BLE001 - older Home Assistant: nothing to check
            return
        if str((got or {}).get("active_config_type") or "stable") != "stable":
            log.error(
                "Home Assistant couldn't use the web settings Promptly gave it and fell back to its own "
                "(it may be listening on every address). Is its port taken? Set HOME_HA_PORT in .env to a free one."
            )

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
        kind = event.get("event_type")
        if kind == "state_changed":
            data = event.get("data") or {}
            eid = str(data.get("entity_id") or "")
            new = data.get("new_state")
            if new is None:
                self.groups.pop(eid, None)
                if self.entities.pop(eid, None) is not None:
                    self.changes.put_nowait(("gone", eid))
                return
            entity = self._entity(new)
            if entity is None:
                return
            if self.entities.get(eid) != entity:
                self.entities[eid] = entity
                self.changes.put_nowait(("state", eid))
        elif kind in ("area_registry_updated", "entity_registry_updated", "device_registry_updated"):
            # Rooms or names changed: read it all again, once things settle.
            if self._resnap is None or self._resnap.done():
                self._resnap = asyncio.create_task(self._reload_soon())

    async def _reload_soon(self) -> None:
        await asyncio.sleep(1.5)
        try:
            await self._enforce()
            await self._load()
        except Exception as e:  # noqa: BLE001
            log.warning("re-reading devices: %s", e)

    async def _load(self) -> None:
        areas = await self.ask({"type": "config/area_registry/list"})
        devices = await self.ask({"type": "config/device_registry/list"})
        registry = await self.ask({"type": "config/entity_registry/list"})
        states = await self.ask({"type": "get_states"})
        self.areas = [{"id": a["area_id"], "name": a["name"]} for a in areas or []]
        device_area = {d["id"]: d.get("area_id") for d in devices or []}
        self._area_of, self._skip, self._names = {}, set(), {}
        self._model_of = {d["id"]: str(d.get("model") or "") for d in devices or []}
        self._device_of, self.groups, self._entry_of = {}, {}, {}
        self._presets = set()
        by_id = {d["id"]: d for d in devices or []}
        speakers: dict[str, dict[str, Any]] = {}
        for e in registry or []:
            eid = e["entity_id"]
            if eid.startswith("media_player.") and not (e.get("hidden_by") or e.get("disabled_by")):
                speakers[eid] = speaker_facts(by_id.get(e.get("device_id")) or {}, e)
            if e.get("platform") in PRESET_BRANDS and eid.startswith("media_player."):
                self._presets.add(eid)
            if e.get("device_id"):
                self._device_of[eid] = e["device_id"]
            if e.get("config_entry_id"):
                self._entry_of[eid] = e["config_entry_id"]
            if e.get("hidden_by") or e.get("disabled_by") or e.get("entity_category") in ("config", "diagnostic") or e.get("platform") in NOT_DEVICES:
                self._skip.add(eid)
            area = e.get("area_id") or device_area.get(e.get("device_id"))
            if area:
                self._area_of[eid] = area
            if e.get("name"):
                self._names[eid] = e["name"]
        self._zones = zones_of({
            str(s.get("entity_id")): (self._entry_of.get(str(s.get("entity_id")), ""), [m for m in (s.get("attributes") or {}).get("hvac_modes") or [] if isinstance(m, str)])
            for s in states or []
            if str(s.get("entity_id") or "").startswith("climate.") and str(s.get("entity_id")) not in self._skip
        })
        self._floor = min((t for t in (stamp(s.get("last_changed")) for s in states or []) if t), default=0.0)
        self.members = groups_in(states or [])
        self._doors = {
            str(s.get("entity_id")): self._entry_of.get(str(s.get("entity_id")), "")
            for s in states or []  # (hidden ones too: a scene or a group can still open them)
            if entrance(str(s.get("entity_id") or ""), s.get("attributes") or {})
        }
        entities: dict[str, dict[str, Any]] = {}
        for s in states or []:
            entity = self._entity(s)
            if entity is not None:
                entities[entity["id"]] = entity
        self.entities = entities
        self.speakers = {eid: {**facts, "name": entities[eid].get("name") or facts["name"]} for eid, facts in speakers.items() if eid in entities}
        self.speaker_brands = {str(f.get("brand")) for f in self.speakers.values()}
        self.changes.put_nowait(("snapshot", None))

    def set_music(self, playing_to: dict[str, str]) -> None:
        """Which speakers the music service can play to has changed."""
        if playing_to == self.music_of:
            return
        self.music_of = dict(playing_to)
        for eid, e in self.entities.items():
            can = (e.get("x") or {}).get("can")
            if e["domain"] != "media_player" or not isinstance(can, list):
                continue
            if eid in self.music_of and "music" not in can:
                can.append("music")
            elif eid not in self.music_of and "music" in can:
                can.remove("music")
        self.changes.put_nowait(("snapshot", None))

    def _entity(self, s: dict[str, Any]) -> dict[str, Any] | None:
        eid = str(s.get("entity_id") or "")
        domain = eid.split(".", 1)[0]
        if not shown(domain) or eid in self._skip:
            return None
        attrs = s.get("attributes") or {}
        group = brand_group(domain, attrs)
        if group is not None:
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
        if domain == "light" and isinstance(attrs.get("brightness"), (int, float)):
            out["bri"] = round(attrs["brightness"] / 255 * 100)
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
                self._remember_mode(eid, state)
            last = self._modes().get(eid)
            if last:
                x["last"] = last
        if x:
            out["x"] = x
        return out

    def _modes(self) -> dict[str, str]:
        if self._last_mode is None:
            try:
                saved = json.loads((DATA_DIR / "last_modes.json").read_text())
                self._last_mode = {str(k): str(v) for k, v in saved.items()} if isinstance(saved, dict) else {}
            except (OSError, ValueError):
                self._last_mode = {}
        return self._last_mode

    def _remember_mode(self, eid: str, mode: str) -> None:
        modes = self._modes()
        if modes.get(eid) == mode:
            return
        modes[eid] = mode
        if self.own is not None:
            return
        try:
            DATA_DIR.mkdir(parents=True, exist_ok=True)
            tmp = DATA_DIR / "last_modes.tmp"
            tmp.write_text(json.dumps(modes))
            tmp.replace(DATA_DIR / "last_modes.json")
        except OSError as e:
            log.warning("couldn't keep an air con's last mode: %s", e)

    async def do(self, entity_id: str, action: str, value: Any) -> None:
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
        call = service_for(domain, action, value, entity.get("x"), self._modes().get(entity_id))
        if call is None:
            raise RuntimeError("That can't be done.")
        await self.ask({"type": "call_service", "domain": call[0], "service": call[1], "service_data": call[2], "target": {"entity_id": entity_id}})

    async def art(self, entity_id: str) -> dict[str, str]:
        """The picture of what a speaker is playing, through Home Assistant's
        own proxy (never fetched from wherever the speaker says it is)."""
        if entity_id not in self.entities or not entity_id.startswith("media_player."):
            raise RuntimeError("That device isn't here any more.")
        token = await self.token()
        async with self.session.get(f"{self.base}/api/media_player_proxy/{entity_id}", headers={"Authorization": f"Bearer {token}"}, timeout=aiohttp.ClientTimeout(total=10)) as r:
            kind = (r.headers.get("Content-Type") or "").split(";", 1)[0].strip().lower()
            if r.status != 200 or kind not in ART_TYPES:
                raise RuntimeError("No picture.")
            body = await r.content.read(ART_MAX + 1)
            if len(body) > ART_MAX:
                raise RuntimeError("No picture.")
        return {"type": kind, "b64": base64.b64encode(body).decode()}

    # -- Home Assistant's REST API (set-up steps live there)

    async def rest(self, method: str, path: str, body: Any = None) -> Any:
        if method != "GET" and (self.mine is not True or only_entities() is not None):
            raise RuntimeError(NOT_OURS if only_entities() is None else ONLY_THESE)
        token = await self.token()
        async with self.session.request(method, f"{self.base}/api{path}", json=body, headers={"Authorization": f"Bearer {token}"}, timeout=aiohttp.ClientTimeout(total=40)) as r:
            text = await r.text()
            if r.status >= 400:
                try:
                    said = json.loads(text).get("message")
                except Exception:  # noqa: BLE001
                    said = None
                raise RuntimeError(str(said or f"Home Assistant said {r.status}.")[:200])
            return json.loads(text) if text else None

    async def words(self, brand: str) -> dict[str, str]:
        """Home Assistant's own wording for a brand's set-up steps."""
        if brand not in self._words:
            try:
                got = await self.ask({"type": "frontend/get_translations", "language": "en", "category": "config", "integration": [brand], "config_flow": True})
                self._words[brand] = dict((got or {}).get("resources") or {})
            except Exception:  # noqa: BLE001
                self._words[brand] = {}
        return self._words[brand]

    async def brand_names(self) -> dict[str, dict[str, Any]]:
        """Every brand Home Assistant knows, by its id: name, whether it
        works through a cloud, what kind of thing it is."""
        if not self._manifests:
            got = await self.ask({"type": "integration/descriptions"}) or {}
            self._manifests = flat_brands(got)
        return self._manifests

    async def op(self, op: str, a: dict[str, Any]) -> Any:
        """One thing the server asked for. Returns plain data."""
        if a.get("wipe") is True and self.mine is not True:
            # The server checks this too (``manage.wipe_box``).
            raise RuntimeError("Promptly didn't set this Home Assistant up, so it isn't emptied.")
        # Refused here in words; ``_may`` and ``rest`` refuse whatever gets past.
        if only_entities() is not None:
            if op not in FOR_A_TEST:
                raise RuntimeError(ONLY_THESE)
        elif self.mine is not True and op not in FOR_THEIRS and not op.startswith("music."):
            raise RuntimeError(NOT_OURS)
        if op == "do":
            await self.do(str(a.get("entity") or ""), str(a.get("action") or ""), a.get("value"))
            return None
        if op == "art":
            return await self.art(str(a.get("entity") or ""))
        if op == "brands":
            return brands_for(await self.brand_names(), set(await self.rest("GET", "/config/config_entries/flow_handlers") or []), str(a.get("q") or ""))
        if op == "flows.found":
            names = await self.brand_names()
            out = []
            for f in await self.ask({"type": "config_entries/flow/progress"}) or []:
                ctx = f.get("context") or {}
                if ctx.get("source") in (None, "user", "reauth", "reconfigure", "import", "system") or f.get("handler") in NOT_BRANDS:
                    continue
                out.append(found_one(f, names, await self.words(str(f.get("handler")))))
            return out
        if op == "flows.start":
            brand = str(a.get("brand") or "")
            if not can_start(brand, await self.brand_names(), set(await self.rest("GET", "/config/config_entries/flow_handlers") or [])):
                raise RuntimeError("That isn't something Promptly can add.")
            return await self._shaped(await self.rest("POST", "/config/config_entries/flow", {"handler": brand, "show_advanced_options": False}))
        if op == "flows.get":
            return await self._shaped(await self.rest("GET", f"/config/config_entries/flow/{a.get('flow')}"))
        if op == "flows.step":
            given = a.get("input") if isinstance(a.get("input"), dict) else {}
            # Someone is answering a set-up: what it makes is theirs (see _enforce).
            mark = [time.time(), 0.0]
            self._steps = [w for w in self._steps[-20:] if not w[1] or time.time() - w[1] < 600] + [mark]
            try:
                return await self._shaped(await self.rest("POST", f"/config/config_entries/flow/{a.get('flow')}", given))
            finally:
                mark[1] = time.time()
        if op == "flows.abort":
            try:
                await self.rest("DELETE", f"/config/config_entries/flow/{a.get('flow')}")
            except RuntimeError:
                pass  # already finished
            return None
        if op == "entries.list":
            names = await self.brand_names()
            return [
                {"id": e["entry_id"], "brand": e["domain"], "brand_name": (names.get(e["domain"]) or {}).get("name") or e["domain"], "title": e.get("title") or "", "state": e.get("state") or ""}
                for e in await self.rest("GET", "/config/config_entries/entry") or []
                if e.get("domain") not in NOT_BRANDS and e.get("source") not in ("system", "ignore")
            ]
        if op == "entries.remove":
            await self.rest("DELETE", f"/config/config_entries/entry/{a.get('entry')}")
            return None
        if op == "areas.create":
            name = str(a.get("name") or "").strip()[:60]
            # "A new room" that's already there is that room, not an error.
            for area in await self.ask({"type": "config/area_registry/list"}) or []:
                if str(area.get("name") or "").strip().lower() == name.lower():
                    return {"id": area["area_id"], "name": area["name"]}
            made = await self.ask({"type": "config/area_registry/create", "name": name})
            return {"id": made["area_id"], "name": made["name"]}
        if op == "areas.rename":
            await self.ask({"type": "config/area_registry/update", "area_id": str(a.get("area")), "name": str(a.get("name") or "")[:60]})
            return None
        if op == "areas.delete":
            await self.ask({"type": "config/area_registry/delete", "area_id": str(a.get("area"))})
            return None
        if op == "areas.merge":
            await self._merge_rooms(str(a.get("area") or ""), str(a.get("into") or ""))
            return None
        if op == "areas.order":
            have = [x["area_id"] for x in await self.ask({"type": "config/area_registry/list"}) or []]
            want = [str(i) for i in a.get("order") or [] if str(i) in have]
            await self.ask({"type": "config/area_registry/reorder", "area_ids": want + [i for i in have if i not in want]})
            return None
        if op == "devices.place":
            area = str(a.get("area") or "")
            done: set[str] = set()
            moved = failed = 0
            for eid in [str(i) for i in a.get("entities") or []][:200]:
                device = self._device_of.get(eid)
                if device in done:
                    continue
                # One that can't be moved doesn't stop the rest.
                try:
                    await self._device_update({"entity_id": eid, "device_id": device, "area": area})
                    moved += 1
                except RuntimeError:
                    failed += 1
                if device:
                    done.add(device)
            if failed and not moved:
                raise RuntimeError(CANT_PLACE)
            return None
        if op == "room.lights":
            action = str(a.get("action") or "")
            lights = list(self.lights_in(a))
            if not lights or action not in ("turn_on", "turn_off"):
                raise RuntimeError("There are no lights in that room.")
            await self.ask({"type": "call_service", "domain": "light", "service": action, "service_data": {}, "target": {"entity_id": lights_target(lights, self.groups)}})
            return None
        if op == "room.dim":
            bri = a.get("bri")
            lights = lights_to_dim(self.lights_in(a), None)
            if not lights or not isinstance(bri, int) or not 1 <= bri <= 100:
                raise RuntimeError("There are no lights in that room.")
            # (A light that can't be dimmed takes this as "on": Home Assistant leaves the number out for it.)
            await self.ask({"type": "call_service", "domain": "light", "service": "turn_on", "service_data": {"brightness_pct": bri}, "target": {"entity_id": lights_target(lights, self.groups)}})
            return None
        if op == "note.clear":
            if self._policy is not None and self._policy.get("note"):
                self._policy["note"] = None
                self._save_policy()
                self.changes.put_nowait(("snapshot", None))
            return None
        if op == "device.update":
            await self._device_update(a)
            return None
        if op == "ha.open":
            if self.door is None:
                raise RuntimeError("That isn't possible on this computer.")
            await self.door.switch(a.get("on") is True, str(a.get("password") or ""))
            self.changes.put_nowait(("snapshot", None))
            return self.door.shape()
        if op.startswith("music."):
            if self.music is None:
                raise RuntimeError(NO_MUSIC)
            return await self.music.op(op, a)
        raise RuntimeError("This box doesn't know how to do that yet. It may need updating.")

    def lights_in(self, a: dict[str, Any]) -> dict[str, dict[str, Any]]:
        """A room's lights: the ones named (the server keeps the rooms of a
        Home Assistant that isn't ours), else Home Assistant's own room."""
        named = a.get("entities")
        area = str(a.get("area") or "")
        return {
            eid: e
            for eid, e in self.entities.items()
            if e["domain"] == "light" and (eid in named if isinstance(named, list) else bool(area) and e.get("area") == area)
        }

    async def _merge_rooms(self, gone: str, into: str) -> None:
        """Everything in one room moves to another, and the first goes."""
        have = {x["area_id"] for x in await self.ask({"type": "config/area_registry/list"}) or []}
        if gone == into or gone not in have or into not in have:
            raise RuntimeError("Pick two different rooms.")
        for d in await self.ask({"type": "config/device_registry/list"}) or []:
            if d.get("area_id") == gone:
                await self.ask({"type": "config/device_registry/update", "device_id": d["id"], "area_id": into})
        for e in await self.ask({"type": "config/entity_registry/list"}) or []:
            if e.get("area_id") == gone:
                await self.ask({"type": "config/entity_registry/update", "entity_id": e["entity_id"], "area_id": into})
        await self.ask({"type": "config/area_registry/delete", "area_id": gone})

    async def _device_update(self, a: dict[str, Any]) -> None:
        device = a.get("device_id")
        entity = a.get("entity_id")
        if not device and entity:
            for e in await self.ask({"type": "config/entity_registry/list"}) or []:
                if e["entity_id"] == entity:
                    device = e.get("device_id")
                    break
        change: dict[str, Any] = {}
        if "area" in a:
            change["area_id"] = a["area"] or None
        if device:
            if a.get("name"):
                change["name_by_user"] = str(a["name"])[:80]
            await self.ask({"type": "config/device_registry/update", "device_id": device, **change})
        elif entity:
            if a.get("name"):
                change["name"] = str(a["name"])[:80]
            try:
                await self.ask({"type": "config/entity_registry/update", "entity_id": entity, **change})
            except RuntimeError as e:
                # A few devices give Home Assistant nothing to remember them by.
                raise RuntimeError(CANT_PLACE if "not found" in str(e).lower() else str(e)) from e
        else:
            raise RuntimeError("Which device?")

    async def _shaped(self, result: dict[str, Any]) -> dict[str, Any]:
        brand = str(result.get("handler") or "")
        names = await self.brand_names()
        out = shape_flow(result, await self.words(brand), (names.get(brand) or {}).get("name") or brand)
        if out["kind"] == "elsewhere" and out.get("flow"):
            # It can't be finished here: don't leave it half-started on the box.
            try:
                await self.rest("DELETE", f"/config/config_entries/flow/{out['flow']}")
            except RuntimeError:
                pass
        if out["kind"] == "done":
            entry = str(out.get("entry_id") or "")
            self._chose(entry)
            # What it brought, already in the rooms the brand knows them by
            # (Home Assistant makes a room for a new name): said in a line.
            await asyncio.sleep(1.0)  # its parts are still arriving
            try:
                devices = await self.ask({"type": "config/device_registry/list"}) or []
                registry = await self.ask({"type": "config/entity_registry/list"}) or []
                areas = {x["area_id"]: x["name"] for x in await self.ask({"type": "config/area_registry/list"}) or []}
                groups = {str(st.get("entity_id")) for st in await self.ask({"type": "get_states"}) or [] if brand_group(str(st.get("entity_id") or "").split(".", 1)[0], st.get("attributes") or {})}
                out.update(brought(entry, devices, registry, groups, areas))
            except Exception as e:  # noqa: BLE001 - it's added; the page just says less
                log.warning("couldn't list what was added: %s", e)
                out.update(things=[], summary=[], loose=0)
        return out


# ------------------------------------------------------------------ music
#
# "Play Miles Davis in the lounge": a streaming service, played to a speaker
# the home already has. Home Assistant can't do that by itself (Tidal can only
# be started from Tidal's own app), so the box also runs Music Assistant, out
# of sight like Home Assistant. This talks to it directly (its JSON API), not
# through Home Assistant's add-in for it: that would put every speaker in the
# home a second time.
#
# Nothing joins by itself here either: Music Assistant only gets the ways of
# playing that the home's own speakers need (``wanted_players``), and only
# plays to speakers that are in the home (``music_map``).

NO_MUSIC = "This home's box has no music service. It may need updating."
MUSIC_DOWN = "The music service on the home's box isn't answering. Try again in a minute."
# Streaming services a home can link: Music Assistant's id -> its name.
MUSIC_BRANDS: dict[str, str] = {"tidal": "Tidal"}
# The brand a speaker came with (Home Assistant's id) -> how Music Assistant plays to it.
MUSIC_PLAYERS: dict[str, str] = {
    "wiim": "wiim", "linkplay": "wiim", "sonos": "sonos", "cast": "chromecast", "dlna_dmr": "dlna",
    "heos": "heos", "bluesound": "bluesound", "yamaha_musiccast": "musiccast", "apple_tv": "airplay",
}
MUSIC_KINDS = ("artist", "album", "track", "playlist", "radio")
_PLURAL = {"artist": "artists", "album": "albums", "track": "tracks", "playlist": "playlists", "radio": "radio"}
_MUSIC_URI = re.compile(r"^([a-z0-9_]{1,40}(?:--[A-Za-z0-9]{1,24})?)://(artist|album|track|playlist|radio)/([^\s/?#][^\s?#]{0,199})$")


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


def _host_of(url: Any) -> str:
    m = re.match(r"^https?://\[?([0-9a-fA-F:.]+?)\]?(?::\d+)?(?:/|$)", str(url or ""))
    return m.group(1) if m else ""


def speaker_facts(device: dict[str, Any], entry: dict[str, Any]) -> dict[str, Any]:
    """What tells one speaker from another, from Home Assistant's lists."""
    idents = {ident_key(i[1]) for i in device.get("identifiers") or [] if isinstance(i, (list, tuple)) and len(i) == 2}
    idents.add(ident_key(entry.get("unique_id")))
    macs = {ident_key(c[1]) for c in device.get("connections") or [] if isinstance(c, (list, tuple)) and len(c) == 2 and c[0] == "mac"}
    return {
        "name": str(device.get("name_by_user") or device.get("name") or entry.get("original_name") or ""),
        "idents": sorted(i for i in idents if len(i) >= 8),
        "macs": sorted(m for m in macs if len(m) == 12),
        "ip": _host_of(device.get("configuration_url")),
        "brand": str(entry.get("platform") or ""),
    }


def music_map(speakers: dict[str, dict[str, Any]], players: list[dict[str, Any]]) -> dict[str, str]:
    """Which of Music Assistant's players is which speaker in the home:
    entity -> player id. By the device's own id, then its network card, then
    its address, and last by a name only one of each has. A player that is
    nobody's speaker here is left out: it can't be played to."""
    facts: dict[str, dict[str, Any]] = {}
    for p in players:
        if not isinstance(p, dict) or not p.get("player_id") or p.get("type", "player") != "player" or p.get("enabled") is False:
            continue
        info = p.get("device_info") if isinstance(p.get("device_info"), dict) else {}
        ids = info.get("identifiers") if isinstance(info.get("identifiers"), dict) else {}
        facts[str(p["player_id"])] = {
            "idents": {ident_key(p["player_id"]), *(ident_key(v) for k, v in ids.items() if k in ("uuid", "serial_number", "cast_uuid"))} - {""},
            "mac": ident_key(ids.get("mac_address")),
            "ip": str(ids.get("ip_address") or ""),
            "name": name_key(p.get("display_name") or p.get("name")),
        }
    out: dict[str, str] = {}
    taken: set[str] = set()

    def pair(match: Any) -> None:
        for eid in sorted(speakers):
            if eid in out:
                continue
            fits = [pid for pid, f in facts.items() if pid not in taken and match(speakers[eid], f)]
            if len(fits) == 1:
                out[eid] = fits[0]
                taken.add(fits[0])

    pair(lambda s, f: bool(set(s.get("idents") or []) & f["idents"]))
    pair(lambda s, f: bool(f["mac"]) and f["mac"] in (s.get("macs") or []))
    pair(lambda s, f: bool(f["ip"]) and f["ip"] == s.get("ip"))
    names: dict[str, int] = {}
    for s in speakers.values():
        names[name_key(s.get("name"))] = names.get(name_key(s.get("name")), 0) + 1
    theirs: dict[str, int] = {}
    for f in facts.values():
        theirs[f["name"]] = theirs.get(f["name"], 0) + 1
    pair(lambda s, f: bool(f["name"]) and f["name"] == name_key(s.get("name")) and names.get(f["name"]) == 1 and theirs.get(f["name"]) == 1)
    return out


def wanted_players(brands: set[str], extra: set[str]) -> set[str]:
    """The ways of playing Music Assistant should have: the ones this home's
    speakers need, and no others."""
    return {MUSIC_PLAYERS[b] for b in brands if b in MUSIC_PLAYERS} | (extra & set(MUSIC_PLAYERS.values()))


def music_uri(uri: Any, sources: set[str]) -> tuple[str, str] | None:
    """``(source, kind)`` of something to play, or None when it isn't one of
    this home's: never an address to fetch, only a search result's own name."""
    m = _MUSIC_URI.match(str(uri or ""))
    if not m:
        return None
    source = m.group(1)
    if source != "library" and source.split("--", 1)[0] not in sources:
        return None
    return source, m.group(2)


def shape_results(found: Any, kinds: list[str], sources: set[str], limit: int) -> list[dict[str, Any]]:
    """Music Assistant's search answer, as a short plain list."""
    out: list[dict[str, Any]] = []
    for kind in kinds:
        n = 0
        for item in (found if isinstance(found, dict) else {}).get(_PLURAL[kind]) or []:
            if not isinstance(item, dict) or n >= limit:
                continue
            uri = str(item.get("uri") or "")
            domains = {str(m.get("provider_domain") or "") for m in item.get("provider_mappings") or [] if isinstance(m, dict)}
            if music_uri(uri, sources) is None or (uri.startswith("library://") and not domains & sources):
                continue
            one: dict[str, Any] = {"uri": uri, "kind": kind, "name": str(item.get("name") or "").strip()[:120]}
            artists = [str(a.get("name") or "") for a in item.get("artists") or [] if isinstance(a, dict) and a.get("name")]
            if artists:
                one["artist"] = ", ".join(artists[:3])[:120]
            album = item.get("album")
            if isinstance(album, dict) and album.get("name"):
                one["album"] = str(album["name"])[:120]
            if kind == "playlist" and isinstance(item.get("owner"), str) and item["owner"]:
                one["by"] = item["owner"][:80]
            if isinstance(item.get("version"), str) and item["version"]:
                one["version"] = item["version"][:60]
            if one["name"]:
                out.append(one)
                n += 1
    return out


_SUGGEST_KINDS = ("playlist", "album", "artist", "track")


def shape_listed(items: Any, sources: set[str], limit: int) -> list[dict[str, Any]]:
    """Things Music Assistant lists by itself (played lately, suggested by
    the linked service), as the same short plain list a search gives. Only
    what this home may play; something from its own library only when the
    list says which service it came from."""
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict) or len(out) >= limit:
            continue
        uri, kind = str(item.get("uri") or ""), str(item.get("media_type") or "")
        got = music_uri(uri, sources)
        name = str(item.get("name") or "").strip()[:120]
        if got is None or got[1] != kind or kind not in _SUGGEST_KINDS or not name or uri in seen or item.get("is_playable") is False:
            continue
        if uri.startswith("library://"):
            domains = {str(m.get("provider_domain") or "") for m in item.get("provider_mappings") or [] if isinstance(m, dict)}
            if not domains & sources:
                continue
        seen.add(uri)
        one: dict[str, Any] = {"uri": uri, "kind": kind, "name": name}
        artists = [str(a.get("name") or "") for a in item.get("artists") or [] if isinstance(a, dict) and a.get("name")]
        if artists:
            one["artist"] = ", ".join(artists[:3])[:120]
        out.append(one)
    return out


def shape_link(step: Any, brand: str) -> dict[str, Any]:
    """One answer from a "link your account" flow. ``state``: ``open`` (go to
    the service's own site, with this code), ``wait``, ``done``, ``stopped``."""
    name = MUSIC_BRANDS.get(brand, brand)
    if not isinstance(step, dict):
        return {"state": "stopped", "brand": brand, "text": f"Linking {name} stopped. Start again."}
    kind = step.get("type")
    if kind == "finish":
        return {"state": "done", "brand": brand, "name": name}
    url = str(step.get("url") or "")
    if kind == "external" and url.startswith("https://"):
        out: dict[str, Any] = {"state": "open", "brand": brand, "name": name, "flow": str(step.get("flow_id") or ""), "url": url[:300]}
        code = url.rstrip("/").rsplit("/", 1)[-1]
        if re.fullmatch(r"[A-Za-z0-9-]{4,12}", code):
            out["code"] = code
        if isinstance(step.get("expires_at"), (int, float)):
            out["until"] = int(step["expires_at"])
        return out
    if kind == "progress":
        return {"state": "wait", "brand": brand, "name": name, "flow": str(step.get("flow_id") or "")}
    return {"state": "stopped", "brand": brand, "text": f"{name} couldn't be linked. Start again."}


class Music:
    """The box's music service (Music Assistant), kept as out of sight as
    Home Assistant: set up by the connector, its sign-in kept on the box."""

    def __init__(self, session: aiohttp.ClientSession, ha: HomeAssistant, base: str) -> None:
        self.session, self.ha, self.base = session, ha, base.rstrip("/")
        # Advanced: more of Music Assistant's own sources or ways of playing to allow (its ids, comma-separated).
        self.extra = {x.strip() for x in os.environ.get("MUSIC_EXTRA", "").split(",") if x.strip()}
        self._token: str | None = None
        self._flows: dict[str, str] = {}  # link flows this box started -> brand
        self.up = False
        self._welcomed = False
        self._bound = False
        self._wiim_ips: list[str] | None = None

    # -- signing in (nobody ever sees Music Assistant's own screens)

    async def _post(self, path: str, body: dict[str, Any], token: str | None = None, timeout: float = 30.0) -> tuple[int, Any]:
        headers = {"Authorization": f"Bearer {token}"} if token else {}
        async with self.session.post(f"{self.base}{path}", json=body, headers=headers, timeout=aiohttp.ClientTimeout(total=timeout)) as r:
            text = await r.text()
            try:
                return r.status, json.loads(text) if text else None
            except ValueError:
                return r.status, text[:200]

    async def token(self) -> str:
        if self._token:
            return self._token
        saved = DATA_DIR / "music_token"
        if saved.exists():
            self._token = saved.read_text().strip()
            return self._token
        return await self._sign_in()

    async def _sign_in(self) -> str:
        owner = DATA_DIR / "music_owner.json"
        if owner.exists():
            creds = json.loads(owner.read_text())
            status, got = await self._post("/auth/login", {"provider_id": "builtin", "credentials": creds, "device_name": "Promptly box"})
            if status != 200 or not isinstance(got, dict) or not got.get("token"):
                raise RuntimeError("the music service refused the box's own sign-in")
        else:
            # A Music Assistant nobody has opened: make its one account.
            creds = {"username": "promptly", "password": secrets.token_urlsafe(24)}
            status, got = await self._post("/setup", {**creds, "device_name": "Promptly box"})
            if status != 200 or not isinstance(got, dict) or not got.get("token"):
                raise RuntimeError(
                    "This music service is already set up and the box has no sign-in for it. "
                    "Start from a fresh one (delete its data folder), or leave MUSIC_URL out."
                )
            log.info("set up a fresh music service")
            DATA_DIR.mkdir(parents=True, exist_ok=True)
            owner.write_text(json.dumps(creds))
            owner.chmod(0o600)
        self._token = str(got["token"])
        saved = DATA_DIR / "music_token"
        saved.write_text(self._token)
        saved.chmod(0o600)
        return self._token

    async def call(self, command: str, timeout: float = 30.0, **args: Any) -> Any:
        for attempt in (0, 1):
            try:
                status, got = await self._post("/api", {"message_id": "1", "command": command, "args": args}, await self.token(), timeout)
            except (aiohttp.ClientError, asyncio.TimeoutError) as e:
                raise RuntimeError(MUSIC_DOWN) from e
            if status == 401 and attempt == 0:
                self._token = None
                (DATA_DIR / "music_token").unlink(missing_ok=True)
                continue
            if status != 200:
                said = (got.get("details") or got.get("error")) if isinstance(got, dict) else got
                raise RuntimeError(str(said or MUSIC_DOWN)[:200])
            return got
        raise RuntimeError(MUSIC_DOWN)

    # -- keeping it in step with the home

    async def run(self) -> None:
        attempt = 0
        while True:
            try:
                await self.ha.ready.wait()
                try:
                    await self._bind()
                except RuntimeError as e:
                    if str(e) == MUSIC_DOWN:
                        raise
                    # Music matters more than where its page answers: carry on, and say so.
                    log.warning("music service: its own page stays where it was: %s", e)
                    self._bound = True
                await self._tidy()
                await self._look()
                if not self.up:
                    log.info("music service: ready, %d of the home's speakers can play from it", len(self.ha.music_of))
                self.up, attempt = True, 0
                await asyncio.sleep(20)
            except asyncio.CancelledError:
                raise
            except Exception as e:  # noqa: BLE001
                if self.up or attempt == 0:
                    log.warning("music service: %s", e)
                self.up = False
                self.ha.set_music({})
                attempt += 1
                await asyncio.sleep(backoff(attempt))

    async def _bind(self) -> None:
        """Music Assistant's own page answers on every address the computer
        has unless told otherwise, which on a shared network is the whole
        home network. Nobody needs it there: speakers fetch music from its
        other port (the stream server, which also hands them the cover art).
        With ``MUSIC_BIND`` it is told to answer on that one address only.

        Only when that is where this connector reaches it: an address the
        connector can't dial would lock the box out of its own music."""
        want = os.environ.get("MUSIC_BIND", "").strip()
        if not want or self._bound:
            return
        if _host_of(self.base + "/") != want:
            log.warning("music service: MUSIC_BIND=%s isn't where MUSIC_URL reaches it, so its page stays as it is", want)
            self._bound = True
            return
        if await self.call("config/core/get_value", domain="webserver", key="bind_ip") == want:
            self._bound = True
            return
        try:
            await self.call("config/core/save", domain="webserver", values={"bind_ip": want}, timeout=30.0)
        except RuntimeError as e:
            # It restarts its web server under this very call: no answer is the usual answer.
            if str(e) != MUSIC_DOWN:
                raise
        for _ in range(10):
            await asyncio.sleep(2)
            try:
                if await self.call("config/core/get_value", domain="webserver", key="bind_ip") == want:
                    log.info("music service: its own page now answers on %s only", want)
                    self._bound = True
                    return
            except RuntimeError as e:
                if str(e) != MUSIC_DOWN:
                    raise
        raise RuntimeError("the music service didn't come back after being told where to answer")

    async def _tidy(self) -> None:
        """Music Assistant starts out looking for every AirPlay, Chromecast
        and DLNA speaker on the network. Leave it only the ways of playing
        this home's own speakers need, and finish its welcome."""
        if not self._welcomed:
            try:
                await self.call("config/onboard_complete")
            except RuntimeError as e:
                if str(e) == MUSIC_DOWN:
                    raise
            self._welcomed = True
        want = wanted_players(self.ha.speaker_brands, self.extra)
        have = {str(p.get("domain")): str(p.get("instance_id")) for p in await self.call("config/providers", provider_type="player") or [] if isinstance(p, dict)}
        for domain, instance in have.items():
            if domain in set(MUSIC_PLAYERS.values()) and domain not in want:
                await self.call("config/providers/remove", instance_id=instance)
                log.info("music service: not looking for %s speakers (none in this home)", domain)
        for domain in sorted(want - set(have)):
            await self.call("config/providers/setup", provider_domain=domain)
            log.info("music service: can now play to %s speakers", domain)
        # A speaker added by its address (no finding on this network): say where it is.
        if "wiim" in want:
            ips = sorted({s["ip"] for s in self.ha.speakers.values() if s.get("brand") in ("wiim", "linkplay") and s.get("ip")})
            if ips and ips != self._wiim_ips:
                try:
                    await self.call("config/providers/save", provider_domain="wiim", instance_id=have.get("wiim") or "wiim", values={"manual_discovery_ip_addresses": ips})
                    self._wiim_ips = ips
                except RuntimeError as e:
                    log.warning("music service: couldn't tell it where the WiiM speakers are: %s", e)

    async def _look(self) -> None:
        players = [p for p in await self.call("players/all") or [] if isinstance(p, dict) and p.get("available")]
        self.ha.set_music(music_map(self.ha.speakers, players))

    async def sources(self) -> list[dict[str, str]]:
        return [
            {"id": str(p["instance_id"]), "brand": str(p["domain"]), "name": MUSIC_BRANDS[str(p["domain"])]}
            for p in await self.call("config/providers", provider_type="music") or []
            if isinstance(p, dict) and p.get("domain") in MUSIC_BRANDS and p.get("enabled", True)
        ]

    def _allowed(self, sources: list[dict[str, str]]) -> set[str]:
        return {s["brand"] for s in sources} | (self.extra - set(MUSIC_PLAYERS.values()))

    async def _whole(self, items: Any, limit: int) -> list[dict[str, Any]]:
        """A list that names things from the library without saying which
        service each came from: look the first few up, so that is known."""
        out: list[dict[str, Any]] = []
        for item in items if isinstance(items, list) else []:
            if not isinstance(item, dict) or len(out) >= limit:
                continue
            uri = str(item.get("uri") or "")
            if uri.startswith("library://") and not item.get("provider_mappings") and _MUSIC_URI.match(uri):
                try:
                    full = await self.call("music/item_by_uri", uri=uri)
                except RuntimeError as e:
                    if str(e) == MUSIC_DOWN:
                        raise
                    continue
                item = full if isinstance(full, dict) else item
            out.append(item)
        return out

    async def _suggest(self, allowed: set[str], limit: int) -> list[dict[str, Any]]:
        """Something to put on when nobody said what: what was played here
        lately, then what the linked service suggests for this account."""
        recent = await self.call("music/recently_played_items", limit=12, media_types=list(_SUGGEST_KINDS), fully_played_only=False)
        out = shape_listed(await self._whole(recent, 6), allowed, limit)
        if len(out) >= limit:
            return out
        try:
            rows = await self.call("music/recommendations", timeout=40.0)
        except RuntimeError as e:
            if str(e) == MUSIC_DOWN:
                raise
            rows = []
        # The linked service's own rows first (its mixes and playlists), then the library's.
        rows = [r for r in rows or [] if isinstance(r, dict) and r.get("provider") and r.get("item_id")]
        rows.sort(key=lambda r: str(r["provider"]).split("--", 1)[0] not in allowed)
        for row in rows[:5]:
            items = row.get("items")
            if not items:
                try:
                    items = await self.call("music/recommendations/items", provider=str(row["provider"]), item_id=str(row["item_id"]), timeout=40.0)
                except RuntimeError as e:
                    if str(e) == MUSIC_DOWN:
                        raise
                    continue
            for one in shape_listed(await self._whole(items, 4), allowed, limit):
                if one["uri"] not in {o["uri"] for o in out}:
                    out.append(one)
            if len(out) >= limit:
                break
        return out[:limit]

    async def op(self, op: str, a: dict[str, Any]) -> Any:
        """One thing the server asked for about music. Plain data out; a
        streaming service's sign-in never leaves the box."""
        if op == "music.status":
            return {
                "brands": [{"id": b, "name": n} for b, n in MUSIC_BRANDS.items()],
                "sources": await self.sources(),
                "speakers": sorted(self.ha.music_of),
            }
        if op == "music.link.start":
            brand = str(a.get("brand") or "")
            if brand not in MUSIC_BRANDS:
                raise RuntimeError("That isn't a music service Promptly can link.")
            if any(s["brand"] == brand for s in await self.sources()):
                raise RuntimeError(f"{MUSIC_BRANDS[brand]} is already linked.")
            for flow, b in list(self._flows.items()):  # one at a time: the last one asked for
                if b == brand:
                    await self._abort(flow)
            shaped = shape_link(await self.call("config/providers/setup", provider_domain=brand), brand)
            if shaped.get("flow"):
                self._flows[shaped["flow"]] = brand
            return shaped
        if op == "music.link.get":
            flow = str(a.get("flow") or "")
            brand = self._flows.get(flow)
            if brand is None:
                raise RuntimeError("That link has ended. Start again.")
            try:
                step = await self.call("config/flows/get", flow_id=flow)
            except RuntimeError as e:
                if str(e) == MUSIC_DOWN:
                    raise
                # Gone: it finished (the service is there now) or it ran out.
                self._flows.pop(flow, None)
                done = any(s["brand"] == brand for s in await self.sources())
                return shape_link({"type": "finish"} if done else None, brand)
            shaped = shape_link(step, brand)
            if shaped["state"] in ("done", "stopped"):
                self._flows.pop(flow, None)
            return shaped
        if op == "music.link.abort":
            await self._abort(str(a.get("flow") or ""))
            return None
        if op == "music.unlink":
            wanted = str(a.get("source") or "")
            if not any(s["id"] == wanted for s in await self.sources()):
                raise RuntimeError("That isn't linked.")
            await self.call("config/providers/remove", instance_id=wanted)
            return None
        if op == "music.search":
            q = str(a.get("q") or "").strip()[:120]
            asked = a.get("kinds") if isinstance(a.get("kinds"), list) else []
            kinds = [k for k in asked if k in MUSIC_KINDS] or list(MUSIC_KINDS[:4])
            limit = a.get("limit") if isinstance(a.get("limit"), int) and not isinstance(a.get("limit"), bool) else 5
            limit = min(max(limit, 1), 10)
            allowed = self._allowed(await self.sources())
            if not q:
                raise RuntimeError("What should be played?")
            if not allowed:
                raise RuntimeError("No music service is linked to this home yet.")
            found = await self.call("music/search", search_query=q, media_types=kinds, limit=limit, timeout=40.0)
            return shape_results(found, kinds, allowed, limit)
        if op == "music.suggest":
            allowed = self._allowed(await self.sources())
            if not allowed:
                raise RuntimeError("No music service is linked to this home yet.")
            return await self._suggest(allowed, 5)
        if op == "music.play":
            entity = str(a.get("entity") or "")
            player = self.ha.music_of.get(entity)
            if player is None or entity not in self.ha.entities:
                raise RuntimeError("That speaker can't play from a music service.")
            if music_uri(a.get("uri"), self._allowed(await self.sources())) is None:
                raise RuntimeError("That isn't something from this home's music.")
            args: dict[str, Any] = {"queue_id": player, "media": str(a["uri"]), "option": "replace"}
            if a.get("radio") is True:
                # A mix that never ends, starting from this artist, song or
                # playlist: its own songs and ones like them.
                try:
                    await self.call("player_queues/play_media", timeout=40.0, **{**args, "media": f"radio_playlist://playlist/{a['uri']}"})
                    return {"mix": True}
                except RuntimeError as e:
                    if str(e) == MUSIC_DOWN:
                        raise
                    log.info("music service: no mix from %s (%s); playing it as it is", a["uri"], str(e)[:120])
                    args["shuffle"] = True
            elif a.get("shuffle") is True:
                args["shuffle"] = True
            try:
                await self.call("player_queues/play_media", timeout=40.0, **args)
            except RuntimeError as e:
                if str(e) == MUSIC_DOWN or "server error" not in str(e).lower():
                    raise
                # Its own "Internal server error" says nothing to a person.
                raise RuntimeError("The music service couldn't start that on the speaker. Try again, or ask for something else.") from e
            return None
        raise RuntimeError("This box doesn't know how to do that yet. It may need updating.")

    async def _abort(self, flow: str) -> None:
        if self._flows.pop(flow, None) is None:
            return
        try:
            await self.call("config/flows/abort", flow_id=flow)
        except RuntimeError:
            pass  # already over


# ------------------------------------------------------------------ Home Assistant's own screens


HA_USER = "home"
PASSWORD_MIN = 10


def at_home(peer: str) -> bool:
    """An address on the home's own network (or this computer). Never one
    from the internet, whatever the router lets through."""
    try:
        ip = ipaddress.ip_address(peer.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return ip.is_private or ip.is_loopback or ip.is_link_local


class Door:
    """The bundled Home Assistant's own screens, on the home network.

    Home Assistant itself only answers on this computer (``ha_config.py``).
    When somebody who looks after the home turns this on, the connector
    passes connections on to it from a port of its own, to addresses on the
    home network and no others; off, the port is closed. (So where Home
    Assistant itself listens never changes: it treats that as a five-minute
    trial, and the connector relies on it.) They sign in there as "home"
    with a password they chose: it goes straight into Home Assistant and
    isn't kept here. Only for one Promptly set up.

    ``at``: the address people open, where this can't tell by itself (on
    Docker Desktop, the computer's own "localhost")."""

    def __init__(self, ha: HomeAssistant, port: int, host: str = "0.0.0.0", at: str = "") -> None:
        self.ha, self.port, self.host, self.at = ha, port, host, at.rstrip("/")
        self.answers = False  # seen to work, so the address can be shown
        self.since = self.until = 0.0  # when it was last open
        self.server: asyncio.Server | None = None
        self._lines: set[asyncio.StreamWriter] = set()
        self._lock = asyncio.Lock()

    @property
    def _saved(self) -> Path:
        return DATA_DIR / "ha_open.json"

    def shape(self) -> dict[str, Any]:
        out: dict[str, Any] = {"can": self.ha.mine is True and not self.ha.supervised, "on": self.server is not None}
        if self.server is not None:
            out["user"] = HA_USER
            if self.answers:
                out["at"] = self.at or f"http://{_our_address()}:{self.port}"
        return out

    def was_open(self, when: float) -> bool:
        """Whether somebody could have been in Home Assistant's screens then."""
        return bool(self.since) and self.since - 2 <= when and (self.server is not None or when <= self.until + 2)

    def _save(self) -> None:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        self._saved.write_text(json.dumps({"on": self.server is not None, "since": self.since, "until": self.until}))

    async def _look(self) -> None:
        """Does it really answer, the way somebody at home would reach it?"""
        host = "127.0.0.1" if self.at else _our_address()
        for n in range(6):
            try:
                async with self.ha.session.get(f"http://{host}:{self.port}/manifest.json", timeout=aiohttp.ClientTimeout(total=5), allow_redirects=False) as r:
                    self.answers = r.status == 200
            except (aiohttp.ClientError, asyncio.TimeoutError, OSError):
                self.answers = False
            if self.answers or self.server is None:
                return
            await asyncio.sleep(0.5 * n)
        log.warning("Home Assistant's own screens don't answer on port %d", self.port)

    async def run(self) -> None:
        """After a restart: as it was left."""
        await self.ha.ready.wait()
        try:
            saved = json.loads(self._saved.read_text())
            was, self.since, self.until = saved.get("on") is True, float(saved.get("since") or 0), float(saved.get("until") or 0)
        except (OSError, ValueError, AttributeError, TypeError):
            was = False
        if was and self.ha.mine is True and only_entities() is None:
            try:
                await self._listen()
                await self._look()
                self.ha.changes.put_nowait(("snapshot", None))
            except RuntimeError as e:
                log.warning("Home Assistant's own screens: %s", e)

    async def switch(self, on: bool, password: str) -> None:
        async with self._lock:
            if not on:
                if self.server is not None:
                    self.until = time.time()
                await self._close()
            else:
                if self.ha.mine is not True or self.ha.supervised or only_entities() is not None:
                    raise RuntimeError(NOT_OURS)
                await self._account(password)
                if self.server is None:
                    self.since = time.time()
                await self._listen()
                await self._look()
            self._save()

    async def _account(self, password: str) -> None:
        """The sign-in for a person, apart from Promptly's own."""
        if len(password) < PASSWORD_MIN or len(password) > 200:
            raise RuntimeError(f"Pick a password of {PASSWORD_MIN} letters or more.")
        users = await self.ha.ask({"type": "config/auth/list"}) or []
        mine = next((u for u in users if u.get("username") == HA_USER), None)
        if mine is not None:
            await self.ha.ask({"type": "config/auth_provider/homeassistant/admin_change_password", "user_id": mine["id"], "password": password})
            return
        made = await self.ha.ask({"type": "config/auth/create", "name": "Home", "group_ids": ["system-admin"], "local_only": True})
        user = str((made.get("user") or {}).get("id") or "")
        try:
            await self.ha.ask({"type": "config/auth_provider/homeassistant/create", "user_id": user, "username": HA_USER, "password": password})
        except RuntimeError:
            await self.ha.ask({"type": "config/auth/delete", "user_id": user})
            raise

    async def _listen(self) -> None:
        if self.server is not None:
            return
        try:
            self.server = await asyncio.start_server(self._pass_on, self.host, self.port)
        except OSError as e:
            raise RuntimeError(f"Port {self.port} on this computer is taken. Set HOME_OPEN_PORT in .env to a free one.") from e
        log.info("Home Assistant's own screens can be opened on the home network, port %d", self.port)

    async def _close(self) -> None:
        server, self.server = self.server, None
        self.answers = False
        if server is not None:
            server.close()
        for line in list(self._lines):
            line.close()

    async def _pass_on(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        peer = str((writer.get_extra_info("peername") or ("",))[0])
        if self.server is None or not at_home(peer) or len(self._lines) > 400:
            writer.close()
            return
        host, _, port = self.ha.base.split("://", 1)[-1].partition("/")[0].partition(":")
        try:
            up_reader, up_writer = await asyncio.wait_for(asyncio.open_connection(host, int(port or 80)), timeout=10)
        except (OSError, asyncio.TimeoutError):
            writer.close()
            return
        self._lines |= {writer, up_writer}

        async def copy(src: asyncio.StreamReader, dst: asyncio.StreamWriter) -> None:
            try:
                while data := await src.read(65536):
                    dst.write(data)
                    await dst.drain()
            except (OSError, asyncio.CancelledError):
                pass
            finally:
                dst.close()

        try:
            await asyncio.gather(copy(reader, up_writer), copy(up_reader, writer))
        finally:
            self._lines -= {writer, up_writer}


def _our_address() -> str:
    """This computer on the home network. (Asks the routing table; nothing is sent.)"""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("192.0.2.1", 9))
            return str(s.getsockname()[0])
        except OSError:
            return "127.0.0.1"


# ------------------------------------------------------------------ the Promptly server


class Server:
    def __init__(self, session: aiohttp.ClientSession, setup: dict[str, str], ha: HomeAssistant) -> None:
        self.session, self.setup, self.ha = session, setup, ha
        self.url = setup["server"].replace("http", "ws", 1) + "/api/home/box/ws"

    async def run(self) -> None:
        attempt = 0
        while True:
            code = None
            try:
                async with self.session.ws_connect(self.url, heartbeat=None, max_msg_size=1024 * 1024) as ws:
                    await ws.send_json({"t": "hello", "box": self.setup["box"], "key": self.setup["key"], "v": VERSION})
                    welcome = await ws.receive_json(timeout=20)
                    if welcome.get("t") != "welcome":
                        raise RuntimeError("the server didn't say welcome")
                    attempt = 0
                    waiting = "waiting for Promptly Home to be turned on" if self.setup["box"] == BUILTIN_BOX else "waiting to be claimed"
                    log.info("connected to %s (%s)", self.setup["server"], "in a home" if welcome.get("claimed") else waiting)
                    await self._serve(ws)
                    code = ws.close_code
            except asyncio.CancelledError:
                raise
            except aiohttp.WSServerHandshakeError as e:
                log.warning("server refused the line: %s", e.status)
            except Exception as e:  # noqa: BLE001
                log.warning("server line: %s", e)
            if code == CLOSE_REVOKED:
                log.error("This box has been switched off by the server's admin. Trying again in 10 minutes.")
                await asyncio.sleep(600)
            elif code == CLOSE_BAD:
                log.error("The server doesn't know this box's setup string any more. Paste a new one from Admin → Home. Trying again in 5 minutes.")
                await asyncio.sleep(300)
            else:
                attempt += 1
                await asyncio.sleep(backoff(attempt))

    async def _serve(self, ws: aiohttp.ClientWebSocketResponse) -> None:
        sender = asyncio.create_task(self._send(ws))
        try:
            while True:
                frame = await ws.receive(timeout=70)  # the server pings every 25 s
                if frame.type != aiohttp.WSMsgType.TEXT:
                    return
                msg = json.loads(frame.data)
                t = msg.get("t")
                if t == "ping":
                    await ws.send_json({"t": "pong"})
                elif t == "req":
                    asyncio.create_task(self._req(ws, msg))
                elif t in ("claimed", "released"):
                    log.info("the server says this box was %s", "claimed into a home" if t == "claimed" else "released from its home")
        except asyncio.TimeoutError:
            log.warning("the server went quiet")
        finally:
            sender.cancel()

    async def _req(self, ws: aiohttp.ClientWebSocketResponse, msg: dict[str, Any]) -> None:
        answer: dict[str, Any] = {"t": "res", "id": msg.get("id")}
        try:
            args = msg.get("args") if isinstance(msg.get("args"), dict) else {}
            answer["data"] = await self.ha.op(str(msg.get("op") or ""), args)
            answer["ok"] = True
        except Exception as e:  # noqa: BLE001
            # Never what was typed: only what went wrong.
            answer.update(ok=False, error=str(e)[:200] or "That didn't work.")
            answer.pop("data", None)
        try:
            await ws.send_json(answer)
        except Exception:  # noqa: BLE001
            pass

    def _snapshot(self) -> dict[str, Any]:
        ha = self.ha
        msg: dict[str, Any] = {"t": "snapshot", "mine": ha.mine is True, "areas": ha.areas, "entities": list(ha.entities.values())}
        if ha.note():
            msg["note"] = ha.note()
        if ha.door is not None:
            msg["open"] = ha.door.shape()
        return msg

    async def _send(self, ws: aiohttp.ClientWebSocketResponse) -> None:
        """Everything the server should hear: the whole picture first, then
        changes, a few at a time."""
        ha = self.ha
        # Not before Home Assistant has told us everything: a half-read
        # picture would be wrong, and none at all is honest.
        await ha.ready.wait()
        while not ha.changes.empty():  # we're about to say it all anyway
            ha.changes.get_nowait()
        await ws.send_json(self._snapshot())
        while True:
            kind, eid = await ha.changes.get()
            await asyncio.sleep(0.1)  # let a burst arrive
            batch = [(kind, eid)]
            while not ha.changes.empty():
                batch.append(ha.changes.get_nowait())
            if batch[-1][0] == "down" or (not ha.ready.is_set() and any(k == "down" for k, _ in batch)):
                # Home Assistant went away (restarting, updating): say so, and
                # wait for it before saying anything else.
                await ws.send_json({"t": "down"})
                await ha.ready.wait()
                while not ha.changes.empty():
                    ha.changes.get_nowait()
                await ws.send_json(self._snapshot())
                continue
            if any(k == "snapshot" for k, _ in batch):
                await ws.send_json(self._snapshot())
                continue
            seen: set[str] = set()
            for k, e in reversed(batch):  # the latest word on each one
                if e in seen:
                    continue
                seen.add(e)
                if k == "state" and e in ha.entities:
                    await ws.send_json({"t": "state", "e": ha.entities[e]})
                elif k == "gone":
                    await ws.send_json({"t": "gone", "id": e})


async def main() -> None:
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(message)s")
    setup = read_setup()
    log.info("Promptly box %s, server %s", VERSION, setup["server"])
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=None, sock_connect=15)) as session:
        ha = HomeAssistant(session)
        only = only_entities()
        if only is not None:
            log.warning("testing: nothing can be switched but %s", ", ".join(sorted(only)) or "(nothing: HOME_ONLY_ENTITIES names no device)")
        tasks = [asyncio.create_task(ha.run()), asyncio.create_task(Server(session, setup, ha).run())]
        if os.environ.get("HA_OPEN_PORT", "").strip():
            ha.door = Door(ha, int(os.environ["HA_OPEN_PORT"]), at=os.environ.get("HA_OPEN_AT", "").strip())
            tasks.append(asyncio.create_task(ha.door.run()))
        if os.environ.get("MUSIC_URL", "").strip() and only is None:
            ha.music = Music(session, ha, os.environ["MUSIC_URL"].strip())
            tasks.append(asyncio.create_task(ha.music.run()))
        stop = asyncio.Event()
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGTERM, signal.SIGINT):
            try:
                loop.add_signal_handler(sig, stop.set)
            except NotImplementedError:  # Windows
                pass
        await stop.wait()
        for t in tasks:
            t.cancel()


if __name__ == "__main__":
    asyncio.run(main())
