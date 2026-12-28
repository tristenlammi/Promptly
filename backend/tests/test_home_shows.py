"""What each number on the Home page comes from is picked by a person, from
real devices, and is the same for everyone in the home, the assistant too.
Nothing is guessed between several, and nothing takes the place of one that
stopped answering."""
from __future__ import annotations

import pytest

from tests.test_home import _connect, client  # noqa: F401
from tests.test_home_assistant import AREAS, GARAGE, LOCK, _ctx, _home, _quiet
from tests.test_home_manage import _add
from tests.test_home_pin import _said_yes, _turn
from tests.test_maps_timeline import _hdr, _other

FRIDGE = {"id": "sensor.fridge", "domain": "sensor", "name": "Fridge", "state": "4.1", "unit": "°C", "cls": "temperature", "area": "kitchen"}
WALL = {"id": "sensor.wall", "domain": "sensor", "name": "Wall sensor", "state": "22.4", "unit": "°C", "cls": "temperature", "area": "kitchen"}
DAMP = {"id": "sensor.damp", "domain": "sensor", "name": "Wall humidity", "state": "48", "unit": "%", "cls": "humidity", "area": "kitchen"}
SMOKE = {"id": "binary_sensor.smoke", "domain": "binary_sensor", "name": "Smoke alarm", "state": "off", "cls": "smoke", "area": "kitchen"}
BENCH = {"id": "light.bench", "domain": "light", "name": "Bench", "state": "on", "area": "kitchen", "bri": 80}
NIGHT = {"id": "light.night", "domain": "light", "name": "Night light", "state": "on", "area": "kitchen", "bri": 5}
BATT = {"id": "sensor.batt", "domain": "sensor", "name": "Front door battery", "state": "9", "unit": "%", "cls": "battery", "area": "hall", "aux": True}
HOUSE = [FRIDGE, WALL, DAMP, SMOKE, BENCH, NIGHT, BATT, LOCK, GARAGE]


async def _choose(client, who, home_id, prepared, area, what, value):  # noqa: F811
    return await client.put(f"/api/home/{home_id}/boxes/{prepared['box']['id']}/shows", headers=_hdr(who), json={"area": area, "what": what, "value": value})


async def _shows(client, who):  # noqa: F811
    return (await client.get("/api/home", headers=_hdr(who))).json()["homes"][0]["shows"]


async def test_nothing_is_picked_between_several_and_what_is_chosen_stays(user, client, db):  # noqa: F811
    await _turn(client, user)
    sam, mel = await _other(db), await _other(db)
    prepared, home_id, box = await _home(client, sam, HOUSE)
    await _add(client, sam, home_id, mel)
    kitchen = (await _shows(client, sam))["rooms"]["kitchen"]
    assert kitchen["temp"] is None and kitchen["several"] == ["temp"] and kitchen["chosen"] == []
    assert kitchen["hum"] == "sensor.damp"  # the only one there is
    # Whoever looks after the home chooses, for everyone in it.
    assert (await _choose(client, mel, home_id, prepared, "kitchen", "temp", "sensor.wall")).status_code == 403
    assert (await _choose(client, user, home_id, prepared, "kitchen", "temp", "sensor.wall")).status_code == 404
    assert (await _choose(client, sam, home_id, prepared, "kitchen", "temp", "sensor.wall")).status_code == 200
    assert (await _choose(client, sam, home_id, prepared, "kitchen", "hum", "")).status_code == 200  # "Nothing"
    assert (await _choose(client, sam, home_id, prepared, "", "temp", "sensor.wall")).status_code == 200
    assert _quiet(box)  # nothing is written to Home Assistant

    async def as_chosen():
        for who in (sam, mel):
            got = await _shows(client, who)
            k = got["rooms"]["kitchen"]
            assert (k["temp"], k["hum"], k["several"], sorted(k["chosen"])) == ("sensor.wall", None, [], ["hum", "temp"])
            assert got["home"]["temp"] == "sensor.wall"

    await as_chosen()
    # Home Assistant goes and comes back; so does Promptly.
    await box.say({"t": "down"})
    await as_chosen()
    await box.say({"t": "snapshot", "areas": AREAS, "entities": HOUSE})
    await as_chosen()
    await box.hang_up()
    from app.home import relay

    relay.reset()
    await as_chosen()
    await box.dial()
    # The sensor is gone, or silent: still the choice, and no other takes its place.
    await box.say({"t": "snapshot", "areas": AREAS, "entities": [e for e in HOUSE if e is not WALL]})
    await as_chosen()
    # Back to as it comes.
    assert (await _choose(client, sam, home_id, prepared, "kitchen", "temp", None)).status_code == 200
    k = (await _shows(client, sam))["rooms"]["kitchen"]
    assert k["temp"] == "sensor.fridge" and k["chosen"] == ["hum"]  # (now the only one)
    await box.hang_up()


async def test_the_rooms_setting_in_home_assistant_comes_first_until_somebody_chooses(user, client, db):  # noqa: F811
    await _turn(client, user)
    prepared, home_id, box = await _home(client, user, HOUSE)
    named = [{**a, "temp": "sensor.wall"} if a["id"] == "kitchen" else a for a in AREAS]
    await box.say({"t": "snapshot", "areas": named, "entities": HOUSE})
    k = (await _shows(client, user))["rooms"]["kitchen"]
    assert k["temp"] == "sensor.wall" and k["several"] == [] and k["chosen"] == []
    assert (await _choose(client, user, home_id, prepared, "kitchen", "temp", "sensor.fridge")).status_code == 200
    assert (await _shows(client, user))["rooms"]["kitchen"]["temp"] == "sensor.fridge"
    await box.hang_up()


@pytest.mark.parametrize(
    ("area", "what", "value", "code"),
    [
        ("kitchen", "temp", "light.bench", 400), ("kitchen", "temp", "sensor.nothing", 400), ("kitchen", "temp", "sensor.batt", 400), ("kitchen", "speaker", "sensor.wall", 400),
        ("attic", "temp", "sensor.wall", 404), ("kitchen", "doors_out", ["lock.front"], 409), ("", "speaker", "", 409), ("kitchen", "junk", "", 409),
        ("kitchen", "lights_out", "light.bench", 409), ("kitchen", "temp", ["sensor.wall"], 409), ("", "quiet", ["light.bench"], 400),
    ],
)
async def test_only_what_fits_can_be_chosen(user, client, db, area, what, value, code):  # noqa: F811
    await _turn(client, user)
    prepared, home_id, box = await _home(client, user, HOUSE)
    before = await _shows(client, user)
    assert (await _choose(client, user, home_id, prepared, area, what, value)).status_code == code
    assert await _shows(client, user) == before
    await box.hang_up()


async def test_a_light_left_out_is_left_alone_and_a_new_one_joins(user, client, db):  # noqa: F811
    from app.home import assistant

    await _turn(client, user)
    prepared, home_id, box = await _home(client, user, HOUSE)
    room = f"/api/home/{home_id}/boxes/{prepared['box']['id']}/rooms/kitchen/lights"
    assert (await _choose(client, user, home_id, prepared, "kitchen", "lights_out", ["light.night"])).status_code == 200
    by = {e["id"]: e for e in (await client.get("/api/home", headers=_hdr(user))).json()["homes"][0]["entities"]}
    assert by["light.night"]["apart"] is True and "apart" not in by["light.bench"]
    # The room's lamp, its slider, the big "all off", and the assistant.
    for body in ({"on": False}, {"bri": 30}):
        r, asked = await _said_yes(box, client.post(room, headers=_hdr(user), json=body))
        assert r.status_code == 200 and asked[0]["entities"] == ["light.bench"]
    r, asked = await _said_yes(box, client.post(f"/api/home/{home_id}/lights/off", headers=_hdr(user)))
    assert [a["entities"] for a in asked] == [["light.bench"]]
    r, asked = await _said_yes(box, assistant.quick_command(user.id, "turn off the kitchen lights"))
    assert r[0] is True and asked[0]["entities"] == ["light.bench"]
    # By its own name it still goes.
    r, asked = await _said_yes(box, assistant.quick_command(user.id, "turn off the night light"))
    assert r[0] is True and asked[0]["entity"] == "light.night"
    # A new light in the room is the room's.
    await box.say({"t": "state", "e": {**BENCH, "id": "light.new", "name": "New"}})
    r, asked = await _said_yes(box, client.post(room, headers=_hdr(user), json={"on": False}))
    assert asked[0]["entities"] == ["light.bench", "light.new"]
    await box.hang_up()


async def test_what_is_not_warned_about_is_only_what_somebody_took_out(user, client, db):  # noqa: F811
    await _turn(client, user)
    prepared, home_id, box = await _home(client, user, HOUSE)
    assert (await _shows(client, user))["home"] == {"chosen": [], "several": ["temp"], "temp": None, "lights_out": [], "doors_out": [], "quiet": []}
    assert (await _choose(client, user, home_id, prepared, "", "quiet", ["binary_sensor.smoke", "sensor.batt", "lock.front"])).status_code == 200
    assert (await _shows(client, user))["home"]["quiet"] == ["binary_sensor.smoke", "lock.front", "sensor.batt"]
    # A new one isn't in the list, so it's warned about by itself.
    await box.say({"t": "state", "e": {**SMOKE, "id": "binary_sensor.smoke_2"}})
    assert "binary_sensor.smoke_2" not in (await _shows(client, user))["home"]["quiet"]
    # Leaving out one that's gone doesn't get in the way of the next change.
    await box.say({"t": "gone", "id": "sensor.batt"})
    assert (await _choose(client, user, home_id, prepared, "", "quiet", ["sensor.batt", "lock.front"])).status_code == 200
    # Disconnected, and another connected: picks and doors stay, silences don't.
    assert (await _choose(client, user, home_id, prepared, "kitchen", "temp", "sensor.wall")).status_code == 200
    await client.put(f"/api/home/{home_id}/boxes/{prepared['box']['id']}/door", headers=_hdr(user), json={"entity_id": "switch.none", "on": False})
    await box.hang_up()
    assert (await client.delete(f"/api/home/{home_id}/boxes/{prepared['box']['id']}", headers=_hdr(user))).status_code == 200
    next_one, _ = await _connect(client, user, home_id)
    assert next_one["box"]["id"] != prepared["box"]["id"]
    from app.home.models import HomeBox

    row = await db.get(HomeBox, __import__("uuid").UUID(next_one["box"]["id"]), populate_existing=True)
    assert row.ours["shows"]["rooms"]["kitchen"]["temp"] == "sensor.wall" and not row.ours["shows"]["home"].get("quiet")


async def test_the_assistant_answers_from_the_same_choice(user, client, db):  # noqa: F811
    from app.chat.tools.home import HomeDevicesTool

    await _turn(client, user)
    prepared, home_id, box = await _home(client, user, HOUSE)
    said = (await HomeDevicesTool().run(_ctx(db, user), {})).content
    assert "Kitchen (humidity 48% from Wall humidity):" in said  # no temperature: nobody chose one
    assert (await _choose(client, user, home_id, prepared, "kitchen", "temp", "sensor.wall")).status_code == 200
    assert (await _choose(client, user, home_id, prepared, "", "temp", "sensor.wall")).status_code == 200
    said = (await HomeDevicesTool().run(_ctx(db, user), {})).content
    assert "Kitchen (temperature 22.4°C from Wall sensor, humidity 48% from Wall humidity):" in said
    assert "The home's temperature: 22.4°C from Wall sensor" in said
    await box.say({"t": "state", "e": {**WALL, "state": "unavailable"}})
    said = (await HomeDevicesTool().run(_ctx(db, user), {})).content
    assert "temperature isn't known: Wall sensor isn't answering" in said and "4.1°C from Fridge" not in said
    await box.hang_up()
