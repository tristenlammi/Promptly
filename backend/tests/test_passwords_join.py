"""A new device with only the vault password (app/passwords/join.py)."""
from __future__ import annotations

import os
from datetime import timedelta

import pytest
from sqlalchemy import select

from tests.test_passwords import KDF, b64, bearer, client, make_user, setup_vault, unb64  # noqa: F401

URL = "/api/passwords/account/join"


@pytest.fixture(autouse=True)
def key_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("PASSWORDS_JOIN_KEY_DIR", str(tmp_path / "pw-join"))
    return tmp_path / "pw-join"


def copy():
    return {"kdf": KDF, "salt": b64(os.urandom(16)), "auth": b64(os.urandom(32)), "box": b64(os.urandom(64))}


async def saved(client, db, **kw):
    v = await setup_vault(client, await make_user(db, **kw))
    c = copy()
    assert (await client.put(URL, headers=v.h, json=c)).status_code == 204
    return v, c


async def row(db, v):
    from app.passwords.join import row_of
    from app.passwords.models import PwJoin

    # Ends the read, so what the server has done since is seen.
    await db.commit()
    return await db.scalar(select(PwJoin).where(PwJoin.account_id == (await row_of(db, v.user.id)).account_id).execution_options(populate_existing=True))


async def guess(client, v, auth=None):
    return await client.post(f"{URL}/open", headers=bearer(v.user), json={"auth": auth or b64(os.urandom(32))})


async def no_waits(db, v):
    r = await row(db, v)
    r.wait_until = None
    await db.commit()


async def lock(client, db, v):
    for _ in range(10):
        r = await guess(client, v)
        await no_waits(db, v)
    assert r.status_code == 423
    assert r.json()["detail"] == "vault_join_locked"


async def test_the_right_password_gets_the_copy(client, db, key_dir):
    v = await setup_vault(client, await make_user(db))
    assert (await client.get("/api/passwords/account", headers=bearer(v.user))).json()["join"] is None
    assert (await guess(client, v)).status_code == 404
    c = copy()
    assert (await client.put(URL, headers=v.h, json=c)).status_code == 204
    offer = (await client.get("/api/passwords/account", headers=bearer(v.user))).json()["join"]
    assert offer == {"kdf": KDF, "salt": c["salt"], "locked": False, "wait_until": None}
    r = await guess(client, v, c["auth"])
    assert r.status_code == 200 and r.json() == {"box": c["box"]}
    # Neither is in the database as it was sent, and the key is in a file only the server reads.
    stored = await row(db, v)
    for raw in (unb64(c["auth"]), unb64(c["box"])):
        assert raw not in stored.auth_mac + stored.box
    key = key_dir / "join.key"
    assert len(key.read_bytes()) == 32
    if os.name == "posix":
        assert key.stat().st_mode & 0o077 == 0
    assert [p.name for p in key_dir.iterdir()] == ["join.key"]


async def test_only_an_open_vault_can_save_or_change_it(client, db):
    v, c = await saved(client, db)
    other = await setup_vault(client, await make_user(db))
    for method, url in [("PUT", URL), ("DELETE", URL), ("GET", URL), ("POST", f"{URL}/lift")]:
        r = await client.request(method, url, headers=bearer(v.user), **({"json": copy()} if method == "PUT" else {}))
        assert r.status_code == 401, (method, url)
    # Someone else signed in gets nothing with this person's password.
    assert (await guess(client, other, c["auth"])).status_code == 404
    assert (await client.put(URL, headers=other.h, json=copy())).status_code == 204
    assert (await guess(client, other, c["auth"])).status_code == 401
    assert (await client.post(f"{URL}/open", json={"auth": c["auth"]})).status_code == 401


async def test_a_few_wrong_ones_are_free_then_each_waits_then_it_locks(client, db):
    from app.passwords.deps import now

    v, c = await saved(client, db)
    for n in range(1, 5):
        r = await guess(client, v)
        assert r.status_code == 401
        assert r.json()["detail"] == {"code": "wrong_password", "left": 10 - n}
    r = await guess(client, v)
    assert r.json()["detail"]["left"] == 5 and r.json()["detail"]["wait_until"]
    # Not even the right one while it waits.
    r = await guess(client, v, c["auth"])
    assert r.status_code == 429 and int(r.headers["Retry-After"]) <= 61
    assert (await row(db, v)).failed == 5
    waits = []
    for _ in range(4):
        await no_waits(db, v)
        await guess(client, v)
        waits.append(round(((await row(db, v)).wait_until - now()) / timedelta(minutes=1)))
    assert waits == [5, 15, 30, 60]
    await no_waits(db, v)
    assert (await guess(client, v)).status_code == 423
    # Locked: the right password too, for as long as it takes.
    assert (await guess(client, v, c["auth"])).status_code == 423
    assert (await client.get("/api/passwords/account", headers=bearer(v.user))).json()["join"]["locked"] is True


async def test_getting_in_starts_the_count_again(client, db):
    v, c = await saved(client, db)
    for _ in range(4):
        await guess(client, v)
    assert (await guess(client, v, c["auth"])).status_code == 200
    assert (await row(db, v)).failed == 0


async def test_a_lock_leaves_the_other_devices_alone_and_they_can_lift_it(client, db):
    v, c = await saved(client, db)
    await lock(client, db, v)
    assert (await client.get("/api/passwords/sync", headers=v.h)).status_code != 401
    r = await client.post("/api/passwords/session", headers=bearer(v.user), json={"auth_key": b64(v.auth_key)})
    assert r.status_code == 200
    # Saving the copy again isn't a way around it.
    again = copy()
    assert (await client.put(URL, headers=v.h, json=again)).status_code == 204
    assert (await guess(client, v, again["auth"])).status_code == 423
    assert (await client.get(URL, headers=v.h)).json()["locked_at"]
    assert (await client.post(f"{URL}/lift", headers=v.h)).status_code == 204
    assert (await guess(client, v, again["auth"])).status_code == 200


async def test_guesses_here_never_pause_a_device_already_in(client, db):
    """Same person, same address, with the limits on: a burst here isn't counted there."""
    from app import rate_limit

    v, _ = await saved(client, db)
    rate_limit._settings.RATE_LIMIT_ENABLED = True
    try:
        for _ in range(9):
            assert (await guess(client, v)).status_code == 401
            await no_waits(db, v)
        assert (await guess(client, v)).status_code == 423
        r = await client.post("/api/passwords/session", headers=bearer(v.user), json={"auth_key": b64(v.auth_key)})
        assert r.status_code == 200
    finally:
        rate_limit._settings.RATE_LIMIT_ENABLED = False


async def test_an_admin_lifts_it_with_a_new_account_password(client, db):
    from app.auth.models import User

    v, c = await saved(client, db)
    admin = await make_user(db, role="admin")
    locks = "/api/passwords/admin/join-locks"
    me = str(v.user.id)
    body = {"password": "Temporary-Tulip-42!"}
    assert (await client.post(f"{locks}/{me}/lift", headers=bearer(admin), json=body)).status_code == 404
    await lock(client, db, v)
    assert (await client.get(locks, headers=bearer(v.user))).status_code == 403
    assert (await client.post(f"{locks}/{me}/lift", headers=bearer(v.user), json=body)).status_code == 403
    [mine] = [x for x in (await client.get(locks, headers=bearer(admin))).json() if x["user_id"] == me]
    assert mine["username"] == v.user.username and mine["yourself"] is False
    old = v.h
    assert (await client.post(f"{locks}/{me}/lift", headers=bearer(admin), json={"password": "x"})).status_code == 422
    assert (await row(db, v)).locked_at
    assert (await client.post(f"{locks}/{me}/lift", headers=bearer(admin), json=body)).status_code == 204
    # Whoever was guessing is signed out, and the password they had is no good.
    assert (await client.get("/api/passwords/account", headers=old)).status_code == 401
    fresh = await db.scalar(select(User).where(User.id == v.user.id).execution_options(populate_existing=True))
    assert fresh.must_change_password is True
    v.user = fresh
    assert (await guess(client, v, c["auth"])).status_code == 200


async def test_an_admin_cant_lift_their_own(client, db):
    v, _ = await saved(client, db, role="admin")
    await lock(client, db, v)
    r = await client.post(f"/api/passwords/admin/join-locks/{v.user.id}/lift", headers=bearer(v.user), json={"password": "Temporary-Tulip-42!"})
    assert r.status_code == 409
    assert (await row(db, v)).locked_at


async def test_a_new_password_or_secret_key_replaces_or_drops_the_copy(client, db):
    v, c = await saved(client, db)
    new = {"auth_key": b64(v.auth_key), "new_kdf": KDF, "new_salt": b64(os.urandom(16)), "new_wrapped_keyset": b64(os.urandom(93))}
    key2, c2 = os.urandom(32), copy()
    r = await client.post("/api/passwords/account/rekey", headers=v.h, json={**new, "new_auth_key": b64(key2), "join": c2})
    assert r.status_code == 204
    assert (await guess(client, v, c["auth"])).status_code == 401
    assert (await guess(client, v, c2["auth"])).json() == {"box": c2["box"]}
    # A client from before this sends none: the old copy would hold the wrong thing.
    r = await client.post("/api/passwords/account/rekey", headers=v.h, json={**new, "auth_key": b64(key2), "new_auth_key": b64(os.urandom(32))})
    assert r.status_code == 204
    assert (await guess(client, v, c2["auth"])).status_code == 404


async def test_turned_off_there_is_no_copy(client, db):
    v, c = await saved(client, db)
    assert (await client.delete(URL, headers=v.h)).status_code == 204
    assert (await guess(client, v, c["auth"])).status_code == 404
    st = (await client.get(URL, headers=v.h)).json()
    assert st == {"available": True, "saved": False, "failed": 0, "locked_at": None}


async def test_a_server_with_another_key_has_no_use_for_the_copy(client, db, key_dir):
    v, c = await saved(client, db)
    (key_dir / "join.key").unlink()
    assert (await client.get("/api/passwords/account", headers=bearer(v.user))).json()["join"] is None
    assert (await guess(client, v, c["auth"])).status_code == 404
    assert (await client.get(URL, headers=v.h)).json()["saved"] is False
    # A device sends it again, and it works.
    assert (await client.put(URL, headers=v.h, json=c)).status_code == 204
    assert (await guess(client, v, c["auth"])).status_code == 200


async def test_a_server_that_cant_keep_a_key_says_so(client, db, key_dir):
    v = await setup_vault(client, await make_user(db))
    key_dir.write_text("a file where the folder should be")
    assert (await client.get(URL, headers=v.h)).json()["available"] is False
    assert (await client.put(URL, headers=v.h, json=copy())).status_code == 503
    # Everything else goes on.
    assert (await client.get("/api/passwords/account", headers=bearer(v.user))).status_code == 200


async def test_weak_key_settings_are_refused(client, db):
    v = await setup_vault(client, await make_user(db))
    r = await client.put(URL, headers=v.h, json={**copy(), "kdf": {**KDF, "m": 1024}})
    assert r.status_code == 400


def test_the_off_site_copy_leaves_the_key_out():
    from pathlib import PurePosixPath

    from app.backups.offsite import BACKUP_PATHS

    key = PurePosixPath("/app/pw-join/join.key")
    for taken in map(PurePosixPath, BACKUP_PATHS):
        assert taken != key and taken not in key.parents


def test_no_backup_takes_the_key():
    from pathlib import Path

    root = Path(__file__).resolve().parents[2]
    scripts = [root / "scripts" / n for n in ("backup.sh", "backup.ps1")]
    if not all(p.exists() for p in scripts):
        pytest.skip("only the backend is here")
    for p in scripts:
        text = p.read_text(encoding="utf-8")
        assert "pw-join" not in text
