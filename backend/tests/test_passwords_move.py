"""Moving an item to another vault, for sharing one login: all of it or nothing."""
from __future__ import annotations

import os
import uuid
from datetime import date

from sqlalchemy import select

from tests.test_passwords import b64, client, grant, make_user, setup_vault, shared_vault, write  # noqa: F401

API = "/api/passwords"


async def _rev(client, who, vault_id):
    return {v["id"]: v["revision"] for v in (await client.get(f"{API}/vaults", headers=who.h)).json()}[vault_id]


async def _item(client, who, vault_id, edits=0):
    iid = str(uuid.uuid4())
    out = await write(client, who, vault_id, [{"id": iid, "blob": b64(os.urandom(300))}])
    for _ in range(edits):
        out = await write(client, who, vault_id, [{"id": iid, "blob": b64(os.urandom(300)), "base_revision": out["revision"]}])
    return iid, out["revision"]


def _move(to, iid, rev, **over):
    item = {"id": iid, "base_revision": rev, "new_id": str(uuid.uuid4()), "blob": b64(os.urandom(300)), "versions": over.pop("versions", [])}
    return {"to_vault": to, "from_generation": 1, "to_generation": 1, "items": [{**item, **over}]}


async def test_history_files_and_reminders_go_along(client, db):
    from app.passwords.models import PwAttachment, PwItem, PwItemVersion
    from app.passwords.reminder_models import PwReminder
    from app.passwords.service import chunk_path

    a = await setup_vault(client, await make_user(db))
    vid = await shared_vault(client, a)
    iid, rev = await _item(client, a, a.vault_id, edits=2)
    old = (await client.get(f"{API}/vaults/{a.vault_id}/items/{iid}/versions", headers=a.h)).json()
    assert len(old) == 2
    aid, chunk = str(uuid.uuid4()), os.urandom(400)
    await client.post(f"{API}/vaults/{a.vault_id}/attachments", headers=a.h, json={"id": aid, "item_id": iid, "chunk_count": 1})
    await client.put(f"{API}/vaults/{a.vault_id}/attachments/{aid}/chunks/0", headers=a.h, content=chunk)
    await client.post(f"{API}/vaults/{a.vault_id}/attachments/{aid}/finish", headers=a.h)
    db.add(PwReminder(user_id=a.user.id, item_id=uuid.UUID(iid), expires_on=date(2030, 1, 1), weeks=4, label="Passport"))
    await db.commit()

    fresh = {v["revision"]: b64(os.urandom(280)) for v in old}
    body = _move(vid, iid, rev, versions=[{"revision": r, "blob": x} for r, x in fresh.items()])
    new = body["items"][0]["new_id"]
    r = await client.post(f"{API}/vaults/{a.vault_id}/move", headers=a.h, json=body)
    assert r.status_code == 200, r.text

    there = (await client.get(f"{API}/vaults/{vid}/changes?since=0", headers=a.h)).json()["items"]
    assert [(i["id"], i["blob"]) for i in there] == [(new, body["items"][0]["blob"])]
    # Another device of theirs hears that the old one went, and gets nothing readable of it.
    here = [i for i in (await client.get(f"{API}/vaults/{a.vault_id}/changes?since={rev}", headers=a.h)).json()["items"] if i["id"] == iid]
    assert here[0]["purged"] and here[0]["blob"] is None
    assert not (await db.execute(select(PwItemVersion).where(PwItemVersion.item_id == uuid.UUID(iid)))).scalars().all()
    versions = (await client.get(f"{API}/vaults/{vid}/items/{new}/versions", headers=a.h)).json()
    assert [v["blob"] for v in versions] == [fresh[v["revision"]] for v in old]
    # The next edit's version still comes first.
    await write(client, a, vid, [{"id": new, "blob": b64(os.urandom(300)), "base_revision": r.json()["target_revision"]}])
    versions = (await client.get(f"{API}/vaults/{vid}/items/{new}/versions", headers=a.h)).json()
    assert versions[0]["blob"] == body["items"][0]["blob"] and len(versions) == 3

    got = await client.get(f"{API}/vaults/{vid}/attachments/{aid}/chunks/0", headers=a.h)
    assert got.content == chunk
    assert (await client.get(f"{API}/vaults/{a.vault_id}/attachments/{aid}/chunks/0", headers=a.h)).status_code == 404
    row = await db.get(PwAttachment, uuid.UUID(aid), populate_existing=True)
    assert str(row.item_id) == new and not chunk_path(uuid.UUID(a.vault_id), row.id, 0).exists()
    reminder = (await db.execute(select(PwReminder).execution_options(populate_existing=True))).scalar_one()
    assert str(reminder.item_id) == new
    assert (await db.get(PwItem, uuid.UUID(iid), populate_existing=True)).blob is None


async def test_all_or_nothing(client, db):
    a = await setup_vault(client, await make_user(db))
    vid = await shared_vault(client, a)
    one, r1 = await _item(client, a, a.vault_id)
    two, r2 = await _item(client, a, a.vault_id)
    before = (await _rev(client, a, a.vault_id), await _rev(client, a, vid))
    body = _move(vid, one, r1)
    # The second changed meanwhile, so the first doesn't go either.
    body["items"].append(_move(vid, two, r2 - 1)["items"][0])
    assert (await client.post(f"{API}/vaults/{a.vault_id}/move", headers=a.h, json=body)).status_code == 409
    assert (await client.get(f"{API}/vaults/{vid}/changes?since=0", headers=a.h)).json()["items"] == []
    assert (await _rev(client, a, a.vault_id), await _rev(client, a, vid)) == before
    # A key that changed since, on either side.
    for over in ({"from_generation": 2}, {"to_generation": 2}):
        assert (await client.post(f"{API}/vaults/{a.vault_id}/move", headers=a.h, json={**_move(vid, one, r1), **over})).status_code == 409
    # An id that's taken, the same item twice, and the vault it's in already.
    assert (await client.post(f"{API}/vaults/{a.vault_id}/move", headers=a.h, json=_move(vid, one, r1, new_id=two))).status_code == 409
    twice = _move(vid, one, r1)
    twice["items"] *= 2
    assert (await client.post(f"{API}/vaults/{a.vault_id}/move", headers=a.h, json=twice)).status_code == 400
    assert (await client.post(f"{API}/vaults/{a.vault_id}/move", headers=a.h, json=_move(a.vault_id, one, r1))).status_code == 400
    assert (await client.post(f"{API}/vaults/{a.vault_id}/move", headers=a.h, json=_move(vid, one, r1))).status_code == 200
    # Once it's gone it can't go again.
    assert (await client.post(f"{API}/vaults/{a.vault_id}/move", headers=a.h, json=_move(vid, one, r1))).status_code == 404


async def test_only_between_vaults_you_may_write_in(client, db):
    a = await setup_vault(client, await make_user(db))
    b = await setup_vault(client, await make_user(db))
    vid = await shared_vault(client, a)
    r = await client.post(f"{API}/vaults/{vid}/members", headers=a.h, json={"user_id": str(b.user.id), "role": "view", "grant": grant()})
    assert r.status_code == 204, r.text
    theirs, r1 = await _item(client, a, vid)
    mine, r2 = await _item(client, b, b.vault_id)
    # Someone who may only look can neither take nor put.
    assert (await client.post(f"{API}/vaults/{vid}/move", headers=b.h, json=_move(b.vault_id, theirs, r1))).status_code == 403
    assert (await client.post(f"{API}/vaults/{b.vault_id}/move", headers=b.h, json=_move(vid, mine, r2))).status_code == 403
    # Someone else's vault doesn't exist.
    assert (await client.post(f"{API}/vaults/{a.vault_id}/move", headers=b.h, json=_move(b.vault_id, theirs, r1))).status_code == 404
    assert (await client.post(f"{API}/vaults/{b.vault_id}/move", headers=b.h, json=_move(a.vault_id, mine, r2))).status_code == 404
    # An item from a vault it isn't in.
    assert (await client.post(f"{API}/vaults/{vid}/move", headers=a.h, json=_move(a.vault_id, mine, r2))).status_code == 404
