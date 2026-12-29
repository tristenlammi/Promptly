"""What a mailbox is called: told apart by itself, or by a name of your own."""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from app.looking import look
from app.mail import names
from app.mail.models import MailAccount
from tests.porch_kit import H, client, mk_user, root  # noqa: F401
from tests.test_badges import _account, _mail
from tests.test_bell import bell


def called(*boxes: str, **own: str) -> list[str]:
    rows = [SimpleNamespace(id=e, email=e, name=own.get(e.split("@")[0], "")) for e in boxes]
    got = names.short_names(rows)
    return [got[e] for e in boxes]


@pytest.mark.parametrize(("boxes", "want"), [
    (["kate@gmail.com", "hello@leegardens.example"], ["Gmail", "Leegardens"]),
    # The word they share says nothing: what differs does.
    (["kate@lee.example", "hello@leegardens.example"], ["Lee", "Gardens"]),
    (["a@lee-shop.example", "a@lee-school.example"], ["Shop", "School"]),
    # In one place: who.
    (["kate@gmail.com", "kate.lee@gmail.com"], ["kate@…", "kate.lee@…"]),
    (["kate.barlow@gmail.com", "kate.barlow.work@gmail.com"], ["kate.barlow@…", "…work@…"]),
    (["kate.barlow1@gmail.com", "kate.barlow2@gmail.com"], ["…ow1@…", "…ow2@…"]),
    # Nobody else and nothing else differs: where.
    (["me@barlow.com", "me@barlow.nl"], ["barlow.com", "barlow.nl"]),
])
def test_two_mailboxes_never_look_alike(boxes, want):
    assert called(*boxes) == want
    # Whichever was added first.
    assert called(*reversed(boxes)) == list(reversed(want))


def test_your_own_name_stays_and_the_others_make_way():
    assert called("a@gmail.com", "kate@barlow.example", a="Barlow") == ["Barlow", "kate@…"]


async def test_a_name_of_your_own_shows_everywhere(client, db):  # noqa: F811
    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    home, garden = await _account(db, ann, "ann@barlow.example"), await _account(db, ann, "hello@barlowgardens.example")
    await _mail(db, garden, uid=1)

    async def short() -> list[str]:
        return sorted(a["short"] for a in (await client.get("/api/mail/overview", headers=H(ann))).json()["accounts"])

    assert await short() == ["Barlow", "Gardens"]
    assert (await bell(client, ann))["lines"][0]["body"] == "Hi (Gardens)"
    r = await client.patch(f"/api/mail/accounts/{garden.id}", headers=H(ann), json={"name": "  My   shop "})
    assert (r.status_code, r.json()["name"], r.json()["short"]) == (200, "My shop", "My shop")
    assert await short() == ["Barlow", "My shop"]
    assert (await bell(client, ann))["lines"][0]["body"] == "Hi (My shop)"
    await db.refresh(garden)
    seen = await look(db, ann, {"app": "mail", "kind": "mailbox", "id": str(garden.id)})
    assert seen is not None and "My shop" in seen.says
    # Not twice, not too long, not somebody else's.
    assert (await client.patch(f"/api/mail/accounts/{home.id}", headers=H(ann), json={"name": "my shop"})).status_code == 409
    assert (await client.patch(f"/api/mail/accounts/{home.id}", headers=H(ann), json={"name": "x" * 21})).status_code == 422
    assert (await client.patch(f"/api/mail/accounts/{home.id}", headers=H(bob), json={"name": "Mine"})).status_code == 404
    # Emptied: its own again.
    assert (await client.patch(f"/api/mail/accounts/{garden.id}", headers=H(ann), json={"name": ""})).json()["short"] == "Gardens"
    await db.refresh(garden)
    assert isinstance(garden, MailAccount) and garden.name == ""
