"""Who is at home (``app/people/home.py``): guests aren't. They don't see, find,
call through or change House, and only an admin says who lives here."""
from __future__ import annotations

import importlib.util
import uuid
from pathlib import Path

import pytest

from app.looking import look
from tests.test_calendar import H, client, mk_user, people, pushes  # noqa: F401
from tests.test_chat_cross_app_tools import _ctx
from tests.test_contacts_house import PLUMBER, add
from tests.test_tags import mk_item

APP = Path(__file__).resolve().parents[1]


@pytest.fixture
async def guest(db):
    u = await mk_user(db, "gus")
    u.lives_here = False
    await db.commit()
    return u


async def test_a_guest_finds_nothing_of_house_anywhere(client, db, people, guest):
    from app.chat.tools.crossapp import FindPersonTool
    from app.maps.assistant import _numbers_for
    from app.people.directory import directory
    from app.people.house import cards, contacts_of

    ann = people[0]
    card = await add(client, ann, PLUMBER)
    virtual = f"house-{uuid.UUID(card['id']).hex}"
    # One who lived here before: the link to the card is still on their own contact.
    fid = await mk_item(db, guest, "contacts", {"contacts": [{"id": "d", "first": "Dave", "house_id": card["id"]}]})
    h = H(guest)

    for method, path, body in (
        ("GET", "", None), ("POST", "", {"card": {"first": "Mine"}}), ("PUT", f"/{card['id']}", {"card": {"first": "Changed"}}),
        ("DELETE", f"/{card['id']}", None), ("POST", f"/{card['id']}/back", None),
    ):
        r = await client.request(method, f"/api/people/house{path}", headers=h, json=body)
        assert r.status_code == 403 and "Okoro" not in r.text, (method, path, r.text)

    assert await cards(db, guest) == {}
    assert [(c["id"], c["house_id"], c["phones"]) for _f, c in await contacts_of(db, guest)] == [("d", "", [])]
    assert "Okoro" not in str(await directory(db, guest))
    assert await _numbers_for(db, guest, "dave") == {}
    assert await _numbers_for(db, guest, "okoro") == {}
    for path in ("/api/today/search?q=okoro", "/api/people/search?q=okoro&details=1", "/api/people/nudges", f"/api/people/c/{fid}/d", "/api/maps/search?q=okoro"):
        r = await client.get(path, headers=h)
        assert "Okoro" not in r.text and "0412" not in r.text, path
    assert (await client.get(f"/api/people/c/{fid}/{virtual}", headers=h)).status_code == 404
    for q in ("dave", "okoro"):
        said = (await FindPersonTool().run(_ctx(db, guest), {"name": q})).content
        assert "Plumbing" not in said and "0412" not in said and "in House" not in said, said
    # Beside the Ask panel: their own card, and nobody from House.
    seen = await look(db, guest, {"app": "contacts", "kind": "contact", "id": "d"})
    assert "Dave" in seen.says and "House" not in seen.says
    assert "can't be opened" in (await look(db, guest, {"app": "contacts", "kind": "contact", "id": virtual})).says
    said = (await FindPersonTool().run(_ctx(db, guest), {"name": virtual})).content
    assert "Okoro" not in said and "0412" not in said
    # Nothing they tried changed it for the people who do live here.
    assert [p["card"]["last"] for p in (await client.get("/api/people/house", headers=H(ann))).json()["people"]] == ["Okoro"]


async def test_the_ask_panel_beside_somebody_from_house(client, db, people):
    """Others at home wrote the card: it is named, and opened with a tool."""
    from app.chat.tools.crossapp import FindPersonTool

    ann = people[0]
    card = await add(client, ann, PLUMBER)
    virtual = f"house-{uuid.UUID(card['id']).hex}"
    await mk_item(db, ann, "contacts", {"contacts": [{"id": "s1", "first": "Sam", "last": "One"}, {"id": "s2", "first": "Sam", "last": "Two"}]})
    seen = await look(db, ann, {"app": "contacts", "kind": "contact", "id": virtual})
    assert "House" in seen.says and virtual in seen.says and "find_person" in seen.tools
    assert "Okoro" not in seen.says and "0412" not in seen.says
    assert "Okoro" in (await FindPersonTool().run(_ctx(db, ann), {"name": virtual})).content
    # By id it is that Sam, and no other.
    said = (await FindPersonTool().run(_ctx(db, ann), {"name": "s2"})).content
    assert "Sam Two" in said and "Sam One" not in said


async def test_only_an_admin_says_who_lives_here(client, db, people, guest):
    from app.people.home import at_home, home_ids

    ann, bob, cat = people
    cat.role = "admin"
    await db.commit()
    me = lambda u: client.get("/api/auth/me", headers=H(u))  # noqa: E731
    assert (await me(guest)).json()["lives_here"] is False and (await me(ann)).json()["lives_here"] is True

    # Not by themself, whatever they send.
    for path in ("/api/auth/me/preferences", "/api/auth/me/profile"):
        assert (await client.patch(path, headers=H(guest), json={"lives_here": True})).status_code == 422
    assert (await client.patch(f"/api/admin/users/{guest.id}", headers=H(guest), json={"lives_here": True})).status_code == 403
    guest.settings = {"lives_here": True}  # even if it got into their settings, nobody looks there
    await db.commit()
    assert not await at_home(db, guest) and guest.id not in await home_ids(db)

    on = await client.patch(f"/api/admin/users/{guest.id}", headers=H(cat), json={"lives_here": True})
    assert on.status_code == 200 and on.json()["lives_here"] is True
    assert (await client.get("/api/people/house", headers=H(guest))).status_code == 200
    # Another change leaves it alone; off holds from the next request.
    await client.patch(f"/api/admin/users/{guest.id}", headers=H(cat), json={"can_use_automations": True})
    assert await at_home(db, guest)
    await client.patch(f"/api/admin/users/{guest.id}", headers=H(cat), json={"lives_here": False})
    assert not await at_home(db, guest) and (await client.get("/api/people/house", headers=H(guest))).status_code == 403

    bob.disabled = True
    await db.commit()
    assert await home_ids(db) >= {ann.id, cat.id} and not await home_ids(db) & {bob.id, guest.id}
    assert not await at_home(db, bob)


def test_nothing_else_writes_or_reads_the_switch():
    """The person's own routes never touch it, and everybody else asks ``home.py``."""
    may = {"auth/models.py", "auth/schemas.py", "admin/schemas.py", "admin/router.py", "invites/core.py", "people/home.py"}
    found = {p.relative_to(APP / "app").as_posix() for p in (APP / "app").rglob("*.py") if "lives_here" in p.read_text(encoding="utf-8")}
    assert found == may


async def test_the_migration_knows_who_came_as_a_guest(db, people):
    from datetime import datetime, timezone

    from sqlalchemy import text

    from app.invites.models import Invite

    ann, bob, cat = people
    for u, kind in ((ann, "guest"), (bob, "child")):
        db.add(Invite(name="x", family="y", kind=kind, token_hash=uuid.uuid4().hex, expires_at=datetime.now(timezone.utc), user_id=u.id))
    db.add(Invite(name="x", family="y", kind="guest", token_hash=uuid.uuid4().hex, expires_at=datetime.now(timezone.utc)))
    await db.commit()
    spec = importlib.util.spec_from_file_location("m0541", next((APP / "alembic" / "versions").glob("*0541_lives_here.py")))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    for _ in range(2):
        await db.execute(text(module.GUESTS))
    await db.commit()
    for u in people:
        await db.refresh(u)
    assert (ann.lives_here, bob.lives_here, cat.lives_here) == (False, True, True)
