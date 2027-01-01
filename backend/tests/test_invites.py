"""Invites: a door into the house (app/invites).

What has to hold: a link works once, for seven days, for one person, until
it's taken back; only its hash is kept; it's in no log; an outsider can't
tell one dead link from another; and it never makes an admin nobody chose.
"""
from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select, update

ORIGIN = "https://home.example.org"
PASSWORD = "Tangerine-7-boats"
DEAD = {"detail": "This link doesn't work any more."}


def _auth(user):
    from app.auth.utils import create_access_token

    return {"Authorization": f"Bearer {create_access_token(user.id, token_version=user.token_version)}"}


@pytest.fixture
async def client(db):
    from app import rate_limit
    from app.main import app

    rate_limit._settings.RATE_LIMIT_ENABLED = False
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
            yield c
    finally:
        rate_limit._settings.RATE_LIMIT_ENABLED = True


async def _person(db, name, role="user"):
    from app.auth.models import User

    u = User(email=f"{name.lower()}@x.test", username=name, password_hash="x", role=role, settings={})
    db.add(u)
    await db.commit()
    await db.refresh(u)
    return u


@pytest.fixture
async def admin(db):
    return await _person(db, "Tristen", "admin")


async def _invite(client, admin, name="Sam", **more):
    r = await client.post("/api/admin/invites", headers=_auth(admin), json={"name": name, "origin": ORIGIN, **more})
    assert r.status_code == 201, r.text
    got = r.json()
    return got, got["url"].split("#", 1)[1]


async def _join(client, token, username="Sam", **more):
    return await client.post("/api/join", json={"token": token, "username": username, "password": PASSWORD, **more})


async def _row(db, invite_id):
    from app.invites.models import Invite

    return await db.get(Invite, uuid.UUID(invite_id), populate_existing=True)


# ------------------------------------------------------------------ the link


async def test_the_link_is_strong_and_only_its_hash_is_kept(client, db, admin):
    from app.auth.events import AuthEvent
    from app.invites.core import new_token, token_hash

    got, token = await _invite(client, admin)
    # After the "#": a browser never sends that part to any server.
    assert got["url"] == f"{ORIGIN}/join#{token}"
    assert got["qr"].startswith("data:image/")
    # 26 of 32 letters: 130 bits. And nothing a messenger would cut off.
    assert len(token) == 26 and token.isalnum()
    assert len({new_token() for _ in range(500)}) == 500

    row = await _row(db, got["id"])
    assert row.token_hash == token_hash(token)
    kept = " ".join(str(getattr(row, c.name)) for c in row.__table__.columns)
    assert token not in kept
    # The list never shows it again, nor does the security log.
    listed = (await client.get("/api/admin/invites", headers=_auth(admin))).text
    assert token not in listed and row.token_hash not in listed and "url" not in listed
    for e in (await db.execute(select(AuthEvent))).scalars():
        assert token not in (e.detail or "") + e.identifier and row.token_hash not in (e.detail or "")


async def test_only_admins_make_see_and_take_back_invites(client, db, admin):
    got, _ = await _invite(client, admin)
    sam = await _person(db, "Other")
    for method, path in (("GET", ""), ("GET", "/new"), ("POST", ""), ("POST", f"/{got['id']}/renew"), ("DELETE", f"/{got['id']}")):
        body = {"json": {"name": "X", "origin": ORIGIN}} if method == "POST" else {}
        assert (await client.request(method, f"/api/admin/invites{path}", headers=_auth(sam), **body)).status_code == 403
        assert (await client.request(method, f"/api/admin/invites{path}", **body)).status_code == 401


async def test_looking_does_not_use_it_up(client, db, admin):
    """A messenger fetches the page for its preview, someone reloads: still good."""
    got, token = await _invite(client, admin)
    for _ in range(5):
        r = await client.post("/api/join/look", json={"token": token})
        assert r.status_code == 200
        assert r.headers["cache-control"] == "no-store"
    assert r.json() == {
        "name": "Sam",
        "family": "Tristen's family",
        "kind": "adult",
        "username": "Sam",
        "invited_by": {"username": "Tristen", "avatar_url": None, "color": r.json()["invited_by"]["color"]},
    }
    # Nothing under /join acts on a GET.
    assert (await client.get("/api/join")).status_code in (404, 405)
    assert (await client.get("/api/join/look")).status_code in (404, 405)
    assert (await _row(db, got["id"])).used_at is None
    assert (await _join(client, token)).status_code == 201


async def test_it_works_once(client, db, admin):
    from app.auth.models import User

    got, token = await _invite(client, admin)
    r = await _join(client, token)
    assert r.status_code == 201, r.text
    assert r.json()["status"] == "ok" and r.json()["access_token"]
    assert "promptly_refresh" in r.headers["set-cookie"] and "HttpOnly" in r.headers["set-cookie"]
    assert (await _join(client, token, "Eve")).json() == DEAD
    names = (await db.execute(select(User.username))).scalars().all()
    assert sorted(names) == ["Sam", "Tristen"]
    row = await _row(db, got["id"])
    assert row.used_at is not None and row.user_id is not None


async def test_two_people_at_once_one_gets_in(client, db, admin):
    from app.auth.models import User

    _, token = await _invite(client, admin)
    answers = await asyncio.gather(*(_join(client, token, f"Sam{n}") for n in range(6)))
    assert sorted(a.status_code for a in answers) == [201, 404, 404, 404, 404, 404]
    assert all(a.json() == DEAD for a in answers if a.status_code == 404)
    made = (await db.execute(select(User).where(User.username.like("Sam%")))).scalars().all()
    assert len(made) == 1


async def test_every_dead_link_gets_the_same_answer(client, db, admin):
    from app.invites.core import new_token
    from app.invites.models import Invite

    _, used = await _invite(client, admin, "Used")
    assert (await _join(client, used, "Used")).status_code == 201
    old, expired = await _invite(client, admin, "Old")
    await db.execute(
        update(Invite).where(Invite.id == uuid.UUID(old["id"])).values(expires_at=Invite.created_at - timedelta(seconds=1))
    )
    await db.commit()
    back, revoked = await _invite(client, admin, "Back")
    assert (await client.delete(f"/api/admin/invites/{back['id']}", headers=_auth(admin))).status_code == 204

    for token in (used, expired, revoked, new_token(), "", "x", "../../etc", "é" * 50):
        look = await client.post("/api/join/look", json={"token": token})
        join = await _join(client, token, "Someone")
        assert (look.status_code, look.json()) == (404, DEAD), token
        assert (join.status_code, join.json()) == (404, DEAD), token


async def test_it_lasts_seven_days(client, db, admin):
    got, _ = await _invite(client, admin)
    row = await _row(db, got["id"])
    assert timedelta(days=6, hours=23) < row.expires_at - row.created_at <= timedelta(days=7, minutes=1)


async def test_a_new_link_replaces_the_old_one(client, db, admin):
    got, first = await _invite(client, admin)
    r = await client.post(f"/api/admin/invites/{got['id']}/renew", headers=_auth(admin), json={"origin": ORIGIN})
    second = r.json()["url"].split("#")[1]
    assert second != first
    assert (await _join(client, first)).status_code == 404
    assert (await _join(client, second)).status_code == 201
    # Joined: there's nothing left to renew or take back.
    assert (await client.delete(f"/api/admin/invites/{got['id']}", headers=_auth(admin))).status_code == 409
    r = await client.post(f"/api/admin/invites/{got['id']}/renew", headers=_auth(admin), json={"origin": ORIGIN})
    assert r.status_code == 409


async def test_a_link_does_not_outlive_the_right_to_send_it(client, db, admin):
    for change in ({"role": "user"}, {"disabled": True}):
        other = await _person(db, f"Other{len(change)}{list(change)[0]}", "admin")
        _, token = await _invite(client, other)
        for k, v in change.items():
            setattr(other, k, v)
        await db.commit()
        assert (await client.post("/api/join/look", json={"token": token})).json() == DEAD
        assert (await _join(client, token)).status_code == 404


async def test_too_many_wrong_links_from_one_address(client, db, admin):
    """Wrong ones are counted; a house where everyone joins at once isn't."""
    from app import rate_limit
    from app.invites.core import new_token

    _, token = await _invite(client, admin)
    rate_limit._settings.RATE_LIMIT_ENABLED = True
    at = {"X-Real-IP": "203.0.113.9"}
    codes = [(await client.post("/api/join/look", json={"token": new_token()}, headers=at)).status_code for _ in range(17)]
    assert codes[0] == 404 and codes[-1] == 429 and codes.count(404) == 15
    # The right one waits too: guessing can't be told from arriving.
    assert (await client.post("/api/join/look", json={"token": token}, headers=at)).status_code in (200, 429)


async def test_no_secret_in_any_log(client, db, admin, caplog):
    """Not the link's, not the password: used, wrong, refused, too short."""
    caplog.set_level(logging.DEBUG)
    _, token = await _invite(client, admin)
    await client.post("/api/join/look", json={"token": token})
    await client.post("/api/join", json={"token": token, "username": "S", "password": PASSWORD})
    await client.post("/api/join", json={"token": token, "username": "Tristen", "password": PASSWORD})
    await _join(client, token)
    await _join(client, token, "Again")
    said = " ".join(f"{r.getMessage()} {r.__dict__}" for r in caplog.records if r.name.split(".")[0] not in ("sqlalchemy", "aiosqlite"))
    assert token not in said and PASSWORD not in said


# ------------------------------------------------------------------ who they become


async def test_never_an_admin_unless_chosen_and_confirmed(client, db, admin):
    from app.auth.models import User

    async def ask(**more):
        return await client.post("/api/admin/invites", headers=_auth(admin), json={"name": "Sam", "origin": ORIGIN, **more})

    assert (await ask(admin=True)).status_code == 422  # not confirmed
    assert (await ask(admin=True, confirm_admin=True, kind="child")).status_code == 422
    assert (await ask(admin=True, confirm_admin=True, kind="guest")).status_code == 422
    # Confirming without choosing is an ordinary invite.
    r = await ask(confirm_admin=True)
    assert r.json()["admin"] is False
    token = r.json()["url"].split("#")[1]
    # And the person joining can't ask for it.
    await client.post("/api/join", json={"token": token, "username": "Sam", "password": PASSWORD, "role": "admin", "admin": True, "kind": "adult"})
    sam = await db.scalar(select(User).where(User.username == "Sam"))
    assert sam.role == "user"

    r = await ask(admin=True, confirm_admin=True)
    assert r.json()["admin"] is True
    assert (await _join(client, r.json()["url"].split("#")[1], "Robin")).status_code == 201
    assert (await db.scalar(select(User.role).where(User.username == "Robin"))) == "admin"


async def test_what_an_adult_a_child_and_a_guest_may_do(client, db, admin):
    from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings
    from app.auth.models import User

    cfg = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    if cfg is None:
        cfg = AppSettings(id=SINGLETON_APP_SETTINGS_ID)
        db.add(cfg)
    cfg.default_chat_model_id = "small-and-kind"
    cfg.default_daily_token_budget = None
    await db.commit()

    got = {}
    for kind in ("adult", "child", "guest"):
        _, token = await _invite(client, admin, kind.title(), kind=kind)
        assert (await _join(client, token, kind.title())).status_code == 201
        got[kind] = await db.scalar(select(User).where(User.username == kind.title()))
    adult, child, guest = got["adult"], got["child"], got["guest"]
    assert adult.can_generate_images and adult.can_use_automations and adult.allowed_models is None
    assert not adult.can_reach_private_network and adult.study_level_lock is None
    for u in (child, guest):
        assert not (u.can_generate_images or u.can_use_automations or u.can_reach_private_network)
        assert u.allowed_models == ["small-and-kind"] and u.model_locked
        assert u.daily_token_budget and u.role == "user"
    assert child.study_level_lock == "child" and guest.study_level_lock is None
    assert adult.lives_here and child.lives_here and not guest.lives_here
    assert guest.storage_cap_bytes == 5 * 1024**3 and child.storage_cap_bytes is None

    # The server's own, lower limit isn't raised by joining.
    cfg.default_daily_token_budget = 1000
    await db.commit()
    assert (await client.get("/api/admin/invites/new", headers=_auth(admin))).json()["one_model"] is True
    _, token = await _invite(client, admin, "Little", kind="child")
    await _join(client, token, "Little")
    assert (await db.scalar(select(User).where(User.username == "Little"))).daily_token_budget is None


async def test_joining_sets_the_place_up(client, db, admin):
    from app.auth.models import User
    from app.calendars.models import CalCalendar, CalMember

    fam = CalCalendar(name="Family", owner_id=admin.id, personal=False)
    secret = CalCalendar(name="Party plans", owner_id=admin.id, personal=False)
    other = await _person(db, "Kim")
    theirs = CalCalendar(name="Kim's club", owner_id=other.id, personal=False)
    db.add_all([fam, secret, theirs])
    await db.commit()
    start = (await client.get("/api/admin/invites/new", headers=_auth(admin))).json()
    assert start["family"] == "Tristen's family"
    assert start["one_model"] is False  # no default chosen: the form says so
    # Your own shared calendars, never someone else's; the family's is ticked.
    assert {c["name"]: c["suggested"] for c in start["calendars"]} == {"Family": True, "Party plans": False}

    _, token = await _invite(client, admin, calendar_ids=[str(fam.id), str(theirs.id)])
    r = await _join(client, token, timezone="Australia/Brisbane", language="en-AU")
    body = r.json()["user"]
    assert body["settings"]["timezone"] == "Australia/Brisbane" and body["settings"]["spellcheck_lang"] == "en-au"
    assert body["settings"]["features_chosen"] is True and body["must_change_password"] is False
    assert body["email"] == ""  # none was asked for, so none is shown
    sam = await db.scalar(select(User).where(User.username == "Sam"))
    on = (
        await db.execute(select(CalCalendar.name, CalMember.role).join(CalMember, CalMember.calendar_id == CalCalendar.id).where(CalMember.user_id == sam.id))
    ).all()
    assert sorted(map(tuple, on)) == [("Family", "editor"), ("My calendar", "owner")]


async def test_odd_time_zones_and_languages_are_left_out(client, db, admin):
    _, token = await _invite(client, admin)
    s = (await _join(client, token, timezone="../../etc/passwd", language="tlh")).json()["user"]["settings"]
    assert "timezone" not in s and "spellcheck_lang" not in s


async def test_a_taken_name_gives_the_link_back(client, db, admin):
    _, token = await _invite(client, admin, "Tristen")
    look = (await client.post("/api/join/look", json={"token": token})).json()
    assert look["username"] == "Tristen2"
    r = await _join(client, token, "tristen")  # other capitals, same name
    assert r.status_code == 409
    assert (await _join(client, token, "Tristen2")).status_code == 201


async def test_a_weak_password_is_refused_and_the_link_stays(client, admin):
    _, token = await _invite(client, admin)
    r = await client.post("/api/join", json={"token": token, "username": "Sam", "password": "short"})
    assert r.status_code == 422
    assert (await _join(client, token)).status_code == 201


@pytest.mark.parametrize(
    ("name", "username"),
    [("Sam", "Sam"), ("Zoë van Dijk", "Zoe.van.Dijk"), ("Jo", "Jo1"), ("Миша", ""), ("..", ""), ("O'Neil", "O.Neil"), ("x" * 64, "x" * 40)],
)
def test_a_name_to_sign_in_with(name, username):
    from app.invites.core import username_from

    assert username_from(name) == username


async def test_words_are_plain_text(client, db, admin):
    got, token = await _invite(client, admin, "Sam\u202e\n<img src=x>", family="The\x00 <b>Lammi</b>\tclan")
    look = (await client.post("/api/join/look", json={"token": token})).json()
    # Kept as typed (every page escapes it), minus what could bend a line.
    assert look["name"] == "Sam <img src=x>" and look["family"] == "The <b>Lammi</b> clan"


async def test_the_link_starts_with_an_address_that_works(client, db, admin):
    from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings

    cfg = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    if cfg is None:
        cfg = AppSettings(id=SINGLETON_APP_SETTINGS_ID)
        db.add(cfg)
    cfg.public_origins = ["https://home.example.org", "http://nas.lan"]
    await db.commit()

    async def url(origin):
        r = await client.post("/api/admin/invites", headers=_auth(admin), json={"name": "S", "origin": origin})
        return r.json().get("url", "").split("#")[0]

    assert await url("http://localhost:8087") == "https://home.example.org/join"
    assert await url("http://nas.lan") == "http://nas.lan/join"
    for bad in ("javascript:alert(1)", "https://x.org/evil"):
        r = await client.post("/api/admin/invites", headers=_auth(admin), json={"name": "S", "origin": bad})
        assert r.status_code == 400


async def test_a_second_step_where_everyone_needs_one(client, db, admin):
    from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings

    cfg = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    if cfg is None:
        cfg = AppSettings(id=SINGLETON_APP_SETTINGS_ID)
        db.add(cfg)
    cfg.mfa_required = True
    await db.commit()
    _, token = await _invite(client, admin)
    r = await _join(client, token)
    assert r.json()["status"] == "mfa_enrollment_required" and "access_token" not in {k for k, v in r.json().items() if v}
    assert "promptly_refresh" not in r.headers.get("set-cookie", "")


async def test_it_is_written_down(client, db, admin):
    from app.auth.events import AuthEvent

    a, token = await _invite(client, admin, kind="child")
    b, _ = await _invite(client, admin, "Back")
    await client.delete(f"/api/admin/invites/{b['id']}", headers=_auth(admin))
    await _join(client, token)
    rows = (await db.execute(select(AuthEvent).order_by(AuthEvent.created_at))).scalars().all()
    said = [(e.event_type, e.identifier) for e in rows]
    assert said.count(("invite_made", "Tristen")) == 2
    assert ("invite_taken_back", "Tristen") in said and ("invite_used", "Sam") in said and ("login_success", "Sam") in said
    used = next(e for e in rows if e.event_type == "invite_used")
    assert a["id"] in used.detail and "child" in used.detail


# ------------------------------------------------------------------ signing in without an email


async def test_someone_without_an_email_is_never_mailed(client, db, admin):
    from app.auth.models import User
    from app.mfa.smtp import SmtpSendError, send_message

    _, token = await _invite(client, admin)
    await _join(client, token)
    sam = await db.scalar(select(User).where(User.username == "Sam"))
    assert sam.email.endswith("@no-email.invalid")
    with pytest.raises(SmtpSendError):
        await send_message(db, to=sam.email, subject="x", text_body="x")
    shown = (await client.get("/api/admin/users", headers=_auth(admin))).text
    assert "no-email.invalid" not in shown


async def test_signing_in_later_whatever_the_capitals(client, db, admin):
    _, token = await _invite(client, admin)
    await _join(client, token)
    for name in ("Sam", "sam", "SAM"):
        r = await client.post("/api/auth/login", json={"email": name, "password": PASSWORD})
        assert r.status_code == 200, name
    # Two people whose names only differ in capitals: only the exact one.
    await _person(db, "sAm")
    assert (await client.post("/api/auth/login", json={"email": "sam", "password": PASSWORD})).status_code == 401
    assert (await client.post("/api/auth/login", json={"email": "Sam", "password": PASSWORD})).status_code == 200


# ------------------------------------------------------------------ the steps


async def _sam(client, db, admin, kind="adult"):
    from app.auth.models import User

    _, token = await _invite(client, admin, kind=kind)
    r = await _join(client, token)
    assert r.status_code == 201, r.text
    return await db.scalar(select(User).where(User.username == "Sam"))


async def test_the_steps(client, db, admin):
    sam = await _sam(client, db, admin)
    h = _auth(sam)
    s = (await client.get("/api/join/setup", headers=h)).json()
    assert [x["key"] for x in s["steps"]] == ["app", "notifications", "hi"]
    assert s["offers"] == {"photos": "waiting", "passwords": "waiting"}
    assert {x["state"] for x in s["steps"]} == {"todo"} and s["invited_by"]["username"] == "Tristen"

    s = (await client.post("/api/join/setup", headers=h, json={"key": "app", "state": "done"})).json()
    s = (await client.post("/api/join/setup", headers=h, json={"key": "notifications", "state": "skipped"})).json()
    # Done stays done, skipped can still be done.
    s = (await client.post("/api/join/setup", headers=h, json={"key": "app", "state": "skipped"})).json()
    assert {x["key"]: x["state"] for x in s["steps"]}["app"] == "done"
    assert (await client.post("/api/join/setup", headers=h, json={"key": "nope", "state": "done"})).status_code == 404
    assert s["joining"] == "first"
    s = (await client.post("/api/join/setup/finish", headers=h)).json()
    assert s["finished"] and s["joining"] is None
    # Put off once, so it's offered once more.
    assert s["offers"]["notifications"] == "waiting"
    assert "joining" not in (await client.get("/api/auth/me", headers=h)).json()["settings"]

    # The admin sees the steps, and only those.
    row = (await client.get("/api/admin/invites", headers=_auth(admin))).json()[0]
    assert row["state"] == "joined" and row["user"]["username"] == "Sam" and row["finished"]
    assert {x["key"]: x["state"] for x in row["steps"]} == {"app": "done", "notifications": "skipped", "hi": "todo"}
    assert set(row) == {"id", "name", "kind", "admin", "state", "created_at", "expires_at", "joined_at", "user", "steps", "finished"}

    # Someone whose account was made the old way has none of this.
    kim = await _person(db, "Kim")
    assert (await client.get("/api/join/setup", headers=_auth(kim))).json() is None
    assert (await client.post("/api/join/setup/finish", headers=_auth(kim))).status_code == 404


async def test_a_paired_phone_is_noticed(client, db, admin):
    sam = await _sam(client, db, admin)
    p = (await client.post("/api/devices/pair", headers=_auth(sam), json={"origin": ORIGIN})).json()
    await client.post("/api/devices/pair/claim", json={"code": p["code"], "device_name": "Pixel"})
    s = (await client.get("/api/join/setup", headers=_auth(sam))).json()
    assert {x["key"]: x["state"] for x in s["steps"]} == {
        "app": "done", "notifications": "todo", "hi": "todo",
    }
    assert s["offers"] == {"photos": "done", "passwords": "waiting"}


async def test_the_app_is_no_loose_end(client, db, admin):
    """A device that never needed it isn't left with a step to do."""
    sam = await _sam(client, db, admin)
    s = (await client.post("/api/join/setup/finish", headers=_auth(sam))).json()
    assert [x["key"] for x in s["steps"]] == ["notifications", "hi"]


async def test_a_page_from_before_the_setup_was_shorter(client, db, admin):
    """Open while this was put on the server: each of its steps still takes
    them on to the next, and what they did counts."""
    sam = await _sam(client, db, admin)
    h = _auth(sam)
    for key, state in (("photos", "done"), ("passwords", "skipped"), ("calendar", "done")):
        r = await client.post("/api/join/setup", headers=h, json={"key": key, "state": state})
        assert r.status_code == 200, r.text
    assert r.json()["offers"] == {"photos": "done", "passwords": "waiting"}
    assert [x["key"] for x in r.json()["steps"]] == ["app", "notifications", "hi"]


async def test_what_is_offered_later(client, db, admin):
    from app.invites import setup
    from app.invites.core import now
    from app.invites.models import MemberSetup

    sam = await _sam(client, db, admin)
    h = _auth(sam)
    await client.post("/api/join/setup", headers=h, json={"key": "notifications", "state": "done"})
    await client.post("/api/join/setup/finish", headers=h)
    row = await db.get(MemberSetup, sam.id, populate_existing=True)
    assert setup.offers_now(row, now()) == []  # not the first days
    long_ago = now() - timedelta(days=4)
    assert setup.offers_now(row, long_ago) == ["photos", "passwords"]
    # An answer, and it's quiet again for a while; "later" goes to the back.
    for said, left in (("later", ["passwords", "photos"]), ("no", ["passwords"])):
        r = await client.post("/api/join/setup/offer", headers=h, json={"key": "photos", "said": said})
        assert r.status_code == 200
        row = await db.get(MemberSetup, sam.id, populate_existing=True)
        assert setup.offers_now(row, long_ago) == []
        row.offers = {k: {**v, **({"at": long_ago.isoformat()} if v.get("at") else {})} for k, v in row.offers.items()}
        await db.commit()
        assert setup.offers_now(row, long_ago) == left
    assert (await client.post("/api/join/setup/offer", headers=h, json={"key": "app", "said": "no"})).status_code == 404
    assert (await client.post("/api/join/setup/offer", headers=_auth(admin), json={"key": "photos", "said": "no"})).status_code == 404


async def test_children_and_guests_have_fewer_steps(client, db, admin):
    for kind, offers in (("guest", {}), ("child", {"photos": "waiting"})):
        _, token = await _invite(client, admin, kind=kind)
        h = {"Authorization": f"Bearer {(await _join(client, token, kind)).json()['access_token']}"}
        s = (await client.get("/api/join/setup", headers=h)).json()
        assert [x["key"] for x in s["steps"]] == ["app", "notifications", "hi"]
        assert s["offers"] == offers


# ------------------------------------------------------------------ on with the phone


async def test_the_phone_takes_over_once(client, db, admin):
    sam = await _sam(client, db, admin)
    r = await client.post("/api/join/phone/start", headers=_auth(sam), json={"origin": ORIGIN})
    code = r.json()["code"]
    assert len(code) == 32 and r.json()["seconds"] == 300
    status = lambda u: client.post("/api/join/phone/status", headers=_auth(u), json={"code": code})  # noqa: E731
    assert (await status(sam)).json() == {"state": "waiting"}
    assert (await status(admin)).json() == {"state": "expired"}  # not theirs to ask about
    r = await client.post("/api/join/phone", json={"code": code})
    assert r.status_code == 200 and r.json()["user"]["username"] == "Sam"
    assert (await status(sam)).json() == {"state": "used"}
    r = await client.post("/api/join/phone", json={"code": code})
    assert (r.status_code, r.json()) == (404, DEAD)
    assert (await client.post("/api/join/phone", json={"code": "nope"})).json() == DEAD


async def test_the_phone_code_dies_with_the_session_and_the_setup(client, db, admin):
    from app.invites.models import MemberSetup

    sam = await _sam(client, db, admin)
    code = (await client.post("/api/join/phone/start", headers=_auth(sam), json={"origin": ORIGIN})).json()["code"]
    sam.token_version += 1  # signed out everywhere
    await db.commit()
    assert (await client.post("/api/join/phone", json={"code": code})).status_code == 404
    await db.execute(update(MemberSetup).values(created_at=MemberSetup.created_at - timedelta(days=31)))
    await db.commit()
    r = await client.post("/api/join/phone/start", headers=_auth(sam), json={"origin": ORIGIN})
    assert r.status_code == 409
    # Someone who didn't join with an invite never gets one.
    assert (await client.post("/api/join/phone/start", headers=_auth(admin), json={"origin": ORIGIN})).status_code == 404


async def test_what_the_assistant_can_say(client, db, admin):
    """Who has joined and what's left, for an admin; their own, for anyone
    else. Never a link, and never anybody else's to a member."""
    from app.chat.tools.base import ToolContext
    from app.chat.tools.family import offered
    from app.chat.tools.registry import get_tool

    tool = get_tool("family_setup")

    async def say(user):
        got = await tool.run(ToolContext(db=db, user=user, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4()), {})
        return got.content

    _, secret = await _invite(client, admin, name="Kim", kind="child")
    sam = await _sam(client, db, admin)
    await client.post("/api/join/setup", headers=_auth(sam), json={"key": "notifications", "state": "done"})
    await db.refresh(sam)

    said = await say(admin)
    assert "Kim (child): hasn't joined yet" in said
    assert "Sam (adult): joined" in said and "Done: notifications" in said and "saying hi" in said
    assert "/join" not in said and secret not in said

    own = await say(sam)
    assert "Left: the app on their phone" in own and "Kim" not in own and "Admin" not in own

    other = await _person(db, "Bo")
    assert offered(admin) and offered(sam) and not offered(other)
    assert "Kim" not in await say(other)


# ------------------------------------------------------------------ groups in Rooms


async def _group(client, who, name="The family", **more):
    r = await client.post("/api/rooms/spaces", headers=_auth(who), json={"name": name, "again": True, **more})
    assert r.status_code == 201, r.text
    return r.json()


async def _say(client, who, group, body):
    r = await client.post(f"/api/rooms/rooms/{group['room_id']}/messages", headers=_auth(who), json={"body": body})
    assert r.status_code in (200, 201), r.text


async def _read(client, who, group):
    r = await client.get(f"/api/rooms/rooms/{group['room_id']}/messages", headers=_auth(who))
    return r.status_code, [m["body"] for m in (r.json().get("messages") or [])] if r.status_code == 200 else []


async def test_an_invite_puts_them_in_the_groups_that_were_ticked(client, db, admin):
    from app.auth.models import User

    open_, shut, left_out = [await _group(client, admin, n) for n in ("The family", "Holidays", "Presents for Sam")]
    for g in (open_, shut, left_out):
        await _say(client, admin, g, "From before")
    start = (await client.get("/api/admin/invites/new", headers=_auth(admin))).json()
    assert [(g["name"], g["people"], g["suggested"]) for g in start["groups"]] == [
        ("The family", 1, True), ("Holidays", 1, False), ("Presents for Sam", 1, False),
    ]
    _, token = await _invite(client, admin, groups=[{"id": open_["id"], "history": True}, {"id": shut["id"]}])
    assert (await _join(client, token)).status_code == 201
    sam = await db.scalar(select(User).where(User.username == "Sam"))
    code, said = await _read(client, sam, open_)
    assert code == 200 and "From before" in said
    code, said = await _read(client, sam, shut)
    assert code == 200 and "From before" not in said  # only what's said from now on
    assert (await _read(client, sam, left_out))[0] == 404
    # Everybody in it can see who added whom, and that they can read back.
    _, lines = await _read(client, admin, open_)
    assert any("Tristen added Sam, who can see earlier messages" in x for x in lines)
    _, lines = await _read(client, admin, shut)
    assert any(x == "Tristen added Sam" for x in lines)


async def test_only_groups_the_inviter_looks_after(client, db, admin):
    """Somebody else's group, one they're only in, and one they no longer look
    after when it's used: never, whatever is sent."""
    from app.auth.models import User
    from app.invites.models import Invite
    from app.rooms.models import RoomSpaceMember

    bo = await _person(db, "Bo")
    secret = await _group(client, bo, "Bo's own")
    shared = await _group(client, bo, "Both of us", user_ids=[str(admin.id)])
    mine = await _group(client, admin, "Mine once", user_ids=[str(bo.id)])
    start = (await client.get("/api/admin/invites/new", headers=_auth(admin))).json()
    assert [g["name"] for g in start["groups"]] == ["Mine once"]
    got, token = await _invite(client, admin, groups=[{"id": g["id"], "history": True} for g in (secret, shared, mine)])
    row = await db.get(Invite, uuid.UUID(got["id"]), populate_existing=True)
    assert [g["id"] for g in row.groups] == [mine["id"]]
    await db.execute(
        update(RoomSpaceMember)
        .where(RoomSpaceMember.space_id == uuid.UUID(mine["id"]), RoomSpaceMember.user_id == admin.id)
        .values(role="member")
    )
    await db.commit()
    assert (await _join(client, token)).status_code == 201  # they still get in
    sam = await db.scalar(select(User).where(User.username == "Sam"))
    for g in (secret, shared, mine):
        assert (await _read(client, sam, g))[0] == 404


async def test_a_full_or_deleted_group_does_not_stop_anybody(client, db, admin, monkeypatch):
    from app.auth.models import User
    from app.rooms import groups

    full, gone, fine = [await _group(client, admin, n) for n in ("Full", "Gone", "Fine")]
    bo = await _person(db, "Bo")
    await client.post(f"/api/rooms/spaces/{full['id']}/members", headers=_auth(admin), json={"user_ids": [str(bo.id)]})
    _, token = await _invite(client, admin, kind="guest", groups=[{"id": g["id"]} for g in (full, gone, fine)])
    await client.delete(f"/api/rooms/spaces/{gone['id']}", headers=_auth(admin))
    monkeypatch.setattr(groups, "MAX_PEOPLE", 2)
    assert (await _join(client, token)).status_code == 201
    sam = await db.scalar(select(User).where(User.username == "Sam"))
    assert [(await _read(client, sam, g))[0] for g in (full, gone, fine)] == [404, 404, 200]
