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


def bills_now(data: dict, today: date) -> dict[str, dict]:
    """When each bill comes next: ``{id: {day, when}}`` (no day = they gave none)."""
    out: dict[str, dict] = {}
    for x in sorted(bills_between(data, today, today + timedelta(days=400), today), key=lambda x: x["day"]):
        if not x["paid"] and x["id"] not in out:
            out[x["id"]] = {"day": x["day"].isoformat(), "when": money.day_words(x["day"], today)}
    return out


def savings_now(data: dict, today: date, n: dict) -> list[dict]:
    """What's being saved for, and the savers at the bank that aren't a goal
    here. ``there`` = the month it's reached at what goes in each pay."""
    goals = [g for g in data.get("goals") or [] if not g.get("done")]
    out = []
    for g in goals:
        have, each, target = logic.goal_progress(data, g), g.get("each_pay_cents") or 0, g.get("target_cents") or 0
        there = None
        if n["ok"] and each > 0 and target > have:
            pays = -(-(target - have) // each)
            day = today + timedelta(days=min(36500, pays * n["length"]))
            there = f"{day.strftime('%B')} {day.year}"
        out.append({"id": g["id"], "name": g["name"], "have_cents": have, "target_cents": target, "each_pay_cents": each, "there": there, "account_id": g.get("account_id")})
    taken = {g.get("account_id") for g in goals}
    for a in data.get("accounts") or []:
        if a.get("type") == "saver" and not a.get("archived") and a["id"] not in taken:
            out.append({"id": None, "name": a["name"], "have_cents": logic.account_balance(data, a), "target_cents": 0, "each_pay_cents": 0, "there": None,
                        "account_id": a["id"], "holds": money.saver_holds(a)})
    return out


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


def looking(data: dict, ctx: Any) -> str:
    """The open budget in a few lines, for the chat beside it: the number and
    how it was made. Purchases are looked up when a question needs them."""
    cur = data["settings"].get("currency") or "AUD"
    n = money.free_to_spend(data, ctx.today)
    lines = [n["say"]]
    if n["ok"]:
        lines.append("How it was made: " + "; ".join(f"{x['label']} {money.exact(x['cents'], cur)}" for x in n["lines"]) + ".")
    lines.append("For what they spent, can they afford something, bills and savings: my_money. It gives the app's own answer.")
    return "\n".join(lines)
