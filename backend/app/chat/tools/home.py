"""The home from any chat, typed or spoken: "are the kitchen lights on?",
"make the lounge warm white at 40%", "turn the music down a bit".

* ``home_devices``: the rooms and devices of the homes the person is in, and
  what each is doing now.
* ``home_control``: switch or set the everyday ones (lights, plugs, fans,
  scenes, speakers).
* ``home_music``: play a kind of music ("some jazz": it just starts a mix) or
  an artist, album, song or playlist by name on one of
  the home's speakers, through Music Assistant in the home's Home Assistant
  (``app/home/music.py``). It plays only what is plainly the thing asked
  for; otherwise it hands back a short list to ask the person about.

* ``home_automation``: run one of the home's own automations by its name
  or phrase ("movie time"), or list them (``app/home/automations.py``).

Only the person's own homes (``app/home/assistant.py``); an admin gets no
more than anyone. Locks, garage doors, gates and alarms are listed but never
operated from here: the tool says to use the Home page. (An automation that
opens something can be run from here only when somebody switched that on for
it, apart from saving it, and then by its exact name or phrase.) On a turn that read
outside content, a change waits for the person's yes like any other write
(``guard_write``).

Simple commands never reach these tools on a spoken turn: they're done
without the model (``app/home/quick.py``).

Category ``home``: with the Tools toggle, for anyone in a home.
"""
from __future__ import annotations

import re
from typing import Any

from app.chat.tools.base import Tool, ToolContext, ToolError, ToolResult, guard_write

_LIGHTS = frozenset({"light"})
_SWITCHED = frozenset({"light", "switch", "input_boolean", "fan"})
_SPEAKERS = frozenset({"media_player"})
_HEX = re.compile(r"^#?([0-9a-f]{6})$", re.I)

ACTIONS = (
    "turn_on", "turn_off", "set_light", "run_scene", "play", "pause", "stop", "next", "previous",
    "set_volume", "mute", "unmute", "play_preset",
)
_MEDIA = {"play": "play", "pause": "pause", "stop": "stop", "next": "next", "previous": "prev"}


def _where(d: dict[str, Any], many_homes: bool) -> str:
    bits = [d["room"]] if d.get("room") else []
    if many_homes:
        bits.append(str(d["home"]))
    return f" ({', '.join(bits)})" if bits else ""


def _measures(d: dict[str, Any]) -> str:
    """A room's temperature or humidity, and which device says so."""
    x = d.get("x") or {}
    value = d.get("state") if d["domain"] == "sensor" else x.get("hum") if "hum" in (d.get("gauge") or ()) and "temp" not in d["gauge"] else x.get("cur")
    if value is None or str(value) in ("unavailable", "unknown", "") or d.get("state") == "unavailable":
        return f"isn't known: {d['name']} isn't answering"
    return f"{value}{d.get('unit') or '°'} from {d['name']}"


def _doing(d: dict[str, Any]) -> str:
    """What a device is doing, in a few words."""
    x = d.get("x") or {}
    state = str(d.get("state") or "")
    if state in ("unavailable", "unknown", ""):
        return "not reachable"
    if d.get("door") is True and d["domain"] in ("switch", "input_boolean"):
        return "a door or gate; whether it's open isn't known"
    if d["domain"] == "light":
        if state != "on":
            return "off"
        return f"on at {d['bri']}%" if isinstance(d.get("bri"), int) else "on"
    if d["domain"] == "media_player":
        bits = [state]
        if x.get("title"):
            bits.append(f"“{x['title']}”" + (f" by {x['artist']}" if x.get("artist") else ""))
        if isinstance(x.get("vol"), (int, float)):
            bits.append(f"volume {int(x['vol'])}")
        if x.get("muted"):
            bits.append("muted")
        return ", ".join(bits)
    if d["domain"] == "scene":
        return "scene"
    if d["domain"] == "climate" and isinstance(x.get("cur"), (int, float)):
        return f"{state}, {x['cur']}° now"
    return state + (f" {d['unit']}" if d.get("unit") else "")


def _colour(raw: Any) -> dict[str, Any]:
    from app.home import quick

    text = quick.norm(raw)
    if text in quick.COLOURS:
        return {"rgb": quick.COLOURS[text]}
    if text in quick.WHITES:
        return {"k": quick.WHITES[text]}
    m = _HEX.match(str(raw or "").strip())
    if m:
        h = m.group(1)
        return {"rgb": [int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)]}
    raise ToolError("Use a plain colour name (red, blue, warm white, daylight…) or a hex colour like #ff8800.")


def _one(found: list[dict[str, Any]], target: str, what: str, many_homes: bool, everything: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    if len(found) == 1:
        return found[0]
    if not found:
        # It's there, but it isn't something the assistant operates: say which.
        from app.home import assistant

        other = assistant.find(everything or [], target)
        if other and all(d.get("careful") for d in other):
            raise ToolError(assistant.NOT_FROM_HERE)
        if other and all(d["domain"] not in assistant.CONTROLLED for d in other):
            raise ToolError(assistant.PARKED)
        raise ToolError(f"There's no {what} called “{target}”. Call home_devices to see what there is.")
    names = "; ".join(f"{d['name']}{_where(d, many_homes)}" for d in found[:8])
    raise ToolError(f"More than one {what} could be “{target}”: {names}. Ask which one they mean.")


async def _their_names(db: Any, user: Any) -> list[str]:
    """The names of the home's rooms and devices."""
    from app.home.assistant import devices_for

    found = await devices_for(db, user.id)
    return list({str(d.get("name") or "") for d in found} | {str(d.get("room") or "") for d in found})


class HomeDevicesTool(Tool):
    name = "home_devices"
    category = "home"
    max_per_turn = 4
    timeout_seconds = 10.0
    max_content_chars = 12_000
    description = "The user's home: its rooms and devices, and what each is doing now ('are the lights on?', 'what's playing?')."
    words = ("at home|the house|temperature|humidity|warm is it|cold is it|which lights|devices|what's playing|is the|are the|did i leave|left on + lights|light|door|garage|heater|heating|aircon|house|home|on|off|open|locked|inside|playing",)
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {"room": {"type": "string", "description": "Only this room."}},
    }

    async def own_words(self, db: Any, user: Any) -> list[str]:
        return await _their_names(db, user)

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.home import assistant, quick

        devices = await assistant.devices_for(ctx.db, ctx.user.id)
        if not devices:
            raise ToolError("They aren't in a home with any devices yet. A home is connected to its Home Assistant on the Home page.")
        many_homes = len({d["home_id"] for d in devices}) > 1
        want = quick.key(args.get("room")) if args.get("room") else ""
        if want:
            devices = [d for d in devices if want in quick.key(d.get("room") or "")]
            if not devices:
                raise ToolError(f"There's no room called “{args.get('room')}”.")
        rooms: dict[str, list[dict[str, Any]]] = {}
        for d in devices:
            head = (d.get("room") or "No room yet") + (f" · {d['home']}" if many_homes else "")
            rooms.setdefault(head, []).append(d)
        lines: list[str] = []
        if any(not d.get("live") for d in devices):
            lines.append("(Their Home Assistant can't be reached: this is what it last said, and nothing can be switched right now.)")
        if whole := next((d for d in devices if "home" in (d.get("gauge") or ())), None):
            lines.append(f"The home's temperature: {_measures(whole)}")
        for head, items in rooms.items():
            # What somebody chose the room's numbers to come from: the answer to "how warm is it in here".
            said = [f"{word} {_measures(d)}" for k, word in (("temp", "temperature"), ("hum", "humidity")) for d in items if k in (d.get("gauge") or ())]
            lines.append(f"{head}{' (' + ', '.join(said) + ')' if said else ''}:")
            for d in sorted(items, key=lambda d: (d["domain"], d["name"].lower())):
                kind = {"media_player": "speaker", "input_boolean": "switch", "binary_sensor": "sensor"}.get(d["domain"], d["domain"].replace("_", " "))
                note = " · Home page only" if d.get("careful") or d["domain"] not in assistant.CONTROLLED and d["domain"] not in ("sensor", "binary_sensor") else ""
                lines.append(f"- {d['name']} [{kind}] {_doing(d)}{note}")
        return ToolResult(content="\n".join(lines), meta={"result_count": len(devices)})


class HomeControlTool(Tool):
    name = "home_control"
    category = "home"
    max_per_turn = 8
    timeout_seconds = 20.0
    description = (
        "Switch something in the user's home: lights, plugs, fans, scenes, speakers (play, pause, volume). `target` is a "
        "device, or a room for its lights. It happens at once. If several fit it says so: ask which. It can't unlock, "
        "open or disarm anything: that's on the Home page."
    )
    brings = ("home_devices",)
    words = (
        "light|lights|lamp*|bulb*|dim|brighter|brightness|plug|fan|fans|heater|heating|aircon|air con|thermostat|scene|speaker*|volume|louder|quieter|turn it up|turn it down|"
        "mute|unmute|pause|skip|next song|next track|stop the music|lock|unlock|garage|front door|back door",
        "turn|switch + on|off|up|down",
        "luces|luz|licht|lichter|lumiere*|luci|lampe*",
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "target": {"type": "string", "description": "A device, a room, or 'all lights'. A speaker can be left out when only one is playing."},
            "action": {"type": "string", "enum": list(ACTIONS)},
            "brightness": {"type": "integer", "description": "1 to 100."},
            "colour": {"type": "string", "description": "A name ('warm white', 'blue') or #rrggbb."},
            "volume": {"type": "integer", "description": "0 to 100."},
            "preset": {"type": "integer", "description": "A favourite's number on the speaker."},
        },
        "required": ["action"],
    }

    async def own_words(self, db: Any, user: Any) -> list[str]:
        return await _their_names(db, user)

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.home import assistant, quick

        guard_write(ctx, "changing things at home")
        action = str(args.get("action") or "")
        if action not in ACTIONS:
            raise ToolError("Unknown action.")
        target = str(args.get("target") or "").strip()[:120]
        devices = await assistant.devices_for(ctx.db, ctx.user.id)
        # Nothing of ours holds a database connection while Home Assistant is asked.
        await ctx.db.commit()
        if not devices:
            raise ToolError("They aren't in a home with any devices yet. A home is connected to its Home Assistant on the Home page.")
        many_homes = len({d["home_id"] for d in devices}) > 1
        try:
            if action in ("turn_on", "turn_off", "set_light"):
                said = await self._lights(assistant, quick, devices, target, action, args, many_homes)
            elif action == "run_scene":
                d = _one(assistant.find(devices, target, {"scene"}), target, "scene", many_homes)
                await assistant.act(d, "run")
                said = f"{d['name']} is on."
            else:
                said = await self._speaker(assistant, devices, target, action, args, many_homes)
        except assistant.CantDo as e:
            raise ToolError(str(e)) from e
        return ToolResult(content=f"Done: {said}", meta={"summary": said, "spoken": said})

    async def _lights(self, assistant: Any, quick: Any, devices: list[dict[str, Any]], target: str, action: str, args: dict[str, Any], many_homes: bool) -> str:
        value: dict[str, Any] = {}
        bri = args.get("brightness")
        if isinstance(bri, (int, float)) and not isinstance(bri, bool):
            if not 1 <= bri <= 100:
                raise ToolError("Brightness is 1 to 100.")
            value["bri"] = int(bri)
        if args.get("colour"):
            value.update(_colour(args["colour"]))
        if action == "set_light" and not value:
            raise ToolError("Say a brightness or a colour.")
        setting = bool(value) and action != "turn_off"
        said = " and ".join(
            ([f"at {value['bri']}%"] if "bri" in value else []) + ([quick.norm(args.get("colour"))] if args.get("colour") else [])
        ) if setting else ("off" if action == "turn_off" else "on")
        on = action != "turn_off"
        if quick.key(target) in ("all lights", "all the lights", "every light", "lights", "the lights", "all"):
            lights = [d for d in devices if d["domain"] == "light" and not d.get("careful") and not d.get("apart") and not d.get("left_out")]
            if len({d["home_id"] for d in lights}) != 1:
                raise ToolError("Say which room or light." if not lights else "They're in more than one home: ask which home.")
            if quick.key(target) in ("lights", "the lights") and len({d.get("area") for d in lights}) > 1:
                rooms = ", ".join(sorted({d["room"] for d in lights if d.get("room")}))
                raise ToolError(f"Which room's lights? There are lights in: {rooms}. Or use target 'all lights' if they mean every light.")
            await self._many(assistant, lights, setting, value, on)
            return f"All the lights {said}."
        kinds = _LIGHTS if setting else _SWITCHED
        exact = [d for d in assistant.find(devices, target, kinds) if quick.key(d["name"]) == quick.key(target) or d["id"] == target]
        rooms = assistant.rooms_called(devices, target)
        rooms = [r for r in rooms if any(d["domain"] == "light" and d["box_id"] == r[1] and str(d.get("area")) == r[2] for d in devices)]
        if len(exact) == 1 and not (quick.key(target).endswith(("lights", "light")) and len(rooms) == 1):
            d = exact[0]
            await assistant.act(d, "set" if setting else action, value if setting else None)
            return f"{d['name']} {said}."
        if len(rooms) == 1:
            _home, box, area, name = rooms[0]
            lights = [d for d in devices if d["domain"] == "light" and d["box_id"] == box and str(d.get("area")) == area and not d.get("apart")]
            if setting:
                await self._many(assistant, lights, True, value, True)
            else:
                await assistant.room_lights(box, area, on)
            return f"{name} lights {said}."
        if len(rooms) > 1:
            raise ToolError("More than one room could be meant: " + ", ".join(r[3] for r in rooms[:8]) + ". Ask which.")
        d = _one(assistant.find(devices, target, kinds), target, "light or switch" if not setting else "light", many_homes, devices)
        await assistant.act(d, "set" if setting else action, value if setting else None)
        return f"{d['name']} {said}."

    @staticmethod
    async def _many(assistant: Any, lights: list[dict[str, Any]], setting: bool, value: dict[str, Any], on: bool) -> None:
        import asyncio

        if not lights:
            raise ToolError("There are no lights there.")
        if len(lights) > 60:
            raise ToolError("That's too many lights at once: do it a room at a time.")
        done = await asyncio.gather(
            *(assistant.act(d, "set" if setting else ("turn_on" if on else "turn_off"), value if setting else None) for d in lights),
            return_exceptions=True,
        )
        failed = [r for r in done if isinstance(r, BaseException)]
        if failed and len(failed) == len(done):
            raise failed[0] if isinstance(failed[0], assistant.CantDo) else ToolError("That didn't work.")
        if failed:
            raise ToolError(f"{len(done) - len(failed)} of {len(done)} lights changed; the rest didn't answer.")

    async def _speaker(self, assistant: Any, devices: list[dict[str, Any]], target: str, action: str, args: dict[str, Any], many_homes: bool) -> str:
        speakers = [d for d in devices if d["domain"] == "media_player"]
        if target:
            found = assistant.find(speakers, target, _SPEAKERS)
            if not found:
                # A room with one speaker in it.
                rooms = assistant.rooms_called(devices, target)
                if len(rooms) == 1:
                    found = [d for d in speakers if d["box_id"] == rooms[0][1] and str(d.get("area")) == rooms[0][2] and not d.get("grp")]
            d = _one(found, target, "speaker", many_homes)
        else:
            want = "paused" if action == "play" else "playing"
            busy = [d for d in speakers if d.get("state") == want]
            pick = [d for d in busy if d.get("grp")] if len([d for d in busy if d.get("grp")]) == 1 else busy
            if len(pick) != 1:
                pick = [d for d in speakers if not d.get("grp")] if len([d for d in speakers if not d.get("grp")]) == 1 else pick
            if len(pick) != 1:
                names = ", ".join(f"{d['name']}{_where(d, many_homes)}" for d in speakers[:8]) or "none"
                raise ToolError(f"Which speaker? Speakers: {names}.")
            d = pick[0]
        if action in _MEDIA:
            await assistant.act(d, _MEDIA[action])
            return {"play": "Playing", "pause": "Paused", "stop": "Stopped", "next": "Next song", "previous": "Previous song"}[action] + f" on {d['name']}."
        if action in ("mute", "unmute"):
            await assistant.act(d, "mute", action == "mute")
            return ("Muted " if action == "mute" else "Sound back on on ") + f"{d['name']}."
        if action == "set_volume":
            vol = args.get("volume")
            if not isinstance(vol, (int, float)) or isinstance(vol, bool) or not 0 <= vol <= 100:
                raise ToolError("Volume is 0 to 100.")
            await assistant.act(d, "volume", int(vol))
            return f"Volume {int(vol)} on {d['name']}."
        preset = args.get("preset")
        if not isinstance(preset, int) or isinstance(preset, bool) or not 1 <= preset <= 20:
            raise ToolError("A preset is a number from 1 to 20.")
        if "preset" not in ((d.get("x") or {}).get("can") or []):
            raise ToolError(f"{d['name']} doesn't have numbered presets. They can start music from their music app, then ask me to pause, skip or change the volume.")
        await assistant.act(d, "preset", preset)
        return f"Playing preset {preset} on {d['name']}."


class HomeMusicTool(Tool):
    name = "home_music"
    category = "home"
    max_per_turn = 4
    timeout_seconds = 60.0
    max_content_chars = 4_000
    description = (
        "Play music on a speaker at home: an artist, album, song or playlist in their words. If it returns a list, ask "
        "which, then call again with that `uri`; never pick yourself. For a kind of music or a mood ('some jazz', just "
        "'music') set `mix` and it starts at once: don't ask what exactly. Pause, skip and volume are home_control."
    )
    brings = ("home_control",)
    words = ("play|music|song*|playlist*|album*|listen to|put on|radio|jazz|tunes|musica|musik|musique|spiel",)
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "query": {"type": "string", "description": "'Kind of Blue by Miles Davis'; with `mix`, the kind: '90s rock'."},
            "mix": {"type": "boolean", "description": "A kind of music or a mood, not a named thing."},
            "kind": {"type": "string", "enum": ["artist", "album", "track", "playlist"], "description": "Only if they said."},
            "target": {"type": "string", "description": "The speaker or room, only if they said."},
            "uri": {"type": "string"},
            "shuffle": {"type": "boolean"},
        },
    }

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.home import assistant, music

        guard_write(ctx, "playing music at home")
        query = str(args.get("query") or "").strip()[:120]
        uri = str(args.get("uri") or "").strip()[:260]
        kind = args.get("kind") if args.get("kind") in music.KINDS else None
        target = str(args.get("target") or "").strip()[:120]
        # A kind of music, not a named thing: said so, or plain from the words.
        loose = not uri and kind is None and (args.get("mix") is True or music.vague(query, plainly=True))
        if not query and not uri and not loose:
            raise ToolError("Say what to play.")
        devices = await assistant.devices_for(ctx.db, ctx.user.id)
        # Nothing of ours holds a database connection while Home Assistant is asked.
        await ctx.db.commit()
        if not devices:
            raise ToolError("They aren't in a home with any devices yet. A home is connected to its Home Assistant on the Home page.")
        many_homes = len({d["home_id"] for d in devices}) > 1
        speaker = self._speaker(assistant, devices, target, many_homes)
        try:
            if uri:
                picked = music.clean_results([{"uri": uri, "kind": uri.split("://", 1)[-1].split("/", 1)[0], "name": query or "that"}])
                if not picked:
                    raise ToolError("That uri isn't one of the results. Search again with `query`.")
                item = picked[0]
                said = f"Playing {query} on {speaker['name']}." if query else f"Playing that on {speaker['name']}."
            elif loose:
                return await self._mix(assistant, music, speaker, query)
            else:
                results = await assistant.music_search(speaker, query, [kind] if kind else None)
                item, options = music.choose(results, query, kind)
                if item is None and kind is None and music.vague(query) and not music.named(results, query):
                    # "90s rock music": reads like a kind of music, and nothing is called that.
                    return await self._mix(assistant, music, speaker, query)
                if item is None:
                    if not options:
                        raise ToolError(f"Nothing called “{query}” was found. Ask them to say it another way.")
                    lines = [f"- {music.describe(o)}  (uri: {o['uri']})" for o in options]
                    return ToolResult(
                        content=(
                            f"Nothing is playing yet: more than one thing could be “{query}”. Ask the user which of these "
                            f"they mean (read out the names, never the uris), then call home_music again with that uri and "
                            f"target “{speaker['name']}”:\n" + "\n".join(lines)
                        ),
                        meta={"summary": "Asked which one", "result_count": len(options)},
                    )
                said = f"Playing {music.describe(item)} on {speaker['name']}."
            await assistant.music_play(speaker, item["uri"], args.get("shuffle") is True)
        except assistant.CantDo as e:
            raise ToolError(str(e)) from e
        return ToolResult(content=f"Done: {said}", meta={"summary": said, "spoken": said})

    @staticmethod
    async def _mix(assistant: Any, music: Any, speaker: dict[str, Any], query: str) -> ToolResult:
        """A kind of music ("some jazz"), or just "music": start something
        fitting straight away. Never a list and never a question about what:
        nobody named a thing, so the closest fit is the answer."""
        about, whole = music.topic(query), music.topic(query, whole=True)
        picked = None
        if about:
            if whole != about:  # "roxy music" could be the band, not a kind of music
                picked = music.pick_called(await assistant.music_search(speaker, whole, ["playlist", "artist"]), whole)
            if picked is None:
                picked = music.pick_mix(await assistant.music_search(speaker, about, ["playlist", "artist", "track"]), about)
            if picked is None:
                raise ToolError(f"Music Assistant found nothing for “{about}”. Tell them so in a few words; they can say it another way.")
        else:
            picked = music.pick_any(await assistant.music_suggest(speaker))
            if picked is None:
                # Nothing played here yet and nothing suggested: something everyone knows.
                picked = music.pick_mix(await assistant.music_search(speaker, "top hits", ["playlist"]), "hits")
            if picked is None:
                raise ToolError("There's nothing to go on yet: their music library has nothing in it. Ask what kind of music they'd like.")
        item, grow = picked
        await assistant.music_play(speaker, item["uri"], shuffle=not grow and item["kind"] in ("playlist", "artist"), mix=grow)
        said = f"Playing {music.describe_mix(item, grow)} on {speaker['name']}."
        return ToolResult(content=f"Done: {said}", meta={"summary": said, "spoken": said})

    @staticmethod
    def _speaker(assistant: Any, devices: list[dict[str, Any]], target: str, many_homes: bool) -> dict[str, Any]:
        """The one speaker meant; never a guess between two. With none
        said: the home's only speaker that plays music, or the only one of
        them playing right now (changing the music means that one)."""
        speakers = [d for d in devices if d["domain"] == "media_player"]
        able = [d for d in speakers if assistant.plays_music(d)]
        if target:
            found = assistant.find(speakers, target, _SPEAKERS)
            if not found:
                rooms = assistant.rooms_called(devices, target)
                if len(rooms) == 1:
                    there = [d for d in speakers if d["box_id"] == rooms[0][1] and str(d.get("area")) == rooms[0][2]]
                    found = [d for d in there if assistant.plays_music(d)] or [d for d in there if not d.get("grp")]
            if len(found) > 1 and len([d for d in found if assistant.plays_music(d)]) == 1:
                found = [d for d in found if assistant.plays_music(d)]
            d = _one(found, target, "speaker", many_homes)
        else:
            playing = [d for d in able if d.get("state") == "playing" and d.get("live")]
            if len(able) != 1 and len(playing) == 1:
                able = playing
            if len(able) != 1:
                names = ", ".join(f"{d['name']}{_where(d, many_homes)}" for d in (able or speakers)[:8])
                if not speakers:
                    raise ToolError("There are no speakers in their home. They're added in Home Assistant.")
                raise ToolError(f"Which speaker? Ask them. Speakers: {names}." if able else _no_music(speakers))
            d = able[0]
        if not d.get("live"):
            raise ToolError(assistant.OFFLINE)
        if not assistant.plays_music(d):
            raise ToolError(_no_music([d]))
        return d


def _no_music(speakers: list[dict[str, Any]]) -> str:
    from app.home import music

    return music.NO_NAMES.format(who=speakers[0]["name"] if len(speakers) == 1 else "Their speakers")


class HomeAutomationTool(Tool):
    name = "home_automation"
    category = "home"
    max_per_turn = 3
    timeout_seconds = 15.0
    description = (
        "Run one of the home's own routines by its name or phrase ('movie time', 'bedtime'): pass their words as `name`; "
        "it says if it isn't one of theirs, and then just answer them. With no `name` it lists them. They're made on the Home page."
    )
    words = ("automation*|routine*|movie time|bedtime|bed time|good night|goodnight|good morning|morning time|i'm home|we're home|i'm leaving|leaving now|dinner time|run the|run my",)
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {"name": {"type": "string", "description": "Leave out to list them."}},
    }

    async def own_words(self, db: Any, user: Any) -> list[str]:
        from app.home import automations

        return [w for t, _h in await automations.mine(db, user.id) for w in (t.title, *(t.phrases or []))]

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.home import automations

        name = str(args.get("name") or "").strip()[:120]
        rows = await automations.mine(ctx.db, ctx.user.id)
        many_homes = len({h.id for _t, h in rows}) > 1

        # Which of them unlock or open something, and which of those may be started from here.
        doors = {t.id for t, _h in rows if await automations.opens(ctx.db, t)}
        allowed = {t.id for t, _h in rows if t.id in doors and await automations.by_voice(ctx.db, t)}

        def line(t: Any, h: Any) -> str:
            note = "" if t.id not in doors else " [opens something: only by its exact name or phrase]" if t.id in allowed else " [opens something: only from the Home page, never from here]"
            phrases = ", ".join(f"“{p}”" for p in (t.phrases or [])[:4])
            where = f" ({h.name})" if many_homes else ""
            return f"- {t.title}{where}" + (f": say {phrases}" if phrases else "") + note + ("" if t.enabled else " [switched off]")

        if not name:
            if not rows:
                return ToolResult(content="Their home has no automations yet. The home's owner makes them on the Home page, under Automations.", meta={"summary": "No automations", "result_count": 0})
            return ToolResult(
                content=f"{len(rows)} automation{'' if len(rows) == 1 else 's'}:\n" + "\n".join(line(t, h) for t, h in rows),
                meta={"summary": f"{len(rows)} automation{'' if len(rows) == 1 else 's'}", "result_count": len(rows)},
            )
        guard_write(ctx, "running a home automation")
        want = automations.phrase_key(name)
        hits = [(t, h) for t, h in rows if automations.said_for(name, t) or automations.phrase_key(t.title) == want]
        if not hits and want:
            # Near enough will do, except for one that unlocks or opens something.
            hits = [(t, h) for t, h in rows if want in automations.phrase_key(t.title) and t.id not in doors]
        if not hits:
            listed = "\n".join(line(t, h) for t, h in rows) or "(none)"
            raise ToolError(f"“{name}” isn't one of their home's automations, so nothing ran. Carry on and answer them normally. Theirs:\n{listed}")
        if len(hits) > 1:
            raise ToolError("More than one automation could be that. Ask which they mean:\n" + "\n".join(line(t, h) for t, h in hits[:8]))
        task, _home = hits[0]
        if task.id in doors and ((ctx.turn or {}).get("talk") or {}).get("locked"):
            raise ToolError(automations.LOCKED)
        if task.id in doors and task.id not in allowed:
            raise ToolError(automations.not_by_voice(task))
        try:
            run = await automations.run_now(ctx.db, task, "phrase", wait=5.0)
        except automations.Problem as e:
            raise ToolError(str(e)) from e
        ok, said = automations.result_words(task.title, run)
        if not ok:
            raise ToolError(said)
        return ToolResult(content=f"Done: {said}", meta={"summary": said, "spoken": said})


HOME_TOOLS: list[Tool] = [HomeDevicesTool(), HomeControlTool(), HomeMusicTool(), HomeAutomationTool()]
