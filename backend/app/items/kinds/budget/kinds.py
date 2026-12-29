"""The ten kinds of spending a new budget starts with, the words that belong
to each, and how the forty of older budgets fold into them (offered, never
done unasked: :func:`tidy_plan`)."""
from __future__ import annotations

import re

# (id, name, 50/30/20 bucket). The ids that older budgets have too keep their meaning.
KINDS: list[tuple[str, str, str]] = [
    ("groceries", "Groceries", "needs"),
    ("eating_out", "Eating out", "wants"),
    ("getting_around", "Getting around", "needs"),
    ("home", "Home", "needs"),
    ("kids", "Kids", "needs"),
    ("health", "Health", "needs"),
    ("shopping", "Shopping", "wants"),
    ("fun", "Fun", "wants"),
    ("gifts", "Gifts", "wants"),
    ("misc", "Other", "wants"),
]
KIND_IDS = [k for k, _n, _b in KINDS]
INCOME: list[tuple[str, str]] = [("salary", "Pay"), ("other_income", "Other money in")]

# Words → kind, tried in this order. The app has the same list
# (``frontend/.../budget/say.ts``); ``tests/data/budget_say.json`` holds both to it.
WORDS: list[tuple[str, str]] = [
    ("kids", "schools?|swim|swimming|nappies|nappy|toys?|kids|daycare|childcare|kindy|babysitter|uniform"),
    ("gifts", "gifts?|presents?|birthday|flowers|donation|charity|wedding"),
    ("groceries", "grocer\\w*|aldi|woolies|woolworths|coles|iga|costco|supermarket|markets?|butcher|bread|milk|fruit|veg\\w*|eggs|nappies"),
    ("eating_out", "coffees?|lunch|dinner|breakfast|brunch|cafes?|café|restaurant|thai|pizza|takeaway|bakery|beers?|wine|pub|bar|sushi|burgers?|kebab|maccas|mcdonalds|kfc|gyg|snacks?|guzman|bws|dan murphys?|liquorland|ice ?cream|uber eats|doordash|menulog"),
    ("getting_around", "fuel|petrol|diesel|bp|shell|ampol|caltex|trains?|translink|bus|tram|ferry|opal|myki|go card|uber|taxi|cab|didi|parking|tolls?|linkt|tyres?|car|rego|mechanic|bike|flights?"),
    ("home", "bunnings|ikea|garden|paint|plumber|electrician|lamp|furniture|home|rent|mortgage|power|electricity|gas|water|internet|cleaner|cleaning|mitre 10"),
    ("health", "chemist|doctor|gp|dentist|physio|pharmacy|priceline|health|medicine|script|psych\\w*|optometrist|glasses|gym|haircut|hairdresser|barber|vet"),
    ("shopping", "kmart|big w|officeworks|uniqlo|harvey norman|good guys|target|myer|clothes|shoes|\\w*boots|jacket|shirts?|pants|jeans|dress|socks|amazon|ebay|jb|shopping|phone case|headphones"),
    ("fun", "movies?|cinemas?|zoo|books?|games?|concert|tickets?|fun|netflix|spotify|stan|disney|museum|bowling|golf|holiday|hotel|airbnb|camping|steam"),
]
_WORDS = [(k, re.compile(rf"\b(?:{w})\b", re.I)) for k, w in WORDS]
_FORMS = re.compile(r"\b(uber eats|ice cream|phone case)\b", re.I)


def kind_of(text: str, known: set[str] | None = None) -> str | None:
    """The kind these words belong to, or None when they say nothing."""
    s = text or ""
    if _FORMS.search(s):
        for k, rx in _WORDS:
            if any(rx.fullmatch(m) for m in _FORMS.findall(s)):
                return k if known is None or k in known else None
    for k, rx in _WORDS:
        if rx.search(s):
            return k if known is None or k in known else None
    return None


# Older budgets' kinds → the ten.
OLD_TO_NEW: dict[str, str] = {
    "rent": "home", "utilities": "home", "internet": "home", "mobile": "home", "insurance": "home", "rates": "home",
    "groceries": "groceries", "eating_out": "eating_out", "takeaway": "eating_out", "drinks": "eating_out",
    "fuel": "getting_around", "public_transport": "getting_around", "rideshare": "getting_around", "parking_tolls": "getting_around", "car": "getting_around",
    "health": "health", "personal_care": "health", "fitness": "health",
    "subscriptions": "fun", "entertainment": "fun", "hobbies": "fun", "travel": "fun", "books_news": "fun",
    "shopping": "shopping", "technology": "shopping",
    "gifts": "gifts", "homewares": "home", "home_maintenance": "home", "kids": "kids", "education": "kids",
    "pets": "misc", "life_admin": "misc", "gambling": "misc", "tobacco": "misc", "misc": "misc",
    "emergency_fund": "misc", "investments": "misc", "sinking_funds": "misc",
}


def structure() -> tuple[list[dict], list[dict]]:
    groups = [{"id": "kinds", "name": "Spending", "hidden": False}, {"id": "income", "name": "Money in", "hidden": False}]
    cats = [{"id": k, "group_id": "kinds", "name": n, "kind": "expense", "emoji": "", "budget_cents": 0, "rollover": False,
             "hidden": False, "bucket": b} for k, n, b in KINDS]
    cats += [{"id": k, "group_id": "income", "name": n, "kind": "income", "emoji": "", "budget_cents": 0, "rollover": False,
              "hidden": False, "bucket": "none"} for k, n in INCOME]
    return groups, cats


def is_tidy(data: dict) -> bool:
    return all(c["id"] in KIND_IDS for c in data.get("categories", []) if c["kind"] == "expense" and not c.get("hidden"))


def tidy_plan(data: dict) -> list[dict]:
    """Where each of this budget's kinds would go: ``[{id, name, to, count}]``."""
    n: dict[str, int] = {}
    for t in data.get("transactions", []):
        for c in {s.get("category_id") for s in t["splits"]} if t.get("splits") else {t.get("category_id")}:
            if c:
                n[c] = n.get(c, 0) + 1
    out = []
    for c in data.get("categories", []):
        if c["kind"] != "expense" or c["id"] in KIND_IDS and c["id"] == OLD_TO_NEW.get(c["id"], c["id"]):
            continue
        out.append({"id": c["id"], "name": c["name"], "to": OLD_TO_NEW.get(c["id"]) or kind_of(c["name"]) or "misc", "count": n.get(c["id"], 0)})
    return out


def tidy(data: dict, to: dict[str, str]) -> int:
    """Fold the kinds in ``to`` (old id → one of the ten) into the ten.
    Purchases, split parts, rules, bills, goals, monthly amounts and Up's map
    all move along; nothing is left pointing at a kind that's gone."""
    have = {c["id"]: c for c in data["categories"]}
    new_groups, new_cats = structure()
    if not any(g["id"] == "kinds" for g in data["groups"]):
        data["groups"].insert(0, new_groups[0])
    to = {k: v for k, v in to.items() if k in have and v in KIND_IDS and k != v and have[k]["kind"] == "expense"}
    names = {k: n for k, n, _b in KINDS}
    kept: list[dict] = []
    for c in new_cats:
        if c["kind"] != "expense":
            continue
        old = have.get(c["id"])
        if old is not None:
            c = {**old, "group_id": "kinds", "name": names[c["id"]] if old["id"] not in to else old["name"], "hidden": False}
        c["budget_cents"] = c.get("budget_cents", 0) + sum(have[k].get("budget_cents", 0) for k, v in to.items() if v == c["id"])
        kept.append(c)
    ids = {c["id"] for c in kept}
    data["categories"] = kept + [c for c in data["categories"] if c["id"] not in to and c["id"] not in ids]
    moved = 0
    for t in data["transactions"]:
        if t.get("category_id") in to:
            t["category_id"] = to[t["category_id"]]
            moved += 1
        for s in t.get("splits") or []:
            if s.get("category_id") in to:
                s["category_id"] = to[s["category_id"]]
                moved += 1
    for row in [*data.get("rules", []), *data.get("subscriptions", []), *data.get("goals", [])]:
        if row.get("category_id") in to:
            row["category_id"] = to[row["category_id"]]
    for m in data.get("months", []):
        a = m.get("assigned") or {}
        for k, v in to.items():
            if k in a:
                a[v] = a.get(v, 0) + a.pop(k)
        m["assigned"] = a
    ci = data.get("carry_in")
    if ci:
        for k, v in to.items():
            if k in (ci.get("available") or {}):
                ci["available"][v] = ci["available"].get(v, 0) + ci["available"].pop(k)
    s = data.get("settings") or {}
    s["up_category_map"] = {k: to.get(v, v) for k, v in (s.get("up_category_map") or {}).items()}
    used = {c["group_id"] for c in data["categories"]}
    data["groups"] = [g for g in data["groups"] if g["id"] in used]
    return moved
