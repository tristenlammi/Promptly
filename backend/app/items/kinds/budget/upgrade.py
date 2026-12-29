"""Bringing a budget up to the one number: older files (version 1), and the
steps every save takes (a payday that passed, who added what)."""
from __future__ import annotations

import copy
import statistics
from datetime import date, timedelta

from app.items.kinds.budget import logic, money, subscriptions

_RHYTHM = (("weekly", 6, 8), ("fortnightly", 12, 16), ("monthly", 27, 34))


def guess_pays(data: dict, today: date) -> list[dict]:
    """The regular pays in what came in: the same payer, on a rhythm, at
    least twice and lately. Never a guess from one payment."""
    cats = logic.cat_index(data)
    off = logic.excluded_accounts(data) | {a["id"] for a in data.get("accounts", []) if a.get("type") == "saver"}
    since = (today - timedelta(days=200)).isoformat()
    by: dict[str, dict[str, int]] = {}
    names: dict[str, str] = {}
    for t in data.get("transactions", []):
        if t["date"] < since or t["date"] > today.isoformat() or t["amount_cents"] < 20_000 or not logic.counts(t, off) or t.get("splits"):
            continue
        c = cats.get(t.get("category_id") or "")
        if c is not None and c["kind"] != "income":
            continue
        k = logic.merchant_key(t.get("payee") or t.get("description") or "")
        if not k:
            continue
        by.setdefault(k, {})
        by[k][t["date"]] = by[k].get(t["date"], 0) + t["amount_cents"]
        names[k] = t.get("payee") or "Pay"
    found = []
    for k, days in by.items():
        ds = sorted(days)
        if len(ds) < 2:
            continue
        gaps = [(logic.parse_day(b) - logic.parse_day(a)).days for a, b in zip(ds, ds[1:])][-6:]
        rhythm = next((n for n, lo, hi in _RHYTHM if sum(lo <= g <= hi for g in gaps) >= 0.7 * len(gaps)), None)
        if rhythm is None:
            continue
        step = {"weekly": 7, "fortnightly": 14, "monthly": 31}[rhythm]
        last = logic.parse_day(ds[-1])
        if (today - last).days > step * 1.6:
            continue  # it stopped
        cents = int(statistics.median([days[d] for d in ds[-4:]]))
        dom = [logic.parse_day(d) for d in ds[-4:]]
        day = None
        if rhythm == "monthly":
            if len(dom) >= 3 and all(money._last_workday(d.year, d.month) == d for d in dom):
                rhythm = "last_workday"
            else:
                day = max(d.day for d in dom)  # one that fell on a weekend came earlier
        nxt = money.payday_after({"next": last.isoformat(), "frequency": rhythm, "day": day}, last)
        found.append({"id": "", "name": names[k][:60], "amount_cents": cents, "frequency": rhythm, "next": (nxt or last).isoformat(), "day": day, "match": k})
    found.sort(key=lambda p: -p["amount_cents"] * money.PER_YEAR[p["frequency"]])
    found = [p for p in found if p["amount_cents"] * money.PER_YEAR[p["frequency"]] * 10 >= found[0]["amount_cents"] * money.PER_YEAR[found[0]["frequency"]]][:4]
    for i, p in enumerate(found):
        p["id"] = f"pay{i + 1}"
    return found


def sure_bill(s: dict) -> bool:
    """A found charge an older budget counted, that needs no asking: a known
    biller, or the same amount every time."""
    if s.get("user_status") or s.get("source") == "manual" or s.get("status") == "maybe_cancelled":
        return False
    return subscriptions.known(s.get("merchant") or "") or (not s.get("variable") and not s.get("price_change") and s.get("confidence", 0) >= 0.75)


def migrate(data: dict, version: int) -> dict:
    """Version 1 → 2. Adds; takes nothing away."""
    if version >= 2:
        return data
    from app.items.spec import text_now

    today = text_now().date()
    s = data.setdefault("settings", {})
    for x in data.get("subscriptions") or []:
        if sure_bill(x):
            x["user_status"] = "confirmed"
        if x.get("source") == "manual" and x.get("next_due") and not x.get("due_day"):
            x["due_day"] = logic.parse_day(x["next_due"]).day
    if not data.get("pays"):
        pays = guess_pays(data, today)
        if pays:
            # The rhythm and day they'd set themselves win over what the bank shows.
            if len(pays) == 1 and s.get("next_payday") and s.get("pay_frequency") in ("weekly", "fortnightly", "monthly"):
                pays[0].update(frequency=s["pay_frequency"], next=s["next_payday"], day=None)
            data["pays"] = pays
            s["pay_guess"] = True
    return data


def on_save(before: dict, after: dict, user_id: str | None, today: date) -> None:
    """Every save: a payday that passed is stepped over as things stood
    *before* the change (so a bill added today doesn't rewrite the last pay),
    and new purchases say who added them."""
    old = {t["id"]: t.get("added_by", "") for t in before.get("transactions") or []}
    for t in after.get("transactions") or []:
        if t["id"] in old:
            if old[t["id"]]:
                t["added_by"] = old[t["id"]]
            else:
                t.pop("added_by", None)
        elif t.get("source", "manual") == "manual" and user_id:
            t["added_by"] = user_id
        else:
            t.pop("added_by", None)
    if before.get("pays") and (before.get("money") or {}).get("start") and after.get("money") == before.get("money"):
        stepped = {**before, "money": copy.deepcopy(before["money"]), "goals": copy.deepcopy(before.get("goals") or []), "pays": copy.deepcopy(before["pays"])}
        if money.settle(stepped, today):
            after["money"] = stepped["money"]
            was = {g["id"]: g for g in before.get("goals") or []}
            now = {g["id"]: g for g in stepped["goals"]}
            for g in after.get("goals") or []:
                a, b = was.get(g["id"]), now.get(g["id"])
                if a and b:
                    g["saved_cents"] = max(0, g.get("saved_cents", 0) + b["saved_cents"] - a["saved_cents"])
                    g["put_cents"] = b["put_cents"] + g.get("put_cents", 0) - a.get("put_cents", 0)
            learnt = {p["id"]: p.get("match", "") for p in stepped["pays"]}
            for p in after.get("pays") or []:
                p["match"] = p.get("match") or learnt.get(p["id"], "")
    if after.get("pays"):
        money.settle(after, today)
