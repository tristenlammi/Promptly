"""Back in with a trusted person (app/passwords/backin.py): who gets which half and
when, and that nothing but the vault's own keys can set a new vault password."""
from __future__ import annotations

import os
import uuid
from datetime import timedelta

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from sqlalchemy import select

from tests.test_passwords import KDF, b64, bearer, client, make_user, setup_vault  # noqa: F401

API = "/api/passwords"


class Pair:
    """An owner whose trusted person is all set up."""

    def __init__(self, owner, helper, key, eid, kit):
        self.owner, self.helper, self.key, self.eid, self.kit = owner, helper, key, eid, kit


async def pair(client, db) -> Pair:
    from app.passwords.models import PwAccount

    a = await setup_vault(client, await make_user(db))
    b = await setup_vault(client, await make_user(db))
    key = Ed25519PrivateKey.generate()
    account = await db.scalar(select(PwAccount).where(PwAccount.user_id == a.user.id))
    account.ed25519_pub = key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    await db.commit()
    r = await client.post(f"{API}/emergency", headers=a.h, json={"grantee_id": str(b.user.id)})
    eid = r.json()["id"]
    kit = {"keyset_box": b64(os.urandom(95)), "share": b64(os.urandom(94)), "signature": b64(os.urandom(64))}
    # Not before they've said yes.
    assert (await client.put(f"{API}/emergency/{eid}/kit", headers=a.h, json=kit)).status_code == 409
    assert (await client.post(f"{API}/emergency/{eid}/accept", headers=b.h)).status_code == 200
    assert (await client.put(f"{API}/emergency/{eid}/kit", headers=a.h, json=kit)).status_code == 204
    return Pair(a, b, key, eid, kit)


async def ask(client, p: Pair, name="My new phone"):
    # Bearer only: the vault is what they can't open.
    r = await client.post(f"{API}/backin", headers=bearer(p.owner.user), json={"emergency_id": p.eid, "device_pub": b64(os.urandom(32)), "name": name})
    assert r.status_code == 201, r.text
    return r.json()


async def later(db, request_id, days):
    from app.passwords.models import PwBackin

    row = await db.get(PwBackin, uuid.UUID(request_id))
    await db.refresh(row)
    for f in ("asked_at", "opens_at", "expires_at"):
        setattr(row, f, getattr(row, f) - timedelta(days=days, minutes=1))
    await db.commit()


def finish_body(p: Pair, req, **over):
    from app.passwords.backin import Finish, finish_input

    body = {
        "poll_secret": req["poll_secret"], "new_kdf": KDF, "new_salt": b64(os.urandom(16)), "new_auth_key": b64(os.urandom(32)),
        "new_wrapped_keyset": b64(os.urandom(93)), "signature": b64(bytes(64)),
    }
    body.update(over)
    parsed = Finish(**body)
    key = over.get("key", p.key)
    body["signature"] = b64(key.sign(finish_input(uuid.UUID(p.owner.account_id), uuid.UUID(req["id"]), parsed)))
    body.pop("key", None)
    return body


async def test_the_whole_way_back_in(client, db):
    p = await pair(client, db)
    a, b = p.owner, p.helper
    mine = (await client.get(f"{API}/backin", headers=bearer(a.user))).json()
    assert [h["user_id"] for h in mine["helpers"]] == [str(b.user.id)] and mine["request"] is None
    req = await ask(client, p)
    poll = {"poll_secret": req["poll_secret"]}

    # The helper hears of it at once, with nothing to do anything with yet.
    row = (await client.get(f"{API}/backin/for-me", headers=b.h)).json()[0]
    assert row["owner_id"] == str(a.user.id) and row["share"] is None and row["account_id"] is None
    give = {"payload": b64(os.urandom(200))}
    assert (await client.post(f"{API}/backin/{req['id']}/give", headers=b.h, json=give)).status_code == 403
    state = (await client.post(f"{API}/backin/{req['id']}/poll", headers=bearer(a.user), json=poll)).json()
    assert state["state"] == "waiting" and state["payload"] is None and state["keyset_box"] is None

    await later(db, req["id"], 2)
    assert (await client.get(f"{API}/backin/for-me", headers=b.h)).json()[0]["share"] is None
    await later(db, req["id"], 1)
    row = (await client.get(f"{API}/backin/for-me", headers=b.h)).json()[0]
    assert row["share"] == p.kit["share"] and row["signature"] == p.kit["signature"]
    # The box is never theirs to have.
    assert p.kit["keyset_box"] not in (await client.get(f"{API}/backin/for-me", headers=b.h)).text
    assert p.kit["keyset_box"] not in (await client.get(f"{API}/emergency", headers=b.h)).text
    # And the owner gets neither until the helper says so.
    assert (await client.post(f"{API}/backin/{req['id']}/poll", headers=bearer(a.user), json=poll)).json()["keyset_box"] is None

    assert (await client.post(f"{API}/backin/{req['id']}/give", headers=b.h, json=give)).status_code == 204
    state = (await client.post(f"{API}/backin/{req['id']}/poll", headers=bearer(a.user), json=poll)).json()
    assert state["payload"] == give["payload"] and state["keyset_box"] == p.kit["keyset_box"]
    # Another device signed in as the owner sees that it goes on, but not the answer.
    assert (await client.post(f"{API}/backin/{req['id']}/poll", headers=bearer(a.user), json={"poll_secret": "x"})).status_code == 404
    assert give["payload"] not in (await client.get(f"{API}/backin", headers=bearer(a.user))).text

    body = finish_body(p, req)
    assert (await client.post(f"{API}/backin/{req['id']}/finish", headers=bearer(a.user), json=body)).status_code == 204
    # The old way in is gone, the new one works, and whoever was in is out.
    assert (await client.get(f"{API}/vaults", headers=a.h)).status_code == 401
    assert (await client.post(f"{API}/session", headers=bearer(a.user), json={"auth_key": b64(a.auth_key)})).status_code == 401
    r = await client.post(f"{API}/session", headers=bearer(a.user), json={"auth_key": body["new_auth_key"]})
    assert r.status_code == 200 and r.json()["kit_confirmed"] is False
    # The key is used up, and the same request can't be finished twice.
    assert (await client.post(f"{API}/backin/{req['id']}/finish", headers=bearer(a.user), json=body)).status_code == 409
    assert (await client.get(f"{API}/backin", headers=bearer(a.user))).json() == {"helpers": [], "request": None}
    assert (await client.get(f"{API}/emergency", headers=b.h)).json()[0]["state"] == "accepted"


async def test_only_the_vaults_own_keys_can_finish(client, db):
    p = await pair(client, db)
    a, b = p.owner, p.helper
    req = await ask(client, p)
    url = f"{API}/backin/{req['id']}/finish"
    assert (await client.post(url, headers=bearer(a.user), json=finish_body(p, req))).status_code == 409  # still waiting
    await later(db, req["id"], 3)
    await client.post(f"{API}/backin/{req['id']}/give", headers=b.h, json={"payload": b64(os.urandom(200))})
    # Somebody with the owner's sign-in and even the poll secret, without the keys.
    assert (await client.post(url, headers=bearer(a.user), json=finish_body(p, req, key=Ed25519PrivateKey.generate()))).status_code == 403
    # A good signature doesn't cover other values, nor another request.
    good = finish_body(p, req)
    assert (await client.post(url, headers=bearer(a.user), json={**good, "new_auth_key": b64(os.urandom(32))})).status_code == 403
    assert (await client.post(url, headers=bearer(a.user), json={**good, "new_kdf": {**KDF, "t": KDF["t"] + 1}})).status_code == 403
    # Nor does it help the helper, who isn't the owner.
    assert (await client.post(url, headers=bearer(b.user), json=good)).status_code == 404
    # Weaker settings aren't taken even when signed.
    assert (await client.post(url, headers=bearer(a.user), json=finish_body(p, req, new_kdf={**KDF, "t": 1}))).status_code == 400
    assert (await client.post(url, headers=bearer(a.user), json=good)).status_code == 204


async def test_any_signed_in_device_stops_it(client, db):
    p = await pair(client, db)
    req = await ask(client, p)
    # No vault session needed: a phone with its vault locked can do it.
    assert (await client.post(f"{API}/backin/{req['id']}/stop", headers=bearer(p.helper.user))).status_code == 404
    assert (await client.post(f"{API}/backin/{req['id']}/stop", headers=bearer(p.owner.user))).status_code == 204
    assert (await client.post(f"{API}/backin/{req['id']}/stop", headers=bearer(p.owner.user))).status_code == 409
    await later(db, req["id"], 4)
    assert (await client.get(f"{API}/backin/for-me", headers=p.helper.h)).json() == []
    assert (await client.post(f"{API}/backin/{req['id']}/give", headers=p.helper.h, json={"payload": b64(os.urandom(200))})).status_code == 409
    poll = {"poll_secret": req["poll_secret"]}
    assert (await client.post(f"{API}/backin/{req['id']}/poll", headers=bearer(p.owner.user), json=poll)).json()["state"] == "stopped"


async def test_stopped_after_the_answer_and_before_the_new_password(client, db):
    p = await pair(client, db)
    req = await ask(client, p)
    await later(db, req["id"], 3)
    await client.post(f"{API}/backin/{req['id']}/give", headers=p.helper.h, json={"payload": b64(os.urandom(200))})
    assert (await client.post(f"{API}/backin/{req['id']}/stop", headers=bearer(p.owner.user))).status_code == 204
    state = (await client.post(f"{API}/backin/{req['id']}/poll", headers=bearer(p.owner.user), json={"poll_secret": req["poll_secret"]})).json()
    assert state["payload"] is None and state["keyset_box"] is None
    assert (await client.post(f"{API}/backin/{req['id']}/finish", headers=bearer(p.owner.user), json=finish_body(p, req))).status_code == 409


async def test_refused(client, db):
    p = await pair(client, db)
    req = await ask(client, p)
    stranger = await setup_vault(client, await make_user(db))
    assert (await client.post(f"{API}/backin/{req['id']}/refuse", headers=stranger.h)).status_code == 404
    assert (await client.post(f"{API}/backin/{req['id']}/refuse", headers=p.owner.h)).status_code == 404
    assert (await client.post(f"{API}/backin/{req['id']}/refuse", headers=p.helper.h)).status_code == 204
    await later(db, req["id"], 3)
    assert (await client.post(f"{API}/backin/{req['id']}/give", headers=p.helper.h, json={"payload": b64(os.urandom(200))})).status_code == 409


async def test_asking_again(client, db):
    p = await pair(client, db)
    body = {"emergency_id": p.eid, "device_pub": b64(os.urandom(32)), "name": "Another"}
    first = await ask(client, p)
    # One at a time: a second can't ride on the first one's wait.
    assert (await client.post(f"{API}/backin", headers=bearer(p.owner.user), json=body)).status_code == 409
    await later(db, first["id"], 0)
    await client.post(f"{API}/backin/{first['id']}/stop", headers=bearer(p.owner.user))
    second = await ask(client, p)
    # The wait starts over.
    assert second["opens_at"] > first["opens_at"]
    await client.post(f"{API}/backin/{second['id']}/stop", headers=bearer(p.owner.user))
    third = await ask(client, p)
    await client.post(f"{API}/backin/{third['id']}/refuse", headers=p.helper.h)
    r = await client.post(f"{API}/backin", headers=bearer(p.owner.user), json=body)
    assert r.status_code == 429 and r.headers["retry-after"]


async def test_too_late(client, db):
    p = await pair(client, db)
    req = await ask(client, p)
    await later(db, req["id"], 10)
    assert (await client.get(f"{API}/backin/for-me", headers=p.helper.h)).json() == []
    assert (await client.post(f"{API}/backin/{req['id']}/give", headers=p.helper.h, json={"payload": b64(os.urandom(200))})).status_code == 409
    poll = {"poll_secret": req["poll_secret"]}
    assert (await client.post(f"{API}/backin/{req['id']}/poll", headers=bearer(p.owner.user), json=poll)).json()["state"] == "expired"
    # The answer was there, and the owner took too long.
    req = await ask(client, p)
    await later(db, req["id"], 3)
    await client.post(f"{API}/backin/{req['id']}/give", headers=p.helper.h, json={"payload": b64(os.urandom(200))})
    await later(db, req["id"], 8)
    assert (await client.post(f"{API}/backin/{req['id']}/finish", headers=bearer(p.owner.user), json=finish_body(p, req))).status_code == 409


async def test_a_longer_wait_from_before_stays(client, db):
    from app.passwords.models import PwEmergency

    p = await pair(client, db)
    row = await db.get(PwEmergency, uuid.UUID(p.eid))
    row.wait_days = 14
    await db.commit()
    req = await ask(client, p)
    await later(db, req["id"], 13)
    assert (await client.post(f"{API}/backin/{req['id']}/give", headers=p.helper.h, json={"payload": b64(os.urandom(200))})).status_code == 403


async def test_the_key_cant_change_under_a_request(client, db):
    p = await pair(client, db)
    kit = {"keyset_box": b64(os.urandom(95)), "share": b64(os.urandom(94)), "signature": b64(os.urandom(64))}
    assert (await client.put(f"{API}/emergency/{p.eid}/kit", headers=p.helper.h, json=kit)).status_code == 404
    req = await ask(client, p)
    assert (await client.put(f"{API}/emergency/{p.eid}/kit", headers=p.owner.h, json=kit)).status_code == 409
    # Taking them off ends it, with everything they could have used.
    assert (await client.delete(f"{API}/emergency/{p.eid}", headers=p.owner.h)).status_code == 204
    assert (await client.post(f"{API}/backin/{req['id']}/poll", headers=bearer(p.owner.user), json={"poll_secret": req["poll_secret"]})).status_code == 404
    assert (await client.get(f"{API}/backin/for-me", headers=p.helper.h)).json() == []


@pytest.mark.parametrize("who", ["owner", "helper"])
async def test_a_reset_vault_ends_it(client, db, who):
    from app.passwords.models import PwBackin, PwEmergency

    p = await pair(client, db)
    await ask(client, p)
    person = p.owner if who == "owner" else p.helper
    person.user.password_hash = "!"
    await db.commit()
    r = await client.post(f"{API}/account/reset", headers=bearer(person.user), json={"confirm": "DELETE MY VAULT"})
    assert r.status_code == 204, r.text
    assert not (await db.execute(select(PwBackin).where(PwBackin.state.in_(("waiting", "given"))))).scalars().all()
    row = (await db.execute(select(PwEmergency).execution_options(populate_existing=True))).scalar_one_or_none()
    if who == "owner":
        assert row is None
    else:
        # Their old half can't be opened any more, so it isn't kept.
        assert row.state == "accepted" and row.share is None and row.keyset_box is None


async def test_everyone_is_told(client, db, monkeypatch):
    from app.passwords import backin

    p = await pair(client, db)
    told = []

    async def note(**kw):
        told.append((kw["user_id"], kw["title"]))
        if kw["user_id"] == p.owner.user.id:
            assert kw.get("must"), kw["title"]  # whatever they chose in Settings, Notifications

    monkeypatch.setattr(backin, "notify_user", note)
    req = await ask(client, p)
    assert {u for u, _ in told} == {p.owner.user.id, p.helper.user.id}
    counts = (await client.get(f"{API}/alerts", headers=bearer(p.owner.user))).json()
    assert counts["emergency"] == 1  # a locked phone hears of it too
    assert (await client.get(f"{API}/alerts", headers=bearer(p.helper.user))).json()["emergency"] == 0
    await later(db, req["id"], 3)
    assert (await client.get(f"{API}/alerts", headers=bearer(p.helper.user))).json()["emergency"] == 1
    told.clear()
    await client.post(f"{API}/backin/{req['id']}/stop", headers=bearer(p.owner.user))
    assert {u for u, _ in told} == {p.owner.user.id, p.helper.user.id}


async def test_the_signed_bytes_are_the_clients(client, db):
    """As signingInput in format.ts: the vectors hold one of these too."""
    from app.passwords.backin import signing_input

    assert signing_input("vault_key", ["ab", b"\x01"]) == b"promptly-pw/v1/sig\x00" + b"\x00\x09vault_key" + b"\x00\x02ab" + b"\x00\x01\x01"
