"""Drafts on every device, and sending: at a set time, once, and never twice. With a
real mail worker's own steps against the pretend mail server."""
from __future__ import annotations

import asyncio
import uuid
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from sqlalchemy import select

from app.mail import drafts, parse, worker
from app.mail.models import MailAccount, MailDraft, MailMessage, MailOutbox

from .test_mail import HOST, H, _connect, _deliver, _live_account, _mailbox, _rows, _sync, client, live, mk_account, mk_message, mk_user, server  # noqa: F401


def body(account, **kw) -> dict:
    return {"base": 0, "device": "Phone", "account_id": str(account.id), "to": "bob@mailtest.example", "subject": "Tent", "html": "<p>Shall I bring it?</p>", "text": "Shall I bring it?", **kw}


async def save(client, u, draft_id, account, **kw) -> httpx.Response:  # noqa: F811
    return await client.put(f"/api/mail/drafts/{draft_id}", json=body(account, **kw), headers=H(u))


def pretend(path: str, **params) -> None:
    httpx.post(f"http://{HOST}:8080/api/pretend/{path}", params=params, timeout=10).raise_for_status()


async def due(db, item_id) -> None:
    item = await db.get(MailOutbox, uuid.UUID(str(item_id)), populate_existing=True)
    item.send_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    await db.commit()


# ---- the same draft everywhere


async def test_a_draft_is_there_on_the_other_device_with_its_files(client, db):  # noqa: F811
    u, other = await mk_user(db, "writer"), await mk_user(db, "admin", role="admin")
    account = await mk_account(db, u)
    did = uuid.uuid4()
    assert (await save(client, u, did, account)).json()["version"] == 1
    up = await client.post(f"/api/mail/drafts/{did}/files", data={"base": 1}, files={"upload": ("map.png", b"png!", "image/png")}, headers=H(u))
    assert up.status_code == 201 and up.json()["version"] == 2
    row, = (await client.get("/api/mail/drafts", headers=H(u))).json()["drafts"]
    assert (row["to"], row["subject"], row["snippet"], row["files"], row["device"]) == ("bob@mailtest.example", "Tent", "Shall I bring it?", 1, "Phone")
    whole = (await client.get(f"/api/mail/drafts/{did}", headers=H(u))).json()
    assert whole["html"] == "<p>Shall I bring it?</p>" and [f["name"] for f in whole["files"]] == ["map.png"]
    got = await client.get(f"/api/mail/drafts/{did}/files/{whole['files'][0]['id']}", headers=H(u))
    assert got.content == b"png!" and got.headers["content-type"] == "application/octet-stream"
    # Nobody else's, not even an admin's.
    assert (await client.get("/api/mail/drafts", headers=H(other))).json()["drafts"] == []
    for call in (client.get(f"/api/mail/drafts/{did}", headers=H(other)), client.delete(f"/api/mail/drafts/{did}", headers=H(other)), client.get(f"/api/mail/drafts/{did}/files/{whole['files'][0]['id']}", headers=H(other))):
        assert (await call).status_code == 404
    theirs = await mk_account(db, other, email="other@example.com")
    assert (await save(client, other, did, theirs)).status_code == 404


async def test_a_draft_says_who_its_for_on_every_device(client, db):  # noqa: F811
    u, other = await mk_user(db, "namer"), await mk_user(db, "stranger")
    account, theirs = await mk_account(db, u), await mk_account(db, other, email="other@example.com")
    did = uuid.uuid4()
    await save(client, u, did, account)
    # How somebody else's mailbox knows them is nobody's business here.
    m = await mk_message(db, theirs)
    m.from_addr, m.from_name = "bob@mailtest.example", "Bob at work"
    await db.commit()
    assert (await client.get(f"/api/mail/drafts/{did}", headers=H(u))).json()["names"] == {}
    m = await mk_message(db, account)
    m.from_addr, m.from_name = "Bob@mailtest.example", "Bob Miles"
    await db.commit()
    assert (await client.get(f"/api/mail/drafts/{did}", headers=H(u))).json()["names"] == {"bob@mailtest.example": "Bob Miles"}
    row, = (await client.get("/api/mail/drafts", headers=H(u))).json()["drafts"]
    assert row["to"] == "Bob Miles"


async def test_two_devices_never_write_over_each_other(client, db):  # noqa: F811
    u = await mk_user(db, "two")
    account = await mk_account(db, u)
    did = uuid.uuid4()
    await save(client, u, did, account)
    assert (await save(client, u, did, account, base=1, text="From the phone", html="<p>From the phone</p>")).json()["version"] == 2
    clash = await save(client, u, did, account, base=1, text="From the computer", html="<p>From the computer</p>", device="Computer")
    assert clash.status_code == 409 and clash.json()["detail"]["draft"]["html"] == "<p>From the phone</p>" and clash.json()["detail"]["draft"]["version"] == 2
    # The same words from both isn't a clash.
    assert (await save(client, u, did, account, base=1, text="From the phone", html="<p>From the phone</p>")).status_code == 200
    # Both at the very same moment: one wins, the other is told.
    both = await asyncio.gather(*(save(client, u, did, account, base=2, text=t, html=t) for t in ("one", "two")))
    assert sorted(r.status_code for r in both) == [200, 409]


async def test_thrown_away_can_be_undone(client, db):  # noqa: F811
    u = await mk_user(db, "thrown")
    account = await mk_account(db, u)
    did = uuid.uuid4()
    await save(client, u, did, account)
    assert (await client.delete(f"/api/mail/drafts/{did}", headers=H(u))).status_code == 204
    assert (await client.get("/api/mail/drafts", headers=H(u))).json()["drafts"] == []
    # The other device was still typing: it hears that it's gone, and nothing comes back by itself.
    assert (await save(client, u, did, account, base=1, text="more")).status_code == 404
    assert (await client.post(f"/api/mail/drafts/{did}/restore", headers=H(u))).json()["subject"] == "Tent"
    assert len((await client.get("/api/mail/drafts", headers=H(u))).json()["drafts"]) == 1


async def test_send_on_two_devices_sends_one_email(client, db):  # noqa: F811
    u = await mk_user(db, "twice")
    account = await mk_account(db, u)
    did = uuid.uuid4()
    await save(client, u, did, account)
    press = {"account_id": str(account.id), "to": ["bob@example.com"], "subject": "Tent", "text": "x", "draft_id": str(did)}
    both = await asyncio.gather(*(client.post("/api/mail/send", json=press, headers=H(u)) for _ in range(2)))
    assert sorted(r.status_code for r in both) == [202, 409]
    assert len((await db.execute(select(MailOutbox.id))).all()) == 1
    # Stopped: it's a draft again, as it was when you pressed Send.
    sent = next(r for r in both if r.status_code == 202).json()
    assert (await client.get("/api/mail/drafts", headers=H(u))).json()["drafts"] == []
    assert (await client.delete(f"/api/mail/send/{sent['id']}", headers=H(u))).json() == {"undone": True, "draft_id": str(did)}
    back = (await client.get(f"/api/mail/drafts/{did}", headers=H(u))).json()
    assert back["to"] == "bob@example.com" and back["subject"] == "Tent"


async def test_only_the_files_you_saw_go_with_it(client, db):  # noqa: F811
    u = await mk_user(db, "files")
    account = await mk_account(db, u)
    did = uuid.uuid4()
    await save(client, u, did, account)
    one, two = [(await client.post(f"/api/mail/drafts/{did}/files", data={"base": 1}, files={"upload": (n, n.encode(), "text/plain")}, headers=H(u))).json()["file"]["id"] for n in ("seen.txt", "added elsewhere.txt")]
    press = {"account_id": str(account.id), "to": ["bob@example.com"], "text": "x", "draft_id": str(did)}
    assert (await client.post("/api/mail/send", json={**press, "draft_files": [one, str(uuid.uuid4())]}, headers=H(u))).status_code == 409
    r = await client.post("/api/mail/send", json={**press, "draft_files": [one]}, headers=H(u))
    assert r.status_code == 202, r.text
    raw = (await db.get(MailOutbox, uuid.UUID(r.json()["id"]))).raw.encode("utf-8", "surrogateescape")
    assert [a["name"] for a in parse.parse(raw).attachments] == ["seen.txt"] and two


# ---- in the mailbox's own Drafts


@live
async def test_a_draft_is_in_the_mailbox_too_until_its_sent(client, db, server):  # noqa: F811
    u = await mk_user(db, "folder", role="admin")
    account = await _live_account(db, u)
    box = await asyncio.to_thread(_mailbox)
    box.create_folder("Drafts")
    pretend("special", folder="Drafts", mark="\\Drafts")
    await _sync(account)
    did = uuid.uuid4()
    await save(client, u, did, account)
    link = await asyncio.to_thread(_connect, account)

    async def push() -> list[parse.Parsed]:
        d = await db.get(MailDraft, did, populate_existing=True)
        if d is not None:
            d.updated_at = datetime.now(timezone.utc) - timedelta(minutes=1)
            await db.commit()
        await drafts.push(link, account.id)
        await worker._apply_ops(link, account.id)
        box.select_folder("Drafts")
        uids = box.search(["ALL"])
        return [parse.parse(m[b"BODY[]"]) for m in box.fetch(uids, ["BODY.PEEK[]"]).values()] if uids else []

    there = await push()
    assert [(m.subject, m.text.strip()) for m in there] == [("Tent", "Shall I bring it?")]
    # Nothing changed, nothing sent there again. Changed: the new one takes the old one's place.
    await push()
    await save(client, u, did, account, base=1, text="And the stove?", html="<p>And the stove?</p>")
    there = await push()
    assert [m.text.strip() for m in there] == ["And the stove?"]
    # It never comes back in here as a second draft.
    await _sync(account)
    assert len((await client.get("/api/mail/drafts", headers=H(u))).json()["drafts"]) == 1

    sent = (await client.post("/api/mail/send", json={"account_id": str(account.id), "to": ["bob@mailtest.example"], "subject": "Tent", "text": "And the stove?", "draft_id": str(did)}, headers=H(u))).json()
    await due(db, sent["id"])
    assert await worker._send_due(link, await db.get(MailAccount, account.id), True) is True
    assert await push() == [] and await db.scalar(select(MailDraft.id)) is None
    await asyncio.to_thread(link.logout)
    box.logout()


@live
async def test_a_draft_from_another_mail_app_can_be_carried_on_here(client, db, server):  # noqa: F811
    u = await mk_user(db, "foreign", role="admin")
    account = await _live_account(db, u)
    box = await asyncio.to_thread(_mailbox)
    box.create_folder("Drafts")
    box.append("Drafts", b"From: alice@mailtest.example\r\nTo: Bob <bob@mailtest.example>\r\nSubject: Started elsewhere\r\nMessage-ID: <else@x>\r\n\r\nHalf a thought", flags=["\\Draft"])
    pretend("special", folder="Drafts", mark="\\Drafts")
    await _sync(account)
    row, = (await client.get("/api/mail/drafts", headers=H(u))).json()["drafts"]
    assert row["message_id"] and row["device"] == "another mail app" and row["subject"] == "Started elsewhere"
    mine = (await client.post(f"/api/mail/messages/{row['message_id']}/draft", headers=H(u))).json()
    assert mine["to"] == "bob@mailtest.example" and "Half a thought" in mine["html"]
    d = await db.get(MailDraft, uuid.UUID(mine["id"]))
    d.updated_at = datetime.now(timezone.utc) - timedelta(minutes=1)
    await db.commit()
    link = await asyncio.to_thread(_connect, account)
    await drafts.push(link, account.id)
    await worker._apply_ops(link, account.id)
    await asyncio.to_thread(link.logout)
    box.select_folder("Drafts")
    assert len(box.search(["ALL"])) == 1  # Ours, in its place.
    await _sync(account)
    assert len((await client.get("/api/mail/drafts", headers=H(u))).json()["drafts"]) == 1
    box.logout()


# ---- at the time you picked


@live
async def test_an_email_with_a_time_goes_then_and_only_once(client, db, server):  # noqa: F811
    u = await mk_user(db, "timed", role="admin")
    account = await _live_account(db, u)
    await _sync(account)
    at = datetime.now(timezone.utc) + timedelta(hours=9)
    press = {"account_id": str(account.id), "to": ["bob@mailtest.example"], "subject": "Birthday", "text": "Happy birthday!"}
    assert (await client.post("/api/mail/send", json={**press, "send_at": (at - timedelta(days=1)).isoformat()}, headers=H(u))).status_code == 422
    did = uuid.uuid4()
    await save(client, u, did, account, subject="Birthday")
    r = (await client.post("/api/mail/send", json={**press, "send_at": at.isoformat(), "draft_id": str(did)}, headers=H(u))).json()
    assert r["later"] is True and datetime.fromisoformat(r["send_at"]) == at
    # It's in Drafts, with its time, and can be stopped there.
    row, = (await client.get("/api/mail/drafts", headers=H(u))).json()["drafts"]
    assert row["going"]["id"] == r["id"] and row["going"]["status"] == "waiting"
    row = await db.get(MailAccount, account.id)
    assert await worker._send_due(None, row, True) is False  # Not yet.
    await due(db, r["id"])
    # Two workers at once, as when one is being replaced.
    went = await asyncio.gather(*(worker._send_due(None, row, True) for _ in range(3)))
    assert sorted(went) == [False, False, True]
    assert await worker._send_due(None, row, True) is False
    bob = await asyncio.to_thread(_mailbox, "bob@mailtest.example")
    bob.select_folder("INBOX")
    assert len(bob.search(["ALL"])) == 1
    bob.logout()
    # Its copy goes into the mailbox's Sent as soon as the mailbox is there.
    item = await db.get(MailOutbox, uuid.UUID(r["id"]), populate_existing=True)
    assert item.status == "sent" and item.filed is False
    await _sync(account)
    link = await asyncio.to_thread(_connect, account)
    await worker._file_sent(link, row, True)
    await worker._file_sent(link, row, True)
    await asyncio.to_thread(link.logout)
    box = await asyncio.to_thread(_mailbox)
    sent = next((f[2] for f in box.list_folders() if "sent" in f[2].lower()), None)
    if sent:
        box.select_folder(sent)
        assert len(box.search(["ALL"])) == 1
    box.logout()
    assert (await client.delete(f"/api/mail/send/{r['id']}", headers=H(u))).status_code == 409


@pytest.fixture
def told(monkeypatch):
    out: list[dict] = []

    async def fake(**kw):
        out.append(kw)

    monkeypatch.setattr(worker, "notify_user", fake)
    return out


async def _queued(client, db, u, account, to="bob@mailtest.example"):  # noqa: F811
    r = await client.post("/api/mail/send", json={"account_id": str(account.id), "to": to if isinstance(to, list) else [to], "subject": "Tent", "text": "x"}, headers=H(u))
    await due(db, r.json()["id"])
    return uuid.UUID(r.json()["id"])


@live
async def test_a_line_that_drops_at_the_worst_moment_never_sends_twice(client, db, server, told):  # noqa: F811
    u = await mk_user(db, "vanish", role="admin")
    account = await _live_account(db, u)
    item_id = await _queued(client, db, u, account)
    pretend("smtp", mode="vanish")  # It takes the message, and the line dies before it says so.
    assert await worker._send_due(None, account, True) is False
    item = await db.get(MailOutbox, item_id, populate_existing=True)
    assert item.status == "failed" and "may or may not" in item.error
    pretend("smtp", mode="ok")
    assert await worker._send_due(None, account, True) is False
    assert [t["title"] for t in told] == ["An email may not have gone"] and told[0]["inbox"] is True
    bob = await asyncio.to_thread(_mailbox, "bob@mailtest.example")
    bob.select_folder("INBOX")
    assert len(bob.search(["ALL"])) <= 1
    bob.logout()


@live
async def test_a_refusal_is_told_and_the_draft_is_still_there(client, db, server, told):  # noqa: F811
    u = await mk_user(db, "refused", role="admin")
    account = await _live_account(db, u)
    did = uuid.uuid4()
    await save(client, u, did, account, to="nobody@mailtest.example")
    r = await client.post("/api/mail/send", json={"account_id": str(account.id), "to": ["nobody@mailtest.example"], "subject": "Tent", "text": "x", "draft_id": str(did)}, headers=H(u))
    # The server's plain no: told at once, not after half an hour of asking again.
    await due(db, r.json()["id"])
    assert await worker._send_due(None, account, True) is False
    row, = (await client.get("/api/mail/drafts", headers=H(u))).json()["drafts"]
    assert row["going"]["status"] == "failed" and row["going"]["error"]
    assert [t["title"] for t in told] == ["An email didn't go"]
    # Put away the failure: the draft is an ordinary draft again.
    assert (await client.post(f"/api/mail/send/{r.json()['id']}/dismiss", headers=H(u))).status_code == 204
    assert (await client.get(f"/api/mail/drafts/{did}", headers=H(u))).status_code == 200


@live
async def test_some_of_them_refused_says_who(client, db, server, told):  # noqa: F811
    u = await mk_user(db, "partly", role="admin")
    account = await _live_account(db, u)
    item_id = await _queued(client, db, u, account, to=["bob@mailtest.example", "nobody@mailtest.example"])
    assert await worker._send_due(None, account, True) is True
    assert (await db.get(MailOutbox, item_id, populate_existing=True)).status == "sent"
    assert "nobody@mailtest.example" in told[0]["body"] and "bob" not in told[0]["body"]


async def test_a_restart_in_the_middle_never_sends_again(client, db, told):  # noqa: F811
    u = await mk_user(db, "restart")
    account = await mk_account(db, u)
    item_id = await _queued(client, db, u, account)
    item = await db.get(MailOutbox, item_id, populate_existing=True)
    item.status = "sending"
    await db.commit()
    await worker._settle_interrupted_sends(account.id)
    assert (await db.get(MailOutbox, item_id, populate_existing=True)).status == "failed" and len(told) == 1
    assert await worker._send_due(None, account, True) is False


@live
async def test_a_wrong_password_is_said_and_a_new_one_is_tried_at_once(client, db, server):  # noqa: F811
    """The whole worker for one mailbox, as it really runs."""
    u = await mk_user(db, "password", role="admin")
    account = await _live_account(db, u)
    _deliver("alice@mailtest.example", subject="First")
    pretend("password", user="alice@mailtest.example", to="changed")
    task = asyncio.create_task(worker.run_account(account.id))
    try:
        async def until(check, seconds=20):
            for _ in range(seconds * 5):
                if await check():
                    return True
                await asyncio.sleep(0.2)
            return False

        account_id = account.id

        async def status():
            await db.rollback()
            return (await db.get(MailAccount, account_id, populate_existing=True)).status

        assert await until(lambda: _is(status, "auth_failed", "error")), await status()
        await db.refresh(account)
        await db.refresh(u)
        r = await client.patch(f"/api/mail/accounts/{account.id}", json={"password": "nope"}, headers=H(u))
        assert r.status_code == 422
        pretend("password", user="alice@mailtest.example", to="new one")
        assert (await client.patch(f"/api/mail/accounts/{account.id}", json={"password": "new one"}, headers=H(u))).status_code == 200

        async def copied(n):
            await db.rollback()
            await db.refresh(account)
            return len(await _rows(db, account)) >= n

        assert await until(lambda: copied(1))
        # The line drops while it's running: it comes back by itself, and nothing is lost.
        pretend("drop")
        _deliver("alice@mailtest.example", subject="Second")
        assert await until(lambda: copied(2), 40)
        assert sorted(m.subject for m in await _rows(db, account)) == ["First", "Second"]
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def _is(status, *wanted) -> bool:
    return await status() in wanted


# ---- logs


@live
async def test_the_log_names_nobody(client, db, server, told, caplog):  # noqa: F811
    u = await mk_user(db, "log", role="admin")
    account = await _live_account(db, u)
    caplog.set_level("DEBUG", logger="promptly.mail")
    _deliver("alice@mailtest.example", subject="Secret subject", body="Secret words?")
    await _sync(account)
    await _queued(client, db, u, account, to=["bob@mailtest.example", "nobody@mailtest.example"])
    await worker._send_due(None, account, True)
    pretend("smtp", mode="refuse")
    await _queued(client, db, u, account)
    await worker._send_due(None, account, True)
    said = " ".join(r.getMessage() for r in caplog.records if r.name.startswith("promptly"))
    assert said and "@" not in said and "Secret" not in said and "Tent" not in said


async def test_a_reply_waits_no_more_and_waits_again_when_stopped(client, db):  # noqa: F811
    u = await mk_user(db, "again")
    account = await mk_account(db, u)
    m = await mk_message(db, account, body="Can you come?")
    m.needs_reply, m.waiting, m.kind = True, True, "person"
    await db.commit()
    did = uuid.uuid4()
    await save(client, u, did, account, reply_to=str(m.id), thread_key=m.thread_key)
    r = await client.post("/api/mail/send", json={"account_id": str(account.id), "to": ["sam@example.com"], "text": "Yes", "reply_to_message": str(m.id), "draft_id": str(did)}, headers=H(u))
    assert (await client.get("/api/mail/inbox", headers=H(u))).json()["waiting"] == []
    await client.delete(f"/api/mail/send/{r.json()['id']}", headers=H(u))
    assert len((await client.get("/api/mail/inbox", headers=H(u))).json()["waiting"]) == 1
    assert await db.scalar(select(MailMessage.id)) == m.id
