"""A Home Assistant for the tests: its websocket, in its own words.

What it answers is shaped as Home Assistant's own source answers (registries,
states, ``state_changed`` events, action responses), and like the real one it
refuses what needs an administrator when the token's user isn't one. Every
message and request it gets is written down, so a test can say that nothing
but questions was asked.
"""
from __future__ import annotations

import asyncio
import json
import socket
from datetime import datetime, timedelta, timezone
from typing import Any

from aiohttp import WSMsgType, web

TOKEN = "eyJhbGciOiJIUzI1NiJ9." + "a" * 80 + ".good"

# Home Assistant's own list of what only an administrator may ask: the ones
# that touch what Promptly could be tempted to use.
ADMIN_ONLY = {
    "config/area_registry/create", "config/area_registry/update", "config/area_registry/delete",
    "config/device_registry/update", "config/entity_registry/update", "config/entity_registry/remove",
    "config_entries/flow/progress", "config_entries/subscribe", "system_log/list", "config/auth/list", "supervisor/api",
}
STARTED = datetime(2026, 12, 28, 1, 0, 0, tzinfo=timezone.utc)


def at(seconds: float = 0) -> str:
    return (STARTED + timedelta(seconds=seconds)).isoformat()


def state(entity_id: str, value: str, name: str = "", /, when: float = 0, **attributes: Any) -> dict[str, Any]:
    if name:
        attributes["friendly_name"] = name
    return {
        "entity_id": entity_id, "state": value, "attributes": attributes,
        "last_changed": at(when), "last_reported": at(when), "last_updated": at(when),
        "context": {"id": "01J", "parent_id": None, "user_id": None},
    }


def entry(entity_id: str, device: str | None = None, platform: str = "demo", **more: Any) -> dict[str, Any]:
    return {
        "entity_id": entity_id, "device_id": device, "platform": platform, "config_entry_id": f"entry_{platform}", "area_id": None,
        "disabled_by": None, "hidden_by": None, "entity_category": None, "name": None, "original_name": None, "icon": None,
        "has_entity_name": True, "labels": [], "categories": {}, "options": {}, "unique_id": f"{platform}-{entity_id}", "id": entity_id.replace(".", ""), **more,
    }


def device(id_: str, area: str | None = None, **more: Any) -> dict[str, Any]:
    return {"id": id_, "area_id": area, "name": id_, "name_by_user": None, "manufacturer": None, "model": None, "identifiers": [["demo", id_]], "connections": [], "disabled_by": None, "entry_type": None, "via_device_id": None, "config_entries": [], **more}


def area(id_: str, name: str, **more: Any) -> dict[str, Any]:
    return {"area_id": id_, "name": name, "aliases": [], "floor_id": None, "icon": None, "labels": [], "picture": None, "temperature_entity_id": None, "humidity_entity_id": None, **more}


class FakeHA:
    """``areas``, ``devices``, ``registry``, ``states``: what's in it. Change
    them, or use :meth:`set` and :meth:`registry_changed`, while it runs."""

    def __init__(self, *, areas=(), devices=(), registry=(), states=(), admin: bool = False) -> None:
        self.areas, self.devices, self.registry = list(areas), list(devices), list(registry)
        self.states: dict[str, dict[str, Any]] = {s["entity_id"]: s for s in states}
        self.admin = admin
        self.token = TOKEN
        self.got: list[dict[str, Any]] = []  # every websocket message but the sign-in
        self.http: list[tuple[str, str]] = []
        self.tokens: list[str] = []  # as they were sent
        self.refused: list[str] = []
        self.music: dict[str, Any] = {}  # what music_assistant.search finds
        self.library: dict[str, list[dict[str, Any]]] = {}
        # entity -> [(seconds since 1970, what it said, attributes?)…], and what it keeps
        # averages of: (entity, period) -> [{"start": seconds, "mean"…}].
        self.past: dict[str, list[tuple]] = {}
        self.averages: dict[tuple[str, str], list[dict[str, Any]]] = {}
        self.before_states = None  # called while the answer to get_states is being put together
        self._subs: list[tuple[web.WebSocketResponse, int, str]] = []
        self._sockets: set[web.WebSocketResponse] = set()
        self._runner: web.AppRunner | None = None
        self.port = 0

    # -- running

    async def start(self, port: int = 0) -> str:
        """Where it is: this container's own address on its network, since
        “localhost” is never a Home Assistant's address."""
        app = web.Application()
        app.router.add_get("/api/websocket", self._ws)
        app.router.add_route("*", "/{tail:.*}", self._other)
        self._runner = web.AppRunner(app)
        await self._runner.setup()
        site = web.TCPSite(self._runner, "0.0.0.0", port)
        await site.start()
        self.port = self._runner.addresses[0][1]
        return f"http://{socket.gethostbyname(socket.gethostname())}:{self.port}"

    async def stop(self) -> None:
        for ws in list(self._sockets):
            await ws.close()
        if self._runner is not None:
            await self._runner.cleanup()
            self._runner = None

    # -- what happens in the house

    async def set(self, entity_id: str, value: str, /, when: float = 600, **attributes: Any) -> None:
        """Somebody uses the switch on the wall."""
        old = self.states.get(entity_id)
        new = state(entity_id, value, when=when, **{**(old or {}).get("attributes", {}), **attributes})
        self.states[entity_id] = new
        await self._tell("state_changed", {"entity_id": entity_id, "old_state": old, "new_state": new})

    async def remove(self, entity_id: str) -> None:
        old = self.states.pop(entity_id, None)
        self.registry = [e for e in self.registry if e["entity_id"] != entity_id]
        await self._tell("state_changed", {"entity_id": entity_id, "old_state": old, "new_state": None})

    async def registry_changed(self, which: str = "entity") -> None:
        await self._tell(f"{which}_registry_updated", {"action": "update"})

    async def _tell(self, kind: str, data: dict[str, Any]) -> None:
        for ws, rid, wanted in list(self._subs):
            if wanted == kind and not ws.closed:
                await ws.send_json({"id": rid, "type": "event", "event": {"event_type": kind, "data": data, "origin": "LOCAL", "time_fired": at(600), "context": {"id": "01J", "parent_id": None, "user_id": None}}})

    # -- its side of the line

    async def _other(self, request: web.Request) -> web.Response:
        self.http.append((request.method, request.path))
        if request.headers.get("Authorization") != f"Bearer {self.token}":
            return web.Response(status=401)
        if request.path.startswith("/api/media_player_proxy/"):
            return web.Response(body=b"\x89PNG fake", content_type="image/png")
        return web.Response(status=404)

    async def _ws(self, request: web.Request) -> web.WebSocketResponse:
        ws = web.WebSocketResponse(max_msg_size=0)
        await ws.prepare(request)
        await ws.send_json({"type": "auth_required", "ha_version": "2026.12.4"})
        hello = await ws.receive_json()
        self.tokens.append(str(hello.get("access_token")))
        if hello.get("type") != "auth" or hello.get("access_token") != self.token:
            await ws.send_json({"type": "auth_invalid", "message": "Invalid access token or password"})
            await ws.close()
            return ws
        await ws.send_json({"type": "auth_ok", "ha_version": "2026.12.4"})
        self._sockets.add(ws)
        try:
            async for frame in ws:
                if frame.type == WSMsgType.TEXT:
                    await self._answer(ws, json.loads(frame.data))
        finally:
            self._sockets.discard(ws)
            self._subs = [s for s in self._subs if s[0] is not ws]
        return ws

    async def _answer(self, ws: web.WebSocketResponse, msg: dict[str, Any]) -> None:
        self.got.append({k: v for k, v in msg.items() if k != "id"})
        rid, kind = msg["id"], msg["type"]

        async def no(code: str, message: str) -> None:
            await ws.send_json({"id": rid, "type": "result", "success": False, "error": {"code": code, "message": message}})

        if kind in ADMIN_ONLY and not self.admin:
            self.refused.append(kind)
            return await no("unauthorized", "Unauthorized")
        result: Any = None
        if kind == "get_states":
            result = [dict(s) for s in self.states.values()]
            if self.before_states is not None:
                await self.before_states()
        elif kind == "config/area_registry/list":
            result = self.areas
        elif kind == "config/device_registry/list":
            result = self.devices
        elif kind == "config/entity_registry/list":
            result = self.registry
        elif kind == "history/history_during_period":
            result = self._history(msg)
        elif kind == "recorder/statistics_during_period":
            start = datetime.fromisoformat(msg["start_time"]).timestamp()
            result = {}
            for i in msg["statistic_ids"]:
                rows = [r for r in self.averages.get((i, msg["period"]), []) if r["start"] >= start - 3600]
                if rows:
                    result[i] = [{**{k: v for k, v in r.items() if k in ("start", *msg.get("types", ()))}, "start": int(r["start"] * 1000), "end": int(r["start"] * 1000) + 1} for r in rows]
        elif kind == "subscribe_events":
            self._subs.append((ws, rid, str(msg.get("event_type"))))
        elif kind == "call_service":
            try:
                result = {"context": {"id": "01J", "parent_id": None, "user_id": None}, "response": await self._service(msg)}
            except ValueError as e:
                return await no("service_validation_error", str(e))
        else:
            return await no("unknown_command", "Unknown command.")
        await ws.send_json({"id": rid, "type": "result", "success": True, "result": result})

    def _history(self, msg: dict[str, Any]) -> dict[str, Any]:
        """As its ``compressed`` states: ``s``, ``lu`` in seconds, and ``a``
        unless asked without; first what it was when the time began."""
        start, end = (datetime.fromisoformat(msg[k]).timestamp() for k in ("start_time", "end_time"))
        out: dict[str, Any] = {}
        for i in msg["entity_ids"]:
            rows = self.past.get(i, [])
            before = [r for r in rows if r[0] <= start]
            got = ([(start, *before[-1][1:])] if before else []) + [r for r in rows if start < r[0] < end]
            if got:
                out[i] = [{"s": r[1], "lu": r[0], **({} if msg.get("no_attributes") else {"a": r[2] if len(r) > 2 else {}})} for r in got]
        return out

    async def _service(self, msg: dict[str, Any]) -> Any:
        domain, service, data = msg["domain"], msg["service"], msg.get("service_data") or {}
        ids = (msg.get("target") or {}).get("entity_id") or []
        ids = [ids] if isinstance(ids, str) else ids
        if domain == "music_assistant":
            if not any(e["platform"] == "music_assistant" for e in self.registry):
                raise ValueError(f"Action {domain}.{service} not found")
            if service == "search":
                return {k: v for k, v in self.music.items()}
            if service == "get_library":
                return {"items": self.library.get(str(data.get("media_type")), []), "limit": data.get("limit"), "offset": 0, "order_by": data.get("order_by"), "media_type": data.get("media_type")}
            for i in ids:
                await self.set(i, "playing", media_title=str(data.get("media_id")))
            return None
        for i in ids:
            for one in self.states[i]["attributes"].get("entity_id") or [i] if i in self.states else []:
                if service in ("turn_on", "turn_off"):
                    more = {"brightness": round(data["brightness_pct"] * 255 / 100)} if "brightness_pct" in data else {}
                    await self.set(one, "on" if service == "turn_on" else "off", **more)
                elif service in ("lock", "unlock"):
                    await self.set(one, f"{service}ed")
                elif service in ("open_cover", "close_cover"):
                    await self.set(one, "open" if service == "open_cover" else "closed")
        return None


async def until(pred, seconds: float = 8.0) -> None:
    for _ in range(int(seconds / 0.02)):
        if pred():
            return
        await asyncio.sleep(0.02)
    raise AssertionError("timed out")


# ------------------------------------------------------------------ a real sort of house


HUE_LIGHT = {"supported_color_modes": ["color_temp", "xy"], "color_mode": "color_temp", "color_temp_kelvin": 2700, "min_color_temp_kelvin": 2000, "max_color_temp_kelvin": 6500, "supported_features": 44}


def a_house(**more: Any) -> FakeHA:
    """A kitchen with two downlights hidden in a group, a fridge that says
    how cold it is and a room sensor the area names; a lounge with a Hue room
    group, a WiiM speaker Music Assistant and Cast know too; a front door."""
    return FakeHA(
        areas=[area("kitchen", "Kitchen", temperature_entity_id="sensor.kitchen_climate_temperature"), area("lounge", "Lounge"), area("hall", "Hall"), area("study", "Study")],
        devices=[
            device("d_down1", "kitchen"), device("d_down2", "kitchen"), device("d_fridge", "kitchen"), device("d_air", "kitchen"),
            device("d_lamp", "lounge"), device("d_shelf", "lounge"), device("d_hue_room", "lounge", entry_type="service"),
            device("d_lock", "hall"),
            device("d_wiim", "lounge", model="WiiM Pro", identifiers=[["wiim", "uuid:FF31F09E-5C5A-4D8A-A1B2-AAAA00001111"], ["music_assistant", "up_ff31f09e"]]),
            device("d_cast", "lounge", model="WiiM Pro", identifiers=[["cast", "FF31F09E5C5A4D8AA1B2AAAA00001111"]]),
            device("d_s1", "study"), device("d_s2", "study"),
        ],
        registry=[
            entry("light.down_1", "d_down1", "hue", hidden_by="integration"), entry("light.down_2", "d_down2", "hue", hidden_by="integration"),
            entry("light.kitchen_downlights", None, "group", area_id="kitchen"),
            entry("sensor.fridge_temperature", "d_fridge", "smartthings"), entry("sensor.kitchen_climate_temperature", "d_air", "aqara"),
            entry("sensor.kitchen_climate_signal", "d_air", "aqara", entity_category="diagnostic"), entry("sensor.kitchen_climate_battery", "d_air", "aqara", entity_category="diagnostic"),
            entry("light.lamp", "d_lamp", "hue"), entry("light.shelf", "d_shelf", "hue"), entry("light.lounge", "d_hue_room", "hue"),
            entry("lock.front", "d_lock", "yale"), entry("sensor.front_battery", "d_lock", "yale", entity_category="diagnostic"), entry("button.front_ping", "d_lock", "yale", entity_category="config"),
            entry("media_player.lounge", "d_wiim", "wiim", unique_id="uuid:FF31F09E-5C5A-4D8A-A1B2-AAAA00001111"),
            entry("media_player.lounge_2", "d_wiim", "music_assistant"), entry("media_player.lounge_cast", "d_cast", "cast", unique_id="ff31f09e-5c5a-4d8a-a1b2-aaaa00001111"),
            entry("sensor.study_a", "d_s1", "aqara"), entry("sensor.study_b", "d_s2", "aqara"),
            entry("person.sam", None, "person"),
        ],
        states=[
            state("light.down_1", "on", "Downlight 1", brightness=204, **HUE_LIGHT), state("light.down_2", "on", "Downlight 2", brightness=204, **HUE_LIGHT),
            state("light.kitchen_downlights", "on", "Kitchen downlights", brightness=204, entity_id=["light.down_1", "light.down_2"], **HUE_LIGHT),
            state("sensor.fridge_temperature", "4.1", "Fridge temperature", device_class="temperature", unit_of_measurement="°C", state_class="measurement"),
            state("sensor.kitchen_climate_temperature", "22.4", "Kitchen climate Temperature", device_class="temperature", unit_of_measurement="°C", state_class="measurement"),
            state("sensor.kitchen_climate_signal", "-60", "Kitchen climate Signal", device_class="signal_strength", unit_of_measurement="dBm"),
            state("sensor.kitchen_climate_battery", "71", "Kitchen climate Battery", device_class="battery", unit_of_measurement="%"),
            state("light.lamp", "on", "Floor lamp", brightness=128, **HUE_LIGHT), state("light.shelf", "off", "Shelf", **HUE_LIGHT),
            state("light.lounge", "on", "Lounge", brightness=128, is_hue_group=True, hue_type="room", entity_id=["light.lamp", "light.shelf"], lights=["Floor lamp", "Shelf"]),
            state("lock.front", "locked", "Front door"), state("sensor.front_battery", "9", "Front door Battery", device_class="battery", unit_of_measurement="%"),
            state("button.front_ping", "unknown", "Front door Ping"),
            state("media_player.lounge", "idle", "Lounge speaker", volume_level=0.3, supported_features=1 | 4 | 8 | 32 | 16384 | 524288, device_class="speaker"),
            state("media_player.lounge_2", "idle", "Lounge", volume_level=0.3, supported_features=1 | 4 | 8 | 16 | 32 | 512 | 16384, device_class="speaker", mass_player_type="player"),
            state("media_player.lounge_cast", "off", "Lounge", supported_features=1 | 4 | 16384),
            state("sensor.study_a", "20.1", "Desk sensor", device_class="temperature", unit_of_measurement="°C"), state("sensor.study_b", "23.9", "Window sensor", device_class="temperature", unit_of_measurement="°C"),
            state("person.sam", "home", "Sam"), state("sun.sun", "above_horizon", "Sun"),
        ],
        **more,
    )
