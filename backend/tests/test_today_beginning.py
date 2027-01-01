"""A new person's first days on Today (app/today/beginning)."""
from __future__ import annotations

from datetime import timedelta

from tests.test_invites import _auth, _invite, _join, _person, _sam, admin, client  # noqa: F401


async def _today(client, who):
    r = await client.get("/api/today", headers=_auth(who))
    assert r.status_code == 200, r.text
    return r.json()


async def _row(db, who):
    from app.invites.models import MemberSetup

    return await db.get(MemberSetup, who.id, populate_existing=True)


async def _hi(client, who, to):
    room = (await client.post("/api/rooms/dms", headers=_auth(who), json={"user_ids": [str(to.id)]})).json()
    r = await client.post(f"/api/rooms/rooms/{room['id']}/messages", headers=_auth(who), json={"body": "Hi!"})
    assert r.status_code in (200, 201), r.text


async def test_somebody_new_sees_who_is_here(client, db, admin):
    kim, bo = await _person(db, "Kim"), await _person(db, "Bo")
    gone = await _person(db, "Gone")
    gone.disabled = True
    await db.commit()
    sam = await _sam(client, db, admin)
    got = (await _today(client, sam))["beginning"]
    # Who invited them first, then by name. A name and a picture, nothing else.
    assert [p["name"] for p in got["people"]] == ["Tristen", "Bo", "Kim"] and got["more"] == 0
    assert all(set(p) == {"id", "username", "avatar_url", "color", "name", "hi"} for p in got["people"])
    assert got["photo"] is True and got["ask"] is False  # no model here to ask
    await _hi(client, sam, admin)
    got = (await _today(client, sam))["beginning"]
    assert [p["hi"] for p in got["people"]] == [True, False, False]
    # Being written to isn't writing.
    await _hi(client, kim, sam)
    assert [p["hi"] for p in (await _today(client, sam))["beginning"]["people"]] == [True, False, False]
    await _hi(client, sam, kim)
    await _hi(client, sam, bo)
    got = (await _today(client, sam))["beginning"]
    assert got["people"] == [] and got["photo"] is True  # that part is done


async def test_people_who_were_here_never_see_it(client, db, admin):
    kim = await _person(db, "Kim")
    for who in (admin, kim):
        out = await _today(client, who)
        assert out["beginning"] is None and out["offers"] == []


async def test_it_goes_when_closed_done_or_a_week_old(client, db, admin):
    sam = await _sam(client, db, admin)
    assert (await _today(client, sam))["beginning"]
    row = await _row(db, sam)
    started = row.first_until
    assert timedelta(days=6) < started - row.created_at < timedelta(days=8)
    await _today(client, sam)
    assert (await _row(db, sam)).first_until == started  # the week doesn't start over

    row.first_until = started - timedelta(days=7)  # a week later
    await db.commit()
    out = await _today(client, sam)
    assert out["beginning"] is None and out["offers"] == ["photos", "passwords"]

    _, token = await _invite(client, admin, "Lou")
    lou = {"Authorization": f"Bearer {(await _join(client, token, 'Lou')).json()['access_token']}"}
    assert (await client.get("/api/today", headers=lou)).json()["beginning"]
    assert (await client.post("/api/today/beginning/close", headers=lou)).status_code == 204
    out = (await client.get("/api/today", headers=lou)).json()
    assert out["beginning"] is None and out["offers"] == []  # the offers wait some days more


async def test_an_offer_waits_for_the_first_days(client, db, admin):
    """Never the tile and an offer together."""
    sam = await _sam(client, db, admin)
    await _today(client, sam)
    row = await _row(db, sam)
    row.first_until = row.first_until - timedelta(days=5)
    await db.commit()
    out = await _today(client, sam)
    assert out["beginning"] and out["offers"] == []


async def test_a_block_keeps_them_apart(client, db, admin):
    from app.people.blocks import UserBlock

    kim = await _person(db, "Kim")
    sam = await _sam(client, db, admin)
    db.add(UserBlock(blocker_id=kim.id, blocked_id=sam.id))
    await db.commit()
    assert [p["name"] for p in (await _today(client, sam))["beginning"]["people"]] == ["Tristen"]


async def test_an_account_an_admin_made_gets_it_too(client, db, admin):
    from sqlalchemy import select

    from app.auth.models import User

    body = {"email": "kim@x.test", "username": "Kim", "password": "Tangerine-7-boats", "role": "user", "must_change_password": False}
    r = await client.post("/api/admin/users", headers=_auth(admin), json=body)
    assert r.status_code == 201, r.text
    kim = await db.scalar(select(User).where(User.username == "Kim"))
    assert (await _today(client, kim))["beginning"]["people"][0]["name"] == "Tristen"
    assert "joining" not in kim.settings  # the setup pages are for who used an invite


async def test_nobody_else_here(client, db, admin):
    """Somebody whose only company is who invited them: one hi is enough."""
    sam = await _sam(client, db, admin)
    await _hi(client, sam, admin)
    got = (await _today(client, sam))["beginning"]
    assert got["people"] == [] and got["photo"]
