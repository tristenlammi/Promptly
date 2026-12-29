"""Actions around the number: what you're paid, what has to be paid, what's
saved, and the questions the app asks. Amounts in parameters are dollars."""
from __future__ import annotations

from datetime import date, timedelta
from typing import Literal

from pydantic import BaseModel, Field

from app.items.kinds.budget import kinds, logic, money, say
from app.items.kinds.budget.models import DAY
from app.items.spec import ActionError, ActionOutcome, ItemAction, ItemContext

Dollars = float
Frequency = Literal["weekly", "fortnightly", "monthly", "last_workday", "irregular"]
Cadence = Literal["weekly", "fortnightly", "monthly", "quarterly", "yearly"]
_EVERY = {"weekly": "every week", "fortnightly": "every fortnight", "monthly": "every month", "quarterly": "every 3 months", "yearly": "every year"}


def _cur(data: dict) -> str:
    return (data.get("settings") or {}).get("currency") or "AUD"


def _x(data: dict, cents: int) -> str:
    return money.exact(cents, _cur(data))


# ------------------------------------------------------------------- setup


class PayIn(BaseModel):
    id: str | None = Field(default=None, description="An existing pay's id, to change it")
    name: str = Field(default="Pay", max_length=60, description="Whose pay, e.g. 'Ana'")
    amount: Dollars = Field(gt=0, description="Dollars that land in the account, after tax")
    frequency: Frequency = "fortnightly"
    next: str | None = Field(default=None, pattern=DAY, description="The next payday, YYYY-MM-DD")


class BillIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    amount: Dollars = Field(gt=0)
    cadence: Cadence = "monthly"
    next_due: str | None = Field(default=None, pattern=DAY)


class SetUp(BaseModel):
    pays: list[PayIn] = Field(min_length=1, max_length=8)
    bills: list[BillIn] = Field(default_factory=list, max_length=60)
    spent_before: Dollars = Field(default=0, ge=0, description="Already spent since the last payday, before using this app")
    put_aside: Dollars | None = Field(default=None, ge=0, description="Already put aside for bills")
    yes: list[str] = Field(default_factory=list, max_length=300, description="Ids of found charges that are bills")
    no: list[str] = Field(default_factory=list, max_length=300, description="Ids of found charges that aren't")


def _pays(data: dict, rows: list[PayIn]) -> list[dict]:
    old = {p["id"]: p for p in data.get("pays") or []}
    out: list[dict] = []
    for i, p in enumerate(rows):
        was = old.get(p.id or "")
        pid = was["id"] if was else logic.unique_id(f"pay{i + 1}", [*old, *(x["id"] for x in out)])
        day = logic.parse_day(p.next).day if p.frequency == "monthly" and p.next else None
        if was and was.get("next") == p.next and was.get("frequency") == p.frequency:
            day = was.get("day")
        out.append({"id": pid, "name": p.name.strip() or "Pay", "amount_cents": logic.to_cents(p.amount), "frequency": p.frequency, "next": p.next,
                    "day": day, "match": (was or {}).get("match", "")})
    return out


def _bill(data: dict, today: date, name: str, cents: int, cadence: str, next_due: str | None, **kw) -> dict:  # noqa: ANN003
    if len(data["subscriptions"]) >= 300:
        raise ActionError("That's the most bills one budget can keep.")
    sid = logic.unique_id("m_" + logic.slug(name, 24), [s["id"] for s in data["subscriptions"]])
    s = {"id": sid, "name": name.strip(), "merchant": logic.merchant_key(name), "kind": "bill", "cadence": cadence, "amount_cents": cents,
         "variable": False, "monthly_cents": int(round(cents * logic.PER_MONTH[cadence])), "last_date": None, "next_due": next_due,
         "due_day": logic.parse_day(next_due).day if next_due else None, "since": today.isoformat(), "occurrences": 0, "confidence": 1.0,
         "status": "active", "user_status": "confirmed", "source": "manual", "transaction_ids": [], "remind": True, "renamed": True, **kw}
    if next_due and next_due < s["since"]:
        s["since"] = next_due  # they say it was already due: it counts
    data["subscriptions"].append(s)
    return s


def set_up(ctx: ItemContext, data: dict, p: SetUp) -> ActionOutcome:
    """The three questions. A fresh start for the number; nothing else goes."""
    if any(x.next is None for x in p.pays):
        raise ActionError("When's the next payday?")
    data["pays"] = _pays(data, p.pays)
    by = {s["id"]: s for s in data["subscriptions"]}
    for i in p.yes:
        if i in by:
            by[i]["user_status"] = "confirmed"
    for i in p.no:
        if i in by:
            by[i]["user_status"] = "ignored"
    have = {s["name"].lower(): s for s in data["subscriptions"] if money.counts_as_bill(s)}
    for b in p.bills:
        s, cents = have.get(b.name.strip().lower()), logic.to_cents(b.amount)
        if s is None:
            _bill(data, ctx.today, b.name, cents, b.cadence, b.next_due)
        elif s.get("source") == "manual":
            s.update(amount_cents=cents, cadence=b.cadence, monthly_cents=int(round(cents * logic.PER_MONTH[b.cadence])))
            if b.next_due:
                s.update(next_due=b.next_due, due_day=logic.parse_day(b.next_due).day)
    was = data.get("money") or {}
    data["money"] = {"start": None, "due": None, "carry_cents": 0, "pot_cents": logic.to_cents(p.put_aside or 0), "closed": None, "reports": [],
                     "spent_before_cents": logic.to_cents(p.spent_before), "starts": was.get("starts") or [], "leftover_answered": None,
                     "dismissed": was.get("dismissed") or []}
    data["settings"].update(onboarded=True, pay_guess=False, pay_frequency=p.pays[0].frequency if p.pays[0].frequency != "last_workday" else "monthly",
                            next_payday=p.pays[0].next)
    return ActionOutcome(summary=money.free_to_spend(data, ctx.today)["say"])


class SetPays(BaseModel):
    pays: list[PayIn] = Field(min_length=1, max_length=8, description="Every pay coming in (the whole list)")


def set_pays(ctx: ItemContext, data: dict, p: SetPays) -> ActionOutcome:
    data["pays"] = _pays(data, p.pays)
    data["settings"].update(pay_guess=False, onboarded=True)
    return ActionOutcome(summary=money.free_to_spend(data, ctx.today)["say"])


class ReportPay(BaseModel):
    pay_id: str
    due: str = Field(pattern=DAY, description="The payday it's about")
    amount: Dollars | None = Field(default=None, ge=0, description="What came in, if it was another amount")
    waiting: bool = Field(default=False, description="It hasn't come yet")


def report_pay(ctx: ItemContext, data: dict, p: ReportPay) -> ActionOutcome:
    if not any(x["id"] == p.pay_id for x in data["pays"]):
        raise ActionError("That pay isn't here.")
    money.settle(data, ctx.today)
    st = data["money"]
    if p.waiting and st.get("due") == p.due and money.lead_pay(data["pays"])["id"] == p.pay_id:  # type: ignore[index]
        money.unstep(data)
    st["reports"] = [r for r in st.get("reports") or [] if (r["pay_id"], r["due"]) != (p.pay_id, p.due)][-39:]
    if p.waiting or p.amount is not None:
        st["reports"].append({"pay_id": p.pay_id, "due": p.due, "amount_cents": None if p.waiting else logic.to_cents(p.amount or 0), "waiting": p.waiting})
    return ActionOutcome(summary=money.free_to_spend(data, ctx.today)["say"])


# ------------------------------------------------------------------- bills


class UpdateBill(BaseModel):
    id: str
    name: str | None = Field(default=None, min_length=1, max_length=120)
    amount: Dollars | None = Field(default=None, gt=0)
    cadence: Cadence | None = None
    next_due: str | None = Field(default=None, description="YYYY-MM-DD, or \"\" for no fixed day")
    variable: bool | None = Field(default=None, description="The amount moves, like power")
    remind: bool | None = None
    remove: bool = False


def _sub(data: dict, sid: str) -> dict:
    s = next((s for s in data["subscriptions"] if s["id"] == sid), None)
    if s is None:
        raise ActionError("That bill isn't here any more.")
    return s


def update_bill(ctx: ItemContext, data: dict, p: UpdateBill) -> ActionOutcome:
    s = _sub(data, p.id)
    if p.remove:
        if s.get("source") == "manual":
            data["subscriptions"] = [x for x in data["subscriptions"] if x is not s]
        else:
            s["user_status"] = "ignored"  # found at the bank: it would only be found again
        return ActionOutcome(summary=f"{s['name']} isn't a bill any more")
    if p.name is not None and p.name.strip() != s["name"]:
        s.update(name=p.name.strip(), renamed=True)
    changed = p.amount is not None or p.cadence is not None or p.next_due is not None
    if p.amount is not None:
        s["amount_cents"] = logic.to_cents(p.amount)
    if p.cadence is not None:
        s["cadence"] = p.cadence
    if p.next_due is not None:
        if p.next_due:
            logic.parse_day(p.next_due)
        s.update(next_due=p.next_due or None, due_day=logic.parse_day(p.next_due).day if p.next_due else None)
    if p.variable is not None:
        s["variable"] = p.variable
    if p.remind is not None:
        s["remind"] = p.remind
    if changed:
        s.update(source="manual", user_status="confirmed")  # what they set stays set
    s["monthly_cents"] = int(round(s["amount_cents"] * logic.PER_MONTH[s["cadence"]]))
    return ActionOutcome(summary=f"{s['name']}: {_x(data, s['amount_cents'])} {_EVERY[s['cadence']]}")


class AnswerBill(BaseModel):
    id: str
    yes: bool = Field(description="Is it a bill (or a subscription) they pay?")


def answer_bill(ctx: ItemContext, data: dict, p: AnswerBill) -> ActionOutcome:
    s = _sub(data, p.id)
    if not p.yes:
        if s.get("same_as"):
            s["same_as"] = None  # not that one; it may still be a bill of its own
            return ActionOutcome(summary=f"{s['name']} is something else")
        stopped = s.get("user_status") == "confirmed"
        s.update(user_status="cancelled" if stopped else "ignored", cancelled_on=ctx.today.isoformat() if stopped else None, charged_after_cancel=False)
        return ActionOutcome(summary=f"{s['name']} doesn't count as a bill")
    mine = next((x for x in data["subscriptions"] if x["id"] == s.get("same_as")), None)
    if mine is not None:
        mine.update(merchant=s["merchant"], transaction_ids=s.get("transaction_ids") or [], amount_cents=s["amount_cents"], monthly_cents=s["monthly_cents"],
                    next_due=s.get("next_due") or mine.get("next_due"), due_day=None, variable=s.get("variable", False), last_date=s.get("last_date"))
        data["subscriptions"] = [x for x in data["subscriptions"] if x is not s]
        return ActionOutcome(summary=f"{s['name']} is your {mine['name']}")
    if s.get("status") == "maybe_cancelled":
        s["source"] = "manual"  # no charge seen, and they say it goes on
    s["user_status"] = "confirmed"
    return ActionOutcome(summary=f"{s['name']} counts as a bill: {_x(data, s['amount_cents'])} {_EVERY[s['cadence']]}")


class Dismiss(BaseModel):
    key: str = Field(max_length=120)


def dismiss(ctx: ItemContext, data: dict, p: Dismiss) -> ActionOutcome:
    st = data["money"]
    st["dismissed"] = [*(k for k in st.get("dismissed") or [] if k != p.key), p.key][-60:]
    return ActionOutcome(summary="OK")


# ----------------------------------------------------------------- savings


def _linked(data: dict, g: dict) -> bool:
    return any(a["id"] == g.get("account_id") and a.get("type") == "saver" and not a.get("archived") for a in data["accounts"])


def put_in(data: dict, g: dict, cents: int) -> None:
    """``cents`` out of what's free into ``g`` (negative: back again)."""
    if _linked(data, g):
        g["put_cents"] = g.get("put_cents", 0) + cents  # the bank's balance follows when it's moved there
        return
    if g.get("saved_cents", 0) + cents < 0:
        raise ActionError(f"There's {_x(data, g.get('saved_cents', 0))} in {g['name']}.")
    g["saved_cents"] = g.get("saved_cents", 0) + cents
    g["put_cents"] = g.get("put_cents", 0) + cents


def each_pay(data: dict, g: dict, cents: int) -> None:
    """Change what goes in every pay; this pay's part follows."""
    diff = cents - (g.get("each_pay_cents") or 0)
    g["each_pay_cents"] = cents
    if diff and data.get("pays"):
        put_in(data, g, diff if diff > 0 else -min(-diff, max(0, g.get("put_cents", 0)), g.get("saved_cents", 0) if not _linked(data, g) else 10**12))


class PutIn(BaseModel):
    id: str | None = Field(default=None, description="A goal's id; left out = their first one, or a new one called Savings")
    amount: Dollars = Field(description="Dollars from what's free to spend into this goal; negative takes it back out")


def _goal(data: dict, gid: str | None, today: date) -> dict:
    live = [g for g in data["goals"] if not g.get("done")]
    if gid:
        g = next((g for g in data["goals"] if g["id"] == gid), None)
        if g is None:
            raise ActionError("That goal isn't here any more.")
        return g
    if live:
        return live[0]
    g = {"id": logic.unique_id("g_savings", [g["id"] for g in data["goals"]]), "name": "Savings", "target_cents": 0, "saved_cents": 0,
         "each_pay_cents": 0, "put_cents": 0, "created": today.isoformat(), "done": False}
    data["goals"].append(g)
    return g


def _moved(data: dict, g: dict, cents: int) -> str:
    said = f"{_x(data, abs(cents))} {'into' if cents > 0 else 'out of'} {g['name']}"
    # This app never moves money: with a real saver, the moving is theirs.
    return said + (". Move it in your bank's app too" if _linked(data, g) else "")


def put_in_goal(ctx: ItemContext, data: dict, p: PutIn) -> ActionOutcome:
    cents = logic.to_cents(p.amount)
    if cents == 0:
        raise ActionError("How much?")
    money.settle(data, ctx.today)
    g = _goal(data, p.id, ctx.today)
    put_in(data, g, cents)
    return ActionOutcome(summary=_moved(data, g, cents), result={"id": g["id"]})


class Leftover(BaseModel):
    save: bool = Field(description="True puts what was left last pay into savings; False keeps it to spend")
    id: str | None = Field(default=None, description="The goal it goes to")


def leftover(ctx: ItemContext, data: dict, p: Leftover) -> ActionOutcome:
    money.settle(data, ctx.today)
    n = money.free_to_spend(data, ctx.today)
    cents = n.get("left_over_cents") or 0
    closed = (data["money"].get("closed") or {}).get("start")
    if not cents or not closed:
        raise ActionError("There's nothing left over to decide about.")
    data["money"]["leftover_answered"] = closed
    if not p.save:
        return ActionOutcome(summary=f"{_x(data, cents)} stays free to spend")
    g = _goal(data, p.id, ctx.today)
    put_in(data, g, cents)
    return ActionOutcome(summary=_moved(data, g, cents), result={"id": g["id"]})


# ------------------------------------------------------------------- kinds


class Tidy(BaseModel):
    to: dict[str, str] = Field(description="Old kind id → one of: " + ", ".join(kinds.KIND_IDS))


def tidy_kinds(ctx: ItemContext, data: dict, p: Tidy) -> ActionOutcome:
    bad = [v for v in p.to.values() if v not in kinds.KIND_IDS]
    if bad:
        raise ActionError(f"{bad[0]!r} isn't one of the ten kinds.")
    n = kinds.tidy(data, p.to)
    return ActionOutcome(summary=f"Tidied into {len(kinds.KIND_IDS)} kinds, {n} purchase{'s' if n != 1 else ''} moved along")


# ---------------------------------------------------------------- one line


class Line(BaseModel):
    text: str = Field(min_length=1, max_length=200, description="As they said it: \"lunch 14.50\", \"petrol 82.10 shell yesterday\"")


def add_line(ctx: ItemContext, data: dict, p: Line) -> ActionOutcome:
    from app.items.kinds.budget.actions import AddTransactions, TxnIn, add_transactions

    got = say.read_line(p.text, ctx.today, logic.learned_categories(data), {c["id"] for c in data["categories"]})
    if got is None:
        raise ActionError("Say what it was and how much, like \"lunch 14.50\".")
    made = add_transactions(ctx, data, AddTransactions(items=[TxnIn(amount=got["amount_cents"] / 100, payee=got["name"], date=got["date"], category_id=got["kind"])]))
    t = next(t for t in data["transactions"] if t["id"] == made.result["ids"][0])
    t["category_by"] = "auto"  # read from the words, not chosen
    return made


# ---------------------------------------------------------------- read-only


class NoArgs(BaseModel):
    pass


def free_now(ctx: ItemContext, data: dict, p: NoArgs) -> ActionOutcome:
    n = money.free_to_spend(data, ctx.today)
    cur = n["currency"]
    if not n["ok"]:
        return ActionOutcome(summary="", result={"say": n["say"], "missing": n["needs"]})
    return ActionOutcome(summary="", result={
        "say": n["say"], "free_to_spend": _x(data, n["free_cents"]), "payday": n["payday"], "days_left": n["days"], "a_day": n["per_day_text"],
        "how_it_was_made": [{"line": x["label"], "amount": money.exact(x["cents"], cur),
                             **({"parts": [{"what": i["label"], "amount": money.exact(i["cents"], cur), "note": i.get("note", "")} for i in x["items"]]} if x.get("items") else {})}
                            for x in n["lines"]],
        **({"what_helps": n["help"]["text"]} if n.get("help") else {}),
    })


class Afford(BaseModel):
    amount: Dollars = Field(gt=0)


def afford(ctx: ItemContext, data: dict, p: Afford) -> ActionOutcome:
    a = money.can_afford(data, ctx.today, logic.to_cents(p.amount))
    return ActionOutcome(summary="", result={"say": a["say"], "fits": a.get("yes"), "now": a.get("now", "")})


class Where(BaseModel):
    start: str | None = Field(default=None, pattern=DAY, description="First day; left out = since the last payday")
    end: str | None = Field(default=None, pattern=DAY, description="Last day, with it")


def where(ctx: ItemContext, data: dict, p: Where) -> ActionOutcome:
    a = logic.parse_day(p.start) if p.start else None
    z = (logic.parse_day(p.end) if p.end else ctx.today) + timedelta(days=1) if a else None
    w = money.where_it_went(data, ctx.today, a, z)
    if w is None:
        first = ctx.today.replace(day=1)
        w = money.where_it_went(data, ctx.today, first, ctx.today + timedelta(days=1))
    assert w is not None
    return ActionOutcome(summary="", result={"from": w["start"], "up_to": w["end"], "spent": _x(data, w["total_cents"]), "on_bills": _x(data, w["bills_cents"]),
                                             "kinds": [{"kind": r["name"], "spent": _x(data, r["cents"]), "purchases": r["count"]} for r in w["kinds"]]})


ACTIONS = [
    ItemAction("free_to_spend", "THE number: what's free to spend until payday, and how it was worked out, line by line. Quote `say`. Use for \"how much have I got\", \"are we OK\", \"what's my budget\".", NoArgs, free_now, writes=False),
    ItemAction("can_afford", "Does something fit before payday? Give the price; quote `say`.", Afford, afford, writes=False),
    ItemAction("where_it_went", "Spending per kind since the last payday (or between two days), with bills apart.", Where, where, writes=False),
    ItemAction("add_line", "Add one purchase from a line in their words (\"lunch 14.50\", \"petrol 82.10 shell yesterday\"); the kind is worked out.", Line, add_line),
    ItemAction("set_up", "First set-up (or a fresh start): what they're paid, the next payday, what has to be paid. Then the number exists.", SetUp, set_up),
    ItemAction("set_pays", "Change what they're paid: the whole list of pays (amount after tax, how often, next payday).", SetPays, set_pays),
    ItemAction("report_pay", "One payday was different: another amount came, or it hasn't come yet.", ReportPay, report_pay),
    ItemAction("update_bill", "Change a bill or subscription (name, amount, how often, next due day, reminder) or take it off.", UpdateBill, update_bill),
    ItemAction("answer_bill", "A charge the app found: is it a bill? yes counts it, no leaves it out.", AnswerBill, answer_bill),
    ItemAction("put_in_goal", "Move dollars from what's free to spend into a savings goal (negative: back out). Only in this budget: it never moves real money.", PutIn, put_in_goal),
    ItemAction("leftover", "Decide about what was left at the last payday: save it, or keep it to spend.", Leftover, leftover),
    ItemAction("dismiss", "Wave away one of the app's own hints.", Dismiss, dismiss, chat=False),
    ItemAction("tidy_kinds", "Fold an older budget's many kinds into the ten. Only after they've seen where each goes and said yes.", Tidy, tidy_kinds, chat=False),
]
