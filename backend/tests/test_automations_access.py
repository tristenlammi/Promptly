"""Automations are off by default and turned on per account by an admin;
the Today page layout (hidden cards, order) saves to your settings."""
from __future__ import annotations

import uuid

import httpx
import pytest
from sqlalchemy import select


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


def _auth(user) -> dict[str, str]:
    from app.auth.utils import create_access_token

    return {"Authorization": f"Bearer {create_access_token(user.id, token_version=user.token_version)}"}


async def _member(db, client, admin, **extra):
    from app.auth.models import User

    name = f"m{uuid.uuid4().hex[:6]}"
    r = await client.post(
        "/api/admin/users", headers=_auth(admin),
        json={"email": f"{name}@example.com", "username": name, "password": "a-long-enough-password-1", "role": "user", **extra},
    )
    assert r.status_code in (200, 201), r.text
    new = (await db.execute(select(User).where(User.username == name))).scalar_one()
    new.must_change_password = False
    await db.commit()
    return new.id, {"Authorization": _auth(new)["Authorization"]}


async def test_automations_are_off_until_an_admin_turns_them_on(db, user, client):
    uid, hdr = await _member(db, client, user)
    me = (await client.get("/api/auth/me", headers=hdr)).json()
    assert me["can_use_automations"] is False
    r = await client.get("/api/tasks", headers=hdr)
    assert r.status_code == 403
    assert "turned on" in r.json()["detail"]

    # Admins are never gated.
    assert (await client.get("/api/tasks", headers=_auth(user))).status_code == 200

    r = await client.patch(f"/api/admin/users/{uid}", headers=_auth(user), json={"can_use_automations": True})
    assert r.status_code == 200, r.text
    assert r.json()["can_use_automations"] is True
    assert (await client.get("/api/tasks", headers=hdr)).status_code == 200


async def test_admin_can_create_a_user_with_automations_on(db, user, client):
    _, hdr = await _member(db, client, user, can_use_automations=True)
    assert (await client.get("/api/tasks", headers=hdr)).status_code == 200


async def test_a_run_for_someone_without_automations_fails_and_the_clock_skips_them(db, user, client):
    from app.tasks.models import Task, TaskRun
    from app.tasks.runner import execute_run
    from app.tasks.scheduler import _claim_due

    uid, _ = await _member(db, client, user)
    from datetime import datetime, timedelta, timezone

    task = Task(user_id=uid, title="nightly", prompt="hi", frequency="daily", hour=1, minute=0,
                timezone="UTC", enabled=True, next_run_at=datetime.now(timezone.utc) - timedelta(minutes=1))
    db.add(task)
    await db.flush()
    run = TaskRun(task_id=task.id, status="pending", trigger="manual")
    db.add(run)
    await db.commit()
    task_id, run_id = task.id, run.id

    await _claim_due()
    db.expire_all()
    scheduled = (await db.execute(
        select(TaskRun.id).where(TaskRun.task_id == task_id, TaskRun.trigger == "schedule")
    )).scalars().all()
    assert scheduled == []

    await execute_run(run_id)
    db.expire_all()
    done = await db.get(TaskRun, run_id)
    assert done.status == "failed"
    assert "turned off" in (done.error or "")


async def test_today_layout_saves_and_drops_unknown_cards(db, user, client):
    r = await client.patch(
        "/api/auth/me/preferences", headers=_auth(user),
        json={"today_hidden": ["photos", "nope", "Photos"], "today_order": ["rooms", "events", "bogus"], "today_wide": ["tasks", "-events", "-bogus", "bogus", "tasks"]},
    )
    assert r.status_code == 200, r.text
    st = r.json()["settings"]
    assert st["today_hidden"] == ["photos"]
    assert st["today_order"] == ["rooms", "events"]
    # With a "-": made one column wide.
    assert st["today_wide"] == ["tasks", "-events"]


async def test_each_screen_keeps_its_own_layout(db, user, client):
    async def put(grid):
        r = await client.patch("/api/auth/me/preferences", headers=_auth(user), json={"today_grid": grid})
        return r.status_code, (r.json().get("settings") or {}).get("today_grid")

    wide = {"tasks": [0, 2, 3, 4], "bogus": [0, 0, 3, 2], "mail": [0, -1, 3, 2], "brief": [3, 0, 6, 2]}
    assert await put({"wide": wide}) == (200, {"wide": {"tasks": [0, 2, 3, 4], "brief": [3, 0, 6, 2]}})
    status, kept = await put({"phone": {"tasks": [0, 0, 4, 3]}})
    assert status == 200 and set(kept) == {"wide", "phone"}
    # Put back as it came: that one only.
    assert await put({"wide": None}) == (200, {"phone": {"tasks": [0, 0, 4, 3]}})
    assert (await put({"tv": {}}))[0] == 422
    assert (await put({"wide": {"tasks": [0, 0, 3]}}))[0] == 422


async def test_the_dock_is_kept_as_it_was_put(db, user, client):
    apps = ["today", "mail", "chat", *[f"app{i}" for i in range(50)]]
    r = await client.patch("/api/auth/me/preferences", headers=_auth(user), json={"nav_apps": [*apps, "Mail", "no such/app"], "dock_names": False})
    assert r.status_code == 200, r.text
    st = r.json()["settings"]
    assert st["nav_apps"] == apps[:40]
    assert st["dock_names"] is False


async def test_a_homes_cards_on_today_are_kept_with_their_places(db, user, client):
    async def put(**prefs):
        r = await client.patch("/api/auth/me/preferences", headers=_auth(user), json=prefs)
        return r.status_code, r.json().get("settings") or {}

    home = "22222222-2222-2222-2222-222222222222"
    card = {"id": "home-a1", "home": home, "widget": {"id": "a1", "type": "device", "size": "m", "key": "box/sensor.garage"}}
    grid = {"wide": {"tasks": [0, 0, 3, 4], "home-a1": [3, 0, 3, 4], "home-NO!": [0, 9, 3, 4]}}
    status, st = await put(today_home=[card], today_grid=grid)
    assert status == 200 and st["today_home"] == [card] and set(st["today_grid"]["wide"]) == {"tasks", "home-a1"}
    # Taken off again: that and nothing else.
    status, st = await put(today_home=[])
    assert st["today_home"] == [] and "today_grid" in st
    assert (await put(today_home=[{**card, "id": "tasks"}]))[0] == 422
    assert (await put(today_home=[{**card, "home": "mine"}]))[0] == 422
    assert (await put(today_home=[{**card, "widget": {**card["widget"], "state": "on"}}]))[0] == 422
    assert (await put(today_home=[{**card, "id": f"home-{i}"} for i in range(13)]))[0] == 422
