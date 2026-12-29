"""A made-up trip, event and friend for e2e_alice and e2e_bob, for together.spec.ts.

Piped into a stack's backend container (``python - setup`` / ``python - remove``); prints
``E2E_RESULT {ids}``. The mailboxes' server doesn't exist, so nothing is ever fetched or sent.
Every row is found again by its mailbox, name or id prefix, so a second run starts over.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import sys
import uuid
from datetime import datetime, time, timedelta, timezone

from sqlalchemy import delete, select

import app.db_models  # noqa: F401 — every mapper
from app.auth.models import User
from app.auth.utils import encrypt_secret
from app.calendars.models import CalAttendee, CalCalendar, CalEvent
from app.database import SessionLocal
from app.files.models import ResourceGrant, UserFile
from app.items import service as items
from app.items.registry import get_spec
from app.links.models import EntityLink
from app.mail.models import MailAccount, MailFolder, MailMessage
from app.maps.models import MapPlace
from app.notes.models import Note, NoteMember
from app.together.models import TogetherNo

TAG = "tg-"
BOX = "together.%s@example.com"
NOW = datetime.now(timezone.utc)
TODAY = NOW.date()
START, END = TODAY + timedelta(days=12), TODAY + timedelta(days=19)
CLASS = START + timedelta(days=2)

EVENTS = [
    ("class", "Cooking class at Paon Kitchen", "Paon Kitchen, Ubud", CLASS, 2, 4),
    ("farewell", "Bali packing night with Sam Okafor", "", START - timedelta(days=2), 9, 2),
    ("dentist", "Dentist", "Main St", TODAY + timedelta(days=5), 1, 1),
]


def said(d) -> str:  # noqa: ANN001
    return f"{d.day} {d:%B} {d.year}"


async def put(db, user: User, kind: str, key: str, rows: list[dict]) -> uuid.UUID:
    """These rows in the person's one file of an app, others left alone."""
    await items.install(db, user, kind)
    had = await items.primary_file(db, user, kind)
    if had is None:
        row, doc = await items.create_item(db, user, kind)
    else:
        row, doc = had
    data = dict(doc.data)
    data[key] = [x for x in data.get(key) or [] if not str(x.get("id", "")).startswith(TAG)] + rows
    doc.data = get_spec(kind).validate(data)
    doc.revision += 1
    await db.flush()
    return row.id


async def clear(db, people: list[User]) -> None:
    ids = [u.id for u in people]
    await db.execute(delete(MailAccount).where(MailAccount.email.in_([BOX % "alice", BOX % "bob"])))
    await db.execute(delete(TogetherNo).where(TogetherNo.user_id.in_(ids)))
    await db.execute(delete(EntityLink).where(EntityLink.created_by.in_(ids)))
    await db.execute(delete(CalEvent).where(CalEvent.created_by.in_(ids), CalEvent.title.in_([e[1] for e in EVENTS])))
    await db.execute(delete(Note).where(Note.owner_id.in_(ids), Note.import_ref.like(f"{TAG}%")))
    await db.execute(delete(MapPlace).where(MapPlace.user_id.in_(ids), MapPlace.name.in_(["Warung Biah Biah", "Tegallalang rice terraces"])))
    await db.execute(delete(UserFile).where(UserFile.user_id.in_(ids), UserFile.storage_path.like(f"%/{TAG}%")))
    for u in people:
        for kind, key in (("trip", "trips"), ("contacts", "contacts"), ("tasks", "tasks"), ("budget", "transactions")):
            if await items.primary_file(db, u, kind) is not None:
                await put(db, u, kind, key, [])


def trip(alice: User, bob: User) -> list[dict]:
    d = lambda n: (START + timedelta(days=n)).isoformat()  # noqa: E731
    return [
        {
            "id": f"{TAG}bali", "title": "Bali trip", "emoji": "🌴", "color": "#3E8E7E", "status": "booked", "start": START.isoformat(), "end": END.isoformat(), "home_currency": "AUD",
            "travellers": [{"id": "t1", "name": "Alice", "user_id": str(alice.id)}, {"id": "t2", "name": "Bob", "user_id": str(bob.id)}, {"id": "t3", "name": "Sam Okafor", "contact_id": f"{TAG}sam"}],
            "destinations": [{"id": "d1", "name": "Ubud", "country": "Indonesia", "lat": -8.5069, "lng": 115.2625, "tz": "Asia/Makassar"}],
            "bookings": [
                {"id": "b1", "type": "flight", "title": "Brisbane to Denpasar", "provider": "Garuda", "confirmation": "GA7L9Q", "start": f"{d(0)}T09:40", "end": f"{d(0)}T14:20", "start_tz": "Australia/Brisbane", "end_tz": "Asia/Makassar", "cost_minor": 92000, "currency": "AUD"},
                {"id": "b2", "type": "stay", "title": "Alang Villas", "provider": "Alang Villas", "confirmation": "QX7K2P", "start": f"{d(0)}T15:00", "end": f"{d(7)}T11:00", "start_tz": "Asia/Makassar", "end_tz": "Asia/Makassar", "address": "Jalan Raya Sanggingan, Ubud", "cost_minor": 118000, "currency": "AUD"},
            ],
            "days": [{"date": d(1), "title": "Slow day", "items": [{"id": "i1", "time": "08:30", "type": "activity", "title": "Walk the Campuhan ridge", "place": "Ubud"}]}],
            "packing": [{"id": "p1", "name": "Passport", "essential": True, "checked": True}, {"id": "p2", "name": "Mosquito spray"}, {"id": "p3", "name": "Swimmers"}, {"id": "p4", "name": "Power adapter"}],
            "documents": [{"id": "x1", "type": "visa", "title": "Visa on arrival", "status": "todo"}],
        },
        {
            "id": f"{TAG}lisbon", "title": "Lisbon", "emoji": "🇵🇹", "status": "done", "start": (TODAY - timedelta(days=80)).isoformat(), "end": (TODAY - timedelta(days=73)).isoformat(), "home_currency": "AUD",
            "destinations": [{"id": "d1", "name": "Lisbon", "country": "Portugal", "lat": 38.72, "lng": -9.14}],
        },
    ]


async def mailbox(db, user: User, email: str, rows: list[tuple]) -> None:
    box = MailAccount(
        user_id=user.id, email=email, display_name=user.username, imap_host="mail.invalid", imap_port=993, imap_security="ssl", smtp_host="mail.invalid", smtp_port=465,
        smtp_security="ssl", username=email, secret_encrypted=encrypt_secret("not-a-real-password"), status="ok", notify_about="none",
    )
    db.add(box)
    await db.flush()
    inbox = MailFolder(account_id=box.id, path="INBOX", name="Inbox", role="inbox")
    db.add(inbox)
    await db.flush()
    for uid, (days, who, addr, subject, words, *news) in enumerate(rows, start=1):
        key = hashlib.sha1(f"{email}{uid}".encode()).hexdigest()  # noqa: S324 — a conversation key, as mail makes them
        db.add(MailMessage(
            account_id=box.id, folder_id=inbox.id, uid=uid, thread_key=key, message_id=f"<{key}@demo.invalid>", subject=subject, from_name=who, from_addr=addr,
            to_addrs=[{"name": user.username, "addr": email}], cc_addrs=[], sent_at=NOW - timedelta(days=days), snippet=words[:200], body_text=words, body_html="",
            attachments=[], triaged=True, seen=True, unsubscribe="https://news.invalid/u" if news else "",
        ))


async def setup(db, alice: User, bob: User) -> dict:
    sam = {
        "id": f"{TAG}sam", "first": "Sam", "last": "Okafor", "emails": [{"label": "home", "value": "sam.okafor@example.com"}], "phones": [{"label": "mobile", "value": "0400 000 111"}],
        "birthday": f"1988-{(TODAY + timedelta(days=9)):%m-%d}",
    }
    contacts = await put(db, alice, "contacts", "contacts", [sam])
    trips = await put(db, alice, "trip", "trips", trip(alice, bob))
    if await db.scalar(select(ResourceGrant).where(ResourceGrant.resource_id == trips, ResourceGrant.grantee_user_id == bob.id)) is None:
        db.add(ResourceGrant(resource_type="file", resource_id=trips, grantee_user_id=bob.id, granted_by_user_id=alice.id))
    made = NOW.isoformat()
    task = lambda n, title, due, **k: {"id": f"{TAG}{n}", "title": title, "due": (TODAY + timedelta(days=due)).isoformat() if due is not None else None, "created_at": made, **k}  # noqa: E731
    await put(db, alice, "tasks", "tasks", [
        task(1, "Bali: buy travel insurance", 2), task(2, "Exchange money for Bali", 10), task(3, "Ask Lou to feed the cat while we're in Bali", 9), task(4, "Bali: book the driver", None, done=True),
        task(5, "Renew the car registration", 6), task(6, "Give Sam Okafor the ladder back", 4),
    ])
    pay = lambda n, days, cents, payee: {"id": f"{TAG}{n}", "date": (TODAY - timedelta(days=days)).isoformat(), "amount_cents": -cents, "payee": payee}  # noqa: E731
    await put(db, alice, "budget", "transactions", [pay(1, 20, 92000, "Garuda Indonesia"), pay(2, 18, 118000, "Alang Villas Ubud"), pay(3, 3, 6420, "Woolworths")])
    await mailbox(db, alice, BOX % "alice", [
        (20, "Garuda Indonesia", "tickets@garuda.example.com", "Your e-ticket receipt", f"Booking reference GA7L9Q. Brisbane to Denpasar on {said(START)}, departing 9:40 am."),
        (18, "Alang Villas", "stay@alang.example.com", "Reservation QX7K2P confirmed", f"We look forward to welcoming you on {said(START)}. Check-in is from 3 pm."),
        (6, "Ketut", "ketut@drivers.example.com", "Airport pick-up confirmed", f"I will meet you at arrivals on {said(START)} and take you to Ubud. Your booking is confirmed."),
        (5, "Paon Kitchen", "hello@paon.example.com", "Cooking class booking confirmed", f"You are booked at Paon Kitchen, Ubud on {said(CLASS)} at 10 am. Come hungry."),
        (4, "Lou Hart", "lou.hart@example.com", "Bali tips", "You have to try the babi guling near the palace, and skip the monkey forest on a weekend."),
        (3, "Sam Okafor", "sam.okafor@example.com", "Re: Saturday football", "Works for us. We can take Leo and bring him back after."),
        (2, "Fly Deals", "deals@flydeals.example.com", "Bali from $399 return", f"Ubud, Seminyak and more. Travel from {said(START)}.", True),
        (1, "Northside Energy", "billing@northside.example.com", "Your bill is ready", "$182.40 is due next week."),
    ])
    await mailbox(db, bob, BOX % "bob", [
        (7, "Ubud Yoga House", "hello@yoga.example.com", "Booking confirmed: morning yoga in Ubud", f"See you on {said(START + timedelta(days=1))} at 7 am."),
    ])
    cal = await db.scalar(select(CalCalendar).where(CalCalendar.owner_id == alice.id).limit(1))
    if cal is None:
        from app.calendars.core import ensure_personal

        cal = await ensure_personal(db, alice)
    ids: dict[str, str] = {}
    for key, title, where, day, hour, hours in EVENTS:
        at = datetime.combine(day, time(hour), tzinfo=timezone.utc)
        ev = CalEvent(calendar_id=cal.id, created_by=alice.id, title=title, location=where, start_at=at, end_at=at + timedelta(hours=hours))
        db.add(ev)
        await db.flush()
        ids[key] = str(ev.id)
        if key == "class":
            db.add(CalAttendee(event_id=ev.id, user_id=bob.id, invited_by=alice.id))
    for n, owner, title, body, with_bob in (
        (1, alice, "Bali: what to eat", "Babi guling, nasi campur, gado gado.", True), (2, alice, "Bali presents for Bob", "The carved chess set.", False), (3, alice, "Wifi at home", "On the fridge.", False),
        (4, bob, "Bali playlist", "Songs for the plane.", False),
    ):
        note = Note(owner_id=owner.id, title=title, body_text=body, search_text=f"{title}\n{body}", import_ref=f"{TAG}{n}")
        db.add(note)
        await db.flush()
        if with_bob:
            db.add(NoteMember(note_id=note.id, user_id=bob.id))
    for name in ("Bali travel insurance.pdf", "Ubud walking map.pdf", "Tax return 2026.pdf"):
        fid = uuid.uuid4()
        db.add(UserFile(id=fid, user_id=alice.id, filename=name, original_filename=name, mime_type="application/pdf", size_bytes=2048, storage_path=f"{alice.id}/{TAG}{fid}.pdf"))
    for name, lat, lon in (("Warung Biah Biah", -8.5095, 115.2630), ("Tegallalang rice terraces", -8.4312, 115.2793)):
        db.add(MapPlace(user_id=alice.id, kind="favourite", name=name, address="Ubud, Bali", lat=lat, lon=lon))
    return {"trip": f"{trips}:{TAG}bali", "contact": f"{contacts}:{TAG}sam", "event": ids["class"]}


async def main() -> None:
    async with SessionLocal() as db:
        alice, bob = [await db.scalar(select(User).where(User.username == u)) for u in ("e2e_alice", "e2e_bob")]
        await clear(db, [alice, bob])
        out = {} if "remove" in sys.argv[1:] else await setup(db, alice, bob)
        await db.commit()
        print("E2E_RESULT " + json.dumps(out))


asyncio.run(main())
