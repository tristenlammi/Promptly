"""One person with a made-up day, for brief.spec.ts and its pictures.

Piped into the backend container: ``python - <day>`` makes ``e2e_brief`` anew with
that day and prints how to sign in; ``python - remove`` takes them away;
``python - asked`` tells whether a model was asked. Whatever
the time really is, it is eight in the morning for them (or the evening, for some):
their time zone is chosen for it. The mailbox's server doesn't exist, and the way
there and the weather are only put in the cache, so nothing is asked of anybody.
"""
from __future__ import annotations

import asyncio
import json
import sys
import uuid
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import delete, select

import app.db_models  # noqa: F401
from app.auth.models import User
from app.auth.utils import create_refresh_token, encrypt_secret, hash_password
from app.calendars import service as calendar
from app.database import SessionLocal
from app.files.system_folders import seed_system_folders
from app.items import service
from app.items.registry import get_spec
from app.models_config.models import ModelProvider
from app.redis_client import redis

NAME = "e2e_brief"
EMAIL = "brief.e2e@example.com"
HOME = (-27.4, 153.0)

DAYS = {
    # hour: what it says on their clock now
    "clash": {
        "hour": 8,
        "events": [("Standup", 9, 9.25, ""), ("Dentist", 11, 11.75, "12 Harbour St"), ("Call with Sam", 11.25, 12, ""), ("School pick-up", 15, 15.5, ""), ("Book club", 19.5, 21, "")],
        "late": [("Renew the rego", 1)], "mail": [("Kate Lin", "kate@example.com", 2, "Are you coming on Saturday?")], "drive": {"12 Harbour St": 25},
        "contacts": [{"full_name": "Kate Lin", "emails": [{"label": "home", "value": "kate@example.com"}]}],
    },
    "quiet": {"hour": 8, "events": [("Parent-teacher talk", 15, 15.5, "Hilltop School")], "drive": {"Hilltop School": 22}},
    "present": {"hour": 8, "events": [("Dentist", 10, 11, "")], "contacts": [{"full_name": "Kate Lin", "favorite": True, "birthday": 3}]},
    "sick": {"hour": 8, "whole": ["Sick day"], "events": [("Standup", 9, 9.25, "")], "late": [("Renew the rego", 3), ("Fix the gate", 2), ("Book the car in", 1)], "bills": [("Origin", 182.4, 0)]},
    "evening": {"hour": 20, "events": [("Dentist", 10, 11, "")], "due": ["Call the plumber"], "tomorrow": [("Standup", 9, 9.25), ("Review", 11, 12), ("School pick-up", 15, 15.5)]},
    "lie": {"hour": 8, "events": [("Dentist", 10, 11, ""), ("Call with Sam", 14, 15, "")], "due": ["Tell a lie, for the test"]},
    "said": {"hour": 8, "events": [("Dentist", 10, 11, ""), ("Call with Sam", 14, 15, "")], "due": ["Call the bank"]},
}


async def act(db, user, kind: str, name: str, args: dict):
    row, _ = await service.open_app(db, user, kind)
    await db.commit()
    row, doc, _ = await service.load(db, user, row.id, need="edit", lock=True)
    spec, data = get_spec(kind), json.loads(json.dumps(doc.data))
    await service.run_action(service.make_context(db, user, row.id, spec), spec, data, name, args)
    await service.save_data(db, user, row, doc, data, base_revision=None)
    await db.commit()


async def mailbox(db, user, rows, now):
    from app.mail.models import MailAccount, MailFolder, MailMessage

    account = MailAccount(
        user_id=user.id, email=EMAIL, display_name="Ann", imap_host="mail.invalid", imap_port=993, imap_security="ssl", smtp_host="mail.invalid",
        smtp_port=465, smtp_security="ssl", username=EMAIL, secret_encrypted=encrypt_secret("not-a-real-password"), status="ok", notify_about="none",
    )
    db.add(account)
    await db.flush()
    inbox = MailFolder(account_id=account.id, path="INBOX", name="Inbox", role="inbox")
    db.add(inbox)
    await db.flush()
    for uid, (who, addr, ago, words) in enumerate(rows, start=1):
        key = uuid.uuid4().hex
        db.add(MailMessage(
            account_id=account.id, folder_id=inbox.id, uid=uid, thread_key=key, message_id=f"<{key}@demo.invalid>", subject="Saturday", from_name=who, from_addr=addr,
            to_addrs=[{"name": "Ann", "addr": EMAIL}], cc_addrs=[], sent_at=now - timedelta(days=ago), snippet=words[:100], body_text=words, body_html="", attachments=[], triaged=True,
        ))
    await db.commit()


async def main() -> None:
    which = sys.argv[1]
    async with SessionLocal() as db:
        if which == "asked":  # how often a model was asked today, and why its words weren't used
            from app.today.models import TodayBrief

            row = await db.scalar(select(TodayBrief).join(User, User.id == TodayBrief.user_id).where(User.username == NAME))
            print("BRIEF " + json.dumps({"asked": row.asked if row else 0, "off": (row.said or {}).get("off") if row else None}))
            return
        # Only ever this one made-up person.
        await db.execute(delete(User).where(User.username == NAME))
        await db.commit()
        if which == "remove":
            return
        day = DAYS[which]
        now = datetime.now(timezone.utc)
        off = (day["hour"] - now.hour) % 24
        off = off - 24 if off > 14 else off
        zone = "Etc/GMT" if off == 0 else f"Etc/GMT{-off:+d}"
        tz = ZoneInfo(zone)
        today = now.astimezone(tz).date()
        provider = await db.scalar(select(ModelProvider).where(ModelProvider.name == "E2E Mock", ModelProvider.user_id.is_(None)))
        user = User(email=EMAIL, username=NAME, password_hash=hash_password(uuid.uuid4().hex), role="user")
        user.allowed_models = [m["id"] for m in provider.models] if provider else []
        user.settings = {"timezone": zone, "clock": "12h", "display_name": "Ann", "features_chosen": True, "memory_mode": "off", "suggestions_offer_closed": True}
        if provider:
            user.settings |= {"default_provider_id": str(provider.id), "default_model_id": "e2e-mock-chat"}
        db.add(user)
        await db.flush()
        await seed_system_folders(db, user)
        await db.commit()

        def at(d, h: float) -> str:
            return datetime(d.year, d.month, d.day, int(h), round((h % 1) * 60), tzinfo=tz).isoformat()

        tomorrow = today + timedelta(days=1)
        for title, a, b, place in day.get("events", []):
            await calendar.create_event(db, user, calendar.EventFields(title=title, start=at(today, a), end=at(today, b), location=place), ping_guests=False)
        for title, a, b in day.get("tomorrow", []):
            await calendar.create_event(db, user, calendar.EventFields(title=title, start=at(tomorrow, a), end=at(tomorrow, b)), ping_guests=False)
        for title in day.get("whole", []):
            await calendar.create_event(db, user, calendar.EventFields(title=title, all_day=True, start=today.isoformat(), end=today.isoformat()), ping_guests=False)
        await db.commit()
        tasks = [{"title": t, "due": today.isoformat()} for t in day.get("due", [])] + [{"title": t, "due": (today - timedelta(days=n)).isoformat()} for t, n in day.get("late", [])]
        if tasks:
            await act(db, user, "tasks", "add_tasks", {"tasks": tasks})
        for name, amount, n in day.get("bills", []):
            await act(db, user, "budget", "add_subscription", {"name": name, "amount": amount, "kind": "bill", "next_due": (today + timedelta(days=n)).isoformat()})
        for c in day.get("contacts", []):
            c = dict(c)
            if "birthday" in c:
                c["birthday"] = f"1988-{today + timedelta(days=c['birthday']):%m-%d}"
            await act(db, user, "contacts", "add_contacts", {"contacts": [c]})
        if day.get("mail"):
            await mailbox(db, user, day["mail"], now)
        if day.get("drive"):
            from app.maps.models import MapPlace

            db.add(MapPlace(user_id=user.id, kind="home", name="Home", lat=HOME[0], lon=HOME[1]))
            await db.commit()
            for place, minutes in day["drive"].items():
                trip = {"minutes": minutes, "km": 12.0, "lat": -27.45, "lon": 153.05, "name": place, "traffic": False, "adds": 0, "warning": None}
                await redis.set(f"maps:leave:{user.id}:{HOME[0]},{HOME[1]}:{place}", json.dumps(trip), ex=3600)
            await redis.set(f"weather:{HOME[0]:.1f},{HOME[1]:.1f}", json.dumps({"daily": {"weather_code": [1], "temperature_2m_max": [24], "temperature_2m_min": [16]}, "hourly": {}}), ex=3600)
        print("BRIEF " + json.dumps({"refresh": create_refresh_token(user.id, token_version=user.token_version or 0), "provider_id": str(provider.id) if provider else None}))


asyncio.run(main())
