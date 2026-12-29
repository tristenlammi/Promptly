"""Plain questions about the money, answered on the spot from the file's own
sums ("Can we afford tyres at 480?", "what did we spend on food?"). No model
is asked and nothing leaves the server; anything else gets None and the app
offers the side chat."""
from __future__ import annotations

import re
from datetime import date, timedelta

from app.items.kinds.budget import kinds, logic, money, say

_AFFORD = re.compile(r"\b(afford|buy|get|spend|pay for|enough for|room for|go for)\b", re.I)
_CAN = re.compile(r"\b(can|could|should|do) (we|i)\b|\b(afford|enough for|room for)\b", re.I)
_SPENT = re.compile(r"\b(spen[dt]|spending|go(?:ne)?|went|cost|paid)\b", re.I)
_LEFT = re.compile(r"\b(left|free|remaining|spare|to spend|(?:can|could) (?:we|i) spend|do (?:we|i) have)\b", re.I)
_BILL = re.compile(r"\b(bills?|due|rent|mortgage|subscriptions?)\b", re.I)
_SAVED = re.compile(r"\b(saved|savings?|save|goal|put aside for|got for)\b", re.I)


def _amount(q: str) -> int | None:
    m = [h for h in say._AMOUNT.finditer(q) if say._cents(h[2], h[3]) > 0]
    if not m:
        return None
    h = next((x for x in m if x[1] or x[4] or "." in x[2]), m[-1])
    return say._cents(h[2], h[3])


def _when(q: str, today: date, n: dict) -> tuple[date, date, str] | None:
    """(from, up to, words) of the time asked about: since payday, unless said."""
    s = q.lower()
    first = today.replace(day=1)
    if "last month" in s:
        a = logic.add_months_day(first, -1)
        return a, first, f"in {a.strftime('%B')}"
    if "this month" in s:
        return first, today + timedelta(days=1), "this month"
    if "last week" in s:
        a = today - timedelta(days=today.weekday() + 7)
        return a, a + timedelta(days=7), "last week"
    if "this week" in s:
        return today - timedelta(days=today.weekday()), today + timedelta(days=1), "this week"
    if "last year" in s:
        return date(today.year - 1, 1, 1), date(today.year, 1, 1), f"in {today.year - 1}"
    if "this year" in s:
        return date(today.year, 1, 1), today + timedelta(days=1), "this year"
    if "yesterday" in s:
        return today - timedelta(days=1), today, "yesterday"
    if re.search(r"\btoday\b", s):
        return today, today + timedelta(days=1), "today"
    if n.get("ok"):
        return date.fromisoformat(n["start"]), today + timedelta(days=1), "since payday"
    return first, today + timedelta(days=1), "this month"


def _topic(data: dict, q: str) -> tuple[str, str] | None:
    """What the question is about: ("kind", id) or ("shop", its name)."""
    s = " " + re.sub(r"[^a-z0-9 ]+", " ", q.lower()) + " "
    cats = [c for c in data.get("categories", []) if c["kind"] == "expense"]
    for c in sorted(cats, key=lambda c: -len(c["name"])):
        if f" {c['name'].lower()} " in s:
            return "kind", c["id"]
    shops = {(t.get("payee") or "").lower() for t in (data.get("transactions") or [])[:3000]}
    for name in sorted((x for x in shops if len(x) > 2), key=len, reverse=True):
        if f" {name} " in s:
            return "shop", name
    for word, kind in (("food", "food"), ("eating", "eating_out"), ("transport", "getting_around"), ("travel", "getting_around")):
        if f" {word} " in s:
            return "kind", kind
    k = kinds.kind_of(s, {c["id"] for c in cats})
    return ("kind", k) if k else None


def _names(rows: list[dict], cur: str) -> str:
    tot: dict[str, int] = {}
    for t in rows:
        tot[t.get("payee") or "Purchase"] = tot.get(t.get("payee") or "Purchase", 0) - t["amount_cents"]
    top = sorted(tot.items(), key=lambda x: -x[1])
    text = ", ".join(f"{n} {money.exact(c, cur)}" for n, c in top[:4])
    return text + (f" and {len(top) - 4} more" if len(top) > 4 else "")


def answer(data: dict, q: str, today: date) -> dict | None:
    """``{answer, more}`` in plain words, or None when it isn't one of these."""
    q = (q or "").strip()[:300]
    n = money.free_to_spend(data, today)
    cur = n["currency"]
    cents = _amount(q)
    s = q.lower()
    if cents and _CAN.search(q) and _AFFORD.search(q):
        a = money.can_afford(data, today, cents)
        return {"answer": a["answer"], "more": a["more"]} if a["ok"] else {"answer": a["say"], "more": ""}
    if re.search(r"\bafford\b", s):
        return {"answer": "How much is it?", "more": "Ask with the price, like “Can we afford tyres at 480?”"}
    if re.search(r"\b(payday|next pay|paid next|get paid)\b", s) and not _SPENT.search(q.replace("paid", "")):
        if not n["ok"]:
            return {"answer": n["say"], "more": ""}
        if n["late"]:
            return {"answer": n["say"], "more": ""}
        d = n["days"]
        return {"answer": f"Payday is {n['payday_text']}.", "more": f"{d} day{'s' if d != 1 else ''} to go, with {money.whole(max(0, n['free_cents']), cur)} free to spend."}
    if _SAVED.search(q):
        goals = [g for g in data.get("goals", []) if not g.get("done")]
        g = next((g for g in goals if g["name"].lower() in s), None)
        if g:
            have = logic.goal_progress(data, g)
            more = f"Of {money.exact(g['target_cents'], cur)}." if g.get("target_cents") else ""
            if g.get("each_pay_cents"):
                more = f"{more} {money.exact(g['each_pay_cents'], cur)} goes in each pay.".strip()
            return {"answer": f"{money.whole(have, cur)} saved for {g['name']}.", "more": more}
        savers = [a for a in data.get("accounts", []) if a.get("type") == "saver" and not a.get("archived") and money.saver_holds(a) == "savings"]
        linked = {g.get("account_id") for g in goals}
        total = sum(logic.goal_progress(data, g) for g in goals) + sum(a.get("balance_cents", 0) for a in savers if a["id"] not in linked)
        if not goals and not savers:
            return {"answer": "Nothing's being saved here yet.", "more": "Add something to save for under Savings."}
        names = [f"{g['name']} {money.whole(logic.goal_progress(data, g), cur)}" for g in goals] + [f"{a['name']} {money.whole(a['balance_cents'], cur)}" for a in savers if a["id"] not in linked]
        return {"answer": f"{money.whole(total, cur)} saved in all.", "more": ", ".join(names[:6])}
    if _BILL.search(q) and not _SPENT.search(q):
        found = []
        for b in data.get("subscriptions", []):
            if money.counts_as_bill(b):
                days = money.bill_days(b, today, today + timedelta(days=400))
                if days:
                    found.append((days[0], b))
        found.sort(key=lambda x: x[0])
        if not found:
            return {"answer": "There are no bills with a day here yet.", "more": "Add them under Bills."}
        hit = next(((d, b) for d, b in found if b["name"].lower() in s), None)
        d, b = hit or found[0]
        about = "about " if b.get("variable") else ""
        rest = [f"{x['name']} {money.day_words(y, today)}" for y, x in found if x is not b][:2]
        return {"answer": f"{b['name']} is {'due' if hit else 'next'}: {about}{money.exact(b['amount_cents'], cur)} {money.day_words(d, today)}.",
                "more": "" if hit or not rest else f"Then {' and '.join(rest)}."}
    topic = _topic(data, q)
    if _SPENT.search(q) and not (_LEFT.search(q) and topic is None):
        a, z, words = _when(q, today, n)  # type: ignore[misc]
        off = logic.excluded_accounts(data)
        rows = [t for t in data.get("transactions", []) if a.isoformat() <= t["date"] < z.isoformat() and logic.counts(t, off)]
        if topic and topic[0] == "shop":
            rows = [t for t in rows if (t.get("payee") or "").lower() == topic[1] and t["amount_cents"] < 0]
            total = -sum(t["amount_cents"] for t in rows)
            name = rows[0]["payee"] if rows else topic[1].title()
            return {"answer": f"{money.exact(total, cur)} at {name} {words}.", "more": f"{len(rows)} time{'s' if len(rows) != 1 else ''}." if rows else ""}
        cats = logic.cat_index(data)
        if topic:
            want = {"groceries", "eating_out", "takeaway"} if topic[1] == "food" else {topic[1]}
            total, hits = 0, []
            for t in rows:
                part = -sum(c for cid, c in logic.txn_lines(t) if cid in want)
                if part:
                    total += part
                    hits.append({"payee": t.get("payee"), "amount_cents": -part})
            label = "food" if topic[1] == "food" else cats[topic[1]]["name"].lower() if topic[1] in cats else topic[1]
            return {"answer": f"{money.exact(total, cur)} on {label} {words}.", "more": _names(hits, cur) or "Nothing yet."}
        w = money.where_it_went(data, today, a, z)
        assert w is not None
        top = ", ".join(f"{r['name']} {money.exact(r['cents'], cur)}" for r in w["kinds"][:4])
        return {"answer": f"{money.exact(w['total_cents'], cur)} {words}.", "more": (top + "." if top else "Nothing yet.") + (f" And {money.exact(w['bills_cents'], cur)} on bills." if w["bills_cents"] else "")}
    if _LEFT.search(q) or re.search(r"\bhow much\b.*\bspend\b", s):
        first, _, rest = n["say"].partition(". ")
        return {"answer": first.rstrip(".") + ("." if not first.endswith("?") else ""), "more": rest}
    return None
