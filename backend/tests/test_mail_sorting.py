"""The sorted Inbox: what an email is by rules alone, who waits for whom, Later, and
search. All people here are made up."""
from __future__ import annotations

import time
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import select, text

from app.mail import lists, parse, sorting, worker
from app.mail.models import MailFolder, MailMessage, MailOp, MailSender, MailSnooze

from .test_mail import H, client, mk_account, mk_user  # noqa: F401

ME = "me@example.com"


def now() -> datetime:
    return datetime.now(timezone.utc)


async def box(db, account, role: str) -> MailFolder:  # noqa: F811
    f = await db.scalar(select(MailFolder).where(MailFolder.account_id == account.id, MailFolder.role == role))
    if f is None:
        f = MailFolder(account_id=account.id, path=role.upper(), name=role.title(), role=role)
        db.add(f)
        await db.flush()
    return f


_n = iter(range(1000, 10**9))


async def put(db, account, role="inbox", *, frm="kate@example.org", name="Kate Lee", subject="Hello", body="Just to say hello.", ago=timedelta(hours=1), thread=None, settle=True, **kw) -> MailMessage:  # noqa: F811
    """An email arriving, sorted the way the worker does it."""
    folder = await box(db, account, role)
    m = MailMessage(
        account_id=account.id, folder_id=folder.id, uid=next(_n), thread_key=thread or uuid.uuid4().hex, message_id=f"<{uuid.uuid4().hex}@x>", subject=subject,
        from_name=name, from_addr=frm, to_addrs=kw.pop("to", [{"name": "", "addr": ME}]), cc_addrs=kw.pop("cc", []), sent_at=now() - ago, snippet=body[:100], body_text=body, **kw,
    )
    db.add(m)
    await db.flush()
    if settle:
        user = await worker._owner(db, account.id)
        await worker._sort(db, user, account.id, folder, [m])
    await db.commit()
    return m


async def inbox(client, u, **kw):  # noqa: F811
    r = await client.get("/api/mail/inbox", headers=H(u), params=kw)
    assert r.status_code == 200, r.text
    return r.json()


# ---- what one email is


BASE = {"from_addr": "kate@example.org", "subject": "Hello", "body": "", "bulk": False, "automatic": False}


@pytest.mark.parametrize("want,kw", [
    ("person", {}),
    ("person", {"subject": "The invoice you asked about", "body": "Here you go, tell me if anything is off."}),
    ("news", {"bulk": True, "subject": "What's new in May"}),
    ("news", {"bulk": True, "subject": "20% off your next order"}),
    ("receipt", {"bulk": True, "subject": "Your order has shipped"}),
    ("receipt", {"from_addr": "no-reply@shop.example", "subject": "Your receipt from Shop"}),
    ("receipt", {"from_addr": "billing@power.example", "subject": "Your power bill is ready"}),
    ("receipt", {"from_addr": "sales@smallshop.example", "subject": "Invoice 2316", "body": "Invoice number 2316\nTotal due $45.00"}),
    ("other", {"from_addr": "no-reply@bank.example", "subject": "Your sign-in code"}),
    ("other", {"automatic": True, "subject": "Out of office"}),
    ("person", {"bulk": True, "known": True, "subject": "Club dinner"}),
    ("news", {"bulk": True, "known": True, "from_addr": "newsletter@club.example"}),
    ("news", {"put_right": "news"}),
    ("person", {"bulk": True, "put_right": "person"}),
    ("receipt", {"bulk": True, "subject": "Je bestelling is onderweg"}),
])
def test_what_an_email_is(want, kw):
    assert sorting.classify(**{**BASE, **kw}) == want


@pytest.mark.parametrize("wants,subject,body", [
    (True, "Saturday", "Are you coming on Saturday?"),
    (True, "Plans", "Please let me know if that suits."),
    (True, "Free on Friday?", "x"),
    (True, "Form", "Could you send it back by Monday"),
    (False, "Hi", "How are you? We're all well here."),
    (False, "Photos", "Look at these: https://example.com/a?b=c"),
    (False, "Thanks", "Thanks!\n\nOn Mon, 4 May 2026 at 10:00, Kate wrote:\n> Are you coming?"),
    (False, "Re: Free on Friday?", "Yes, see you then."),
    (False, "Fine", "Great, that's settled then."),
])
def test_whether_it_asks_something(wants, subject, body):
    assert sorting.asks(subject, body) is wants


def test_what_a_program_says_about_itself():
    def read(*headers: str) -> parse.Parsed:
        return parse.parse(("\r\n".join(["From: a@example.org", "Subject: x", *headers]) + "\r\n\r\nhi\r\n").encode())

    news = read("List-Unsubscribe: <https://n.example/u>", "List-Unsubscribe-Post: List-Unsubscribe=One-Click")
    assert news.bulk and news.unsubscribe_post and not news.automatic
    # A street's or club's list, where people write to each other.
    assert not read("List-Id: <street.example>", "List-Post: <mailto:street@lists.example>").bulk
    assert read("Auto-Submitted: auto-replied").automatic and not read("Auto-Submitted: no").automatic
    assert read("Precedence: bulk").bulk and not read().bulk


# ---- the Inbox


async def test_the_inbox_is_sorted_without_any_ai(client, db):  # noqa: F811
    u = await mk_user(db, "sorted")
    account = await mk_account(db, u, email=ME)
    asks = await put(db, account, subject="Saturday", body="Are you coming on Saturday?", seen=True)
    hello = await put(db, account, frm="tom@example.org", name="Tom", subject="Photos", body="Here they are.")
    code = await put(db, account, frm="no-reply@bank.example", name="Bank", subject="Your sign-in code", body="123")
    news = await put(db, account, frm="news@paper.example", name="The Paper", subject="This week", bulk=True, unsubscribe="<https://p.example/u>")
    bill = await put(db, account, frm="billing@power.example", name="Power", subject="Your receipt", body="Total paid: $84.20", seen=True)
    old = await put(db, account, frm="ann@example.org", name="Ann", subject="Old", body="Read long ago.", seen=True, ago=timedelta(days=3))

    got = await inbox(client, u)
    assert [t["key"] for t in got["waiting"]] == [asks.thread_key]
    assert {t["key"] for t in got["new"]} == {hello.thread_key, code.thread_key}
    assert [t["key"] for t in got["earlier"]] == [old.thread_key]
    assert [(f["kind"], f["total"], f["unread"], f["names"]) for f in got["folded"]] == [("receipt", 1, 0, ["Power"]), ("news", 1, 1, ["The Paper"])]
    receipts = (await client.get("/api/mail/threads?kind=receipt", headers=H(u))).json()["threads"]
    assert [(t["key"], t["tag"]) for t in receipts] == [(bill.thread_key, "$84.20")]
    assert [t["key"] for t in (await client.get("/api/mail/threads?kind=news", headers=H(u))).json()["threads"]] == [news.thread_key]
    seen = (await client.get("/api/mail/overview", headers=H(u))).json()
    # The number beside Inbox is what's there for you, not what's folded away.
    assert [f["unread"] for f in seen["folders"] if f["role"] == "inbox"] == [2] and seen["needs_reply"] == 1
    # Sorting never moves anything in the mailbox.
    assert await db.scalar(select(MailOp.id).limit(1)) is None


async def test_nobody_sees_anothers_inbox(client, db):  # noqa: F811
    u, admin = await mk_user(db, "mine"), await mk_user(db, "boss", role="admin")
    account = await mk_account(db, u, email=ME)
    m = await put(db, account, body="Are you coming?")
    assert await inbox(client, admin) == {"waiting": [], "new": [], "folded": [], "earlier": [], "next": None}
    assert await inbox(client, admin, account=str(account.id)) == {"waiting": [], "new": [], "folded": [], "earlier": [], "next": None}
    base = f"/api/mail/threads/{account.id}/{m.thread_key}"
    assert (await client.post(f"{base}/stop", headers=H(admin))).status_code == 404
    assert (await client.post(f"{base}/facts", json={"key": "mail:x:y"}, headers=H(admin))).status_code == 404
    refs = {"threads": [{"account_id": str(account.id), "key": m.thread_key}], "until": (now() + timedelta(days=1)).isoformat()}
    assert (await client.put("/api/mail/later", json=refs, headers=H(admin))).status_code == 404
    assert (await client.post("/api/mail/folded/put-away", json={"kind": "news", "until": now().isoformat()}, headers=H(admin))).json() == {"put_away": 0}


async def test_an_answer_ends_the_waiting_whoever_gives_it(client, db):  # noqa: F811
    u = await mk_user(db, "answered")
    account = await mk_account(db, u, email=ME)
    first = await put(db, account, body="Are you two coming?", ago=timedelta(hours=5))
    assert (await inbox(client, u))["waiting"]
    # Somebody else in the conversation answered.
    await put(db, account, frm="tom@example.org", name="Tom", body="We are, both of us.", thread=first.thread_key, ago=timedelta(hours=4))
    assert (await inbox(client, u))["waiting"] == []
    # And your own answer, from any app, ends it too.
    second = await put(db, account, body="Can you bring the tent?", ago=timedelta(hours=3))
    assert len((await inbox(client, u))["waiting"]) == 1
    await put(db, account, "sent", frm=ME, name="Me", to=[{"addr": "kate@example.org"}], body="Will do.", thread=second.thread_key, ago=timedelta(hours=2))
    assert (await inbox(client, u))["waiting"] == []


async def test_a_question_followed_by_a_second_email_still_waits(client, db):  # noqa: F811
    u = await mk_user(db, "twice")
    account = await mk_account(db, u, email=ME)
    first = await put(db, account, body="Can you come at three?", ago=timedelta(hours=2))
    await put(db, account, body="Forgot the address: 3 Hill Road.", thread=first.thread_key)
    assert [t["key"] for t in (await inbox(client, u))["waiting"]] == [first.thread_key]
    # "Nobody needs an answer": gone from there, still in the Inbox.
    await client.post(f"/api/mail/threads/{account.id}/{first.thread_key}/action", json={"action": "no_reply"}, headers=H(u))
    got = await inbox(client, u)
    assert got["waiting"] == [] and [t["key"] for t in got["new"]] == [first.thread_key]


async def test_as_the_mailbox_hands_it_over(client, db):  # noqa: F811
    """The whole way in, from the letter itself: what the worker leaves empty counts too."""
    u = await mk_user(db, "alice")
    account = await mk_account(db, u, email=ME)
    folder = await box(db, account, "inbox")
    await db.commit()
    at = now().strftime("%a, %d %b %Y %H:%M:%S +0000")
    raw = f"From: Kate Lee <kate@example.org>\r\nTo: {ME}\r\nSubject: Saturday\r\nDate: {at}\r\nMessage-ID: <one@x>\r\n\r\nCould you bring the ladder?\r\n".encode()
    await worker._store(account.id, folder.id, [(1, [], raw)])
    assert [t["subject"] for t in (await inbox(client, u))["waiting"]] == ["Saturday"]


async def test_only_copied_to_you_isnt_waiting_for_you(client, db):  # noqa: F811
    u = await mk_user(db, "copied")
    account = await mk_account(db, u, email=ME)
    await put(db, account, body="Tom, can you fix the gate?", to=[{"addr": "tom@example.org"}], cc=[{"addr": ME}])
    got = await inbox(client, u)
    assert got["waiting"] == [] and len(got["new"]) == 1


async def test_who_owes_you_an_answer(client, db):  # noqa: F811
    u = await mk_user(db, "owed")
    account = await mk_account(db, u, email=ME)
    async def asked(ago, subject="The fence", to="tom@example.org", body="Could you send me the price?"):
        return await put(db, account, "sent", frm=ME, name="Me", to=[{"name": "Tom", "addr": to}], subject=subject, body=body, ago=ago, seen=True)

    async def owing():
        return [t["key"] for t in (await client.get("/api/mail/threads?role=owed", headers=H(u))).json()["threads"]]

    old = await asked(timedelta(days=6))
    await asked(timedelta(hours=3), subject="Asked today")
    await asked(timedelta(days=90), subject="Long ago")
    await asked(timedelta(days=6), subject="No question", body="Thanks, that's all.")
    await asked(timedelta(days=6), subject="To a machine", to="no-reply@shop.example")
    rows = (await client.get("/api/mail/threads?role=owed", headers=H(u))).json()["threads"]
    assert [t["key"] for t in rows] == [old.thread_key] and rows[0]["to"] == [{"name": "Tom", "addr": "tom@example.org"}]
    assert (await client.get("/api/mail/overview", headers=H(u))).json()["owed"] == 1
    # Out of office isn't an answer.
    await put(db, account, frm="tom@example.org", subject="Automatic reply: The fence", automatic=True, thread=old.thread_key, ago=timedelta(days=5))
    assert await owing() == [old.thread_key]
    # An answer from a mail app that lost the conversation is one.
    await put(db, account, frm="tom@example.org", subject="RE: The fence", body="It's $300.", ago=timedelta(days=1))
    assert await owing() == []
    # And you can say yourself that it's fine.
    other = await asked(timedelta(days=4), subject="Keys")
    assert await owing() == [other.thread_key]
    await client.post(f"/api/mail/threads/{account.id}/{other.thread_key}/action", json={"action": "not_owed"}, headers=H(u))
    assert await owing() == []


async def test_putting_a_sender_right_is_remembered_and_can_be_undone(client, db):  # noqa: F811
    u = await mk_user(db, "right")
    account = await mk_account(db, u, email=ME)
    m = await put(db, account, frm="school@school.example", name="School", bulk=True, body="Can you come to the meeting?")
    assert (await inbox(client, u))["folded"][0]["total"] == 1
    r = await client.put("/api/mail/senders", json={"addr": "School@school.example", "kind": "person"}, headers=H(u))
    assert r.json() == {"changed": 1}
    got = await inbox(client, u)
    assert [t["key"] for t in got["waiting"]] == [m.thread_key] and got["folded"] == []
    await put(db, account, frm="school@school.example", name="School", bulk=True, subject="Next one", body="News")
    assert len((await inbox(client, u))["new"]) == 1
    assert (await client.put("/api/mail/senders", json={"addr": "school@school.example", "kind": "news", "forget": True}, headers=H(u))).json() == {"changed": 2}
    assert (await inbox(client, u))["folded"][0]["total"] == 2
    assert (await db.scalar(select(MailSender).execution_options(populate_existing=True))).kind is None


async def test_somebody_you_wrote_to_is_a_person(client, db):  # noqa: F811
    u = await mk_user(db, "wrote")
    account = await mk_account(db, u, email=ME)
    await put(db, account, "sent", frm=ME, to=[{"addr": "club@club.example"}], body="Hello club")
    await put(db, account, frm="club@club.example", name="Club", bulk=True, unsubscribe="<https://c.example/u>", subject="Dinner on Friday")
    assert len((await inbox(client, u))["new"]) == 1


# ---- Later


async def test_later_hides_it_and_it_comes_back_on_top_also_from_the_archive(client, db, monkeypatch):  # noqa: F811
    told: list[dict] = []

    async def fake(**kw):
        told.append(kw)

    monkeypatch.setattr(worker, "notify_user", fake)
    u = await mk_user(db, "later")
    account = await mk_account(db, u, email=ME)
    await box(db, account, "archive")
    a, b = await put(db, account, subject="A", seen=True, ago=timedelta(days=5)), await put(db, account, subject="B")
    refs = [{"account_id": str(account.id), "key": m.thread_key} for m in (a, b)]
    assert (await client.put("/api/mail/later", json={"threads": refs, "until": (now() + timedelta(hours=1)).isoformat()}, headers=H(u))).status_code == 204
    got = await inbox(client, u)
    assert got["new"] == got["earlier"] == []
    assert len((await client.get("/api/mail/threads?role=snoozed", headers=H(u))).json()["threads"]) == 2
    assert (await client.get("/api/mail/overview", headers=H(u))).json()["later"] == 2
    # B isn't for later after all.
    assert (await client.put("/api/mail/later", json={"threads": refs[1:]}, headers=H(u))).status_code == 204
    # A's time has come. It was put away in another mail app meanwhile.
    row = await db.get(MailSnooze, (account.id, a.thread_key), populate_existing=True)
    row.until = now() - timedelta(minutes=1)
    m = await db.get(MailMessage, a.id)
    m.folder_id = (await box(db, account, "archive")).id
    await db.commit()
    assert await worker.wake_snoozed() == 1
    assert await worker.wake_snoozed() == 0
    got = await inbox(client, u)
    assert [(t["key"], t["back"]) for t in got["new"]] == [(a.thread_key, True), (b.thread_key, False)]
    assert len(told) == 1


async def test_put_away_takes_it_off_later(client, db):  # noqa: F811
    u = await mk_user(db, "off")
    account = await mk_account(db, u, email=ME)
    await box(db, account, "trash")
    m = await put(db, account)
    url = f"/api/mail/threads/{account.id}/{m.thread_key}"
    await client.put(f"{url}/snooze", json={"until": (now() + timedelta(hours=1)).isoformat()}, headers=H(u))
    await client.post(f"{url}/action", json={"action": "trash"}, headers=H(u))
    assert (await client.get("/api/mail/overview", headers=H(u))).json()["later"] == 0


# ---- the folded lines


async def test_a_whole_line_put_away_leaves_what_came_since(client, db):  # noqa: F811
    u = await mk_user(db, "fold")
    account = await mk_account(db, u, email=ME)
    await box(db, account, "archive")
    for n in range(3):
        await put(db, account, frm=f"news{n}@paper.example", bulk=True, ago=timedelta(hours=n + 2))
    pressed = now() - timedelta(hours=1)
    await put(db, account, frm="news@late.example", bulk=True, ago=timedelta(minutes=1))
    r = await client.post("/api/mail/folded/put-away", json={"kind": "news", "until": pressed.isoformat()}, headers=H(u))
    assert r.json() == {"put_away": 3}
    assert (await inbox(client, u))["folded"][0]["total"] == 1


# ---- search


async def test_half_a_word_finds_it_and_says_where(client, db):  # noqa: F811
    u = await mk_user(db, "search")
    account = await mk_account(db, u, email=ME)
    kept = await put(db, account, "archive", subject="Swimming", body="Hello.\n\nThe pool is closed for repairs until Thursday, so no lesson this week.")
    junk = await put(db, account, "spam", subject="Repairs cheap", body="repairs repairs", ago=timedelta(minutes=2))
    out = (await client.get("/api/mail/threads?q=repai", headers=H(u))).json()["threads"]
    # What's in Spam comes last, however new it is.
    assert [(t["key"], t["place"]) for t in out] == [(kept.thread_key, "Archive"), (junk.thread_key, "Spam")]
    assert "closed for repairs until" in out[0]["excerpt"]
    assert (await client.get('/api/mail/threads?q="repai"', headers=H(u))).json()["threads"] == []
    assert (await client.get("/api/mail/threads?q=repai&has_file=true", headers=H(u))).json()["threads"] == []


# ---- a big mailbox


async def test_mail_that_was_here_before_is_sorted_in_the_background(client, db):  # noqa: F811
    u = await mk_user(db, "before")
    account = await mk_account(db, u, email=ME)
    asked = await put(db, account, body="Are you coming?", settle=False)
    await put(db, account, frm="news@paper.example", unsubscribe="<https://p.example/u>", settle=False)
    # Until then it's simply all in the list.
    assert len((await inbox(client, u))["new"]) == 2
    assert await sorting.sort_some(db) == 2
    assert await sorting.sort_some(db) == 0
    got = await inbox(client, u)
    assert [t["key"] for t in got["waiting"]] == [asked.thread_key] and got["folded"][0]["kind"] == "news"


async def test_fifty_thousand_emails_open_quickly(client, db):  # noqa: F811
    u = await mk_user(db, "big")
    account = await mk_account(db, u, email=ME)
    folder = await box(db, account, "inbox")
    await db.execute(text(
        "INSERT INTO mail_messages (id, account_id, folder_id, uid, thread_key, message_id, subject, from_name, from_addr, to_addrs, cc_addrs, sent_at, snippet, body_text, body_html, seen, kind) "
        "SELECT gen_random_uuid(), :a, :f, n, md5((n / 2)::text), '<' || n || '@x>', 'Number ' || n, 'Sender ' || (n % 300), 's' || (n % 300) || '@example.org', '[]', '[]', "
        "now() - n * interval '20 minutes', 'x', 'Some words in number ' || n, '', n % 9 <> 0, (ARRAY['person','news','receipt','news','other'])[1 + (n / 2) % 5] FROM generate_series(1, 50000) n"
    ), {"a": account.id, "f": folder.id})
    await db.commit()
    await db.execute(text("ANALYZE mail_messages"))
    await db.commit()
    took = {}
    for name, url in (("inbox", "/api/mail/inbox"), ("overview", "/api/mail/overview"), ("search", "/api/mail/threads?q=Sender 12"), ("news", "/api/mail/threads?kind=news")):
        best = 99.0
        for _ in range(3):
            start = time.perf_counter()
            r = await client.get(url, headers=H(u))
            best = min(best, time.perf_counter() - start)
            assert r.status_code == 200
        took[name] = round(best, 3)
    print("50,000 emails:", took)
    assert max(took.values()) < 1.0, took
    page = await inbox(client, u)
    more = await inbox(client, u, before=page["next"])
    keys = [t["key"] for t in page["earlier"]] + [t["key"] for t in more["earlier"]]
    assert len(keys) == len(set(keys)) == 100
    assert not set(keys) & {t["key"] for t in page["new"]}


def test_the_line_with_the_words():
    assert lists.around("One two three. The pool is closed.", ["pool"]) == "One two three. The pool is closed."
    assert lists.around("nothing", ["pool"]) == ""
