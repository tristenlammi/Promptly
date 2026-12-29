"""House: people everybody at home shares, and nothing anyone wrote about them.
And who someone is: never decided by a first name."""
from __future__ import annotations

import copy
import uuid

import pytest

from tests.test_calendar import H, client, mk_user, people, pushes  # noqa: F401
from tests.test_chat_cross_app_tools import _ctx
from tests.test_tags import mk_item

PLUMBER = {"first": "Dave", "last": "Okoro", "company": "Okoro Plumbing", "phones": [{"label": "mobile", "value": "0412 555 300"}]}


async def add(client, u, card, expect=201):
    r = await client.post("/api/people/house", headers=H(u), json={"card": card})
    assert r.status_code == expect, r.text
    return r.json()


async def test_everybody_sees_and_adds_but_what_you_write_stays_yours(client, db, people):
    ann, bob, cat = people
    cat.role = "admin"
    await db.commit()
    # Whatever a page sends, only the details are shared.
    got = await add(client, ann, {**PLUMBER, "notes": "Overcharged us", "remember": [{"id": "m1", "text": "Never pays tax"}], "relation": "Plumber",
                                  "tags": ["avoid"], "cadence_days": 30, "interactions": [{"id": "i", "date": "2026-01-01"}], "met_how": "Pub", "nickname": "Dodgy"})
    for u in (ann, bob, cat):
        seen = (await client.get("/api/people/house", headers=H(u))).json()
        assert [p["card"]["first"] for p in seen["people"]] == ["Dave"]
        for word in ("Overcharged", "tax", "avoid", "Pub", "Dodgy", "relation", "notes", "cadence"):
            assert word not in str(seen)
    # Bob corrects the number; Ann's own contact follows and her note is only hers.
    mine = await mk_item(db, ann, "contacts", {"contacts": [{**PLUMBER, "id": "d", "house_id": got["id"], "notes": "Overcharged us"}]})
    theirs = await mk_item(db, bob, "contacts", {"contacts": []})
    r = await client.put(f"/api/people/house/{got['id']}", headers=H(bob), json={"card": {**PLUMBER, "phones": [{"label": "mobile", "value": "0412 555 999"}]}, "rev": got["rev"]})
    assert r.status_code == 200
    page = (await client.get(f"/api/people/c/{mine}/d", headers=H(ann))).json()
    assert [p["value"] for p in page["contact"]["phones"]] == ["0412 555 999"]
    virtual = f"house-{uuid.UUID(got['id']).hex}"
    his = (await client.get(f"/api/people/c/{theirs}/{virtual}", headers=H(bob))).json()
    assert his["name"] == "Dave Okoro" and "Overcharged" not in str(his)
    # The address from before you wrote something still finds them.
    assert (await client.get(f"/api/people/c/{mine}/{virtual}", headers=H(ann))).json()["contact"]["contact_id"] == "d"
    # An older change doesn't write over it.
    assert (await client.put(f"/api/people/house/{got['id']}", headers=H(ann), json={"card": PLUMBER, "rev": 1})).status_code == 409
    # No contacts of anyone's: an admin is nobody special.
    assert (await client.get(f"/api/people/c/{mine}/d", headers=H(cat))).status_code == 404


async def test_added_twice_is_one_card_and_out_can_be_undone(client, db, people):
    ann, bob, _ = people
    first = await add(client, ann, PLUMBER)
    again = await add(client, bob, {"first": "Dave", "phones": [{"label": "", "value": "+61412555300"}], "emails": [{"label": "work", "value": "dave@okoro.test"}]})
    assert again["id"] == first["id"] and again["joined"] and again["card"]["emails"][0]["value"] == "dave@okoro.test" and again["card"]["company"] == "Okoro Plumbing"
    await add(client, ann, {"notes": "nobody"}, expect=400)
    assert (await client.delete(f"/api/people/house/{first['id']}", headers=H(bob))).status_code == 200
    seen = (await client.get("/api/people/house", headers=H(ann))).json()
    assert seen["people"] == [] and len(seen["gone"]) == 1
    assert (await client.post(f"/api/people/house/{first['id']}/back", headers=H(ann))).status_code == 200
    assert len((await client.get("/api/people/house", headers=H(bob))).json()["people"]) == 1


async def test_house_people_can_be_found_like_your_own(client, db, people):
    from app.chat.tools.crossapp import FindPersonTool
    from app.maps.assistant import _numbers_for

    ann, bob, _ = people
    await add(client, ann, PLUMBER)
    await mk_item(db, bob, "contacts", {"contacts": []})
    assert await _numbers_for(db, bob, "dave") == {"Dave Okoro": "0412 555 300"}
    assert (await client.get("/api/today/search?q=okoro", headers=H(bob))).json()["contacts"][0]["name"] == "Dave Okoro"
    assert "in House" in (await FindPersonTool().run(_ctx(db, bob), {"name": "dave"})).content


def test_an_old_number_doesnt_come_back():
    from app.people import house

    card = house.clean(PLUMBER)
    new = house.clean({**PLUMBER, "phones": [{"label": "mobile", "value": "0412 555 999"}]})
    new["former"] = house._dropped(card, new)
    mine = {"id": "d", "first": "Davo", "phones": [{"label": "", "value": "0412555300"}, {"label": "his wife", "value": "0412 000 111"}], "emails": [], "addresses": [], "websites": []}
    seen = house.overlay(copy.deepcopy(mine), new)
    assert [p["value"] for p in seen["phones"]] == ["0412 555 999", "0412 000 111"] and seen["first"] == "Davo" and seen["company"] == "Okoro Plumbing"


# ------------------------------------------------------------------ who someone is


async def test_a_name_is_only_a_question_and_the_answer_is_kept(client, db, people):
    from app.people.directory import directory

    ann, bob, _ = people
    chris = await mk_user(db, "chris")
    chris.settings = {"display_name": "Chris"}
    await db.commit()
    fid = await mk_item(db, ann, "contacts", {"contacts": [{"id": "c", "first": "Chris", "last": "Nolan"}, {"id": "b", "first": "Robert"}]})
    page = lambda: client.get(f"/api/people/c/{fid}/c", headers=H(ann))  # noqa: E731
    p = (await page()).json()
    assert p["user"] is None and p["maybe"]["username"] == chris.username and not p["can_call"] and p["dm_room_id"] is None
    assert all(x.user is None for x in await directory(db, ann))
    assert (await client.get("/api/calendar/people-suggestions", headers=H(ann))).json() == {"people": []}

    async def answer(**change):
        got = (await client.get(f"/api/items/{fid}", headers=H(ann))).json()
        data = got["data"]
        data["contacts"][0].update(change)
        r = await client.put(f"/api/items/{fid}", headers=H(ann), json={"data": data, "base_revision": got["revision"]})
        assert r.status_code == 200, r.text

    await answer(not_user_ids=[str(chris.id)])
    p = (await page()).json()
    assert p["user"] is None and p["maybe"] is None
    # Even an email you share with them doesn't undo a "no".
    await answer(emails=[{"label": "", "value": chris.email}])
    assert (await page()).json()["user"] is None
    await answer(not_user_ids=[], emails=[], promptly_user_id=str(chris.id))
    p = (await page()).json()
    assert p["user"]["username"] == chris.username and p["match"] == "linked" and p["maybe"] is None


@pytest.mark.parametrize(("last", "shown", "asked"), [("Nolan", "Chris Baker", False), ("Nolan", "Chris Nolan", True), ("", "Chris Baker", True)])
async def test_another_surname_isnt_even_asked_about(client, db, people, last, shown, asked):
    ann, *_ = people
    u = await mk_user(db, "cb1988")
    u.settings = {"display_name": shown}
    await db.commit()
    fid = await mk_item(db, ann, "contacts", {"contacts": [{"id": "c", "first": "Chris", "last": last}]})
    assert bool((await client.get(f"/api/people/c/{fid}/c", headers=H(ann))).json()["maybe"]) is asked


# ------------------------------------------------------------------ what was written before


OLD = {
    "contacts": [{
        "id": "helen", "first": "Helen", "last": "Marsh", "tags": ["Family", "cooks"], "notes": "Doesn't like surprises.\n\nHip operation in May.",
        "remember": [{"id": "m1", "text": "Tea, no sugar", "added": "2026-03-01"}, {"id": "m2", "text": "Bad knee", "done": True}],
        "topics": [{"id": "t1", "text": "The garden"}, {"id": "t2", "text": "New neighbours", "done": True}],
        "gifts": [{"id": "g1", "text": "Secateurs"}, {"id": "g2", "text": "Scarf", "done": True}],
        "met_how": "Mum of the groom", "met_where": "Bowral", "cadence_days": 7,
        "interactions": [{"id": "i1", "date": "2026-09-01", "type": "call", "notes": "Talked about the hip"}], "groups": ["g-book"],
    }, {"id": "sam", "first": "Sam", "tags": ["friend"]}],
    "groups": [{"id": "g-book", "name": "Book club"}],
    "settings": {"digest_weekday": 3},
}


async def test_everything_already_written_is_still_there(client, db, people):
    from app.items import service as items
    from app.items.kinds.contacts import logic as L
    from app.items.models import ItemDocument

    ann, *_ = people
    fid = await mk_item(db, ann, "contacts", OLD)
    doc = await db.get(ItemDocument, fid)
    doc.schema_version, doc.data = 1, items.get_spec("contacts").validate(OLD)  # as an older Promptly left it
    await db.commit()
    before = copy.deepcopy(doc.data)
    data = (await client.get(f"/api/items/{fid}", headers=H(ann))).json()["data"]
    helen = data["contacts"][0]
    texts = [x["text"] for x in L.about(helen)]
    for word in ("Tea, no sugar", "Bad knee", "The garden", "New neighbours", "Secateurs", "Scarf", "Mum of the groom, Bowral", "Doesn't like surprises.\n\nHip operation in May."):
        assert word in texts
    assert len(texts) == 8 and [x["kind"] for x in L.about(helen) if x["done"]] == ["remember", "ask", "gift"]
    # Groups came along; nothing else changed.
    names = {g["id"]: g["name"] for g in data["groups"]}
    assert sorted(names.values()) == ["Book club", "Family", "Friends"]
    assert [names[g] for g in helen["groups"]] == ["Book club", "Family"] and [names[g] for g in data["contacts"][1]["groups"]] == ["Friends"]
    for was, now in zip(before["contacts"], data["contacts"], strict=True):
        assert {k: v for k, v in was.items() if k != "groups"} == {k: v for k, v in now.items() if k != "groups"}
    # A second time does nothing.
    again = items.get_spec("contacts").migrate(copy.deepcopy(data), 1)
    assert again == data


def test_joining_two_keeps_every_word():
    from app.items.kinds.contacts import logic as L
    from app.items.kinds.contacts.models import ContactsData

    data = ContactsData.model_validate({"contacts": [
        {"id": "a", "first": "Sam", "remember": [{"id": "m1", "text": "Climbs"}], "hidden_parts": ["emails"], "promptly_user_id": "u1"},
        {"id": "b", "first": "Sam", "relation": "Friend", "remember": [{"id": "m1", "text": "Vegetarian"}], "notes": "Old flat", "not_user_ids": ["u1", "u2"]},
    ]}).model_dump(mode="json")
    kept = L.merge_contacts(data, "a", ["b"])
    assert [x["text"] for x in L.about(kept)] == ["Climbs", "Vegetarian", "Old flat"]
    assert kept["relation"] == "Friend" and kept["hidden_parts"] == ["emails"] and kept["not_user_ids"] == ["u2"]
