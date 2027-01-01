"""Getting back in after forgetting your password (app/back_in), and your own
email address (app/auth/own_email).

What has to hold: a link or a yes works once, for the one person, for a while,
and for nobody else; a stranger learns nothing about who's here; everything
else is signed out and the person hears about it; two-step verification is
still asked; and the vault is never touched.
"""
from __future__ import annotations

import asyncio
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select, update

ORIGIN = "https://home.example.org"
OLD = "Tangerine-7-boats"
NEW = "Marmalade-9-trains"
DEAD = {"detail": "This link doesn't work any more."}


def _auth(user):
    from app.auth.utils import create_access_token

    return {"Authorization": f"Bearer {create_access_token(user.id, token_version=user.token_version)}"}


@pytest.fixture
async def client(db):
    from app import rate_limit
    from app.main import app
    from app.redis_client import redis

    async for k in redis.scan_iter(match="promptly:back-in*"):
        await redis.delete(k)
    rate_limit._settings.RATE_LIMIT_ENABLED = False
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as c:
            yield c
    finally:
        rate_limit._settings.RATE_LIMIT_ENABLED = True


async def _person(db, name, role="user", email=None, password=OLD):
    from app.auth.email_address import no_email
    from app.auth.models import User
    from app.auth.utils import ahash_password

    u = User(email=email or no_email(name), username=name, password_hash=await ahash_password(password), role=role, settings={})
    db.add(u)
    await db.commit()
    await db.refresh(u)
    return u


@pytest.fixture
async def admin(db):
    return await _person(db, "Tristen", "admin")


@pytest.fixture
async def sam(db):
    return await _person(db, "Sam")


@pytest.fixture
def told(monkeypatch):
    """What people are told on their devices: (who, title, url, must)."""
    from app.notifications import dispatch

    out = []

    async def note(**k):
        out.append((k["user_id"], k["title"], k.get("url"), bool(k.get("must"))))

    monkeypatch.setattr(dispatch, "notify_user", note)
    return out


@pytest.fixture
def mails(monkeypatch):
    """This server can send mail; here's what it sent: (to, text)."""
    from app.auth import own_email
    from app.mfa import smtp

    out = []

    async def send(db, *, to, subject, text_body, **_k):
        out.append((to, text_body))

    async def origin(db, request):
        return ORIGIN

    monkeypatch.setattr(smtp, "send_message", send)
    monkeypatch.setattr(own_email, "_mail_origin", origin)
    return out


async def _login(client, name, password):
    return (await client.post("/api/auth/login", json={"email": name, "password": password})).status_code


async def _link(client, admin, user):
    r = await client.post(f"/api/admin/users/{user.id}/back-in-link", headers=_auth(admin), json={"origin": ORIGIN})
    assert r.status_code == 201, r.text
    return r.json()["url"].split("#back.", 1)[1]


async def _use(client, token, password=NEW):
    return await client.post("/api/auth/back-in/link", json={"token": token, "password": password})


# ------------------------------------------------------------- an admin's link


async def test_the_link_lets_them_choose_a_password(client, db, admin, sam, told):
    from app.auth import lockout
    from app.auth.events import AuthEvent
    from app.back_in.models import BackInLink

    old = _auth(sam)
    await lockout.record_ip_failure(sam.id, "127.0.0.1")
    r = await client.post(f"/api/admin/users/{sam.id}/back-in-link", headers=_auth(admin), json={"origin": ORIGIN})
    got = r.json()
    token = got["url"].split("#back.", 1)[1]
    assert got["url"].startswith(f"{ORIGIN}/join#back.") and got["qr"].startswith("data:image/") and got["hours"] == 24
    assert len(token) == 26 and token.isalnum()
    # Nothing happened yet, and they know one was made.
    assert await _login(client, "Sam", OLD) == 200
    assert [(w, "link" in t) for w, t, *_ in told] == [(sam.id, True)]
    row = await db.get(BackInLink, sam.id)
    assert token not in " ".join(str(getattr(row, c.name)) for c in row.__table__.columns)

    look = await client.post("/api/auth/back-in/link/look", json={"token": token})
    assert look.headers["cache-control"] == "no-store"
    assert set(look.json()) == {"username", "avatar_url", "color"} and look.json()["username"] == "Sam"

    r = await _use(client, token)
    assert r.status_code == 200 and r.json()["status"] == "ok" and r.json()["user"]["username"] == "Sam"
    assert "promptly_refresh" in r.headers["set-cookie"]
    assert r.json()["user"]["admin_notice_kind"] == "back_in_used"
    # The old password and every old session are out; the new ones work.
    assert (await client.get("/api/auth/me", headers=old)).status_code == 401
    assert (await client.get("/api/auth/me", headers={"Authorization": f"Bearer {r.json()['access_token']}"})).status_code == 200
    assert await _login(client, "Sam", OLD) == 401 and await _login(client, "Sam", NEW) == 200
    assert any("was changed with a link" in t for _, t, *_ in told)
    # Once.
    again = await _use(client, token, "Another-3-horses")
    assert (again.status_code, again.json()) == (404, DEAD)
    # The security log has who made it for whom and that it was used, and never the secret.
    rows = (await db.execute(select(AuthEvent).where(AuthEvent.user_id == sam.id))).scalars().all()
    kinds = {e.event_type: e.detail or "" for e in rows}
    assert str(admin.id) in kinds["back_in_link_made"] and str(admin.id) in kinds["back_in_link_used"]
    assert all(token not in (e.detail or "") for e in rows)
    seen = (await client.get("/api/auth/security-events", headers={"Authorization": f"Bearer {r.json()['access_token']}"})).json()
    made = next(e for e in seen if e["kind"] == "back_in_link_made")
    assert made["by_admin"] and made["admin_name"] == "Tristen"


async def test_every_dead_link_says_the_same(client, db, admin, sam, told):
    from app.back_in.models import BackInLink

    async def dead(token):
        for r in (await client.post("/api/auth/back-in/link/look", json={"token": token}), await _use(client, token)):
            assert (r.status_code, r.json()) == (404, DEAD)

    await dead("nope")
    first = await _link(client, admin, sam)
    second = await _link(client, admin, sam)
    await dead(first)  # a new one cancels the old
    await db.execute(update(BackInLink).values(expires_at=BackInLink.expires_at - timedelta(hours=25)))
    await db.commit()
    await dead(second)  # a day
    # Another password since, by whatever way.
    third = await _link(client, admin, sam)
    r = await client.post("/api/auth/me/password", headers=_auth(sam), json={"current_password": OLD, "new_password": NEW})
    assert r.status_code == 200
    await dead(third)
    await db.refresh(sam)
    fourth = await _link(client, admin, sam)
    sam.disabled = True
    await db.commit()
    await dead(fourth)
    sam.disabled = False
    await db.commit()
    assert (await client.post("/api/auth/back-in/link/look", json={"token": fourth})).status_code == 200
    admin.role = "user"  # no longer theirs to give
    await db.commit()
    await dead(fourth)


async def test_who_may_make_one(client, db, admin, sam):
    path = f"/api/admin/users/{sam.id}/back-in-link"
    kim = await _person(db, "Kim")
    assert (await client.post(path, headers=_auth(kim), json={"origin": ORIGIN})).status_code == 403
    assert (await client.post(path, json={"origin": ORIGIN})).status_code == 401
    # Not for yourself: that would be a way round typing your own password.
    me = f"/api/admin/users/{admin.id}/back-in-link"
    assert (await client.post(me, headers=_auth(admin), json={"origin": ORIGIN})).status_code == 409
    sam.disabled = True
    await db.commit()
    assert (await client.post(path, headers=_auth(admin), json={"origin": ORIGIN})).status_code == 409


async def test_a_weak_password_does_not_use_it_up(client, db, admin, sam, told):
    token = await _link(client, admin, sam)
    r = await _use(client, token, "short")
    assert r.status_code == 422
    assert (await _use(client, token)).status_code == 200


async def test_two_at_the_same_moment(client, db, admin, sam, told):
    token = await _link(client, admin, sam)
    got = await asyncio.gather(_use(client, token, NEW), _use(client, token, "Another-3-horses"))
    assert sorted(r.status_code for r in got) == [200, 404]


async def _with_two_step(db, user):
    from datetime import datetime, timezone

    from app.mfa.models import METHOD_TOTP, UserMfaSecret

    now = datetime.now(timezone.utc)
    user.mfa_enrolled_method = METHOD_TOTP
    db.add(UserMfaSecret(user_id=user.id, method=METHOD_TOTP, totp_secret_encrypted="x", enrolled_at=now))
    await db.commit()


async def test_two_step_is_still_asked(client, db, admin, sam, told):
    await _with_two_step(db, sam)
    r = await _use(client, await _link(client, admin, sam))
    assert r.status_code == 200 and r.json()["status"] == "mfa_required" and not r.json()["access_token"]
    assert "promptly_refresh" not in r.headers.get("set-cookie", "")


async def test_wrong_links_run_out_of_tries(client, db, admin, sam):
    from app import rate_limit

    token = await _link(client, admin, sam)
    rate_limit._settings.RATE_LIMIT_ENABLED = True
    h = {"X-Real-IP": "203.0.113.77"}
    codes = [(await client.post("/api/auth/back-in/link/look", json={"token": f"wrong{i}"}, headers=h)).status_code for i in range(16)]
    assert codes[:15] == [404] * 15 and codes[15] == 429
    assert (await client.post("/api/auth/back-in/link/look", json={"token": token}, headers=h)).status_code == 429


# ------------------------------------------------------------- another device


async def _ask(client, name, agent="Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit/605 Version/18.0 Mobile/15E Safari/604"):
    r = await client.post("/api/auth/back-in/ask", json={"name": name}, headers={"User-Agent": agent})
    assert r.status_code == 200, r.text
    await asyncio.sleep(0.05)  # what's told goes behind the answer
    return r.json()


async def _state(client, a):
    return (await client.post("/api/auth/back-in/ask/state", json={"id": a["id"], "secret": a["secret"]})).json()["state"]


async def _finish(client, a, password=NEW):
    return await client.post("/api/auth/back-in/ask/finish", json={"id": a["id"], "secret": a["secret"], "password": password})


async def _answer(client, user, a, *, yes=True, code=None):
    return await client.post(f"/api/auth/back-in/asks/{a['id']}", headers=_auth(user), json={"code": code or a["code"], "yes": yes})


async def test_a_device_you_are_signed_in_on_lets_you_back_in(client, db, admin, sam, told):
    old = _auth(sam)
    a = await _ask(client, "sam")  # whatever the capitals
    assert len(a["code"]) == 6 and a["code"].isdigit() and a["seconds"] == 300
    assert told == [(sam.id, "Is this you?", f"/back-in/{a['id']}", True)]
    assert await _state(client, a) == "waiting"
    assert (await _finish(client, a)).status_code == 409  # not before the yes

    shown = (await client.get("/api/auth/back-in/asks", headers=old)).json()
    assert [(x["id"], x["device"]) for x in shown] == [(a["id"], "Safari on an iPhone")]
    assert a["code"] not in str(shown)  # it's typed over from the other screen
    assert (await _answer(client, sam, a)).status_code == 204
    assert (await client.get("/api/auth/back-in/asks", headers=old)).json() == []
    assert await _state(client, a) == "yes"

    assert (await _finish(client, a, "short")).status_code == 422  # that doesn't use it up
    r = await _finish(client, a)
    assert r.status_code == 200 and r.json()["user"]["username"] == "Sam"
    assert (await client.get("/api/auth/me", headers=old)).status_code == 401  # the others are out
    assert await _login(client, "Sam", NEW) == 200
    assert told[-1][1] == "Your password was changed" and told[-1][3]
    # Once.
    assert (await _finish(client, a, "Another-3-horses")).status_code == 409
    assert await _state(client, a) == "over"


async def test_an_unknown_name_looks_the_same(client, db, sam, told):
    off = await _person(db, "Gone")
    off.disabled = True
    await db.commit()
    shapes = []
    for name in ("Sam", "Nobody", "Gone"):
        a = await _ask(client, name)
        shapes.append((sorted(a), len(a["id"]), len(a["secret"]), len(a["code"]), a["seconds"], await _state(client, a), (await _finish(client, a)).json()))
    assert shapes[0] == shapes[1] == shapes[2]
    assert [w for w, *_ in told] == [sam.id]


async def test_nobody_else_can_answer(client, db, admin, sam, told):
    a = await _ask(client, "Sam")
    for other in (admin, await _person(db, "Kim")):
        assert (await client.get("/api/auth/back-in/asks", headers=_auth(other))).json() == []
        assert (await _answer(client, other, a)).status_code == 404
    assert (await client.post(f"/api/auth/back-in/asks/{a['id']}", json={"code": a["code"], "yes": True})).status_code == 401
    # The page can't answer itself either, and somebody else's secret opens nothing.
    b = await _ask(client, "Sam")
    assert await _state(client, {**a, "secret": b["secret"]}) == "over"
    wrong = f"{(int(a['code']) + 1) % 1_000_000:06d}"
    assert (await _answer(client, sam, a, code=wrong)).status_code == 422
    assert await _state(client, a) == "waiting"
    assert (await _answer(client, sam, a, code=f"{a['code'][:3]} {a['code'][3:]}")).status_code == 204
    assert await _state(client, b) == "waiting"  # a yes is for that one alone


async def test_a_yes_without_the_number_lets_nobody_in(client, db, sam, told):
    a = await _ask(client, "Sam")
    path, h = f"/api/auth/back-in/asks/{a['id']}", _auth(sam)
    assert (await client.post(path, headers=h, json={"yes": True})).status_code == 422
    wrong = f"{(int(a['code']) + 1) % 1_000_000:06d}"
    assert (await _answer(client, sam, a, code=wrong)).status_code == 422
    assert (await _answer(client, sam, a, code=wrong)).status_code == 404  # the third is a no
    assert await _state(client, a) == "no"
    assert (await _answer(client, sam, a)).status_code == 404
    assert (await _finish(client, a)).status_code == 409


async def test_no_is_no(client, db, sam, told):
    a = await _ask(client, "Sam")
    r = await client.post(f"/api/auth/back-in/asks/{a['id']}", headers=_auth(sam), json={"yes": False})
    assert r.status_code == 204  # a no needs no number
    assert await _state(client, a) == "no"
    assert (await _answer(client, sam, a)).status_code == 404  # answered
    assert (await _finish(client, a)).status_code == 409


async def test_it_runs_out_and_dies_with_the_session(client, db, sam, told):
    from app.redis_client import redis

    a = await _ask(client, "Sam")
    assert 0 < await redis.ttl(f"promptly:back-in:ask:{a['id']}") <= 300
    await redis.delete(f"promptly:back-in:ask:{a['id']}")  # five minutes later
    assert await _state(client, a) == "over" and (await _answer(client, sam, a)).status_code == 404

    b = await _ask(client, "Sam")
    assert (await _answer(client, sam, b)).status_code == 204
    sam.token_version += 1  # signed out everywhere since
    await db.commit()
    assert (await _finish(client, b)).status_code == 409


async def test_a_name_cannot_be_pestered(client, db, sam, told):
    """Five an hour reach the devices; after that the page reads the same and
    nothing buzzes, so nobody taps yes to make it stop."""
    asked = [await _ask(client, "Sam") for _ in range(8)]
    assert len(told) == 5
    assert len((await client.get("/api/auth/back-in/asks", headers=_auth(sam))).json()) == 5
    assert await _state(client, asked[-1]) == "waiting"
    assert (await _answer(client, sam, asked[-1])).status_code == 404


async def test_too_many_from_one_place(client, db, sam, told):
    from app import rate_limit

    rate_limit._settings.RATE_LIMIT_ENABLED = True
    h = {"X-Real-IP": "203.0.113.78"}
    codes = [(await client.post("/api/auth/back-in/ask", json={"name": f"n{i}"}, headers=h)).status_code for i in range(11)]
    assert codes == [200] * 10 + [429]


async def test_an_app_password_is_not_a_yes(client, db, sam, told):
    """A phone's photo backup or a widget can't let anybody in."""
    p = (await client.post("/api/devices/pair", headers=_auth(sam), json={"origin": ORIGIN})).json()
    got = (await client.post("/api/devices/pair/claim", json={"code": p["code"], "device_name": "Pixel"})).json()
    secret = next(v for k, v in got.items() if "password" in k or "token" in k)
    a = await _ask(client, "Sam")
    r = await client.post(f"/api/auth/back-in/asks/{a['id']}", headers={"Authorization": f"Bearer {secret}"}, json={"code": a["code"], "yes": True})
    assert r.status_code == 401
    r = await client.post(f"/api/auth/back-in/asks/{a['id']}", auth=("Sam", secret), json={"code": a["code"], "yes": True})
    assert r.status_code == 401


async def test_two_step_is_asked_after_a_yes_too(client, db, sam, told):
    await _with_two_step(db, sam)
    a = await _ask(client, "Sam")
    await _answer(client, sam, a)
    r = await _finish(client, a)
    assert r.status_code == 200 and r.json()["status"] == "mfa_required" and not r.json()["access_token"]


def test_what_a_device_is_called():
    from app.back_in.asks import _public, device_words

    win = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
    assert device_words(win) == "Chrome on a Windows computer"
    assert device_words(win + " Edg/130.0") == "Edge on a Windows computer"
    assert device_words("Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/130.0 Mobile Safari/537.36") == "Chrome on an Android phone"
    assert device_words("") == "A browser"
    assert device_words("<script>alert(1)</script>") == "A browser"
    # Behind a proxy every address is a private one: it says nothing for sure.
    assert [_public(ip) for ip in ("172.19.0.1", "192.168.1.4", "8.8.8.8", "what")] == ["", "", "8.8.8.8", ""]


async def test_the_vault_is_left_alone(client, db, admin, sam, told):
    """Its keys come from a password of its own: nothing here may touch them."""
    from app.passwords.models import PwAccount

    cols = {c.name: c for c in PwAccount.__table__.columns}
    before = (await db.execute(select(PwAccount.__table__))).all()
    await _use(client, await _link(client, admin, sam))
    assert (await db.execute(select(PwAccount.__table__))).all() == before
    assert "user_id" in cols


async def test_what_the_page_may_know(client, db, admin):
    from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings

    assert (await client.get("/api/auth/back-in/ways")).json() == {"email": False}
    cfg = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
    if cfg is None:
        cfg = AppSettings(id=SINGLETON_APP_SETTINGS_ID)
        db.add(cfg)
    cfg.smtp_host, cfg.smtp_port, cfg.smtp_from_address = "mail.example.org", 587, "home@example.org"
    cfg.public_origins = [ORIGIN]
    await db.commit()
    assert (await client.get("/api/auth/back-in/ways")).json() == {"email": True}


# ------------------------------------------------------------- your own email


async def _set(client, user, email, password=OLD):
    return await client.put("/api/auth/me/email", headers=_auth(user), json={"email": email, "password": password})


async def test_an_address_is_confirmed_by_mail(client, db, admin, sam, mails):
    from app.auth.events import AuthEvent
    from app.auth.models import User

    assert (await _set(client, sam, "sam@example.org", "wrong")).status_code == 400
    assert mails == []
    r = await _set(client, sam, "Sam@Example.org")
    assert r.json() == {"email": "", "mail": True, "waiting": "sam@example.org"}
    await db.refresh(sam)
    assert sam.email.endswith(".invalid")  # not before they say so
    to, text = mails[0]
    assert to == "sam@example.org"
    token = text.split("/confirm-email#", 1)[1].split()[0]
    # A second address takes the place of the first.
    await _set(client, sam, "sam2@example.org")
    assert (await client.post("/api/auth/confirm-email", json={"token": token})).json() == DEAD
    token = mails[1][1].split("/confirm-email#", 1)[1].split()[0]
    r = await client.post("/api/auth/confirm-email", json={"token": token})
    assert r.status_code == 200 and r.json() == {"email": "sam2@example.org"}
    assert (await client.post("/api/auth/confirm-email", json={"token": token})).status_code == 404
    await db.refresh(sam)
    assert sam.email == "sam2@example.org"
    state = (await client.get("/api/auth/me/email", headers=_auth(sam))).json()
    assert state == {"email": "sam2@example.org", "mail": True, "waiting": None}
    # Changing it again tells the old one; taking it away too.
    await _set(client, sam, "sam3@example.org")
    await client.post("/api/auth/confirm-email", json={"token": mails[-1][1].split("/confirm-email#", 1)[1].split()[0]})
    assert mails[-1][0] == "sam2@example.org"
    await db.refresh(sam)
    r = await client.request("DELETE", "/api/auth/me/email", headers=_auth(sam), json={"password": "wrong"})
    assert r.status_code == 400
    r = await client.request("DELETE", "/api/auth/me/email", headers=_auth(sam), json={"password": OLD})
    assert r.status_code == 200 and r.json()["email"] == ""
    assert (await db.scalar(select(User.email).where(User.id == sam.id))).endswith("@no-email.invalid")
    said = (await db.execute(select(AuthEvent).where(AuthEvent.event_type == "email_changed"))).scalars().all()
    assert len(said) == 3 and all("@" not in (e.detail or "") for e in said)


async def test_an_address_in_use_is_not_given_away(client, db, sam, mails):
    await _person(db, "Kim", email="kim@example.org")
    r = await _set(client, sam, "kim@example.org")
    assert r.status_code == 200 and r.json()["waiting"] == "kim@example.org"
    assert mails[0][0] == "kim@example.org" and "already uses it" in mails[0][1] and "#" not in mails[0][1]
    assert "Sam" not in mails[0][1]


async def test_a_confirmation_dies_with_a_new_password(client, db, sam, mails):
    await _set(client, sam, "sam@example.org")
    sam.token_version += 1
    await db.commit()
    token = mails[0][1].split("/confirm-email#", 1)[1].split()[0]
    assert (await client.post("/api/auth/confirm-email", json={"token": token})).status_code == 404


async def test_without_mail_it_is_saved_at_once(client, db, sam, monkeypatch):
    from app.auth import oidc

    await _person(db, "Kim", email="kim@example.org")
    r = await _set(client, sam, "sam@example.org")
    assert r.json() == {"email": "sam@example.org", "mail": False, "waiting": None}
    assert (await _set(client, sam, "kim@example.org")).status_code == 409
    assert (await _set(client, sam, "not an address")).status_code == 422
    assert (await _set(client, sam, "x@no-email.invalid")).status_code == 422

    async def on(_db):
        return object()

    # Where the address is what signs somebody in, an unproven one is refused.
    monkeypatch.setattr(oidc, "load_oidc_config", on)
    assert (await _set(client, sam, "boss@example.org")).status_code == 409


async def test_codes_by_mail_keep_going_where_they_went(client, db, mails):
    from datetime import datetime, timezone

    from app.mfa.models import METHOD_EMAIL, UserMfaSecret

    sam = await _person(db, "Sam", email="old@example.org")
    sam.mfa_enrolled_method = METHOD_EMAIL
    secret = UserMfaSecret(user_id=sam.id, method=METHOD_EMAIL, enrolled_at=datetime.now(timezone.utc))
    db.add(secret)
    await db.commit()
    await client.request("DELETE", "/api/auth/me/email", headers=_auth(sam), json={"password": OLD})
    await db.refresh(secret)
    assert secret.email_address == "old@example.org"


async def test_strangers_have_no_email_page(client, db):
    for method in ("GET", "PUT", "DELETE"):
        assert (await client.request(method, "/api/auth/me/email", json={"email": "a@b.co", "password": "x"})).status_code == 401
