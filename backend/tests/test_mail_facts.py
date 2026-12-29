"""What matters in an email (taken and taken back), "Stop these", the buttons on a
notification, ready answers, and the emails an answer came from."""
from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone

import httpx
import pytest
from sqlalchemy import select

from app.mail import facts, router, sorting, stop, triage, worker
from app.mail.models import MailMessage, MailOutbox, MailSender, MailSnooze
from app.notifications import actions
from app.suggestions.models import Suggestion

from .test_mail import H, client, mk_account, mk_user  # noqa: F401
from .test_mail_sorting import ME, box, inbox, put

TODAY = date(2026, 5, 6)  # a Wednesday


# ---- by rules


@pytest.mark.parametrize("body,want", [
    ("Dinner on Friday 8 May at 6:30 pm, bring a coat.", (date(2026, 5, 8), "18:30")),
    ("Shall we say this Saturday at 10 am?", (date(2026, 5, 9), "10:00")),
    ("I'll pick you up tomorrow at 9.15am", (date(2026, 5, 7), "09:15")),
    ("See you on 12 June at 14:00", (date(2026, 6, 12), "14:00")),
    ("Either Friday 8 May at 6 pm or Saturday 9 May at 6 pm?", None),
    ("It was on Friday 1 May at 6 pm", None),
    ("I can't make it on Friday 8 May at 6 pm", None),
    ("Friday 8 May is fine", None),
    ("See you at 5 pm", None),
    ("Ok!\n\nOn Tue, 5 May 2026 at 10:00, Tom wrote:\n> this Saturday at 10 am", None),
])
def test_the_one_day_with_a_time(body, want):
    assert facts.when_in(body, TODAY, TODAY) == want


@pytest.mark.parametrize("body,want", [
    ("Kate\nMobile: 0400 000 123", "0400 000 123"),
    ("Ring me on +61 400 000 123 when you're there", "+61 400 000 123"),
    ("Kate\n0400 000 123\n", "0400 000 123"),
    ("Phone 0400 000 123\nTel 07 5550 0199", ""),
    ("Order number 20260504123", ""),
    ("Hi\n> Mobile: 0400 000 123", ""),
])
def test_the_one_phone_number(body, want):
    assert facts.phone_in(body) == want


def test_one_number_however_its_written():
    assert facts.same_phone("0400 000 123", "+61 400 000 123") and not facts.same_phone("0400 000 123", "0400 000 124")


def test_a_stretch_of_days_and_what_they_want_by_when():
    camp = "Max has a place in the camp from Monday 11 May to Wednesday 13 May. We start at 8:30.\n\nCould you send the attached form back by Friday 8 May, with any allergies?"
    assert facts.span_in(camp, TODAY, TODAY) == (date(2026, 5, 11), date(2026, 5, 13))
    assert facts.wanted_in(camp, "Priya Nair", TODAY, TODAY) == (date(2026, 5, 8), "Send the attached form back")
    assert facts.wanted_in("Please send me the form by 8 May.", "Priya Nair", TODAY, TODAY) == (date(2026, 5, 8), "Send Priya the form")
    # Where somebody else will be, a day that's wrong, two of them: not sure, so not offered.
    assert facts.span_in("I'm away from Monday 11 May to Wednesday 13 May.", TODAY, TODAY) is None
    assert facts.span_in("From Tuesday 11 May to Wednesday 13 May.", TODAY, TODAY) is None
    assert facts.wanted_in("Could you call me soon? It closes by 8 May.", "Priya", TODAY, TODAY) is None
    assert facts.wanted_in("Please send it by 8 May. Please pay by 9 May.", "Priya", TODAY, TODAY) is None


def test_days_as_people_say_them():
    december = date(2026, 12, 30)
    assert facts._span_words(date(2027, 1, 10), date(2027, 1, 12), december) == "Sun 10 to Tue 12 Jan"
    assert facts._span_words(date(2026, 12, 31), date(2027, 1, 2), december) == "tomorrow to Sat 2 Jan"
    assert facts._day_words(date(2027, 12, 1), december) == "Wed 1 Dec 2027"


def test_a_bill_needs_its_day():
    assert facts.bill_in("Your power bill", "Total due $84.20. Due date: 20 May 2026", TODAY, TODAY) == (date(2026, 5, 20), "$84.20")
    assert facts.bill_in("Your power bill", "Total due $84.20, soon please", TODAY, TODAY) is None
    assert facts.bill_in("Your power bill", "Payment received. Due date: 20 May 2026", TODAY, TODAY) is None


# ---- one tap, and back


async def _facts(client, u, m) -> list[dict]:  # noqa: F811
    return (await client.get(f"/api/mail/threads/{m.account_id}/{m.thread_key}", headers=H(u))).json()["facts"]


async def test_a_day_goes_in_the_calendar_and_out_again(client, db):  # noqa: F811
    u = await mk_user(db, "day")
    account = await mk_account(db, u, email=ME)
    day = datetime.now(timezone.utc).date() + timedelta(days=9)
    m = await put(db, account, subject="Dinner at ours", body=f"Come on {day:%d %B} at 6:30 pm.", unsubscribe="")
    fact, = await _facts(client, u, m)
    assert fact["kind"] == "event" and fact["words"].startswith("Dinner at ours, ") and fact["words"].endswith("at 6:30 pm") and not fact["done"]
    url = f"/api/mail/threads/{account.id}/{m.thread_key}/facts"
    r = await client.post(url, json={"key": fact["key"]}, headers=H(u))
    assert r.status_code == 200 and r.json()["url"].startswith("/calendar?event=")
    # A second press, on another device, adds nothing more.
    assert (await client.post(url, json={"key": fact["key"]}, headers=H(u))).json() == r.json()
    fact, = await _facts(client, u, m)
    assert fact["done"] and fact["id"] == r.json()["id"]
    from app.calendars.models import CalEvent

    assert len((await db.execute(select(CalEvent.id))).all()) == 1
    assert (await client.delete(f"/api/mail/facts/{fact['id']}", headers=H(await mk_user(db, "nosy")))).status_code == 404
    assert (await client.delete(f"/api/mail/facts/{fact['id']}", headers=H(u))).status_code == 204
    assert (await _facts(client, u, m))[0]["done"] is False
    # Only what's really in the email can be added.
    assert (await client.post(url, json={"key": "mail:made:up"}, headers=H(u))).status_code == 404


async def test_what_suggestions_found_is_the_same_one(client, db):  # noqa: F811
    u = await mk_user(db, "same")
    account = await mk_account(db, u, email=ME)
    day = datetime.now(timezone.utc).date() + timedelta(days=9)
    m = await put(db, account, subject="Teeth", body=f"See you on {day:%d %B} at 9 am.")
    db.add(Suggestion(user_id=u.id, account_id=account.id, key=f"mail:{account.id}:{m.thread_key}:event:{day.isoformat()}", kind="event", title="Dentist", day=day, details={"time": "09:00", "url": f"/mail?open={account.id}/{m.thread_key}"}))
    await db.commit()
    fact, = await _facts(client, u, m)
    assert fact["words"].startswith("Dentist, ")
    await client.post(f"/api/mail/threads/{account.id}/{m.thread_key}/facts", json={"key": fact["key"]}, headers=H(u))
    assert (await db.scalar(select(Suggestion).execution_options(populate_existing=True))).state == "done"


async def test_a_phone_number_goes_to_the_contact_and_back(client, db):  # noqa: F811
    u = await mk_user(db, "phone")
    account = await mk_account(db, u, email=ME)
    m = await put(db, account, body="My new number is 0400 000 123.")

    async def numbers() -> list:
        from app.items import service

        db.expire_all()
        await db.refresh(u)
        await db.refresh(m)
        found = await service.list_items(db, u, "contacts", archives=False)
        return [(c.get("first"), [p["value"] for p in c.get("phones", [])]) for _row, doc in found for c in (doc.data or {}).get("contacts", [])]

    fact, = await _facts(client, u, m)
    assert fact["kind"] == "phone" and fact["words"] == "Kate Lee, 0400 000 123"
    url = f"/api/mail/threads/{account.id}/{m.thread_key}/facts"
    r = await client.post(url, json={"key": fact["key"]}, headers=H(u))
    assert r.status_code == 200, r.text
    assert await numbers() == [("Kate", ["0400 000 123"])]
    assert (await _facts(client, u, m))[0]["done"]
    # Nobody was there before, so nobody stays.
    await client.delete(f"/api/mail/facts/{r.json()['id']}", headers=H(u))
    assert await numbers() == []
    # Somebody you had: only the number goes.
    await client.post("/api/mail/contacts", json={"name": "Kate Lee", "addr": "kate@example.org"}, headers=H(u))
    r = await client.post(url, json={"key": fact["key"]}, headers=H(u))
    assert await numbers() == [("Kate", ["0400 000 123"])]
    await client.delete(f"/api/mail/facts/{r.json()['id']}", headers=H(u))
    assert await numbers() == [("Kate", [])]


async def test_a_file_is_offered_and_nothing_is_from_spam(client, db):  # noqa: F811
    u = await mk_user(db, "file")
    account = await mk_account(db, u, email=ME)
    files = [{"part": 1, "name": "Plan.pdf", "mime": "application/pdf", "size": 9}, {"part": 2, "name": "invite.ics", "mime": "text/calendar", "size": 9}]
    m = await put(db, account, attachments=files)
    assert [(f["kind"], f["words"]) for f in await _facts(client, u, m)] == [("file", "Plan.pdf")]
    junk = await put(db, account, "spam", attachments=files)
    assert await _facts(client, u, junk) == []


# ---- "Stop these"


def test_what_a_list_accepts():
    found = stop.ways("<mailto:leave@n.example?subject=Off&body=please>, <https://n.example/u?x=1>, <http://n.example/plain>")
    assert found == {"mailto": "mailto:leave@n.example?subject=Off&body=please", "https": "https://n.example/u?x=1"}
    assert stop.as_letter(found["mailto"]) == {"to": "leave@n.example", "subject": "Off", "text": "please"}
    # Never more than one address, whatever they put in there.
    assert stop.as_letter("mailto:a@n.example,b@n.example") is None and stop.as_letter("mailto:a@n.example?cc=b@n.example")["to"] == "a@n.example"


@pytest.fixture
def asked(monkeypatch):
    out: list[dict] = []

    async def fetch(method, url, **kw):
        out.append({"method": method, "url": url, **kw})
        return httpx.Response(404 if "broken" in url else 200)

    monkeypatch.setattr(stop, "safe_fetch", fetch)
    return out


async def _news(db, account, addr="news@paper.example", role="inbox", **kw):  # noqa: F811
    return await put(db, account, role, frm=addr, name="The Paper", subject="This week", bulk=True, **{"unsubscribe": "<https://p.example/u>", "unsubscribe_post": True, **kw})


async def test_stop_these_asks_once_and_puts_them_away(client, db, asked):  # noqa: F811
    u = await mk_user(db, "stop")
    account = await mk_account(db, u, email=ME)
    await box(db, account, "archive")
    m, other = await _news(db, account), await _news(db, account)
    receipt = await put(db, account, frm="news@paper.example", subject="Your receipt", bulk=True)
    r = (await client.post(f"/api/mail/threads/{account.id}/{m.thread_key}/stop", headers=H(u))).json()
    assert r["way"] == "done" and {t["key"] for t in r["put_away"]} == {m.thread_key, other.thread_key}
    assert [(a["method"], a["url"], a["content"]) for a in asked] == [("POST", "https://p.example/u", "List-Unsubscribe=One-Click")]
    assert [f["kind"] for f in (await inbox(client, u))["folded"]] == ["receipt"] and receipt
    # They go on anyway: straight to the Archive. Their receipts still come.
    folder = await box(db, account, "inbox")
    late, bill = await _news(db, account), await put(db, account, frm="news@paper.example", subject="Your receipt", bulk=True)
    from app.mail import rules

    assert await rules.put_away_stopped(db, u.id, folder, [late, bill]) == {late.id}
    await db.commit()
    await client.post("/api/mail/senders/keep", json={"addr": "news@paper.example"}, headers=H(u))
    assert (await db.scalar(select(MailSender.stopped_at).where(MailSender.addr == "news@paper.example"))) is None


async def test_a_list_that_wants_an_email_gets_one_you_send(client, db, asked):  # noqa: F811
    u = await mk_user(db, "letter")
    account = await mk_account(db, u, email=ME)
    m = await _news(db, account, unsubscribe="<mailto:leave@p.example>")
    r = (await client.post(f"/api/mail/threads/{account.id}/{m.thread_key}/stop", headers=H(u))).json()
    assert r["way"] == "mail" and r["letter"]["to"] == "leave@p.example"
    assert asked == [] and await db.scalar(select(MailOutbox.id)) is None


async def test_a_list_with_only_a_page_gives_you_the_link(client, db, asked, monkeypatch):  # noqa: F811
    async def nothing(*_):
        return None

    monkeypatch.setattr("app.mail.sorted_router._raw", nothing)
    u = await mk_user(db, "link")
    account = await mk_account(db, u, email=ME)
    m = await _news(db, account, unsubscribe_post=False)
    r = (await client.post(f"/api/mail/threads/{account.id}/{m.thread_key}/stop", headers=H(u))).json()
    assert (r["way"], r["host"]) == ("link", "p.example") and asked == []
    broken = await _news(db, account, "news@broken.example", unsubscribe="<https://broken.example/u>")
    assert (await client.post(f"/api/mail/threads/{account.id}/{broken.thread_key}/stop", headers=H(u))).json()["way"] == "link"


async def test_nothing_is_ever_sent_to_a_spammer(client, db, asked):  # noqa: F811
    u = await mk_user(db, "spam")
    account = await mk_account(db, u, email=ME)
    m = await _news(db, account, role="spam")
    url = f"/api/mail/threads/{account.id}/{m.thread_key}"
    assert (await client.get(url, headers=H(u))).json()["can_stop"] is False
    assert (await client.post(f"{url}/stop", headers=H(u))).status_code == 409 and asked == []


# ---- the buttons on a notification


async def test_done_and_later_from_the_notification(client, db):  # noqa: F811
    u, other = await mk_user(db, "push"), await mk_user(db, "else")
    account = await mk_account(db, u, email=ME)
    await box(db, account, "archive")
    m = await put(db, account)
    target = f"{account.id}/{m.thread_key}"
    with pytest.raises(actions.ActionRefused):
        await actions.perform(db, actions.sign(other, "mail_done", target))
    assert await actions.perform(db, actions.sign(u, "mail_later", target)) == "Back tomorrow at 8 am"
    row = await db.get(MailSnooze, (account.id, m.thread_key), populate_existing=True)
    assert row.until > datetime.now(timezone.utc)
    assert await actions.perform(db, actions.sign(u, "mail_done", target)) == "Put away"
    got = await db.get(MailMessage, m.id, populate_existing=True)
    assert got.seen and got.folder_id == (await box(db, account, "archive")).id
    # Reply only opens the app. Its key can do nothing here.
    with pytest.raises(actions.ActionRefused):
        await actions.perform(db, actions.sign(u, "mail_reply", target))


async def test_only_people_make_a_sound(db, monkeypatch):  # noqa: F811
    told: list[str] = []

    async def fake(**kw):
        told.append(kw["body"])

    monkeypatch.setattr(worker, "notify_user", fake)
    u = await mk_user(db, "sound")
    account = await mk_account(db, u, email=ME)
    now = timedelta(minutes=1)
    all_of_them = [
        await put(db, account, subject="From Kate", ago=now),
        await put(db, account, frm="no-reply@bank.example", subject="Sign-in code", ago=now),
        await put(db, account, frm="news@paper.example", subject="News", bulk=True, ago=now),
        await put(db, account, frm="no-reply@shop.example", subject="Your receipt", ago=now),
    ]
    await worker._announce(account.id, all_of_them)
    assert told == ["From Kate"]
    for choice, want in (("all", ["From Kate", "Sign-in code"]), ("none", [])):
        told.clear()
        account.notify_about = choice
        await db.commit()
        await worker._announce(account.id, all_of_them)
        assert told == want


# ---- ready answers


def test_a_start_for_an_answer():
    assert len(sorting.starters("Hi!\nCan you come on Saturday?")) == 3 and sorting.starters("Could you send the form back?")[0] == "Yes, I will."
    assert sorting.starters("Does 12:30 suit you?") == [] and sorting.starters("Is it alright if we come at 3?")[0] == "Yes, that works for me."
    assert sorting.starters("What time suits you?") == [] and sorting.starters("Can you come? And will you bring Tom?") == []


def test_ready_answers_hold_no_links():
    said = '{"needs_reply": true, "summary": "x", "answers": ["Yes, see you then.", "Pay at https://bad.example", 7, "Yes, see you then.", "No, sorry."]}'
    assert triage.read_starters(said) == ["Yes, see you then.", "No, sorry."]
    assert triage.read_starters('{"needs_reply": false, "answers": ["Yes"]}') == [] and triage.read_starters("nonsense") == []


# ---- where an answer came from


def test_an_answer_always_shows_its_emails():
    read = [MailMessage(account_id=uuid.uuid4(), thread_key=f"t{n}", subject=f"S{n}", from_name="Kate", from_addr="kate@example.org", sent_at=datetime.now(timezone.utc)) for n in range(4)]
    words, rows = router._with_sources("On Friday.\n\nEmails: 3, 1, 99", read)
    assert words == "On Friday." and [r["key"] for r in rows] == ["t2", "t0"] and rows[0]["cited"]
    words, rows = router._with_sources("On Friday.", read)
    assert words == "On Friday." and len(rows) == 4 and not rows[0]["cited"]
    assert router._with_sources("Nothing about that.\nEmails: none", [])[1] == []
