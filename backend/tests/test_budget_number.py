"""Budget's one number: what's free to spend until payday (``money.py``).
Every case is worked out by hand here, in whole cents."""
from __future__ import annotations

import copy
from datetime import date, timedelta

import pytest

from app.items.kinds.budget import money
from app.items.kinds.budget.models import BudgetData

D = date.fromisoformat


def pay(cents=200_000, every="fortnightly", nxt="2027-01-07", **kw) -> dict:
    return {"id": kw.pop("id", "p1"), "name": kw.pop("name", "Pay"), "amount_cents": cents, "frequency": every, "next": nxt, **kw}


def bill(name: str, cents: int, due: str | None, every="monthly", **kw) -> dict:
    return {"id": kw.pop("id", "b_" + name.lower().replace(" ", "_")), "name": name, "amount_cents": cents, "cadence": every, "next_due": due,
            "source": "manual", "kind": "bill", **kw}


_n = 0


def buy(day: str, cents: int, payee="Lunch", cat: str | None = "food", **kw) -> dict:
    """Money out is a positive number here."""
    global _n
    _n += 1
    return {"id": kw.pop("id", f"t{_n}"), "date": day, "amount_cents": -cents, "payee": payee, "category_id": cat, **kw}


CATS = [{"id": "food", "group_id": "g", "name": "Groceries"}, {"id": "salary", "group_id": "i", "name": "Pay", "kind": "income"}]


def book(pays=(), bills=(), txns=(), goals=(), accounts=(), money_=None, **settings) -> dict:
    return BudgetData(
        pays=list(pays), subscriptions=list(bills), transactions=list(txns), goals=list(goals), accounts=list(accounts), money=money_ or {},
        settings=settings, groups=[{"id": "g", "name": "G"}, {"id": "i", "name": "I"}], categories=CATS,
    ).model_dump(mode="json")


def free(data: dict, today: str) -> int:
    n = money.free_to_spend(data, D(today))
    assert n["ok"], n
    assert sum(x["cents"] for x in n["lines"]) == n["free_cents"]  # the sum shown is the sum
    return n["free_cents"]


def line(n: dict, key: str) -> int:
    return next((x["cents"] for x in n["lines"] if x["key"] == key), 0)


# ------------------------------------------------------------- the plain sum


def test_pay_less_bills_savings_and_spending():
    d = book([pay()], [bill("Power", 13_000, "2026-12-30"), bill("Internet", 7_900, "2027-01-02")],
             [buy("2026-12-24", 4_200), buy("2026-12-28", 1_450), buy("2026-12-20", 99_900)],
             [{"id": "g1", "name": "Holiday", "target_cents": 300_000, "each_pay_cents": 25_000, "put_cents": 25_000}])
    n = money.free_to_spend(d, D("2026-12-29"))
    assert (n["start"], n["payday"], n["days"], n["length"], n["gone"]) == ("2026-12-24", "2027-01-07", 9, 14, 5)
    assert line(n, "pay") == 200_000 and line(n, "savings") == -25_000 and line(n, "spent") == -5_650
    assert line(n, "bills") == -20_900  # both fall before payday, nothing was put aside yet
    assert n["free_cents"] == 200_000 - 20_900 - 25_000 - 5_650 == 148_450
    assert n["free_text"] == "$1,484" and n["per_day_cents"] == 148_450 // 9
    assert n["say"] == "You have $1,484 free to spend until payday, Thursday 7 January. That's $164 a day."


def test_nothing_is_made_up_when_something_is_missing():
    for d, needs in ((book(), "pay"), (book([pay(cents=0)]), "pay"), (book([pay(nxt=None)]), "payday")):
        n = money.free_to_spend(d, D("2026-12-29"))
        assert n["ok"] is False and n["needs"] == needs and n["free_cents"] is None and n["say"] and "$" not in n["say"]


def test_fresh_file_and_old_file_need_a_pay():
    assert money.free_to_spend({}, D("2026-12-29"))["needs"] == "pay"


# ------------------------------------------------------------------- paydays


@pytest.mark.parametrize(("every", "nxt", "today", "start", "payday"), [
    ("weekly", "2027-01-07", "2026-12-29", "2026-12-24", "2026-12-31"),
    ("weekly", "2027-01-07", "2026-12-31", "2026-12-31", "2027-01-07"),  # on payday the new one begins
    ("fortnightly", "2020-01-02", "2026-12-29", "2026-12-24", "2027-01-07"),  # any payday will do as "next"
    ("monthly", "2027-01-15", "2026-12-29", "2026-12-15", "2027-01-15"),
    ("monthly", "2027-01-31", "2027-02-10", "2027-01-31", "2027-02-28"),  # the 31st in a short month
    ("monthly", "2027-01-31", "2027-03-01", "2027-02-28", "2027-03-31"),
    ("last_workday", "2027-01-29", "2027-01-30", "2027-01-29", "2027-02-26"),  # 31 January is a Sunday
    ("last_workday", "2027-01-29", "2027-02-26", "2027-02-26", "2027-03-31"),
])
def test_pay_periods(every, nxt, today, start, payday):
    n = money.free_to_spend(book([pay(every=every, nxt=nxt)]), D(today))
    assert (n["start"], n["payday"]) == (start, payday)
    assert n["free_cents"] == 200_000


def test_the_31st_never_drifts():
    p = pay(every="monthly", nxt="2027-02-28", day=31)
    d, seen = D("2027-01-01"), []
    for _ in range(5):
        d = money.payday_after(p, d)
        seen.append(d.isoformat())
    assert seen == ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]


def test_two_pays_on_the_same_rhythm():
    d = book([pay(198_000, name="Ana"), pay(174_000, id="p2", name="Theo", nxt="2026-12-31")])
    n = money.free_to_spend(d, D("2026-12-29"))
    assert n["start"] == "2026-12-24" and n["free_cents"] == 372_000
    items = n["lines"][0]["items"]
    assert [(i["label"], i["cents"]) for i in items] == [("Ana", 198_000), ("Theo", 174_000)]
    assert items[1]["note"] == "Comes Thursday 31 December"


def test_a_slower_second_pay_counts_for_its_share():
    d = book([pay(200_000), pay(520_000, id="p2", name="Theo", every="monthly", nxt="2027-01-15")])
    n = money.free_to_spend(d, D("2026-12-29"))
    assert n["free_cents"] == 200_000 + 520_000 * 12 // 26
    assert n["lines"][0]["items"][1]["note"] == "A fortnight's share of $5,200 a month"
    # When the monthly one lands it isn't counted a second time.
    d["transactions"] = [buy("2027-01-15", -520_000, "Theo salary", "salary")]
    n = money.free_to_spend(d, D("2027-01-16"))
    assert line(n, "in") == 0


def test_irregular_pay_asks_for_the_next_day():
    d = book([pay(every="irregular", nxt="2027-01-07")])
    money.settle(d, D("2026-12-29"))
    assert free(d, "2026-12-29") == 200_000
    n = money.free_to_spend(d, D("2027-01-08"))
    assert n["ok"] is False and n["needs"] == "next_pay"
    d["pays"][0]["next"] = "2027-01-20"
    assert money.free_to_spend(d, D("2027-01-08"))["ok"]


# -------------------------------------------- pay that's late, early, different


def _seen_pay(day: str, cents=200_000, payee="ACME PTY LTD", **kw) -> dict:
    return buy(day, -cents, payee, "salary", source="up", **kw)


UP = {"connected": True, "status": "ok"}


def test_a_late_pay_keeps_the_old_period_until_it_comes():
    d = book([pay()], txns=[_seen_pay("2026-12-10"), _seen_pay("2026-12-24"), buy("2026-12-26", 50_000)])
    d["up"] = UP
    money.settle(d, D("2027-01-06"))
    assert free(d, "2027-01-06") == 150_000
    n = money.free_to_spend(d, D("2027-01-08"))
    assert n["late"] and n["free_cents"] == 150_000 and n["start"] == "2026-12-24"
    assert n["nudge"]["kind"] == "late" and "hasn't come in yet" in n["say"]
    # A bill due while waiting still counts.
    d["subscriptions"] = [bill("Gym", 4_000, "2027-01-08")]
    assert free(d, "2027-01-08") == 146_000
    # It comes a day later, for another amount: the bank's word is the pay.
    d["subscriptions"] = []
    d["transactions"].append(_seen_pay("2027-01-09", 188_050))
    n = money.free_to_spend(d, D("2027-01-09"))
    assert not n["late"] and n["start"] == "2027-01-09" and n["payday"] == "2027-01-21"
    assert line(n, "pay") == 188_050 and line(n, "carry") == 150_000


def test_an_early_pay_starts_the_new_period():
    d = book([pay()], txns=[_seen_pay("2026-12-10"), _seen_pay("2026-12-24"), _seen_pay("2027-01-05")])
    d["up"] = UP
    assert money.free_to_spend(d, D("2027-01-04"))["start"] == "2026-12-24"
    n = money.free_to_spend(d, D("2027-01-05"))
    assert n["start"] == "2027-01-05" and n["payday"] == "2027-01-21"


def test_what_the_person_says_about_a_pay():
    d = book([pay()], money_={"reports": [{"pay_id": "p1", "due": "2026-12-24", "amount_cents": 150_000}]})
    assert free(d, "2026-12-29") == 150_000
    d = book([pay()], money_={"start": "2026-12-24", "due": "2026-12-24", "reports": [{"pay_id": "p1", "due": "2027-01-07", "waiting": True}]})
    n = money.free_to_spend(d, D("2027-01-08"))
    assert n["late"] and n["free_cents"] == 200_000
    d["money"]["reports"] = []
    assert free(d, "2027-01-08") == 400_000  # arrived, and nothing was spent


def test_typed_pay_isnt_counted_on_top():
    d = book([pay()], txns=[buy("2026-12-24", -210_000, "Got paid", "salary")])
    n = money.free_to_spend(d, D("2026-12-29"))
    assert line(n, "pay") == 210_000 and line(n, "in") == 0


def test_other_money_in_and_refunds():
    d = book([pay()], txns=[buy("2026-12-26", 8_000), buy("2026-12-27", -3_000), buy("2026-12-28", -5_000, "Sold the bike", None)])
    n = money.free_to_spend(d, D("2026-12-29"))
    assert line(n, "spent") == -5_000  # 80 bought, 30 refunded
    assert line(n, "in") == 5_000 and n["free_cents"] == 200_000


# --------------------------------------------------------------------- bills


def test_a_bill_on_payday_is_for_the_new_pay():
    d = book([pay()], [bill("Rent", 90_000, "2027-01-07", "fortnightly")])
    assert line(money.free_to_spend(d, D("2027-01-06")), "bills") == -90_000  # the one on 24 December
    n = money.free_to_spend(d, D("2027-01-07"))
    assert [i["day"] for i in n["lines"][-2]["items"]] == ["2027-01-07"]
    assert line(n, "bills") == -90_000


def test_a_big_bill_is_shared_over_the_pays_before_it():
    # Rego, 780 dollars, due in the 4th pay from now: 195 from each.
    d = book([pay()], [bill("Rego", 78_000, "2027-02-10", "yearly")])
    money.settle(d, D("2026-12-29"))
    got = []
    for day in ("2026-12-29", "2027-01-08", "2027-01-22", "2027-02-05"):
        got.append(line(money.free_to_spend(d, D(day)), "bills"))
        money.settle(d, D(day))
    assert got == [-19_500] * 4
    n = money.free_to_spend(d, D("2027-02-20"))
    assert n["ok"] and line(n, "bills") > -4_000  # and starts again for next year


def test_bills_are_never_short_and_never_kept_twice():
    """Two years of fortnights: every bill is covered on the day, and what's
    kept is what's paid."""
    bills = [bill("Rent", 215_000, "2027-01-02"), bill("Power", 47_000, "2027-02-11", "quarterly"), bill("Rego", 89_000, "2027-06-03", "yearly"),
             bill("Gym", 2_990, "2027-01-04", "weekly")]
    d = book([pay(400_000)], bills)
    day, kept, pots = D("2026-12-29"), 0, []
    money.settle(d, day)
    for _ in range(52):
        s = money.stand(d, day)
        kept += s.now.plan.kept
        pots.append(s.now.plan.pot_after)
        assert s.now.plan.pot_after >= 0
        day += timedelta(days=14)
        money.settle(d, day)
    first, last = D("2026-12-24"), D("2026-12-24") + timedelta(days=52 * 14)
    paid = sum(b["amount_cents"] * len(money.bill_days(b, first, last)) for b in bills)
    assert kept - pots[-1] == paid


def test_paying_a_bill_doesnt_change_the_number():
    d = book([pay()], [bill("Internet", 7_900, "2027-01-02")])
    before = free(d, "2027-01-02")
    d["transactions"] = [buy("2027-01-02", 7_900, "Internet", None)]
    assert free(d, "2027-01-02") == before
    # A higher one does, by the difference.
    d["transactions"] = [buy("2027-01-03", 8_900, "Internet", None)]
    n = money.free_to_spend(d, D("2027-01-03"))
    assert n["free_cents"] == before - 1_000 and n["unsorted"] == 0
    # Something else from the same shop is spending.
    d["transactions"].append(buy("2027-01-03", 8_000, "Internet", None))
    assert free(d, "2027-01-03") == before - 1_000 - 8_000


def test_a_bill_paid_before_payday_for_after_it():
    d = book([pay()], [bill("Internet", 7_900, "2027-01-08")], money_={"start": "2026-12-24", "due": "2026-12-24"})
    d["transactions"] = [buy("2027-01-05", 7_900, "Internet", None)]
    n = money.free_to_spend(d, D("2027-01-05"))
    assert line(n, "bills") == -7_900 and line(n, "spent") == 0
    money.settle(d, D("2027-01-08"))
    n = money.free_to_spend(d, D("2027-01-08"))
    assert not [i for i in n["lines"][-2].get("items", []) if i["label"] == "Internet" and i["day"]]  # not due a second time


def test_bills_with_no_day_give_a_steady_share():
    d = book([pay()], [bill("Rent", 215_000, None)])
    n = money.free_to_spend(d, D("2026-12-29"))
    assert line(n, "bills") == -99_231  # 2,150 × 12 ÷ 26
    d["transactions"] = [buy("2026-12-28", 215_000, "Rent", None)]
    assert free(d, "2026-12-29") == n["free_cents"]


def test_a_found_bill_counts_only_after_a_yes():
    b = bill("Netflix", 1_899, "2027-01-02", source="detected")
    d = book([pay()], [b])
    n = money.free_to_spend(d, D("2026-12-29"))
    assert n["free_cents"] == 200_000 and n["nudge"] == {"kind": "bill", "id": "b_netflix", "text": "Is Netflix a bill?"}
    d["subscriptions"][0]["user_status"] = "confirmed"
    assert free(d, "2026-12-29") == 200_000 - 1_899
    d["subscriptions"][0]["user_status"] = "cancelled"
    assert free(d, "2026-12-29") == 200_000


def test_a_bill_added_after_its_day_isnt_taken_off_again():
    d = book([pay()], [bill("Phone", 4_500, "2027-01-26", since="2026-12-29")])
    n = money.free_to_spend(d, D("2026-12-29"))
    assert all(i["day"] is None for x in n["lines"] if x["key"] == "bills" for i in x["items"])


# --------------------------------------------------------- from pay to pay


def test_whats_left_or_overspent_carries_over():
    d = book([pay()], txns=[buy("2026-12-26", 150_000)])
    money.settle(d, D("2026-12-29"))
    n = money.free_to_spend(d, D("2027-01-07"))
    assert line(n, "carry") == 50_000 and n["free_cents"] == 250_000
    assert n["nudge"]["kind"] == "leftover" and n["left_over_cents"] == 50_000
    d["transactions"][0]["amount_cents"] = -230_000
    n = money.free_to_spend(d, D("2027-01-07"))
    assert line(n, "carry") == -30_000 and n["nudge"] is None


def test_reading_and_storing_give_the_same_number():
    d = book([pay(150_000, "weekly", "2026-12-31")], [bill("Rent", 55_000, "2027-01-01", "weekly"), bill("Rego", 90_000, "2027-03-20", "yearly")],
             [buy(f"2027-01-{i:02d}", 3_333 * (i % 5 + 1)) for i in range(1, 29)],
             [{"id": "g", "name": "Car", "target_cents": 40_000, "each_pay_cents": 15_000, "saved_cents": 0}])
    money.settle(d, D("2026-12-29"))
    lazy, eager = copy.deepcopy(d), copy.deepcopy(d)
    day = D("2026-12-29")
    while day < D("2027-02-10"):
        money.settle(eager, day)
        assert money.free_to_spend(eager, day)["free_cents"] == money.free_to_spend(lazy, day)["free_cents"], day
        day += timedelta(days=1)
    assert eager["goals"][0]["saved_cents"] == 40_000  # reached, and not a cent more
    money.settle(eager, day)
    assert money.settle(eager, day) is False  # nothing left to do


def test_a_pending_purchase_settles_for_another_amount_after_payday():
    d = book([pay()], txns=[buy("2027-01-05", 10_000, "Hotel", id="hold", pending=True), buy("2026-12-30", 4_000)])
    money.settle(d, D("2027-01-06"))
    money.settle(d, D("2027-01-08"))
    assert free(d, "2027-01-08") == 400_000 - 14_000
    d["transactions"][0]["amount_cents"] = -13_000
    assert free(d, "2027-01-08") == 400_000 - 17_000
    del d["transactions"][0]  # cancelled
    assert free(d, "2027-01-08") == 400_000 - 4_000


def test_a_bill_added_later_doesnt_rewrite_the_last_period():
    d = book([pay()])
    money.settle(d, D("2026-12-29"))
    money.settle(d, D("2027-01-08"))
    before = line(money.free_to_spend(d, D("2027-01-08")), "carry")
    d["subscriptions"] = [bill("Gym", 5_000, "2027-01-03", "weekly")]
    assert line(money.free_to_spend(d, D("2027-01-08")), "carry") == before == 200_000


def test_archiving_old_purchases_leaves_the_number_alone():
    d = book([pay()], txns=[buy("2026-12-26", 60_000), buy("2027-01-08", 1_000)])
    money.settle(d, D("2026-12-29"))
    before = free(d, "2027-01-09")
    money.freeze(d, D("2027-01-09"))
    d["transactions"] = [t for t in d["transactions"] if t["date"] >= "2027-01-01"]
    assert free(d, "2027-01-09") == before


def test_months_away_from_the_app():
    d = book([pay()], [bill("Rent", 80_000, "2027-01-01")])
    money.settle(d, D("2026-12-29"))
    n = money.free_to_spend(d, D("2027-06-30"))
    assert n["ok"] and n["start"] <= "2027-06-30" < n["payday"]


# ----------------------------------------------- Up: savers, covers, round-ups

SPEND = {"id": "up_spend", "name": "Spending", "type": "transactional", "source": "up", "balance_cents": 100_000}
SAVER = {"id": "up_hol", "name": "Holiday", "type": "saver", "source": "up", "balance_cents": 80_000}
BILLS = {"id": "up_bills", "name": "Bills", "type": "saver", "source": "up", "balance_cents": 0}


def move(day: str, cents: int, frm: str, to: str, what="Transfer", both=True) -> list[dict]:
    rows = [buy(day, cents, what, None, account_id=frm, transfer=True, transfer_account_id=to, source="up")]
    if both:
        rows.append(buy(day, -cents, what, None, account_id=to, transfer=True, transfer_account_id=frm, source="up"))
    return rows


@pytest.mark.parametrize("both", [True, False])
def test_moves_to_savers_are_set_aside_not_spent(both):
    d = book([pay()], txns=move("2026-12-25", 30_000, "up_spend", "up_hol", both=both), accounts=[SPEND, SAVER])
    n = money.free_to_spend(d, D("2026-12-29"))
    assert line(n, "spent") == 0 and line(n, "savings") == -30_000 and n["free_cents"] == 170_000


def test_a_planned_saver_counts_once():
    g = {"id": "g", "name": "Holiday", "account_id": "up_hol", "each_pay_cents": 25_000, "put_cents": 25_000}
    d = book([pay()], goals=[g], accounts=[SPEND, SAVER])
    assert free(d, "2026-12-29") == 175_000  # promised, not moved yet
    d["transactions"] = move("2026-12-25", 25_000, "up_spend", "up_hol")
    assert free(d, "2026-12-29") == 175_000  # moved: the same number
    d["transactions"] += move("2026-12-26", 1_000, "up_spend", "up_hol")
    assert free(d, "2026-12-29") == 174_000


def test_a_cover_from_a_saver_counts_the_purchase_once():
    d = book([pay()], txns=[buy("2026-12-26", 5_000, "Shoes", account_id="up_spend", source="up"), *move("2026-12-26", 5_000, "up_hol", "up_spend", "Cover")],
             accounts=[SPEND, SAVER])
    n = money.free_to_spend(d, D("2026-12-29"))
    assert line(n, "spent") == -5_000 and line(n, "back") == 5_000 and n["free_cents"] == 200_000


@pytest.mark.parametrize("shape", ["rows", "saver_row", "field", "all"])
def test_round_ups_are_savings_however_the_bank_writes_them(shape):
    p = buy("2026-12-26", 1_440, "Lunch", account_id="up_spend", source="up", round_up_cents=-60 if shape != "rows" else 0)
    rows = {"rows": move("2026-12-26", 60, "up_spend", "up_hol", "Round Up"), "saver_row": move("2026-12-26", 60, "up_spend", "up_hol", "Round Up")[1:],
            "field": [], "all": move("2026-12-26", 60, "up_spend", "up_hol", "Round Up")}[shape]
    n = money.free_to_spend(book([pay()], txns=[p, *rows], accounts=[SPEND, SAVER]), D("2026-12-29"))
    assert line(n, "spent") == -1_440 and line(n, "savings") == -60


def test_a_saver_for_bills_isnt_taken_off_twice():
    d = book([pay()], [bill("Rent", 90_000, "2027-01-01", "fortnightly")], move("2026-12-24", 90_000, "up_spend", "up_bills", "Forward"),
             accounts=[SPEND, BILLS])
    n = money.free_to_spend(d, D("2026-12-29"))
    assert line(n, "bills") == -90_000 and line(n, "savings") == 0 and n["free_cents"] == 110_000
    # Rent day: covered from the saver, paid from Spending.
    d["transactions"] += [*move("2027-01-01", 90_000, "up_bills", "up_spend", "Cover"), buy("2027-01-01", 90_000, "Rent", None, account_id="up_spend", source="up")]
    assert free(d, "2027-01-01") == 110_000


def test_money_already_in_a_bills_saver_is_already_put_aside():
    d = book([pay()], [bill("Rent", 90_000, "2027-01-01")], accounts=[SPEND, {**BILLS, "balance_cents": 90_000}])
    assert money.stand(d, D("2026-12-29")).now.plan.used == 90_000


def test_interest_in_a_saver_and_moves_between_two_spending_accounts():
    joint = {**SPEND, "id": "up_2up", "name": "2Up"}
    d = book([pay()], accounts=[SPEND, SAVER, joint],
             txns=[buy("2026-12-28", -512, "Interest", "salary", account_id="up_hol", source="up"), *move("2026-12-28", 40_000, "up_spend", "up_2up")])
    assert free(d, "2026-12-29") == 200_000


# ------------------------------------------------------- below zero, afford


def test_below_zero_is_plain_and_says_what_helps():
    d = book([pay()], txns=[buy("2026-12-26", 180_000)], goals=[{"id": "g", "name": "Holiday", "each_pay_cents": 25_000, "put_cents": 25_000}])
    n = money.free_to_spend(d, D("2026-12-29"))
    assert n["over"] and n["free_cents"] == -5_000 and n["say"] == "You're over by $50. Payday is Thursday 7 January."
    assert n["help"]["cents"] == 5_000 and n["help"]["text"] == "Put $50 less into Holiday this time, and you're even."
    d["goals"][0]["put_cents"] -= 5_000
    assert free(d, "2026-12-29") == 0


def test_never_says_more_than_there_is():
    d = book([pay(10_099)])
    n = money.free_to_spend(d, D("2026-12-29"))
    assert n["free_text"] == "$100"
    d["transactions"] = [buy("2026-12-26", 10_100)]
    assert money.free_to_spend(d, D("2026-12-29"))["free_text"] == "$1"  # one cent over


def test_can_we_afford():
    d = book([pay()], [bill("Rent", 90_000, "2027-01-01", "fortnightly")], [buy("2026-12-26", 80_000)])
    a = money.can_afford(d, D("2026-12-29"), 20_000)
    assert a["yes"] and a["left_cents"] == 10_000 and a["answer"] == "Yes. You'd have $100 left."
    a = money.can_afford(d, D("2026-12-29"), 48_000)
    assert not a["yes"] and "$180 more" in a["answer"] and "Thursday 7 January" in a["more"] and "$920" in a["more"]
    a = money.can_afford(d, D("2026-12-29"), 900_000)
    assert "more than the next pay" in a["more"]
    assert money.can_afford(book(), D("2026-12-29"), 100)["ok"] is False


# --------------------------------------------------------------------- pace


def test_five_years_of_purchases_are_quick():
    import time

    txns, day = [], D("2021-12-30")
    while day <= D("2026-12-29"):
        txns += [buy(day.isoformat(), 900 + i * 731, f"Shop {i} {day.day}") for i in range(8)]
        day += timedelta(days=1)
    d = book([pay()], [bill(f"Bill {i}", 3_000 + i, f"2027-01-{i + 1:02d}") for i in range(25)], txns)
    assert len(d["transactions"]) > 14_000
    money.settle(d, D("2026-12-29"))
    t = time.perf_counter()
    for _ in range(5):
        money.free_to_spend(d, D("2026-12-29"))
    assert (time.perf_counter() - t) / 5 < 0.15
