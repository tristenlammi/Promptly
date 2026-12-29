"""What's free to spend until payday — the one number.

``free_to_spend(data, today)`` is the only place it is worked out. The app,
Today, the morning brief, chat, voice and the phone's widget all show what
this returns; none of them has a sum of its own.

    what was left last time
  + pay (and any other money in)
  − put aside for bills
  − into savings
  − spent since payday
  = free to spend

Everything is whole cents. When something is missing (no pay, no payday) the
answer is what's needed, never a guessed number.

**The pay period.** It runs from one payday to the next, by the pay that
comes most often. A pay that comes less often counts for its share of the
period. When the bank shows the pay, the day and the amount are the bank's:
early, late or another amount. A late pay keeps the old period going.

**Bills.** Each pay puts aside the smallest amount with which every bill of
the coming year is paid on time (:func:`_level`): all of what's due before
the next payday that isn't put aside yet, and a bit for the big ones later.
What's put aside and not used stays in ``pot_cents``. A payment that belongs
to a bill comes out of that, not out of "spent".

**Savings.** What each goal gets from this pay. With savers at the bank, the
money that really moved counts when it's more than the plan (so round-ups are
savings); money taken back out is free again, so a purchase covered from a
saver counts once. Moves between a person's own accounts are never spending.

**From pay to pay.** ``data["money"]`` holds where the current period began.
:func:`settle` moves it on after a payday (reading works without it: the
same steps are taken in memory). What was left, or overspent, carries over.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any

from app.items.kinds.budget import logic

PER_YEAR = {"weekly": 52, "fortnightly": 26, "monthly": 12, "last_workday": 12, "irregular": 0}
BILL_PER_YEAR = {"weekly": 52, "fortnightly": 26, "monthly": 12, "quarterly": 4, "yearly": 1}
# How far from the day it's meant to come a pay may land: (early, late).
_LANDS = {"weekly": (2, 4), "fortnightly": (4, 8), "monthly": (6, 14), "last_workday": (6, 14), "irregular": (6, 14)}
# …and a bill's payment from its due date.
_PAID = {"weekly": 3, "fortnightly": 5, "monthly": 11, "quarterly": 25, "yearly": 40}
_PERIOD_WORD = {"weekly": "week", "fortnightly": "fortnight", "monthly": "month", "last_workday": "month"}
_SPENDABLE = ("transactional", "credit", "cash", "other")
_BILL_SAVER = re.compile(r"\b(bills?|rent|mortgage|rego|registration|insurances?|utilities|rates|power|electricity)\b", re.I)
MAX_PERIODS = 420


# ------------------------------------------------------------------- words


def whole(cents: int, currency: str = "AUD") -> str:
    """Whole dollars, rounded down: never more than there is."""
    return logic.fmt((int(cents) // 100) * 100, currency)[:-3]


def exact(cents: int, currency: str = "AUD") -> str:
    """Dollars, with the cents only when there are any."""
    t = logic.fmt(cents, currency)
    return t[:-3] if t.endswith(".00") else t


def day_words(d: date, today: date) -> str:
    """"today", "tomorrow", "Thursday 7 January"."""
    n = (d - today).days
    if n == 0:
        return "today"
    if n == 1:
        return "tomorrow"
    if n == -1:
        return "yesterday"
    return f"{d.strftime('%A')} {d.day} {d.strftime('%B')}" + (f" {d.year}" if d.year != today.year and abs(n) > 200 else "")


# ----------------------------------------------------------------- paydays


def _last_workday(y: int, m: int) -> date:
    d = date(y + m // 12, m % 12 + 1, 1) - timedelta(days=1)
    while d.weekday() > 4:
        d -= timedelta(days=1)
    return d


def _on_day(y: int, m: int, day: int) -> date:
    return logic.add_months_day(date(y, m, 1), 0).replace(day=min(day, logic.month_range(f"{y:04d}-{m:02d}")[1].day))


def _shift(y: int, m: int, n: int) -> tuple[int, int]:
    i = y * 12 + m - 1 + n
    return i // 12, i % 12 + 1


def payday_after(pay: dict, d: date) -> date | None:
    """The first day ``pay`` is meant to come after ``d``."""
    if not pay.get("next"):
        return None
    anchor = logic.parse_day(pay["next"])
    f = pay.get("frequency", "fortnightly")
    if f == "irregular":
        return anchor if anchor > d else None
    if f in ("weekly", "fortnightly"):
        step = 7 if f == "weekly" else 14
        return d + timedelta(days=step - (d - anchor).days % step)
    for n in range(0, 3):
        y, m = _shift(d.year, d.month, n)
        x = _last_workday(y, m) if f == "last_workday" else _on_day(y, m, pay.get("day") or anchor.day)
        if x > d:
            return x
    return None  # pragma: no cover


def payday_until(pay: dict, d: date) -> date | None:
    """The last day ``pay`` was meant to come, up to and with ``d``."""
    if not pay.get("next"):
        return None
    anchor = logic.parse_day(pay["next"])
    f = pay.get("frequency", "fortnightly")
    if f == "irregular":
        return anchor if anchor <= d else None
    if f in ("weekly", "fortnightly"):
        step = 7 if f == "weekly" else 14
        return d - timedelta(days=(d - anchor).days % step)
    for n in range(0, -3, -1):
        y, m = _shift(d.year, d.month, n)
        x = _last_workday(y, m) if f == "last_workday" else _on_day(y, m, pay.get("day") or anchor.day)
        if x <= d:
            return x
    return None  # pragma: no cover


def lead_pay(pays: list[dict]) -> dict | None:
    """The pay the periods follow: the one that comes most often."""
    ok = [p for p in pays if p.get("amount_cents", 0) > 0 and p.get("next")]
    return min(ok, key=lambda p: (-PER_YEAR.get(p.get("frequency", ""), 0), pays.index(p))) if ok else None


# ------------------------------------------------------------ the file, once


def saver_holds(a: dict) -> str:
    return a.get("holds") or ("bills" if _BILL_SAVER.search(a.get("name") or "") else "savings")


def counts_as_bill(s: dict) -> bool:
    """Only a bill the person added or said yes to counts."""
    st = s.get("user_status")
    if st in ("ignored", "cancelled"):
        return False
    if s.get("source") == "manual":
        return True
    return st == "confirmed" and s.get("status") != "maybe_cancelled"


@dataclass
class Book:
    """The parts of the file the sum needs, read once."""

    data: dict
    today: date
    since: str
    cats: dict[str, dict] = field(default_factory=dict)
    savers: dict[str, dict] = field(default_factory=dict)
    not_pocket: set[str] = field(default_factory=set)
    txns: list[dict] = field(default_factory=list)
    bank_until: str = ""  # the last day the bank's own rows reach
    bills: list[dict] = field(default_factory=list)

    @classmethod
    def read(cls, data: dict, today: date, since: date) -> Book:
        b = cls(data, today, since.isoformat())
        b.cats = logic.cat_index(data)
        for a in data.get("accounts") or []:
            if a.get("type") == "saver" and not a.get("archived"):
                b.savers[a["id"]] = a
            if a.get("archived") or not a.get("on_budget", True) or a.get("type", "transactional") not in _SPENDABLE:
                b.not_pocket.add(a["id"])
        b.txns = sorted((t for t in data.get("transactions") or [] if t["date"] >= b.since), key=lambda t: (t["date"], t["id"]))
        if (data.get("up") or {}).get("connected"):
            b.bank_until = today.isoformat()
        else:
            b.bank_until = max((t["date"] for t in b.txns if t.get("source") in ("csv", "up")), default="")
        b.bills = [s for s in data.get("subscriptions") or [] if counts_as_bill(s) and s.get("amount_cents")]
        return b

    def pocket(self, t: dict) -> bool:
        """Money in or out of what the person spends from — not a move
        between their own accounts, and not inside a saver or a loan."""
        return not t.get("transfer") and t.get("account_id") not in self.not_pocket


# ------------------------------------------------------------- pay landing


def _income(t: dict, cats: dict) -> bool:
    c = cats.get(t.get("category_id") or "")
    return t["amount_cents"] > 0 and not t.get("splits") and (c is None or c["kind"] == "income")


def _looks_like(pay: dict, t: dict, cats: dict) -> int:
    """How sure ``t`` is this pay: 0 = no."""
    if not _income(t, cats):
        return 0
    amt, want = t["amount_cents"], max(1, pay["amount_cents"])
    key = logic.merchant_key(t.get("payee") or t.get("description") or "")
    if pay.get("match") and key == pay["match"] and amt * 5 >= want:
        return 4
    off = abs(amt - want) / want
    c = cats.get(t.get("category_id") or "")
    named = bool(re.search(r"\b(pay|paid|salary|wages?|payroll)\b", (t.get("payee") or "").lower())) or logic.merchant_key(pay.get("name") or "") == key != ""
    if off <= 0.02:
        return 3
    if named and off <= 0.6:
        return 3
    if off <= 0.25 and c is not None:
        return 2
    return 1 if off <= 0.12 else 0


@dataclass
class Landing:
    day: date | None  # None = it hasn't come
    cents: int = 0
    ids: list[str] = field(default_factory=list)
    bank: bool = False  # seen in the bank's rows
    seen: bool = False  # not just assumed


class Paydays:
    """Where each pay really landed."""

    def __init__(self, b: Book, pays: list[dict], reports: list[dict]):
        self.b, self.pays = b, pays
        self.reports = {(r["pay_id"], r["due"]): r for r in reports}
        self.taken: dict[str, tuple[str, str]] = {}
        self.memo: dict[tuple[str, str], Landing] = {}

    def seen(self, pay: dict, due: date) -> Landing | None:
        early, late = _LANDS[pay.get("frequency", "fortnightly")]
        lo, hi = (due - timedelta(days=early)).isoformat(), min(due + timedelta(days=late), self.b.today).isoformat()
        best: tuple | None = None
        me = (pay["id"], due.isoformat())
        for t in self.b.txns:
            if t["date"] < lo or t["date"] > hi or not self.b.pocket(t) or self.taken.get(t["id"], me) != me:
                continue
            sure = _looks_like(pay, t, self.b.cats)
            if not sure:
                continue
            # Another pay it fits better (two people paid the same day)?
            if any(p is not pay and _fits_better(p, pay, t, self.b.cats) for p in self.pays):
                continue
            rank = (sure, -abs((logic.parse_day(t["date"]) - due).days), -abs(t["amount_cents"] - pay["amount_cents"]))
            if best is None or rank > best[0]:
                best = (rank, t)
        if best is None:
            return None
        t = best[1]
        same = [t]
        if t.get("source") in ("up", "csv"):  # a pay sent in two parts the same day
            key = logic.merchant_key(t.get("payee") or "")
            same += [x for x in self.b.txns if x is not t and x["date"] == t["date"] and self.b.pocket(x) and x["id"] not in self.taken
                     and _income(x, self.b.cats) and key and key == logic.merchant_key(x.get("payee") or "")
                     and sum(1 for p in self.pays if p.get("match") == key) <= 1]
        for x in same:
            self.taken[x["id"]] = me
        return Landing(logic.parse_day(t["date"]), sum(x["amount_cents"] for x in same), [x["id"] for x in same],
                       bank=t.get("source") in ("up", "csv"), seen=True)

    def landing(self, pay: dict, due: date, _deep: bool = True) -> Landing:
        k = (pay["id"], due.isoformat())
        if k in self.memo:
            return self.memo[k]
        rep = self.reports.get(k)
        got = self.seen(pay, due)
        if got is not None:
            out = got
        elif rep and rep.get("waiting"):
            out = Landing(None)
        elif rep and rep.get("amount_cents") is not None:
            out = Landing(due, rep["amount_cents"], seen=True)
        elif _deep and self._watched(pay, due):
            out = Landing(None)
        else:
            out = Landing(due, pay["amount_cents"])
        if _deep:
            self.memo[k] = out
        return out

    def _watched(self, pay: dict, due: date) -> bool:
        """The bank showed the last one of this pay and its rows reach this
        payday — so not seeing it means it hasn't come."""
        if not self.b.bank_until or self.b.bank_until < due.isoformat():
            return False
        prev = payday_until(pay, due - timedelta(days=1))
        for _ in range(2):
            if prev is None:
                return False
            got = self.seen(pay, prev)
            if got is not None and got.bank:
                return True
            prev = payday_until(pay, prev - timedelta(days=1))
        return False


def _fits_better(p: dict, than: dict, t: dict, cats: dict) -> bool:
    a, b = _looks_like(p, t, cats), _looks_like(than, t, cats)
    if a != b:
        return a > b
    return abs(t["amount_cents"] - p["amount_cents"]) < abs(t["amount_cents"] - than["amount_cents"])


# ------------------------------------------------------------------- bills


def bill_key(s: dict) -> str:
    return s.get("merchant") or logic.merchant_key(s.get("name") or "")


def _key_fits(a: str, b: str) -> bool:
    return bool(a and b) and (a == b or a.startswith(b + " ") or b.startswith(a + " "))


def _amount_fits(want: int, got: int, variable: bool) -> bool:
    return (want * 0.3 <= got <= want * 3) if variable else (want * 0.65 <= got <= want * 1.5)


def _pays_bill(s: dict, t: dict) -> bool:
    if t["amount_cents"] >= 0 or t.get("splits"):
        return False
    if t["id"] in (s.get("transaction_ids") or ()):
        return True
    keys = (logic.merchant_key(t.get("payee") or ""), logic.merchant_key(t.get("description") or ""))
    mine = {bill_key(s), logic.merchant_key(s.get("name") or "")}
    return any(_key_fits(k, m) for k in keys for m in mine) and _amount_fits(s["amount_cents"], -t["amount_cents"], bool(s.get("variable")))


def bill_days(s: dict, start: date, end: date) -> list[date]:
    """The days ``s`` is due from ``start`` up to (not with) ``end``."""
    if not s.get("next_due"):
        return []
    anchor = logic.parse_day(s["next_due"])
    c = s.get("cadence", "monthly")
    out: list[date] = []
    if c in ("weekly", "fortnightly"):
        step = 7 if c == "weekly" else 14
        d = start + timedelta(days=(anchor - start).days % step)
        while d < end:
            out.append(d)
            d += timedelta(days=step)
        return out
    months = {"monthly": 1, "quarterly": 3}.get(c, 12)
    day = s.get("due_day") or anchor.day
    first = (start.year - anchor.year) * 12 + start.month - anchor.month
    n = first - first % months - months
    while True:
        y, m = _shift(anchor.year, anchor.month, n)
        d = _on_day(y, m, day)
        if d >= end:
            return out
        if d >= start:
            out.append(d)
        n += months


@dataclass
class Due:
    bill: dict
    day: date
    cents: int
    paid: str | None = None  # the payment's id


def _bills_between(b: Book, start: date, end: date, taken: set[str]) -> list[Due]:
    """What falls in this period: paid ones on the day (and for the amount)
    they were paid, the others on the day they're due."""
    out: list[Due] = []
    for s in b.bills:
        reach = timedelta(days=_PAID.get(s.get("cadence", "monthly"), 11))
        days = bill_days(s, start - reach, end + reach)
        paid: dict[date, dict] = {}
        for t in b.txns:
            if t["date"] >= (end + reach).isoformat():
                break
            if t["date"] < (start - reach).isoformat() or t["id"] in taken or not b.pocket(t) or not _pays_bill(s, t):
                continue
            on = logic.parse_day(t["date"])
            free = [d for d in days if d not in paid and abs((d - on).days) <= reach.days]
            if free:
                d = min(free, key=lambda d: (abs((d - on).days), d))
                paid[d] = t
                taken.add(t["id"])
        for d in days:
            t = paid.get(d)
            if t is not None:
                if start.isoformat() <= t["date"] < end.isoformat():
                    out.append(Due(s, logic.parse_day(t["date"]), -t["amount_cents"], t["id"]))
            elif start <= d < end and not (s.get("since") and d.isoformat() < s["since"]):
                out.append(Due(s, d, s["amount_cents"]))
    out.sort(key=lambda x: (x.day, x.bill.get("name") or ""))
    return out


def _share(cents: int, times: int, lead: dict, days: int) -> int:
    per = PER_YEAR.get(lead.get("frequency", ""), 0)
    if per:
        return (cents * times + per // 2) // per
    return (cents * times * max(1, days) + 182) // 365


def _level(due: list[int], pot: int) -> int:
    """The smallest equal amount per pay with which every period's bills are
    covered: ``due[0]`` is this period, then the ones after it."""
    need = total = 0
    for k, c in enumerate(due):
        total += c
        need = max(need, -((pot - total) // (k + 1)))
    return max(0, need)


@dataclass
class Plan:
    due: list[Due]
    kept: int  # out of this pay
    later: int  # the part of it for bills after payday
    used: int  # taken from what was already put aside
    undated: list[tuple[dict, int]]
    pot_after: int
    loose: list[str] = field(default_factory=list)  # payments of bills with no day


def _bill_plan(b: Book, lead: dict, start: date, end: date, pot: int, taken: set[str], into_bill_savers: int = 0) -> Plan:
    due = _bills_between(b, start, end, taken)
    now = sum(x.cents for x in due)
    ahead = [now]
    loose: list[str] = []
    a = end
    for _ in range(PER_YEAR.get(lead.get("frequency", ""), 0) or 0):
        z = payday_after(lead, a)
        if z is None or (z - end).days > 370:
            break
        ahead.append(sum(s["amount_cents"] * len(bill_days(s, a, z)) for s in b.bills))
        a = z
    level = max(_level(ahead, pot), into_bill_savers)
    undated = [(s, _share(s["amount_cents"], BILL_PER_YEAR.get(s.get("cadence", "monthly"), 12), lead, (end - start).days))
               for s in b.bills if not s.get("next_due")]
    # A bill with no day yet gives up its steady share; its payments are bill
    # money, not spending.
    for s, _c in undated:
        for t in b.txns:
            if start.isoformat() <= t["date"] < end.isoformat() and t["id"] not in taken and b.pocket(t) and _pays_bill(s, t):
                taken.add(t["id"])
                loose.append(t["id"])
    used = min(pot, now)
    return Plan(due, level + sum(c for _, c in undated), level - (now - used), used, undated, pot + level - now, loose)


# ----------------------------------------------------------------- savings


def _saver_moves(b: Book, start: date, end: date) -> tuple[dict[str, int], int, int]:
    """(into each saver, taken back out of savings, into bill savers) in the
    period. A move is usually on both accounts and a round-up can be a row of
    its own or only noted on its purchase, so each side is added up and the
    fuller one counts."""
    lo, hi = start.isoformat(), end.isoformat()
    inn: dict[str, int] = {}
    inn2: dict[str, int] = {}
    out = out2 = rounds = round_rows = 0
    own = b.savers
    for t in b.txns:
        if t["date"] < lo or t["date"] >= hi:
            continue
        if t.get("round_up_cents") and t.get("account_id") not in own:
            rounds += abs(t["round_up_cents"])
        if not t.get("transfer"):
            continue
        a, o, c = t.get("account_id"), t.get("transfer_account_id"), t["amount_cents"]
        if a in own and o in own:
            continue  # from one saver to another
        if a in own:
            if c > 0:
                inn[a] = inn.get(a, 0) + c
            elif saver_holds(own[a]) == "savings":
                out += -c
        elif o in own:
            if c < 0:
                inn2[o] = inn2.get(o, 0) - c
                if "round" in (t.get("description") or t.get("payee") or "").lower():
                    round_rows += -c
            elif saver_holds(own[o]) == "savings":
                out2 += c
    into = {k: max(inn.get(k, 0), inn2.get(k, 0)) for k in {*inn, *inn2}}
    # Round-ups noted only on the purchases: add what no row accounts for.
    if rounds and own:
        shown = sum(t["amount_cents"] for t in b.txns if lo <= t["date"] < hi and t.get("account_id") in own and t.get("transfer")
                    and t["amount_cents"] > 0 and "round" in (t.get("description") or t.get("payee") or "").lower())
        missing = rounds - max(shown, round_rows)
        if missing > 0:
            into[""] = into.get("", 0) + missing
    bills = sum(v for k, v in into.items() if k in own and saver_holds(own[k]) == "bills")
    return {k: v for k, v in into.items() if k not in own or saver_holds(own[k]) == "savings"}, max(out, out2), bills


def goal_saver(g: dict, savers: dict[str, dict]) -> str | None:
    return g.get("account_id") if g.get("account_id") in savers else None


# -------------------------------------------------------------- one period


@dataclass
class Period:
    start: date
    end: date
    pay: list[dict]
    plan: Plan
    pay_cents: int = 0
    money_in: int = 0
    extra: list[dict] = field(default_factory=list)
    into_savings: int = 0
    savings: list[dict] = field(default_factory=list)
    from_savings: int = 0
    spent: int = 0
    unsorted: list[str] = field(default_factory=list)
    count: int = 0
    known: list[str] = field(default_factory=list)
    before: int = 0
    carry: int = 0

    @property
    def free(self) -> int:
        return (self.carry + self.pay_cents + self.money_in - self.plan.kept - self.into_savings
                + self.from_savings - self.spent - self.before)


def _out_and_in(b: Book, t: dict) -> tuple[int, int]:
    """(spent, other money in) of one purchase — a refund lowers spending."""
    spent = inn = 0
    for cid, cents in logic.txn_lines(t):
        c = b.cats.get(cid or "")
        if (c and c["kind"] == "income") or (c is None and cents > 0):
            inn += cents
        else:
            spent -= cents
    return spent, inn


def _period(b: Book, pd: Paydays, lead: dict, start: date, due: date | None, end: date, *, carry: int, pot: int, goals: list[dict],
            before: int, today: date) -> Period:
    cur = (b.data.get("settings") or {}).get("currency", "AUD")
    rows: list[dict] = []
    known: list[str] = []
    for p in pd.pays:
        if p.get("amount_cents", 0) <= 0 or not p.get("next"):
            continue
        if p is lead:
            got = pd.landing(p, due) if due is not None else Landing(start, p["amount_cents"])
            rows.append({"id": p["id"], "label": p["name"], "cents": got.cents if got.day else 0, "due": (due or start).isoformat(),
                         "day": (got.day or start).isoformat(), "note": "", "usual_cents": p["amount_cents"], "seen": got.seen})
            known += got.ids
            continue
        same = PER_YEAR.get(p["frequency"], 0) == PER_YEAR.get(lead["frequency"], 0) or PER_YEAR.get(p["frequency"], 0) == 0
        early, late = _LANDS[p["frequency"]]
        d = payday_after(p, start - timedelta(days=late + 1))
        while d is not None and d < end + timedelta(days=early):
            got = pd.landing(p, d) if d <= today + timedelta(days=early) else Landing(d, p["amount_cents"])
            on = got.day or d
            if got.seen and start <= on < end:
                known += got.ids
            if same and start <= on < end:
                note = ""
                if got.day is None:
                    note = "Not here yet"
                elif on > today:
                    note = f"Comes {day_words(on, today)}"
                rows.append({"id": p["id"], "label": p["name"], "cents": got.cents if got.day else 0, "due": d.isoformat(), "day": on.isoformat(),
                             "note": note, "usual_cents": p["amount_cents"], "seen": got.seen})
            d = payday_after(p, d)
        if not same:
            word = _PERIOD_WORD[lead["frequency"]]
            share = _share(p["amount_cents"], PER_YEAR[p["frequency"]], lead, 0)
            rows.append({"id": p["id"], "label": p["name"], "cents": share, "due": None, "day": None, "usual_cents": p["amount_cents"], "seen": False,
                         "note": f"A {word}'s share of {exact(p['amount_cents'], cur)} a {_PERIOD_WORD[p['frequency']]}"})
    taken = set(known)
    into, back, into_bills = _saver_moves(b, start, end)
    plan = _bill_plan(b, lead, start, end, pot, taken, into_bills)
    known += [x.paid for x in plan.due if x.paid] + plan.loose
    out = Period(start, end, rows, plan, pay_cents=sum(r["cents"] for r in rows), from_savings=back, before=before, carry=carry, known=known)
    lo, hi = start.isoformat(), end.isoformat()
    for t in b.txns:
        if t["date"] < lo or t["date"] >= hi or t["id"] in taken or not b.pocket(t):
            continue
        spent, inn = _out_and_in(b, t)
        out.spent += spent
        out.money_in += inn
        if inn:
            out.extra.append({"id": t["id"], "label": t.get("payee") or "Money in", "cents": inn, "day": t["date"]})
        if spent:
            out.count += 1
        if spent and not t.get("splits") and t.get("category_id") not in b.cats:
            out.unsorted.append(t["id"])
    # Into savings: the plan, or what really moved when that's more.
    for g in goals:
        if g.get("done") or not g.get("put_cents"):
            continue
        acct = goal_saver(g, b.savers)
        if acct is None:
            out.savings.append({"id": g["id"], "label": g["name"], "cents": g["put_cents"]})
        else:
            moved = into.pop(acct, 0)
            out.savings.append({"id": g["id"], "label": g["name"], "cents": max(g["put_cents"], moved)})
    for k, v in into.items():
        if v:
            out.savings.append({"id": k or "round_ups", "label": b.savers[k]["name"] if k in b.savers else "Round-ups", "cents": v})
    out.into_savings = sum(s["cents"] for s in out.savings)
    return out


# --------------------------------------------------------------- the steps


@dataclass
class Standing:
    needs: str | None = None  # "pay" | "payday" | "next_pay"
    lead: dict | None = None
    book: Book | None = None
    paydays: Paydays | None = None
    now: Period | None = None
    late_since: date | None = None
    state: dict = field(default_factory=dict)
    goals: list[dict] = field(default_factory=list)
    carry_now: int = 0
    moved: bool = False


def _still_out(b: Book, closed: dict) -> int:
    """The closed period's purchases less other money in, as they are now."""
    known = set(closed.get("known") or [])
    waiting = [dict(w) for w in closed.get("waiting") or []]
    n = 0
    for t in b.txns:
        if t["date"] < closed["start"] or t["date"] >= closed["end"] or t["id"] in known or not b.pocket(t):
            continue
        key = logic.merchant_key(t.get("payee") or "")
        w = next((w for w in waiting if _key_fits(key, w["key"]) and _amount_fits(w["cents"], -t["amount_cents"], w["variable"])), None)
        if w is not None:  # the bill that was still to be paid
            waiting.remove(w)
            continue
        spent, inn = _out_and_in(b, t)
        n += spent - inn
    return n


def _new_pay(goals: list[dict], savers: dict[str, dict]) -> list[dict]:
    """Payday: each goal gets what it gets from every pay."""
    out = []
    for g in goals:
        g = dict(g)
        put = 0
        if not g.get("done"):
            put = int(g.get("each_pay_cents") or 0)
            linked = goal_saver(g, savers) is not None
            if put and not linked and g.get("target_cents"):
                put = max(0, min(put, g["target_cents"] - g.get("saved_cents", 0)))
            if not linked:
                g["saved_cents"] = g.get("saved_cents", 0) + put
        g["put_cents"] = put
        out.append(g)
    return out


def stand(data: dict, today: date) -> Standing:
    """Take the steps from the stored state to ``today`` (in memory)."""
    pays = data.get("pays") or []
    if not any(p.get("amount_cents", 0) > 0 for p in pays):
        return Standing(needs="pay")
    lead = lead_pay(pays)
    if lead is None:
        return Standing(needs="payday")
    st = {**(data.get("money") or {})}
    goals = [dict(g) for g in data.get("goals") or []]
    cycle = {"weekly": 7, "fortnightly": 14}.get(lead["frequency"], 31)
    early, late = _LANDS[lead["frequency"]]
    first = logic.parse_day(st["start"]) if st.get("start") else today - timedelta(days=3 * cycle)
    if st.get("closed"):
        first = min(first, logic.parse_day(st["closed"]["start"]))
    # Two pays back shows whether the bank sees this pay; a bill may be paid early.
    b = Book.read(data, today, min(first, today) - timedelta(days=2 * cycle + late + 45))
    pd = Paydays(b, pays, st.get("reports") or [])
    s = Standing(lead=lead, book=b, paydays=pd, state=st, goals=goals)

    if not st.get("start"):
        # Never stood anywhere: find the payday this period began with.
        due = payday_until(lead, today + timedelta(days=early))
        start = None
        for _ in range(3):
            if due is None:
                break
            got = pd.landing(lead, due) if due <= today or pd.seen(lead, due) else None
            if got is not None and got.day is not None and got.day <= today:
                start = got.day
                break
            if due <= today:
                s.late_since = due
            due = payday_until(lead, due - timedelta(days=1))
        if start is None:
            due = payday_until(lead, today)
            start = due or today
            s.late_since = None
        st.update(start=start.isoformat(), due=due.isoformat() if due else None)
        st["pot_cents"] = st.get("pot_cents") or _bill_money(b, start)
        s.moved = True

    for _ in range(MAX_PERIODS):
        start = logic.parse_day(st["start"])
        due = logic.parse_day(st["due"]) if st.get("due") else None
        nxt = payday_after(lead, max(due or start, start))
        s.late_since = None
        if nxt is None:
            if lead["frequency"] == "irregular":
                s.needs = "next_pay"
            return s
        landed: tuple[date, date] | None = None
        got = pd.landing(lead, nxt) if nxt <= today else (pd.seen(lead, nxt) if (nxt - today).days <= early else None)
        if got is not None and got.day is not None and start < got.day <= today:
            landed = (nxt, got.day)
        elif nxt <= today:
            s.late_since = nxt
            after = payday_after(lead, nxt)
            if after is not None:
                got = pd.seen(lead, after) if (after - today).days <= early else None
                if got is not None and got.day is not None and got.day <= today:
                    landed = (after, got.day)
                elif after <= today:
                    s.needs = "next_pay"
        end = landed[1] if landed else (nxt if nxt > today else today + timedelta(days=1))
        carry = int(st.get("carry_cents") or 0)
        closed = st.get("closed")
        if closed:
            carry = closed["free_cents"] + closed["out_cents"] - _still_out(b, closed)
        s.now = _period(b, pd, lead, start, due, end, carry=carry, pot=int(st.get("pot_cents") or 0), goals=s.goals,
                        before=int(st.get("spent_before_cents") or 0), today=today)
        s.carry_now = carry
        if landed is None:
            return s
        # Close it and begin the next.
        p = s.now
        began = {"due": st.get("due"), "carry_cents": carry, "pot_cents": int(st.get("pot_cents") or 0),
                 "spent_before_cents": int(st.get("spent_before_cents") or 0), "puts": {g["id"]: g.get("put_cents", 0) for g in s.goals}}
        s.goals = _new_pay(s.goals, b.savers)
        st.update(
            start=landed[1].isoformat(), due=landed[0].isoformat(), carry_cents=0, spent_before_cents=0, pot_cents=p.plan.pot_after,
            closed={**began, "start": st["start"], "end": landed[1].isoformat(), "free_cents": p.free, "out_cents": p.spent - p.money_in,
                    "known": p.known[:400],
                    "waiting": [{"key": bill_key(x.bill), "cents": x.cents, "variable": bool(x.bill.get("variable")), "due": x.day.isoformat()}
                                for x in p.plan.due if not x.paid][:300]},
            starts=[*(st.get("starts") or []), start.isoformat()][-150:],
        )
        s.needs = None
        s.moved = True
    return s  # pragma: no cover


def _bill_money(b: Book, start: date) -> int:
    """What sat in the savers for bills when the period began."""
    n = 0
    for a in b.savers.values():
        if saver_holds(a) != "bills":
            continue
        since = sum(t["amount_cents"] for t in b.txns if t.get("account_id") == a["id"] and t["date"] >= start.isoformat())
        n += max(0, a.get("balance_cents", 0) - since)
    return n


def settle(data: dict, today: date) -> bool:
    """Store the steps up to ``today`` (after a payday). True = it moved on."""
    s = stand(data, today)
    if not s.moved or not s.state.get("start"):
        return False
    s.state["reports"] = [r for r in s.state.get("reports") or [] if r["due"] >= (logic.parse_day(s.state["start"]) - timedelta(days=60)).isoformat()][-40:]
    data["money"] = s.state
    data["goals"] = s.goals
    # Remember who pays, as the bank writes it: next time it's sure.
    if s.paydays is not None and s.now is not None:
        by_id = {t["id"]: t for t in s.book.txns}  # type: ignore[union-attr]
        for p in data.get("pays") or []:
            if p.get("match"):
                continue
            tid = next((i for i, (pid, _d) in s.paydays.taken.items() if pid == p["id"]), None)
            if tid and by_id[tid].get("source") in ("up", "csv"):
                p["match"] = logic.merchant_key(by_id[tid].get("payee") or "")[:120]
    return True


def unstep(data: dict) -> None:
    """The payday that was counted hasn't come after all: back to the period
    before it, as that one began."""
    st = data["money"]
    c = st.get("closed")
    if not c:
        return
    savers = {a["id"]: a for a in data.get("accounts") or [] if a.get("type") == "saver" and not a.get("archived")}
    for g in data.get("goals") or []:
        if goal_saver(g, savers) is None:
            g["saved_cents"] = max(0, g.get("saved_cents", 0) - g.get("put_cents", 0))
        g["put_cents"] = c.get("puts", {}).get(g["id"], 0)
    st.update(start=c["start"], due=c.get("due"), carry_cents=c.get("carry_cents", 0), pot_cents=c.get("pot_cents", 0),
              spent_before_cents=c.get("spent_before_cents", 0), closed=None, starts=(st.get("starts") or [])[:-1])


def freeze(data: dict, today: date) -> None:
    """Before old purchases leave the file (archiving): keep what they came
    to as a plain amount."""
    settle(data, today)
    st = data.get("money") or {}
    if st.get("closed"):
        st["carry_cents"] = stand(data, today).carry_now
        st["closed"] = None
        data["money"] = st


# --------------------------------------------------------------- the answer

_ASK = {
    "pay": "Tell me what you're paid, and I'll work out what's free to spend.",
    "payday": "When's your next payday?",
    "next_pay": "When's your next pay?",
}


def free_to_spend(data: dict, today: date) -> dict:
    """The number and how it was made. ``ok`` False = something is missing;
    ``needs`` and ``say`` name it and there is no number."""
    cur = (data.get("settings") or {}).get("currency", "AUD")
    s = stand(data, today)
    base: dict[str, Any] = {"currency": cur, "today": today.isoformat()}
    if s.needs or s.now is None or s.lead is None:
        need = s.needs or "payday"
        say = _ASK[need]
        if need == "next_pay" and s.late_since:
            say = f"No pay has come in since {day_words(s.late_since, today)}. When's your next one?"
        return {**base, "ok": False, "needs": need, "say": say, "free_cents": None, "nudge": None, "lines": []}
    p, pl = s.now, s.now.plan
    late = s.late_since
    payday = p.end if late is None else late
    days = max(1, (p.end - today).days)
    free = p.free
    over = free < 0
    f = lambda c: exact(c, cur)  # noqa: E731

    lines: list[dict] = []
    if s.carry_now:
        lines.append({"key": "carry", "label": "Left from last time" if s.carry_now > 0 else "Overspent last time", "cents": s.carry_now})
    lines.append({"key": "pay", "label": p.pay[0]["label"] if len(p.pay) == 1 else "Pay", "cents": p.pay_cents, "items": p.pay})
    if p.money_in:
        lines.append({"key": "in", "label": "Other money in", "cents": p.money_in, "items": p.extra[-20:]})
    bills = [{"id": x.bill["id"], "label": x.bill["name"], "cents": -x.cents, "day": x.day.isoformat(), "paid": bool(x.paid),
              "note": ("Paid " if x.paid or x.day < today else "") + day_words(x.day, today)} for x in pl.due]
    bills += [{"id": x["id"], "label": x["name"], "cents": -c, "day": None, "paid": False, "note": f"A share of {f(x['amount_cents'])}" if c < x["amount_cents"] else ""} for x, c in pl.undated if c]
    if pl.later:
        bills.append({"id": "later", "label": "For bills after payday", "cents": -pl.later, "day": None, "paid": False, "note": ""})
    if pl.used:
        bills.append({"id": "pot", "label": "Already put aside", "cents": pl.used, "day": None, "paid": False, "note": "From earlier pays"})
    if pl.kept or bills:
        lines.append({"key": "bills", "label": "Put aside for bills", "cents": -pl.kept, "items": bills})
    if p.into_savings:
        lines.append({"key": "savings", "label": "Into savings", "cents": -p.into_savings,
                      "items": [{**x, "cents": -x["cents"]} for x in p.savings]})
    if p.from_savings:
        lines.append({"key": "back", "label": "Taken from savings", "cents": p.from_savings})
    if p.before:
        lines.append({"key": "before", "label": "Spent before you started here", "cents": -p.before})
    since = f"{p.start.strftime('%A')}" if (today - p.start).days < 7 else f"{p.start.day} {p.start.strftime('%B')}"
    lines.append({"key": "spent", "label": f"Spent since {'today' if p.start == today else since}", "cents": -p.spent, "count": p.count})
    assert sum(x["cents"] for x in lines) == free

    per_day = max(0, free) // days
    when = day_words(payday, today)
    if late is not None:
        say = (f"You have {whole(free, cur)} left. Your pay was due {day_words(late, today)} and hasn't come in yet." if not over
               else f"You're over by {_up(-free, cur)}. Your pay was due {day_words(late, today)} and hasn't come in yet.")
    elif over:
        say = f"You're over by {_up(-free, cur)}. Payday is {when}."
    else:
        say = f"You have {whole(free, cur)} free to spend until payday, {when}."
        if days > 1 and per_day >= 100:
            say += f" That's {whole(per_day, cur)} a day."
    out = {
        **base, "ok": True, "needs": None, "say": say,
        "free_cents": free, "free_text": whole(free, cur) if not over else _up(-free, cur), "over": over,
        "per_day_cents": per_day, "per_day_text": whole(per_day, cur),
        "start": p.start.isoformat(), "payday": payday.isoformat(), "payday_text": when, "late": late is not None,
        "days": days, "length": max(1, (p.end - p.start).days), "gone": (today - p.start).days,
        "lines": lines, "spent_cents": p.spent, "unsorted": len(p.unsorted), "unsorted_ids": p.unsorted[:200],
        "pot_cents": pl.pot_after, "starts": (s.state.get("starts") or [])[-30:], "guess": bool((data.get("settings") or {}).get("pay_guess")),
        "left_over_cents": _left_over(s, today),
        "help": _help(s, free, cur, today) if over else None,
    }
    out["nudge"] = _nudge(data, s, out, today)
    return out


def _up(cents: int, cur: str) -> str:
    """An amount short, rounded up to whole dollars."""
    return logic.fmt(-(-cents // 100) * 100, cur)[:-3]


def _left_over(s: Standing, today: date) -> int:
    """What the last pay had left, while it's still worth asking about."""
    c = s.state.get("closed")
    if not c or s.now is None or s.state.get("leftover_answered") == c["start"] or (today - s.now.start).days > 5:
        return 0
    return s.carry_now if s.carry_now >= 100 and s.now.free >= s.carry_now else 0


def _help(s: Standing, free: int, cur: str, today: date) -> dict | None:
    """What helps when it's below zero — something they can really do."""
    assert s.now is not None
    short = -free
    goals = sorted((g for g in s.goals if g.get("put_cents", 0) > 0), key=lambda g: -g["put_cents"])
    if goals:
        g = goals[0]
        take = min(g["put_cents"], short)
        end = "and you're even" if take == short else f"and you're over by {_up(short - take, cur)}"
        return {"kind": "goal", "id": g["id"], "cents": take, "text": f"Put {exact(take, cur)} less into {g['name']} this time, {end}.", "button": "Do that"}
    if s.now.plan.later > 0:
        take = min(s.now.plan.later, short)
        return {"kind": "bills", "id": None, "cents": take, "button": None,
                "text": f"{exact(s.now.plan.later, cur)} of it is put aside for bills after payday, so those come first next time."}
    return {"kind": "wait", "id": None, "cents": 0, "button": None, "text": f"It comes off your next pay, {day_words(s.now.end, today)}."}


def _nudge(data: dict, s: Standing, out: dict, today: date) -> dict | None:
    """The one line under the number: the most useful thing, or nothing."""
    cur = out["currency"]
    st = s.state
    gone = set(st.get("dismissed") or [])
    up = data.get("up") or {}
    if up.get("status") == "disconnected":
        return {"kind": "up", "text": "Up Bank needs a new key"}
    if up.get("status") == "full":
        return {"kind": "full", "text": "This budget is full. Put older years away"}
    if out["late"]:
        return {"kind": "late", "text": "Your pay isn't here yet", "pay_id": s.lead["id"], "due": s.late_since.isoformat()}  # type: ignore[index, union-attr]
    if out["guess"]:
        p = s.lead
        n = {"weekly": "a week", "fortnightly": "a fortnight", "monthly": "a month", "last_workday": "a month", "irregular": "at a time"}[p["frequency"]]  # type: ignore[index]
        return {"kind": "guess", "text": f"Is your pay about {whole(p['amount_cents'], cur)} {n}?"}  # type: ignore[index]
    if out["left_over_cents"]:
        return {"kind": "leftover", "text": f"{whole(out['left_over_cents'], cur)} was left last time. Save it?", "cents": out["left_over_cents"]}
    if out["unsorted"]:
        n = out["unsorted"]
        return {"kind": "sort", "text": f"{n} purchase{'s' if n != 1 else ''} to sort", "count": n}
    subs = data.get("subscriptions") or []
    names = {x["id"]: x["name"] for x in subs}
    for x in subs:
        if x.get("source") != "manual" and not x.get("user_status") and x.get("status") != "maybe_cancelled":
            t = f"Is {x['name']} your {names[x['same_as']]}?" if x.get("same_as") in names else f"Is {x['name']} a bill?"
            return {"kind": "bill", "id": x["id"], "text": t}
    recent = (today - timedelta(days=45)).isoformat()
    for x in subs:
        if x.get("charged_after_cancel") and (x.get("last_date") or "") >= recent and f"after:{x['id']}:{x.get('last_date')}" not in gone:
            return {"kind": "after_cancel", "id": x["id"], "key": f"after:{x['id']}:{x.get('last_date')}", "text": f"{x['name']} charged you after you stopped it"}
    for x in subs:
        if x.get("source") != "manual" and x.get("user_status") == "confirmed" and x.get("status") == "maybe_cancelled":
            return {"kind": "stopped", "id": x["id"], "text": f"Are you still paying for {x['name']}?"}
    for x in subs:
        pc = x.get("price_change")
        if pc and counts_as_bill(x) and pc["on"] >= recent and pc["to_cents"] > pc["from_cents"] and f"price:{x['id']}:{pc['on']}" not in gone:
            return {"kind": "price", "id": x["id"], "key": f"price:{x['id']}:{pc['on']}",
                    "text": f"{x['name']} went up {exact(pc['to_cents'] - pc['from_cents'], cur)}"}
    return None


# ---------------------------------------------------------------- can we…


def after_payday(data: dict, today: date) -> tuple[int, date] | None:
    """What the next pay leaves free, on top of what's left now, and its day."""
    s = stand(data, today)
    if s.needs or s.now is None or s.lead is None or s.book is None:
        return None
    start = s.now.end
    end = payday_after(s.lead, start)
    if end is None:
        return None
    goals = _new_pay(s.goals, s.book.savers)
    b = Book(s.book.data, today, s.book.since, s.book.cats, s.book.savers, s.book.not_pocket, [], s.book.bank_until, s.book.bills)
    p = _period(b, Paydays(b, s.paydays.pays, []), s.lead, start, start, end, carry=s.now.free, pot=s.now.plan.pot_after,  # type: ignore[union-attr]
                goals=goals, before=0, today=today)
    return p.free, start


def can_afford(data: dict, today: date, cents: int) -> dict:
    """"Can we afford tyres at 480?" — from the same number."""
    n = free_to_spend(data, today)
    if not n["ok"]:
        return {"ok": False, "needs": n["needs"], "say": n["say"]}
    cur = n["currency"]
    left = n["free_cents"] - cents
    if left >= 0:
        d = n["days"]
        more = f" That's {whole(left // d, cur)} a day until {n['payday_text']}." if d > 1 else ""
        return {"ok": True, "yes": True, "left_cents": left, "answer": f"Yes. You'd have {whole(left, cur)} left.", "more": more.strip(),
                "say": f"Yes. You'd have {whole(left, cur)} left.{more}", "now": n["say"]}
    nxt = after_payday(data, today)
    a = f"Not before payday. It's {_up(-left, cur)} more than you have free."
    more = ""
    if nxt is not None:
        then, day = nxt
        more = (f"After payday, {day_words(day, today)}, it fits: you'd have {whole(then - cents, cur)} left of that pay." if then >= cents
                else f"It's more than the next pay leaves free too ({whole(max(0, then), cur)}). Saving for it over a few pays would do it.")
    return {"ok": True, "yes": False, "left_cents": left, "answer": a, "more": more, "say": f"{a} {more}".strip(), "now": n["say"]}


# ------------------------------------------------------------ where it went


def where_it_went(data: dict, today: date, start: date | None = None, end: date | None = None) -> dict | None:
    """What was spent per kind from ``start`` up to (not with) ``end`` — this
    pay period when not given. Bill payments are bill money, listed apart, so
    this period's total is the "spent" of the sum. None = no pay period yet."""
    if start is None or end is None:
        s = stand(data, today)
        if s.now is None or s.book is None:
            return None
        b, start, end, known = s.book, s.now.start, s.now.end, set(s.now.known)
        paid = {x.paid: x.cents for x in s.now.plan.due if x.paid}
        loose = set(s.now.plan.loose)
    else:
        b = Book.read(data, today, start - timedelta(days=45))
        taken: set[str] = set()
        paid = {x.paid: x.cents for x in _bills_between(b, start, end, taken) if x.paid}
        loose = {t["id"] for s_ in b.bills if not s_.get("next_due") for t in b.txns if t["id"] not in taken and b.pocket(t) and _pays_bill(s_, t)}
        known = taken | loose
    lo, hi = start.isoformat(), end.isoformat()
    rows: dict[str, dict] = {}
    total = 0
    for t in b.txns:
        if t["date"] < lo or t["date"] >= hi or t["id"] in known or not b.pocket(t):
            continue
        for cid, cents in logic.txn_lines(t):
            c = b.cats.get(cid or "")
            if (c and c["kind"] == "income") or (c is None and cents > 0):
                continue
            r = rows.setdefault(c["id"] if c else "", {"id": c["id"] if c else None, "name": c["name"] if c else "To sort", "cents": 0, "count": 0})
            r["cents"] -= cents
            r["count"] += 1
            total -= cents
    in_bills = {i for i in {*paid, *loose} if i}
    bills = sum(-t["amount_cents"] for t in b.txns if t["id"] in in_bills and lo <= t["date"] < hi)
    return {"start": lo, "end": hi, "total_cents": total, "kinds": sorted(rows.values(), key=lambda r: -r["cents"]),
            "bills_cents": bills, "bill_ids": sorted(t["id"] for t in b.txns if t["id"] in in_bills and lo <= t["date"] < hi)}
