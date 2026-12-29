"""Budget: Up Bank's own way of putting money aside in the number, older files
brought along, the actions around the number, and one budget for the house."""
from __future__ import annotations

import asyncio
import copy
import json
import uuid
from datetime import date, datetime, timedelta

import httpx
import pytest

from app.items.kinds.budget import SPEC, kinds, money, receipt, up, upgrade
from app.items.kinds.budget.models import BudgetData
from app.items.spec import ActionError
from tests.test_item_budget import ACCOUNTS, TZ, _auth, client, ctx, fresh, txn, up_account, up_txn  # noqa: F401

NOW = datetime(2026, 12, 30, 12, 0, tzinfo=TZ)
TODAY = NOW.date()


def new() -> dict:
    return SPEC.template(ctx(NOW))


async def act(d: dict, action: str, args: dict | None = None, now: datetime = NOW):
    """One action as the server runs it: on the file, then its last touch."""
    from app.items import service

    was = copy.deepcopy(d)
    out = await service.run_action(ctx(now), SPEC, d, action, args or {})
    if d != was:
        clean = SPEC.validate(d)
        upgrade.on_save(was, clean, None, now.date())
        d.clear()
        d.update(SPEC.validate(clean))
    return out


async def do(d: dict, action: str, /, **args):
    return await act(d, action, args)


def number(d: dict, today: date = TODAY) -> dict:
    return money.free_to_spend(d, today)


def line(n: dict, key: str) -> int:
    return next((x["cents"] for x in n["lines"] if x["key"] == key), 0)


async def ready() -> dict:
    """Paid $2,000 on 24 December, next on 7 January."""
    d = new()
    await do(d, "set_up", pays=[{"name": "Pay", "amount": 2000, "frequency": "fortnightly", "next": "2027-01-07"}])
    return d


# ==================================================== Up, through the real merge


def sync(d: dict, rows: list[dict], *, window: str | None = "2026-12-01T00:00:00+11:00", accounts=ACCOUNTS) -> up.MergeStats:
    return up.merge_up(d, accounts, rows, tz=TZ, now=NOW, window_start=window, complete=True)


def test_up_moves_covers_forwards_and_round_ups():
    d = asyncio.run(ready())
    before = number(d)["free_cents"]
    assert before == 200_000
    rows = [
        # An ordinary purchase with a round-up: $84.32 spent, 68c saved.
        up_txn("a", "2026-12-27T10:00:00+11:00", -8432, "Woolworths", category="groceries", parent="home", round_up=-68),
        up_txn("a2", "2026-12-27T10:00:01+11:00", 68, "Round Up", account="acc-saver", transfer="acc-spend"),
        # $200 put into a saver: set aside, not spent.
        up_txn("b", "2026-12-28T09:00:00+11:00", -20000, "Transfer to Holiday", transfer="acc-saver"),
        up_txn("b2", "2026-12-28T09:00:01+11:00", 20000, "Transfer from Spending", account="acc-saver", transfer="acc-spend"),
        # $60 dinner, covered from the saver: spent once, and savings pays it.
        up_txn("c", "2026-12-29T19:00:00+11:00", -6000, "Dinner", category="restaurants-and-cafes", parent="good-life"),
        up_txn("c2", "2026-12-29T19:05:00+11:00", 6000, "Cover from Holiday", transfer="acc-saver"),
        up_txn("c3", "2026-12-29T19:05:01+11:00", -6000, "Cover to Spending", account="acc-saver", transfer="acc-spend"),
    ]
    sync(d, rows)
    n = number(d)
    assert line(n, "spent") == -(8432 + 6000)
    assert line(n, "savings") == -(20000 + 68) and line(n, "back") == 6000
    assert n["free_cents"] == 200_000 - 8432 - 6000 - 20068 + 6000
    # The same rows again change nothing.
    sync(d, rows)
    assert number(d)["free_cents"] == n["free_cents"]
    # Forward: Up pays a saver's bill straight from it. Only its own rows move.
    rows.append(up_txn("f", "2026-12-29T20:00:00+11:00", -1500, "Forward to Spending", account="acc-saver", transfer="acc-spend"))
    rows.append(up_txn("f2", "2026-12-29T20:00:01+11:00", 1500, "Forward from Holiday", transfer="acc-saver"))
    sync(d, rows)
    assert number(d)["free_cents"] == n["free_cents"] + 1500 and line(number(d), "in") == 0


def test_a_hold_that_settles_for_another_amount_or_never_corrects_itself():
    d = asyncio.run(ready())
    held = up_txn("h", "2026-12-29T08:00:00+11:00", -10000, "Ampol", status="HELD", category="fuel", parent="transport")
    sync(d, [held])
    assert number(d)["free_cents"] == 190_000
    settled = up_txn("h", "2026-12-29T08:00:00+11:00", -8210, "Ampol", category="fuel", parent="transport")
    sync(d, [settled])
    assert number(d)["free_cents"] == 200_000 - 8210
    sync(d, [settled, up_txn("x", "2026-12-29T09:00:00+11:00", -5000, "Hotel", status="HELD")])
    assert number(d)["free_cents"] == 200_000 - 8210 - 5000
    sync(d, [settled])  # let go: Up doesn't list it any more
    assert number(d)["free_cents"] == 200_000 - 8210


def test_up_kinds_land_in_the_ten():
    d = new()
    sync(d, [up_txn("a", "2026-12-27T10:00:00+11:00", -900, "Opal", category="public-transport", parent="transport"),
             up_txn("b", "2026-12-27T10:00:00+11:00", -900, "Lunch", category="restaurants-and-cafes", parent="good-life")])
    assert {t["payee"]: t["category_id"] for t in d["transactions"]} == {"Opal": "getting_around", "Lunch": "eating_out"}


# ========================================================= older files


def old_file() -> dict:
    """Two years of purchases, forty kinds, rules, goals and bills."""
    d = fresh()
    d["settings"].update(pay_frequency="fortnightly", next_payday="2027-01-07")
    day = date(2025, 1, 9)
    while day <= TODAY:
        d["transactions"].append(txn(f"p{day}", day.isoformat(), 210_000, "Acme Pty Ltd", "salary", source="csv", account_id=None))
        day += timedelta(days=14)
    for i in range(300):
        dd = TODAY - timedelta(days=i * 2)
        d["transactions"].append(txn(f"g{i}", dd.isoformat(), -4_000 - i, "Coles", "groceries", source="csv"))
    for i in range(12):
        y, m = money._shift(2026, 1, i)
        d["transactions"].append(txn(f"n{i}", f"{y}-{m:02d}-12", -1_899, "Netflix", "subscriptions", source="csv"))
    d["transactions"].append(txn("d1", "2026-12-26", -4_000, "Taxi", "rideshare", source="csv"))
    d["rules"] = [{"id": "r1", "match": "contains", "pattern": "taxi", "category_id": "rideshare"}]
    d["goals"] = [{"id": "g1", "name": "Japan", "target_cents": 500_000, "saved_cents": 120_000}]
    d["months"] = [{"month": "2026-12", "assigned": {"rideshare": 5_000, "fuel": 9_000}}]
    from app.items.kinds.budget import subscriptions

    subscriptions.merge(d, TODAY)
    return json.loads(json.dumps(d))


def test_an_older_budget_comes_along_whole(monkeypatch):
    from app.items import spec

    tok = spec._TEXT_NOW.set(NOW)
    try:
        d = old_file()
        was = copy.deepcopy(d)
        got = SPEC.validate(upgrade.migrate(copy.deepcopy(d), 1))
        assert upgrade.migrate(copy.deepcopy(got), 2) == got  # a second run changes nothing
    finally:
        spec._TEXT_NOW.reset(tok)
    base = SPEC.validate(was)
    for part in ("transactions", "categories", "groups", "rules", "goals", "months", "accounts", "carry_in"):
        assert got.get(part) == base.get(part), part
    # Its pays are known from the bank; it's asked once whether that's right.
    assert [(p["amount_cents"], p["frequency"]) for p in got["pays"]] == [(210_000, "fortnightly")] and got["settings"]["pay_guess"]
    assert next(s for s in got["subscriptions"] if s["name"] == "Netflix")["user_status"] == "confirmed"
    n = number(got)
    assert n["ok"] and n["nudge"]["kind"] == "guess"


async def test_tidying_moves_everything_and_changes_no_sum():
    d = SPEC.validate(old_file())
    spent = -sum(t["amount_cents"] for t in d["transactions"] if t["amount_cents"] < 0)
    plan = {m["id"]: m["to"] for m in kinds.tidy_plan(d)}
    assert plan["rideshare"] == "getting_around" and "groceries" not in plan
    await do(d, "tidy_kinds", to=plan)
    assert kinds.is_tidy(d) and {c["id"] for c in d["categories"] if c["kind"] == "expense"} == set(kinds.KIND_IDS)
    ids = {c["id"] for c in d["categories"]}
    assert all(t["category_id"] in ids for t in d["transactions"])
    assert -sum(t["amount_cents"] for t in d["transactions"] if t["amount_cents"] < 0) == spent
    assert d["rules"][0]["category_id"] == "getting_around"
    assert d["months"][0]["assigned"] == {"getting_around": 14_000}
    with pytest.raises(ActionError):
        await do(d, "tidy_kinds", to={"groceries": "nonsense"})


# ==================================================== actions around the number


async def test_three_questions_then_the_number():
    d = new()
    assert number(d)["ok"] is False and number(d)["needs"] == "pay"
    r = await do(d, "set_up", pays=[{"name": "Pay", "amount": 2000, "frequency": "fortnightly", "next": "2027-01-07"}],
                 bills=[{"name": "Rent", "amount": 600, "cadence": "fortnightly", "next_due": "2027-01-04"}, {"name": "Electricity", "amount": 260, "cadence": "monthly"}],
                 spent_before=100)
    n = number(d)
    assert n["ok"] and r.summary == n["say"]
    assert n["free_cents"] == 200_000 - 60_000 - 12_000 - 10_000  # $260 a month is $120 a fortnight
    # Doing it again changes the bills it knows, and doesn't double them.
    await do(d, "set_up", pays=[{"name": "Pay", "amount": 2000, "frequency": "fortnightly", "next": "2027-01-07"}], bills=[{"name": "rent", "amount": 650, "cadence": "fortnightly", "next_due": "2027-01-04"}])
    assert [s["name"] for s in d["subscriptions"]] == ["Rent", "Electricity"] and d["subscriptions"][0]["amount_cents"] == 65_000
    with pytest.raises(ActionError):
        await do(new(), "set_up", pays=[{"amount": 2000, "frequency": "weekly"}])


async def test_a_pay_that_hasnt_come_and_one_that_was_different():
    d = await ready()
    pid = d["pays"][0]["id"]
    n = number(d, date(2027, 1, 7))
    assert n["start"] == "2027-01-07" and n["free_cents"] == 400_000
    # It didn't come: back to the old period, its money still to live on.
    late = datetime(2027, 1, 7, 12, 0, tzinfo=TZ)
    await act(d, "add_line", {"text": "lunch 20"}, now=late)
    assert d["money"]["start"] in ("2026-12-24", "2027-01-07")
    await act(d, "report_pay", {"pay_id": pid, "due": "2027-01-07", "waiting": True}, now=late)
    n = number(d, date(2027, 1, 7))
    assert n["late"] and n["start"] == "2026-12-24" and n["free_cents"] == 198_000
    await act(d, "report_pay", {"pay_id": pid, "due": "2027-01-07", "amount": 1500}, now=late)
    n = number(d, date(2027, 1, 7))
    assert not n["late"] and n["free_cents"] == 200_000 + 150_000 - 2_000


async def test_savings_leave_the_number_and_come_back():
    d = await ready()
    r = await do(d, "add_goal", name="Japan", target=5000, each_pay=250)
    gid = r.result["id"]
    assert number(d)["free_cents"] == 175_000 and d["goals"][0]["saved_cents"] == 25_000
    await do(d, "put_in_goal", id=gid, amount=50)
    assert number(d)["free_cents"] == 170_000
    await do(d, "put_in_goal", id=gid, amount=-50)
    await do(d, "update_goal", id=gid, each_pay=100)
    assert number(d)["free_cents"] == 190_000 and d["goals"][0]["saved_cents"] == 10_000
    with pytest.raises(ActionError):
        await do(d, "put_in_goal", id=gid, amount=-500)
    # Correcting what's in it moves nothing.
    await do(d, "update_goal", id=gid, saved=900)
    assert number(d)["free_cents"] == 190_000
    # Every payday it gets its part by itself.
    n = number(d, date(2027, 1, 8))
    assert line(n, "savings") == -10_000


async def test_what_was_left_is_asked_about_once():
    d = await ready()
    then = datetime(2027, 1, 8, 9, 0, tzinfo=TZ)
    n = number(d, then.date())
    assert n["nudge"]["kind"] == "leftover" and n["left_over_cents"] == 200_000 and n["free_cents"] == 400_000
    kept = copy.deepcopy(d)
    await act(kept, "leftover", {"save": False}, now=then)
    assert number(kept, then.date())["free_cents"] == 400_000 and not number(kept, then.date())["left_over_cents"]
    await act(d, "leftover", {"save": True}, now=then)
    assert number(d, then.date())["free_cents"] == 200_000 and d["goals"][0]["name"] == "Savings" and d["goals"][0]["saved_cents"] == 200_000


async def test_a_found_charge_counts_after_a_yes():
    d = await ready()
    d["transactions"] = [txn(f"s{i}", f"2026-{m}-28", -4_500, "Fit Club", "fun", source="csv") for i, m in enumerate(("09", "10", "11"))]
    await do(d, "detect_subscriptions")
    before = number(d)
    assert before["nudge"]["kind"] == "bill" and line(before, "bills") == 0
    sid = before["nudge"]["id"]
    no = copy.deepcopy(d)
    await do(no, "answer_bill", id=sid, yes=False)
    assert number(no)["nudge"] is None and line(number(no), "bills") == 0
    await do(d, "answer_bill", id=sid, yes=True)
    assert line(number(d), "bills") < 0
    await do(d, "update_bill", id=sid, amount=50)
    assert d["subscriptions"][0]["amount_cents"] == 5_000 and d["subscriptions"][0]["source"] == "manual"
    await do(d, "update_bill", id=sid, remove=True)
    assert line(number(d), "bills") == 0


async def test_one_line_and_what_it_cannot_read():
    d = await ready()
    r = await do(d, "add_line", text="petrol 82.10 shell yesterday")
    t = next(x for x in d["transactions"] if x["id"] == r.result["ids"][0])
    assert (t["amount_cents"], t["category_id"], t["date"]) == (-8_210, "getting_around", "2026-12-29")
    with pytest.raises(ActionError):
        await do(d, "add_line", text="hello")


async def test_chat_reads_the_number_and_changes_nothing():
    d = await ready()
    was = copy.deepcopy(d)
    r = await do(d, "free_to_spend")
    assert r.result["say"] == number(d)["say"] and r.result["free_to_spend"] == "$2,000"
    assert (await do(d, "can_afford", amount=480)).result["fits"] is True
    assert (await do(d, "can_afford", amount=4800)).result["fits"] is False
    assert (await do(d, "where_it_went")).result["spent"] == "$0"
    assert d == was
    assert number(d)["say"] in SPEC.to_text(d) or "free to spend" in SPEC.to_text(d)


def test_a_receipt_is_checked_and_never_followed():
    d = new()
    got = receipt.checked({"shop": "WOOLWORTHS 1234 SYDNEY", "total": "$1,045.20", "date": "2026-12-29"}, d, TODAY)
    assert got and got["amount_cents"] == -104_520 and got["kind"] == "groceries" and got["date"] == "2026-12-29"
    assert receipt.checked({"shop": "x", "total": ""}, d, TODAY) is None and receipt.checked([], d, TODAY) is None
    odd = receipt.checked({"shop": "see https://evil.example/x now", "total": "5", "date": "2031-01-01"}, d, TODAY)
    assert odd and "http" not in odd["name"] and odd["date"] == TODAY.isoformat() and odd["kind"] is None


def test_five_years_stays_quick():
    import time

    d = old_file()
    row = d["transactions"][100]
    d["transactions"] = [{**row, "id": f"t{i}", "date": (TODAY - timedelta(days=i // 6)).isoformat()} for i in range(11_000)] + [t for t in d["transactions"] if t["amount_cents"] > 0]
    d = BudgetData.model_validate(d).model_dump(mode="json")
    d["pays"] = upgrade.guess_pays(d, TODAY)
    t0 = time.perf_counter()
    n = number(d)
    assert n["ok"] and time.perf_counter() - t0 < 0.5


# =================================================== one budget for the house


@pytest.fixture
async def pair(db):
    from app.auth.models import User

    out = []
    for i, role in enumerate(("user", "user", "admin")):
        out.append(User(email=f"h{i}-{uuid.uuid4().hex[:6]}@example.com", username=f"h{i}{uuid.uuid4().hex[:6]}", password_hash="x", role=role, settings={"timezone": "Australia/Sydney"}))
    db.add_all(out)
    await db.commit()
    return out


async def _budget(client: httpx.AsyncClient, who) -> str:
    await client.post("/api/items/store/budget", headers=_auth(who))
    r = await client.post("/api/items", headers=_auth(who), json={"kind": "budget", "title": "Budget"})
    assert r.status_code == 201, r.text
    return r.json()["file_id"]


K = "/api/items/k/budget"


async def test_one_budget_for_two(client, db, pair):  # noqa: F811
    ana, ben, admin = pair
    ana_id = ana.id
    fid = await _budget(client, ana)
    own = await _budget(client, ben)
    today = datetime.now(TZ).date()
    r = await client.post(f"/api/items/{fid}/actions/set_up", headers=_auth(ana), json={"args": {
        "pays": [{"amount": 2000, "frequency": "fortnightly", "next": (today + timedelta(days=9)).isoformat()}],
        "bills": [{"name": "Rent", "amount": 600, "cadence": "fortnightly", "next_due": (today + timedelta(days=3)).isoformat()}]}})
    assert r.status_code == 200, r.text
    await client.post(f"/api/items/{own}/actions/add_line", headers=_auth(ben), json={"args": {"text": "coffee 4"}})

    # Before a yes: nothing of it opens, and the invite says only who asks.
    assert (await client.get(f"{K}/{fid}/now", headers=_auth(ben))).status_code == 404
    r = await client.post(f"{K}/{fid}/house", headers=_auth(ana), json={"people": [str(ben.id)]})
    assert r.status_code == 200 and [p["joined"] for p in r.json()["people"]] == [True, False]
    inv = (await client.get(f"{K}/house", headers=_auth(ben))).json()["invites"]
    assert len(inv) == 1 and set(inv[0]) == {"file_id", "from"}
    assert (await client.get(f"{K}/{fid}/now", headers=_auth(ben))).status_code == 404
    # Nobody joins what they weren't asked into.
    assert (await client.post(f"{K}/house/{fid}/join", headers=_auth(admin))).status_code == 400

    assert (await client.post(f"{K}/house/{fid}/join", headers=_auth(ben))).status_code == 200
    from app.items import service

    row, _doc = await service.primary_file(db, ben, "budget")  # type: ignore[misc]
    assert str(row.id) == fid  # Today, chat and the phone follow this

    # Two people adding at once lose nothing, and each row says whose it is.
    async def add(who, text):
        return await client.post(f"/api/items/{fid}/actions/add_line", headers=_auth(who), json={"args": {"text": text}})

    for x in await asyncio.gather(add(ana, "lunch 14.50"), add(ben, "petrol 82.10")):
        assert x.status_code == 200, x.text
    a, b = [(await client.get(f"{K}/{fid}/now", headers=_auth(u))).json() for u in (ana, ben)]
    assert a["number"] == b["number"] and a["number"]["spent_cents"] == 9_660
    assert (a["mine"], b["mine"]) == (True, False) and b["bring"] == 1
    data = (await client.get(f"/api/items/{fid}", headers=_auth(ben))).json()["data"]
    assert {t["payee"]: t["added_by"] for t in data["transactions"]} == {"Lunch": str(ana.id), "Petrol": str(ben.id)}

    # Reminders reach both.
    from sqlalchemy import select

    from app.items.models import ItemReminder

    got = set((await db.execute(select(ItemReminder.user_id).where(ItemReminder.file_id == uuid.UUID(fid)))).scalars())
    assert got == {ana.id, ben.id}

    # Ben's own coffee comes along once, and stays in Ben's own budget too.
    assert (await client.post(f"{K}/{fid}/bring", headers=_auth(ben))).json() == {"added": 1}
    assert (await client.post(f"{K}/{fid}/bring", headers=_auth(ben))).json() == {"added": 0}
    assert len((await client.get(f"/api/items/{own}", headers=_auth(ben))).json()["data"]["transactions"]) == 1

    # An admin is nobody here.
    for url in (f"{K}/{fid}/now", f"/api/items/{fid}", f"{K}/{fid}/where?start=2026-01-01&end=2026-02-01"):
        assert (await client.get(url, headers=_auth(admin))).status_code == 404
    assert (await client.post(f"{K}/{fid}/ask", headers=_auth(admin), json={"text": "how much is left"})).status_code == 404

    # Only its owner takes somebody off; leaving gives Ben their own back.
    assert (await client.delete(f"{K}/{fid}/house?who={ana.id}", headers=_auth(ben))).status_code == 400
    assert (await client.delete(f"{K}/{fid}/house", headers=_auth(ben))).status_code == 200
    assert (await client.get(f"{K}/{fid}/now", headers=_auth(ben))).status_code == 404
    row, _doc = await service.primary_file(db, ben, "budget")  # type: ignore[misc]
    assert str(row.id) == own
    db.expire_all()
    assert set((await db.execute(select(ItemReminder.user_id).where(ItemReminder.file_id == uuid.UUID(fid)))).scalars()) == {ana_id}


async def test_asking_somebody_who_blocked_you_and_saying_no(client, db, pair):  # noqa: F811
    ana, ben, other = pair
    fid = await _budget(client, ana)
    assert (await client.post(f"{K}/{fid}/house", headers=_auth(ben), json={"people": [str(other.id)]})).status_code == 404
    await client.post(f"{K}/{fid}/house", headers=_auth(ana), json={"people": [str(ben.id)]})
    assert (await client.post(f"{K}/house/{fid}/no", headers=_auth(ben))).status_code == 200
    assert (await client.get(f"{K}/house", headers=_auth(ben))).json()["invites"] == []
    assert (await client.post(f"{K}/house/{fid}/join", headers=_auth(ben))).status_code == 400
    # Only the owner asks people in.
    await client.post(f"{K}/{fid}/house", headers=_auth(ana), json={"people": [str(ben.id)]})
    await client.post(f"{K}/house/{fid}/join", headers=_auth(ben))
    assert (await client.post(f"{K}/{fid}/house", headers=_auth(ben), json={"people": [str(other.id)]})).status_code == 400
    # The bank stays its owner's.
    assert (await client.post(f"{K}/{fid}/up/connect", headers=_auth(ben), json={"token": "up:yeah:x"})).status_code in (403, 404)


async def test_ask_in_the_box(client, pair):  # noqa: F811
    ana = pair[0]
    fid = await _budget(client, ana)
    today = datetime.now(TZ).date()
    await client.post(f"/api/items/{fid}/actions/set_up", headers=_auth(ana), json={"args": {"pays": [{"amount": 2000, "frequency": "weekly", "next": (today + timedelta(days=5)).isoformat()}]}})
    r = await client.post(f"{K}/{fid}/ask", headers=_auth(ana), json={"text": "Can we afford tyres at 480?"})
    assert r.status_code == 200 and r.json()["answer"].startswith("Yes")
    r = await client.post(f"{K}/{fid}/ask", headers=_auth(ana), json={"text": "what is the meaning of life?"})
    assert r.json()["answer"] is None
    # No model here: a photo says what to do instead, and nothing is added.
    r = await client.post(f"{K}/{fid}/receipt", headers=_auth(ana), files={"photo": ("r.jpg", b"not a photo", "image/jpeg")})
    assert r.status_code == 400


async def test_a_statement_says_whats_new_and_finds_the_pay(client, pair):  # noqa: F811
    ana, ben, admin = pair
    fid = await _budget(client, ana)
    today = datetime.now(TZ).date()
    day = lambda n: (today - timedelta(days=n)).isoformat()  # noqa: E731
    rows = [{"date": day(n), "amount": 1850, "description": "SALARY BRIGHTWATER"} for n in (3, 17, 31)]
    rows += [{"date": day(2), "amount": -4.5, "description": "CORNER CAFE"}] * 2 + [{"date": day(1), "amount": -61.2, "description": "ALDI"}]
    look = lambda who, r: client.post(f"{K}/{fid}/statement", headers=_auth(who), json={"account_id": None, "rows": r})  # noqa: E731
    assert (await look(ana, rows)).json() == {"new": 6, "here": 0}
    r = await client.post(f"/api/items/{fid}/actions/import_transactions", headers=_auth(ana), json={"args": {"rows": rows}})
    assert r.json()["result"]["imported"] == 6
    # The same file again adds nothing; one more coffee that day is one more.
    assert (await look(ana, rows)).json() == {"new": 0, "here": 6}
    assert (await look(ana, [*rows, rows[3]])).json() == {"new": 1, "here": 6}
    assert (await look(ben, rows)).status_code in (403, 404) and (await look(admin, rows)).status_code in (403, 404)
    data = (await client.get(f"/api/items/{fid}", headers=_auth(ana))).json()["data"]
    assert {t["payee"].lower(): t.get("category_id") for t in data["transactions"]}["aldi"] == "groceries"  # known by its name
    # The pay was found in it, and is a question until they say so.
    n = (await client.get(f"{K}/{fid}/now", headers=_auth(ana))).json()
    assert n["number"]["ok"] and n["number"]["guess"] and n["number"]["payday"] == (today + timedelta(days=11)).isoformat()


async def test_when_bills_come_and_when_savings_get_there(client, pair):  # noqa: F811
    ana = pair[0]
    fid = await _budget(client, ana)
    today = datetime.now(TZ).date()
    on = lambda n: (today + timedelta(days=n)).isoformat()  # noqa: E731
    act = lambda do_, **a: client.post(f"/api/items/{fid}/actions/{do_}", headers=_auth(ana), json={"args": a})  # noqa: E731
    await act("set_up", pays=[{"amount": 2000, "frequency": "fortnightly", "next": on(9)}],
              bills=[{"name": "Rent", "amount": 600, "cadence": "fortnightly", "next_due": on(3)}, {"name": "Water", "amount": 90, "cadence": "quarterly"}])
    await act("add_goal", name="Japan", target=1000, each_pay=100, saved=350)
    n = (await client.get(f"{K}/{fid}/now", headers=_auth(ana))).json()
    assert [b["day"] for b in n["bills"].values()] == [on(3)]  # Water has no day yet
    (g,) = n["savings"]
    left = -(-(g["target_cents"] - g["have_cents"]) // g["each_pay_cents"])
    then = today + timedelta(days=14 * left)
    assert g["name"] == "Japan" and g["there"] == f"{then.strftime('%B')} {then.year}"


# ================================================= the same number everywhere


async def test_the_same_number_in_the_app_today_chat_voice_and_the_widget(client, db, pair, monkeypatch):  # noqa: F811
    from app.chat.tools.base import ToolContext, ToolError
    from app.chat.tools.money import MyMoneyTool, take_back
    from app.items.looking import item as looked_at
    from app.talk import instant
    from app.today.hub import budget_section
    from app.widgets import glance

    ana, _ben, admin = pair
    fid = await _budget(client, ana)
    now = datetime.now(TZ)
    today = now.date()
    r = await client.post(f"/api/items/{fid}/actions/set_up", headers=_auth(ana), json={"args": {
        "pays": [{"amount": 2000, "frequency": "fortnightly", "next": (today + timedelta(days=9)).isoformat()}],
        "bills": [{"name": "Internet", "amount": 79, "cadence": "fortnightly", "next_due": (today + timedelta(days=2)).isoformat()}]}})
    assert r.status_code == 200, r.text
    n = (await client.get(f"{K}/{fid}/now", headers=_auth(ana))).json()["number"]
    assert n["free_cents"] == 192_100 and n["free_text"] == "$1,921"

    from app.items import service

    _row, doc = await service.primary_file(db, ana, "budget")  # type: ignore[misc]
    sec = budget_section(uuid.UUID(fid), doc.data, today)
    assert sec and sec["free"] == n["free_text"] and sec["payday"] == n["payday"] and [b["name"] for b in sec["bills"]] == ["Internet"]
    got = (await glance.build(db, ana, ["budget"], now))["budget"]
    assert got["left"] == n["free_text"] and got["state"] == "ok"

    ctx_ = ToolContext(db=db, user=ana, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn={})
    said = await MyMoneyTool().run(ctx_, {"do": "left"})
    assert said.content == n["say"]
    voice = await instant.answer(ana, "How much can I spend?", caps=[], tz="Australia/Sydney", away=False)
    assert voice and voice.say == n["say"] and voice.private
    voice = await instant.answer(ana, "Can we afford tyres at $480?", caps=[], tz="Australia/Sydney", away=False)
    assert voice and voice.say == (await MyMoneyTool().run(ctx_, {"do": "afford", "amount": 480})).content
    look = await looked_at(db, ana, fid)
    assert look and n["say"] in look.says and look.tools[0] == "my_money"
    assert "What's in it now (JSON)" not in look.says

    # What they bought, in one call; undo takes it off again.
    out = await MyMoneyTool().run(ctx_, {"do": "add", "lines": ["lunch 14.50", "petrol 82.10 shell yesterday"]})
    after = (await client.get(f"{K}/{fid}/now", headers=_auth(ana))).json()["number"]
    assert after["free_cents"] == n["free_cents"] - 9_660 and after["say"] in out.content
    await take_back(db, ana, out.meta["take_back"])
    await db.commit()
    assert (await client.get(f"{K}/{fid}/now", headers=_auth(ana))).json()["number"]["free_cents"] == n["free_cents"]
    with pytest.raises(ToolError):
        await MyMoneyTool().run(ctx_, {"do": "add", "lines": ["lunch"]})

    # Nobody else, an admin neither.
    with pytest.raises(service.ItemNotFound):
        await looked_at(db, admin, fid)
    with pytest.raises(ToolError):
        await MyMoneyTool().run(ToolContext(db=db, user=admin, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4(), turn={}), {"do": "left"})
    assert await instant.answer(admin, "How much can I spend?", caps=[], tz="Australia/Sydney", away=False) is None


@pytest.mark.parametrize("words, cents", [
    ("How much can I spend?", 0), ("How much money do we have left until payday?", 0), ("What's my budget looking like?", 0), ("how much have I got left to spend", 0),
    ("Can we afford tyres at $480?", 48_000), ("Can I afford 60 dollars for shoes", 6_000), ("can we afford dinner for 45.50", 4_550),
])
def test_money_said_out_loud(words, cents):
    from app.talk import instant

    a = instant.parse(words)
    assert a and a.kind == "money" and a.cents == cents


@pytest.mark.parametrize("words", ["How much time have I got left?", "Can we afford a couch for $1,200 and tyres at 480", "Can we afford a holiday?", "How much can I spend on food and put 50 in savings", "How much is left of the cake"])
def test_money_left_to_the_model(words):
    from app.talk import instant

    a = instant.parse(words)
    assert a is None or a.kind != "money"


def test_the_brief_speaks_of_money_on_payday_and_below_zero():
    from app.today import brief
    from tests.brief_days import day

    base = {"ok": True, "url": "/apps/budget/f", "over": False, "today_is_payday": False}
    raw = day("thu 8:10")
    raw["money"] = {**base, "free": "$1,240", "payday": (raw["now"].date() + timedelta(days=14)).isoformat()}
    assert "1,240" not in " ".join(f.text for f in brief.facts(raw))
    raw["money"]["today_is_payday"] = True
    fact = next(f for f in brief.facts(raw) if f.kind == "money")
    assert fact.text == "It's payday, and $1,240 is free to spend." and fact.local
    raw["money"].update(over=True, free="$40", payday=(raw["now"].date() + timedelta(days=3)).isoformat())
    assert next(f for f in brief.facts(raw) if f.kind == "money").text.startswith("You're over by $40, and payday is ")
