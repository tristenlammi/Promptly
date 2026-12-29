"""What the rest of Promptly shows of a budget: Today and its brief, the
phone's widget, the calendar, "what's on this week", voice, and what the chat
beside the page is told. The number comes from ``money``, always as it is."""
from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta
from typing import Any

from app.items.kinds.budget import logic, money

BILL_DAYS = 7


def bills_between(data: dict, start: date, end: date, today: date | None = None) -> list[dict]:
    """Bills falling in [start, end): paid ones on the day, and for the
    amount, they were paid."""
    b = money.Book.read(data, today or start, start - timedelta(days=60))
    return [{"id": x.bill["id"], "name": x.bill.get("name") or "Bill", "day": x.day, "cents": x.cents, "paid": bool(x.paid),
             "variable": bool(x.bill.get("variable")) and not x.paid, "cadence": x.bill.get("cadence") or "monthly", "kind": x.bill.get("kind") or "bill"}
            for x in money._bills_between(b, start, end, set())]


def section(file_id: uuid.UUID, data: dict, today: date) -> dict | None:
    """Today's card (and the widget's). None = nothing to show yet."""
    from app.today.hub import item_url

    if not (data.get("pays") or data.get("transactions") or data.get("subscriptions")):
        return None
    cur = (data.get("settings") or {}).get("currency") or "AUD"
    n = money.free_to_spend(data, today)
    bills = [
        {"name": x["name"], "date": x["day"].isoformat(), "amount": logic.fmt(x["cents"], cur), "kind": x["kind"]}
        for x in bills_between(data, today, today + timedelta(days=BILL_DAYS + 1), today)
        if not x["paid"]
    ]
    out: dict[str, Any] = {
        "file_id": str(file_id), "url": item_url("budget", file_id), "ok": n["ok"], "say": n["say"], "bills": bills[:6],
        "overspent": _limits(data, today, cur),
        # What the phone's widget read before there was one number.
        "label": "Free to spend", "budgeted": None, "pct": None, "projected_over": None,
    }
    if not n["ok"]:
        return {**out, "needs": n["needs"], "left": None, "over": False}
    return {
        **out,
        "needs": None,
        "free": n["free_text"], "left": f"-{n['free_text']}" if n["over"] else n["free_text"], "over": n["over"],
        "a_day": n["per_day_text"] if n["per_day_cents"] >= 100 else None, "payday": n["payday"], "payday_text": n["payday_text"], "late": n["late"],
        "gone": n["gone"], "length": n["length"], "days_left": n["days"], "spent": money.exact(n["spent_cents"], cur),
        "today_is_payday": n["start"] == today.isoformat() and bool(n["starts"]),
        "help": n["help"]["text"] if n.get("help") else None,
    }


def _limits(data: dict, today: date, cur: str) -> list[dict]:
    """Kinds past the limit somebody put on them."""
    if not any(c.get("budget_cents") for c in data.get("categories") or []) and not data.get("months"):
        return []
    t = logic.budget_table(data, logic.month_of(today.isoformat(), (data.get("settings") or {}).get("month_start_day", 1)))
    return [{"name": o["name"], "by": logic.fmt(-o["available"], cur)} for o in t["overspent"]][:4]


async def owner_today(db: Any, row: Any) -> date:
    """The owner's day: everyone in one budget sees the same number."""
    from app.auth.models import User
    from app.items import service

    return datetime.now(service.zone_for(await db.get(User, row.user_id))).date()


async def describe(db: Any, user: Any, file_id: uuid.UUID) -> str:
    """The open budget in a few lines, for the chat beside it. Only for
    somebody who's in it (``service.load`` checks). The number and how it was
    made; purchases are looked up when a question needs them (``my_money``)."""
    from app.items import service

    row, doc, _access = await service.load(db, user, file_id, need="edit")
    today = await owner_today(db, row)
    cur = doc.data["settings"].get("currency") or "AUD"
    n = money.free_to_spend(doc.data, today)
    lines = [f"The budget they have open. {n['say']}"]
    if n["ok"]:
        lines.append("How it was made: " + "; ".join(f"{x['label']} {money.exact(x['cents'], cur)}" for x in n["lines"]) + ".")
    return "\n".join(lines)
