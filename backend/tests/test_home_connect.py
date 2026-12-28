"""Connecting a home to somebody's own Home Assistant (``app/home/ha.py``,
``connection.py``), against one that speaks its real words
(``fake_home_assistant.py``).

What this protects: Promptly only ever asks it questions, until a person
operates something; the token is sealed, never returned and never logged; an
address is one this server may call; the page is right from the first look;
and a developer's limit on what may be switched holds."""
from __future__ import annotations

import asyncio
import json
import logging
import re
import uuid
from unittest.mock import patch

import pytest
from sqlalchemy import select, text

from tests.fake_home_assistant import TOKEN, FakeHA, a_house, at, device, entry, state, until
from tests.test_home import _turn_on, client  # noqa: F401
from tests.test_maps_timeline import _hdr, _other

# All that may be sent while nobody touches anything.
READS = {"get_states", "subscribe_events", "config/area_registry/list", "config/device_registry/list", "config/entity_registry/list"}


@pytest.fixture
async def house():
    """A running house, and everything that was connected is let go after."""
    from app.home import connection

    fakes: list[FakeHA] = []

    async def start(fake: FakeHA) -> str:
        fakes.append(fake)
        return await fake.start()

    with patch("app.home.ha.backoff", lambda _n: 0.05):
        yield start
        await connection.stop_all()
    for f in fakes:
        await f.stop()


async def _connected(client, who, address, token=TOKEN, home_id=None):
    from app.home import relay

    r = await client.post("/api/home/connect", headers=_hdr(who), json={"address": address, "token": token, **({"home_id": home_id} if home_id else {})})
    assert r.status_code == 200, r.text
    got = r.json()
    await until(lambda: relay.ready(uuid.UUID(got["box_id"])) is not None)
    return got["home_id"], got["box_id"]


async def _page(client, who):
    home = (await client.get("/api/home", headers=_hdr(who))).json()["homes"][0]
    return home, {e["id"]: e for e in home["entities"]}


# ------------------------------------------------------------------ only questions


async def test_connecting_staying_and_letting_go_send_only_questions(user, client, house, db):  # noqa: F811
    """…and none that need an administrator: this one refuses those."""
    fake = a_house(admin=False)
    address = await house(fake)
    await _turn_on(client, user)
    home_id, box_id = await _connected(client, user, address)
    await fake.set("light.lamp", "off")
    fake.areas.append({**fake.areas[0], "area_id": "attic", "name": "Attic"})
    await fake.registry_changed("area")
    from app.home import relay

    await until(lambda: any(a["id"] == "attic" for a in relay.ready(uuid.UUID(box_id)).areas))
    # Looking after the home here says nothing there.
    base = f"/api/home/{home_id}/boxes/{box_id}"
    assert (await client.put(f"{base}/rooms/order", headers=_hdr(user), json={"order": ["attic", "kitchen"]})).status_code == 200
    assert (await client.put(f"{base}/shows", headers=_hdr(user), json={"area": "kitchen", "what": "temp", "value": "sensor.fridge_temperature"})).status_code == 200
    assert (await client.patch(f"/api/home/{home_id}", headers=_hdr(user), json={"name": "Ours"})).status_code == 200
    assert (await client.delete(base, headers=_hdr(user))).status_code == 200
    await asyncio.sleep(0.2)
    assert {m["type"] for m in fake.got} == READS
    assert {m["event_type"] for m in fake.got if m["type"] == "subscribe_events"} == {"state_changed", "area_registry_updated", "entity_registry_updated", "device_registry_updated"}
    assert fake.refused == [] and fake.http == [] and not fake._sockets


async def test_a_lamp_is_switched_by_name_and_nothing_else_can_be_sent(user, client, house):  # noqa: F811
    from app.home import ha, relay

    fake = a_house()
    await _turn_on(client, user)
    home_id, box_id = await _connected(client, user, await house(fake))
    r = await client.post(f"/api/home/{home_id}/act", headers=_hdr(user), json={"box_id": box_id, "entity_id": "light.lamp", "action": "turn_off"})
    assert r.status_code == 200
    calls = [m for m in fake.got if m["type"] == "call_service"]
    assert calls == [{"type": "call_service", "domain": "homeassistant", "service": "turn_off", "service_data": {}, "target": {"entity_id": "light.lamp"}}]
    # The page hears it from Home Assistant, not from having asked.
    await until(lambda: relay.ready(uuid.UUID(box_id)).entities["light.lamp"]["state"] == "off")

    there = relay._links[uuid.UUID(box_id)].ask.__self__
    before = len(fake.got)
    one = {"entity_id": "light.lamp"}
    for msg in (
        {"type": "config/area_registry/create", "name": "x"},
        {"type": "config/entity_registry/update", "entity_id": "light.lamp", "name": "x"},
        {"type": "auth/long_lived_access_token", "client_name": "x", "lifespan": 1},
        {"type": "execute_script", "sequence": []},
        {"type": "fire_event", "event_type": "x"},
        {"type": "call_service", "domain": "homeassistant", "service": "restart", "service_data": {}, "target": one},
        {"type": "call_service", "domain": "script", "service": "turn_on", "service_data": {}, "target": one},
        {"type": "call_service", "domain": "light", "service": "turn_on", "service_data": {}},
        {"type": "call_service", "domain": "light", "service": "turn_on", "service_data": {}, "target": {"area_id": "lounge"}},
        {"type": "call_service", "domain": "light", "service": "turn_on", "service_data": {}, "target": {"entity_id": "all"}},
        {"type": "call_service", "domain": "light", "service": "turn_on", "service_data": {"entity_id": "all"}, "target": one},
        {"type": "call_service", "domain": "light", "service": "turn_on", "service_data": {}, "target": {"entity_id": ["light.lamp", "light.not_here"]}},
        {"type": "call_service", "domain": "music_assistant", "service": "announce", "service_data": {}, "target": {"entity_id": "media_player.lounge_2"}},
    ):
        with pytest.raises(RuntimeError, match="doesn't change anything"):
            await there.ask(msg)
    for op in ("areas.create", "entries.remove", "flows.start", "device.update", "music.link.start", ""):
        with pytest.raises(RuntimeError):
            await there.op(op, {})
    assert len(fake.got) == before and ha.only_entities() is None


# ------------------------------------------------------------------ the developer's limit


async def test_with_a_limit_nothing_else_can_be_operated(user, client, house, monkeypatch):  # noqa: F811
    from app.home import relay

    fake = a_house()
    await _turn_on(client, user)
    monkeypatch.setenv("HOME_ONLY_ENTITIES", "none")
    home_id, box_id = await _connected(client, user, await house(fake))
    fake.states["scene.evening"] = state("scene.evening", "unknown", "Evening", entity_id=["light.lamp"])
    fake.registry.append(entry("scene.evening", None, "homeassistant"))
    await fake.registry_changed()
    await until(lambda: "scene.evening" in relay.ready(uuid.UUID(box_id)).entities)

    async def act(entity, action, value=None):
        return await client.post(f"/api/home/{home_id}/act", headers=_hdr(user), json={"box_id": box_id, "entity_id": entity, "action": action, "value": value, "confirm": True})

    def sent():
        return [m for m in fake.got if m["type"] == "call_service"]

    room = f"/api/home/{home_id}/boxes/{box_id}/rooms/lounge/lights"
    things = [("light.lamp", "turn_on"), ("lock.front", "unlock"), ("lock.front", "lock"), ("media_player.lounge", "play"), ("scene.evening", "run")]
    # "none", nothing at all, and nonsense: nothing.
    for limit in ("none", "", "lamp", "light.lamp*"):
        monkeypatch.setenv("HOME_ONLY_ENTITIES", limit)
        for thing in things:
            r = await act(*thing)
            assert r.status_code == 502 and "for testing" in r.json()["detail"], (limit, thing)
        assert (await client.post(room, headers=_hdr(user), json={"on": False})).status_code == 502
        r = await client.post(f"/api/home/{home_id}/lights/off", headers=_hdr(user))
        assert r.status_code == 502 and "for testing" in r.json()["detail"]
        assert sent() == [], limit
    # One lamp named, after connecting: that one and no other, not even in a room it shares.
    monkeypatch.setenv("HOME_ONLY_ENTITIES", "light.lamp")
    for thing in things[1:]:
        assert (await act(*thing)).status_code == 502, thing  # a scene that only sets the lamp is refused too
    assert (await act("light.shelf", "turn_on")).status_code == 502
    assert (await client.post(room, headers=_hdr(user), json={"on": False})).status_code == 502
    assert sent() == []
    assert (await act("light.lamp", "set", {"bri": 20})).status_code == 200
    assert [m["target"] for m in sent()] == [{"entity_id": "light.lamp"}]
    # Looking is never limited.
    _home, by = await _page(client, user)
    assert {"light.lamp", "light.shelf", "lock.front"} <= set(by)


# ------------------------------------------------------------------ the token


async def test_the_token_is_sealed_never_returned_and_never_logged(user, client, house, db, caplog):  # noqa: F811
    from app.auth.utils import decrypt_secret
    from app.home.models import HomeBox

    caplog.set_level(logging.DEBUG)
    fake = a_house()
    address = await house(fake)
    await _turn_on(client, user)
    said = []
    wrong = "wrong-" + "b" * 60
    r = await client.post("/api/home/connect", headers=_hdr(user), json={"address": address, "token": wrong})
    assert r.status_code == 422 and "doesn't accept that token" in r.json()["detail"]
    said.append(r.text)
    # A missing part, or the wrong sort: the answer doesn't repeat what was there.
    for bad in ({"token": TOKEN, "address": 5}, {"token": TOKEN}, {"token": TOKEN, "address": "http://"}, {"token": [TOKEN], "address": address}):
        r = await client.post("/api/home/connect", headers=_hdr(user), json=bad)
        assert r.status_code == 422
        said.append(r.text)
    assert (await client.get("/api/home", headers=_hdr(user))).json()["homes"] == []  # nothing was made
    home_id, box_id = await _connected(client, user, address, token=f"  {TOKEN[:40]}\n{TOKEN[40:]} ")  # as pasted from a narrow window
    assert fake.tokens[-1] == TOKEN
    base = f"/api/home/{home_id}/boxes/{box_id}/connection"
    for path in ("/api/home", f"/api/home/{home_id}/state", base):
        said.append((await client.get(path, headers=_hdr(user))).text)
    assert (await client.get(base, headers=_hdr(user))).json() == {"address": address, "trouble": None}
    # Revoked while connected: Home Assistant closes the line, and doesn't take it again.
    fake.token = "something else"
    for ws in list(fake._sockets):
        await ws.close()
    from app.home import connection, relay

    await until(lambda: "accept that token" in (connection.trouble(uuid.UUID(box_id)) or "") and relay.ready(uuid.UUID(box_id)) is None)
    r = await client.get(base, headers=_hdr(user))
    assert "doesn't accept that token" in r.json()["trouble"]
    box = (await client.get("/api/home", headers=_hdr(user))).json()["homes"][0]["boxes"][0]
    assert box["waits"] is True  # it isn't tried again (that would get this server banned), and the page says so
    said.append(r.text)
    # Tried once, and then left: more would get this server banned there.
    tries = len(fake.tokens)
    await asyncio.sleep(0.5)
    assert len(fake.tokens) == tries

    row = (await db.execute(select(HomeBox))).scalar_one()
    assert TOKEN not in row.token_encrypted and decrypt_secret(row.token_encrypted) == TOKEN
    for table in ("home_boxes", "homes", "auth_events"):
        for line in (await db.execute(text(f"select row_to_json(t)::text from {table} t"))).scalars():
            assert TOKEN not in line and wrong not in line
    for one in (*said, caplog.text):
        assert TOKEN not in one and wrong not in one and row.token_encrypted not in one

    # A new one, typed: connected again, and the devices are as they are.
    fake.token = TOKEN + "2"
    r = await client.put(base, headers=_hdr(user), json={"address": address, "token": TOKEN + "2"})
    assert r.status_code == 200
    await until(lambda: relay.ready(uuid.UUID(box_id)) is not None)
    # Let go: the token goes with it.
    assert (await client.delete(f"/api/home/{home_id}/boxes/{box_id}", headers=_hdr(user))).status_code == 200
    assert (await db.execute(select(HomeBox.id))).all() == []


# ------------------------------------------------------------------ the address


def test_an_address_is_taken_as_people_type_it():
    from app.home import connection as c

    for typed, kept in {
        "192.168.1.20": "http://192.168.1.20:8123",
        " http://192.168.1.20:8123/lovelace/0 ": "http://192.168.1.20:8123",
        "homeassistant.local:8123": "http://homeassistant.local:8123",
        "https://home.example.com/": "https://home.example.com",
        "HTTPS://Home.Example.com:8443/profile/security": "https://home.example.com:8443",
        "http://host.docker.internal:8123": "http://host.docker.internal:8123",
    }.items():
        assert c.tidy(typed) == kept
    for bad in ("", "   ", "ftp://1.2.3.4", "http://", "http://sam:pw@192.168.1.20", "file:///etc/passwd", "http://1.2.3.4:99999"):
        with pytest.raises(c.Trouble):
            c.tidy(bad)


def test_where_it_may_be(monkeypatch):
    import ipaddress

    from app.home import connection as c

    def ok(address, private=True):
        c._check(address, private)
        return True

    names = {"ha.lan": "192.168.1.20", "home.example.com": "93.184.216.34", "host.docker.internal": "192.168.65.254"}
    real = c.assert_url_is_safe

    def looked_up(host, *a, **k):
        import socket as s

        return [(s.AF_INET, s.SOCK_STREAM, 6, "", (names.get(host, host), 0))]

    monkeypatch.setattr("socket.getaddrinfo", looked_up)
    assert real is c.assert_url_is_safe
    assert ok("http://192.168.1.20:8123") and ok("http://ha.lan:8123") and ok("http://host.docker.internal:8123")
    assert ok("https://home.example.com") and ok("https://home.example.com", private=False)
    for address, private, why in (
        ("http://192.168.1.20:8123", False, "An admin has to allow"),  # not somebody who may reach the network
        ("http://home.example.com", True, "https://"),  # over the internet in the clear
        ("http://localhost:8123", True, "localhost"),
        ("http://127.0.0.1:8000", True, "localhost"),
        ("http://[::1]:8123", True, "localhost"),
        ("http://0.0.0.0:8123", True, "localhost"),
        ("http://postgres:5432", True, "isn't Home Assistant"),  # Promptly's own services
        ("http://redis:6379", True, "isn't Home Assistant"),
        ("http://169.254.169.254", True, ""),  # a cloud's metadata address
    ):
        with pytest.raises(c.Trouble) as e:
            c._check(address, private)
        assert why in str(e.value), address
    assert ipaddress  # (used by the names above)


async def test_somebody_who_may_not_reach_the_network_cannot_connect_one_there(user, client, house, db):  # noqa: F811
    fake = a_house()
    address = await house(fake)
    await _turn_on(client, user)
    sam = await _other(db)
    assert (await client.get("/api/home", headers=_hdr(sam))).json()["near"] is False
    r = await client.post("/api/home/connect", headers=_hdr(sam), json={"address": address, "token": TOKEN})
    assert r.status_code == 422 and "admin has to allow" in r.json()["detail"]
    assert fake.tokens == []  # it never saw the token


async def test_what_goes_wrong_is_said_in_plain_words(user, client, house):  # noqa: F811
    from aiohttp import web

    await _turn_on(client, user)

    async def why(address, token=TOKEN):
        r = await client.post("/api/home/connect", headers=_hdr(user), json={"address": address, "token": token})
        assert r.status_code == 422
        return r.json()["detail"]

    fake = a_house()
    address = await house(fake)
    nobody = address.rsplit(":", 1)[0] + ":9"
    assert "couldn't reach anything" in await why(nobody)
    assert "isn't a whole token" in await why(address, "abc")
    assert "doesn't answer that way" in await why(address.replace("http://", "https://"))

    async def answering(status=None, to=None, body=None):
        app = web.Application()

        async def page(_r):
            if to:
                raise web.HTTPFound(to)
            return web.Response(status=status or 200, text=body or "<html>A router</html>")

        app.router.add_route("*", "/{tail:.*}", page)
        runner = web.AppRunner(app)
        await runner.setup()
        await web.TCPSite(runner, "0.0.0.0", 0).start()
        return runner, address.rsplit(":", 1)[0] + f":{runner.addresses[0][1]}"

    for kw, words in (
        ({}, "isn't Home Assistant"), ({"status": 404}, "isn't Home Assistant"), ({"status": 403}, "refusing this server"),
        ({"status": 400}, "reverse proxy"), ({"status": 502}, "couldn't reach"), ({"to": address + "/api/websocket"}, "another address"),
    ):
        runner, there = await answering(**kw)
        try:
            assert words in await why(there), kw
        finally:
            await runner.cleanup()
    assert fake.tokens == []  # sent nowhere it was led to


async def test_a_home_made_certificate_is_not_trusted_with_the_token(user, client, house, tmp_path):  # noqa: F811
    import ssl
    from datetime import datetime, timedelta, timezone

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID

    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "homeassistant.local")])
    now = datetime.now(timezone.utc)
    cert = x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key()).serial_number(1).not_valid_before(now - timedelta(days=1)).not_valid_after(now + timedelta(days=1)).sign(key, hashes.SHA256())
    pem = tmp_path / "own.pem"
    pem.write_bytes(cert.public_bytes(serialization.Encoding.PEM) + key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    own = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    own.load_cert_chain(pem)

    from aiohttp import web

    await _turn_on(client, user)
    fake = a_house()
    address = await house(fake)
    app = web.Application()
    app.router.add_get("/api/websocket", fake._ws)
    runner = web.AppRunner(app)
    await runner.setup()
    await web.TCPSite(runner, "0.0.0.0", 0, ssl_context=own).start()
    try:
        there = address.rsplit(":", 1)[0].replace("http", "https") + f":{runner.addresses[0][1]}"
        r = await client.post("/api/home/connect", headers=_hdr(user), json={"address": there, "token": TOKEN})
        assert r.status_code == 422 and "certificate" in r.json()["detail"] and "wasn't sent" in r.json()["detail"]
        assert fake.tokens == []
    finally:
        await runner.cleanup()


# ------------------------------------------------------------------ staying connected


async def test_it_comes_back_after_home_assistant_restarts_and_after_promptly_does(user, client, house):  # noqa: F811
    from app.home import connection, relay

    fake = a_house()
    address = await house(fake)
    await _turn_on(client, user)
    home_id, box_id = await _connected(client, user, address)
    bid = uuid.UUID(box_id)
    port = fake.port
    await fake.stop()
    await until(lambda: connection.trouble(bid) is not None and relay.ready(bid) is None)
    home, by = await _page(client, user)
    assert home["boxes"][0]["online"] is False and "may be restarting" in home["boxes"][0]["trouble"] and home["boxes"][0]["waits"] is False
    assert by["light.lamp"]["state"] == "on" and by["light.lamp"]["online"] is False
    r = await client.post(f"/api/home/{home_id}/act", headers=_hdr(user), json={"box_id": box_id, "entity_id": "light.lamp", "action": "turn_off"})
    assert r.status_code == 409 and "can't be reached" in r.json()["detail"]
    # While it was away the lamp was switched off.
    fake.states["light.lamp"] = state("light.lamp", "off", "Floor lamp", when=900)
    await fake.start(port)
    await until(lambda: relay.ready(bid) is not None)
    home, by = await _page(client, user)
    assert home["boxes"][0]["online"] is True and home["boxes"][0]["trouble"] is None and by["light.lamp"]["state"] == "off"
    # Promptly restarts: nobody types anything.
    await connection.stop_all()
    assert relay.ready(bid) is None
    await connection.start_all()
    await until(lambda: relay.ready(bid) is not None)
    # Turning Home off lets go of the line; on again, it's back.
    await client.patch("/api/admin/home/settings", headers=_hdr(user), json={"enabled": False})
    await until(lambda: not fake._sockets)
    await _turn_on(client, user)
    await until(lambda: relay.ready(bid) is not None)


async def test_a_device_a_room_and_a_name_from_home_assistant_show_without_a_restart(user, client, house):  # noqa: F811
    from app.home import relay

    fake = a_house()
    await _turn_on(client, user)
    _home_id, box_id = await _connected(client, user, await house(fake))
    live = relay.ready(uuid.UUID(box_id))
    fake.areas.append({**fake.areas[0], "area_id": "attic", "name": "Attic", "temperature_entity_id": None})
    fake.devices.append(device("d_new", "attic"))
    fake.registry.append(entry("light.new", "d_new", "hue"))
    await fake.set("light.new", "on", friendly_name="New lamp")
    await fake.registry_changed()
    await until(lambda: live.entities.get("light.new", {}).get("area") == "attic")
    assert [a["name"] for a in live.areas][-1] == "Attic"
    next(e for e in fake.registry if e["entity_id"] == "light.new")["name"] = "Reading light"
    await fake.registry_changed()
    await until(lambda: live.entities["light.new"]["name"] == "Reading light")
    # Taken out there: gone here.
    await fake.remove("light.new")
    await until(lambda: "light.new" not in live.entities)


async def test_no_database_connection_is_held_while_it_is_connected(user, client, house):  # noqa: F811
    from app.database import engine

    fake = a_house()
    await _turn_on(client, user)

    def held():
        return getattr(engine.pool, "checkedout", lambda: 0)()

    before = held()  # (this test's own)
    await _connected(client, user, await house(fake))
    await fake.set("light.lamp", "off")
    await asyncio.sleep(0.2)
    assert held() == before


# ------------------------------------------------------------------ the five that were wrong


async def test_batteries_arrive_and_other_diagnostics_do_not(user, client, house):  # noqa: F811
    fake = a_house()
    await _turn_on(client, user)
    await _connected(client, user, await house(fake))
    _home, by = await _page(client, user)
    assert by["sensor.front_battery"]["state"] == "9" and by["sensor.front_battery"]["cls"] == "battery"
    assert by["sensor.front_battery"]["dev"] == by["lock.front"]["dev"]  # so the lock can say it
    # Marked as something to know, not a thing in the room.
    assert by["sensor.front_battery"]["aux"] is True and by["sensor.kitchen_climate_battery"]["aux"] is True
    assert "sensor.kitchen_climate_signal" not in by and "button.front_ping" not in by
    assert not by["sensor.kitchen_climate_temperature"].get("aux")


async def test_a_group_whose_lights_are_hidden_is_the_light(user, client, house):  # noqa: F811
    from app.home import relay

    fake = a_house()
    await _turn_on(client, user)
    home_id, box_id = await _connected(client, user, await house(fake))
    _home, by = await _page(client, user)
    lights = {i for i in by if i.startswith("light.")}
    # The downlights are one light; the Hue room, whose lamps are there to see, isn't one.
    assert lights == {"light.kitchen_downlights", "light.lamp", "light.shelf"}
    one = by["light.kitchen_downlights"]
    assert one["area"] == "kitchen" and one["bri"] == 80 and one["x"]["k"] == 2700
    live = relay.ready(uuid.UUID(box_id))
    assert relay.lights_in(live, "kitchen") == ["light.kitchen_downlights"] and sorted(relay.all_lights(live)) == sorted(lights)
    # The lounge's lamp switches Hue's own room, in one message.
    for area, target in (("kitchen", ["light.kitchen_downlights"]), ("lounge", ["light.lounge"])):
        assert (await client.post(f"/api/home/{home_id}/boxes/{box_id}/rooms/{area}/lights", headers=_hdr(user), json={"on": False})).status_code == 200
        assert fake.got[-1]["target"] == {"entity_id": target}
    await until(lambda: live.entities["light.shelf"]["state"] == "off")
    # Its members shown again: they are the lights, and it isn't.
    for e in fake.registry:
        if e["entity_id"].startswith("light.down_"):
            e["hidden_by"] = None
    await fake.registry_changed()
    await until(lambda: "light.down_1" in live.entities)
    assert "light.kitchen_downlights" not in live.entities


async def test_a_hidden_door_still_makes_a_scene_or_a_group_one_that_opens(user, client, house):  # noqa: F811
    fake = a_house()
    fake.registry += [entry("cover.garage", None, "shelly", hidden_by="integration"), entry("cover.doors", None, "group"), entry("scene.home", None, "homeassistant"), entry("scene.cosy", None, "homeassistant")]
    for s in (
        state("cover.garage", "closed", "Garage", device_class="garage", supported_features=3), state("cover.doors", "closed", "Doors", entity_id=["cover.garage"], supported_features=3),
        state("scene.home", "unknown", "Home", entity_id=["light.lamp", "cover.doors"]), state("scene.cosy", "unknown", "Cosy", entity_id=["light.lamp"]),
    ):
        fake.states[s["entity_id"]] = s
    await _turn_on(client, user)
    await _connected(client, user, await house(fake))
    _home, by = await _page(client, user)
    assert "cover.garage" not in by
    assert by["cover.doors"]["careful"] is True and by["scene.home"]["careful"] is True and by["scene.cosy"]["careful"] is False


async def test_a_rooms_temperature_is_the_one_its_setting_names_and_is_never_guessed(user, client, house):  # noqa: F811
    fake = a_house()
    await _turn_on(client, user)
    await _connected(client, user, await house(fake))
    home, _by = await _page(client, user)
    rooms = home["shows"]["rooms"]
    # The fridge's 4° is by name the first in the kitchen.
    assert rooms["kitchen"]["temp"] == "sensor.kitchen_climate_temperature"
    # Two in the study and no setting: none, and it says there's a choice to make.
    assert rooms["study"]["temp"] is None and rooms["study"]["several"] == ["temp"]
    assert rooms["lounge"]["temp"] is None and rooms["lounge"]["several"] == []
    # The only speaker in the room is the room's.
    assert rooms["lounge"]["speaker"] == "media_player.lounge"


async def test_a_change_while_everything_is_being_read_is_not_lost(user, client, house):  # noqa: F811
    """A lamp switched off, and a lamp taken out, while the answer to "what
    is everything doing" was on its way."""
    from app.home import relay

    fake = a_house()
    done = []

    async def meanwhile():
        # The answer already says "on"; this goes out ahead of it.
        fake.before_states = None
        await fake.set("light.lamp", "off", when=700)
        await fake.remove("light.shelf")
        done.append(1)

    fake.before_states = meanwhile
    await _turn_on(client, user)
    _h, box_id = await _connected(client, user, await house(fake))
    live = relay.ready(uuid.UUID(box_id))
    assert done and live.entities["light.lamp"]["state"] == "off" and "light.shelf" not in live.entities
    # The same when it's all read again.
    fake.states["light.lamp"] = state("light.lamp", "on", "Floor lamp", when=800, brightness=128)

    async def again():
        fake.before_states = None
        await fake.set("light.lamp", "off", when=900)
        done.append(2)

    fake.before_states = again
    await fake.registry_changed()
    await until(lambda: 2 in done)
    await asyncio.sleep(0.4)
    assert live.entities["light.lamp"]["state"] == "off"
    # …and an old word that arrives late doesn't win over a newer answer.
    from app.home import ha

    assert ha.newest(state("light.a", "on", when=5)) > ha.newest(state("light.a", "on", when=4)) and ha.newest({}) == 0
    assert at(5) > at(4)


async def test_it_listens_before_it_looks(user, client, house):  # noqa: F811
    fake = a_house()
    await _turn_on(client, user)
    await _connected(client, user, await house(fake))
    order = [m["type"] for m in fake.got]
    assert order.index("get_states") > max(i for i, k in enumerate(order) if k == "subscribe_events")


async def test_one_speaker_is_shown_once_and_music_assistants_plays_by_name(user, client, house, db):  # noqa: F811
    from app.chat.tools.home import HomeMusicTool
    from tests.test_home_assistant import _ctx

    fake = a_house()
    fake.music = {"artists": [{"media_type": "artist", "uri": "tidal--Ab12://artist/100", "name": "Miles Davis", "version": "", "image": None}], "albums": [], "tracks": [], "playlists": [], "radio": [], "audiobooks": [], "podcasts": []}
    await _turn_on(client, user)
    home_id, box_id = await _connected(client, user, await house(fake))
    _home, by = await _page(client, user)
    speakers = [e for i, e in by.items() if i.startswith("media_player.")]
    assert [s["id"] for s in speakers] == ["media_player.lounge"] and "music" in speakers[0]["x"]["can"]
    # Its buttons are its maker's…
    assert (await client.post(f"/api/home/{home_id}/act", headers=_hdr(user), json={"box_id": box_id, "entity_id": "media_player.lounge", "action": "volume", "value": 40})).status_code == 200
    assert fake.got[-1]["target"] == {"entity_id": "media_player.lounge"} and fake.got[-1]["domain"] == "media_player"
    # …and playing by name goes to Music Assistant's.
    said = await HomeMusicTool().run(_ctx(db, user), {"query": "Miles Davis"})
    assert said.content == "Done: Playing Miles Davis on Lounge speaker."
    calls = [m for m in fake.got if m.get("domain") == "music_assistant"]
    assert calls[0]["service"] == "search" and calls[0]["return_response"] is True and calls[0]["service_data"]["config_entry_id"] == "entry_music_assistant"
    assert calls[1]["service"] == "play_media" and calls[1]["target"] == {"entity_id": "media_player.lounge_2"} and calls[1]["service_data"]["media_id"] == "tidal--Ab12://artist/100"


async def test_two_speakers_with_one_name_are_two_and_without_music_assistant_it_says_so(user, client, house, db):  # noqa: F811
    from app.chat.tools.base import ToolError
    from app.chat.tools.home import HomeMusicTool
    from tests.test_home_assistant import _ctx

    fake = a_house()
    fake.registry = [e for e in fake.registry if not e["entity_id"].startswith("media_player.")]
    fake.devices += [device("a", "lounge"), device("b", "study")]
    fake.registry += [entry("media_player.one", "a", "sonos"), entry("media_player.two", "b", "cast")]
    for i in ("media_player.lounge", "media_player.lounge_2", "media_player.lounge_cast"):
        fake.states.pop(i)
    for i in ("media_player.one", "media_player.two"):
        fake.states[i] = state(i, "idle", "Speaker", supported_features=1 | 4 | 16384)
    await _turn_on(client, user)
    await _connected(client, user, await house(fake))
    _home, by = await _page(client, user)
    assert {i for i in by if i.startswith("media_player.")} == {"media_player.one", "media_player.two"}
    with pytest.raises(ToolError, match="Music Assistant integration"):
        await HomeMusicTool().run(_ctx(db, user), {"query": "Miles Davis"})


# ------------------------------------------------------------------ one home, one of these


async def test_a_home_connects_one_and_another_starts_with_no_permissions(user, client, house, db):  # noqa: F811
    """The home, its people and its automations stay when it disconnects. An
    automation that was allowed to unlock something isn't for the next one."""
    from app.home import relay
    from app.tasks.models import Task
    from tests.test_home_auto import _asked, _chain, _make, _node, _save
    from tests.test_home_pin import PIN, _set

    fake = a_house()
    address = await house(fake)
    await _turn_on(client, user)
    home_id, box_id = await _connected(client, user, address)
    r = await client.post("/api/home/connect", headers=_hdr(user), json={"address": address, "token": TOKEN, "home_id": home_id})
    assert r.status_code == 409 and "already" in r.json()["detail"]
    assert (await _set(client, user, home_id)).status_code == 200
    made = await _make(client, user, home_id, "Let me in")
    graph = _chain(_asked(), _node("a", "home.device", box=box_id, entity="lock.front", action="unlock", name="Front door"))
    assert (await _save(client, user, home_id, made["id"], graph=graph, pin=PIN, phrases=["let me in"])).status_code == 200
    assert (await client.put(f"/api/home/{home_id}/automations/{made['id']}/voice", headers=_hdr(user), json={"on": True, "confirm": True, "pin": PIN})).status_code == 200

    async def allowed():
        row = (await db.execute(select(Task).where(Task.id == uuid.UUID(made["id"])).execution_options(populate_existing=True))).scalar_one()
        return row.home_opens, row.home_voice

    assert all(await allowed())
    assert (await client.delete(f"/api/home/{home_id}/boxes/{box_id}", headers=_hdr(user))).status_code == 200
    assert await allowed() == (None, None)
    home = (await client.get("/api/home", headers=_hdr(user))).json()["homes"][0]
    assert home["id"] == home_id and home["boxes"] == [] and home["entities"] == [] and home["pin"] is True
    # Nothing to unlock: it says so, and does nothing.
    run = f"/api/home/{home_id}/automations/{made['id']}/run"
    r = await client.post(run, headers=_hdr(user), json={"confirm": True})
    assert r.status_code in (200, 409, 422) and "isn't in this home any more" in r.text

    # The same house again, or another: a new connection, and not that permission.
    again, box2 = await _connected(client, user, address, home_id=home_id)
    assert again == home_id and box2 != box_id
    before = len(fake.got)
    r = await client.post(run, headers=_hdr(user), json={"confirm": True})
    assert "isn't in this home any more" in r.text
    # Pointed at the new one, it takes the PIN again.
    graph["nodes"][1]["data"]["box"] = box2
    assert (await _save(client, user, home_id, made["id"], graph=graph)).status_code == 428
    assert not [m for m in fake.got[before:] if m["type"] == "call_service"]
    assert (await _save(client, user, home_id, made["id"], graph=graph, pin=PIN)).status_code == 200
    # A new token or address counts as another one too.
    assert (await client.put(f"/api/home/{home_id}/boxes/{box2}/connection", headers=_hdr(user), json={"address": address, "token": TOKEN})).status_code == 200
    assert await allowed() == (None, None)
    await until(lambda: relay.ready(uuid.UUID(box2)) is not None)


# ------------------------------------------------------------------ what a device can do, in our words


def test_actions_become_home_assistants_own():
    from app.home import ha

    assert ha.service_for("light", "set", {"bri": 40, "k": 2700}) == ("light", "turn_on", {"brightness_pct": 40, "color_temp_kelvin": 2700})
    assert ha.service_for("media_player", "volume", 35) == ("media_player", "volume_set", {"volume_level": 0.35})
    assert ha.service_for("media_player", "preset", 3) == ("media_player", "play_media", {"media_content_type": "music", "media_content_id": "3"})
    assert ha.service_for("cover", "position", 20) == ("cover", "set_cover_position", {"position": 20})
    assert ha.service_for("vacuum", "dock", None) == ("vacuum", "return_to_base", {})
    assert ha.service_for("scene", "run", None) == ("scene", "turn_on", {})
    assert ha.service_for("sensor", "turn_on", None) is None and ha.service_for("lock", "toggle", None) is None and ha.service_for("siren", "turn_on", None) is None
    # Air con comes back on the way it was; Home Assistant's own turn-on picks heat before cool.
    x = {"modes": ["off", "auto", "cool", "dry", "fan_only", "heat"]}
    assert ha.service_for("climate", "turn_on", None, x, "cool") == ("climate", "set_hvac_mode", {"hvac_mode": "cool"})
    assert ha.service_for("climate", "turn_on", None, x, None) == ("climate", "set_hvac_mode", {"hvac_mode": "auto"})
    assert ha.service_for("climate", "turn_on", None, {"modes": ["off", "fan_only"]}, None) == ("climate", "set_hvac_mode", {"hvac_mode": "fan_only"})
    assert ha.service_for("climate", "turn_off", None, {"modes": ["heat"]}, None) == ("climate", "turn_off", {})


def test_a_device_says_what_it_can_do():
    from app.home import ha

    wiim = {"volume_level": 0.3, "is_volume_muted": False, "media_title": "Song", "entity_picture": "/api/media_player_proxy/x?token=secret", "supported_features": 1 | 2 | 4 | 8 | 32 | 2048 | 4096 | 16384 | 524288}
    x = ha.extras("media_player", wiim)
    assert x["can"] == ["pause", "vol", "mute", "next", "src", "stop", "play", "group"] and x["vol"] == 30
    assert len(x["art"]) == 12 and "secret" not in str(x)  # only a mark that changes when the picture does
    assert ha.extras("climate", {"hvac_modes": ["off", "fan_only"], "current_temperature": 24, "supported_features": 401})["can"] == ["temp", "off", "on"]
    assert ha.extras("vacuum", {"battery_level": 80, "supported_features": 4 | 16 | 8192}) == {"bat": 80, "can": ["pause", "dock", "start"]}
    zones = ha.zones_of({
        "climate.ac_0": ("e1", ["off", "auto", "cool"]), "climate.bedroom": ("e1", ["off", "fan_only"]),
        "climate.a": ("e3", ["off", "cool"]), "climate.b": ("e3", ["off", "cool"]),
    })
    assert zones == {"climate.ac_0": {"sys": "climate.ac_0"}, "climate.bedroom": {"sys": "climate.ac_0", "zone": True}}


def test_when_it_changed_isnt_when_home_assistant_started():
    from app.home import ha

    floor = ha.stamp("2026-12-28T07:00:00+00:00")
    assert ha.changed_at("2026-12-28T07:01:59+00:00", floor) == 0
    assert ha.changed_at("2026-12-28T17:02:01+10:00", floor) == int(floor) + 121
    assert ha.changed_at(None, floor) == 0 and ha.changed_at("soon", floor) == 0


def test_dimming_a_room_leaves_its_dark_lights_dark():
    from app.home import ha

    here = {i: {"domain": "light", "state": s} for i, s in (("light.a", "on"), ("light.b", "off"), ("light.c", "unavailable"), ("light.d", "on"))}
    assert ha.lights_to_dim(here, ["light.a", "light.b", "light.c"]) == ["light.a"]
    here["light.a"]["state"] = "off"
    assert ha.lights_to_dim(here, ["light.a", "light.b", "light.c"]) == ["light.a", "light.b"]


def test_every_message_the_connector_can_send_is_in_its_list():
    """What it may ask is written once, in ``ha.READS``: this is that list."""
    from pathlib import Path

    from app.home import ha

    assert ha.READS == READS
    src = Path(ha.__file__).read_text(encoding="utf-8")
    assert set(re.findall(r'"type": "([a-z_/]+)"', src)) <= READS | {"auth", "call_service"}
    assert json.dumps(sorted(ha.MUSIC_READS)) == '[["music_assistant", "get_library"], ["music_assistant", "search"]]'
