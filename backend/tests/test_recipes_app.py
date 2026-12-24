"""Recipes (the Meal Planner and its recipes as one app).

* a file made by the Meal Planner opens as it was, keeps its links, and takes
  the new name only where nobody chose their own;
* ``POST …/mealplan/save``: a page, pasted text or a recipe → saved, a draft,
  a list to choose from, or "you have it already";
* the ``save_recipe`` chat tool: the same answers, and a yes first on a turn
  that read outside content;
* recipes are foods in Macros: read live, by the serving, only from files the
  person can open, and the diary keeps the numbers it was logged with.
"""
from __future__ import annotations

import copy
import json
import uuid

import pytest
from sqlalchemy import select

from app.items import service as items
from app.items.kinds.mealplan import SPEC, parse
from app.items.kinds.mealplan import actions as A
from app.items.kinds.mealplan.foods import AISLE_ORDER
from app.items.kinds.meals import recipes as R
from app.items.spec import ActionError
from tests.test_cross_app import mk_item
from tests.test_notes_chat_tools import ctx as chat_ctx
from tests.test_notes_core import H, client, mk_user  # noqa: F401 — fixtures

SAVE = "/api/items/k/mealplan/save"

# As the Meal Planner wrote it (v0.62.0): no "text" on ingredients.
OLD = {
    "preferences": {
        "household_size": 4, "diets": ["vegetarian"], "allergies": ["peanut"], "dislikes": [], "cuisines": ["Indian"],
        "weeknight_minutes": 45, "weekend_minutes": None, "budget": "medium", "skill": "intermediate", "equipment": [],
        "week_start": 1, "slots": ["lunch", "dinner"], "units": "imperial", "calories_per_day": None, "protein_g_per_day": None,
        "prep_reminders": True, "prep_reminder_time": "19:00", "shopping_reminder": True, "shopping_day": 6,
        "shopping_time": "09:00", "aisle_order": list(AISLE_ORDER), "keep_awake": True, "onboarded": True,
    },
    "recipes": [{
        "id": "r_dal", "title": "Red lentil dal", "servings": 4,
        "ingredients": [
            {"id": "i1", "qty": 1.5, "qty_max": None, "unit": "cup", "item": "red lentils", "note": "rinsed", "optional": False, "group": "", "aisle": "pantry"},
            {"id": "i2", "qty": 1, "qty_max": 2, "unit": "tbsp", "item": "ghee", "note": "", "optional": False, "group": "For the tadka", "aisle": "dairy"},
        ],
        "steps": ["Simmer the lentils for 20 minutes.", "Fry the spices in the ghee and pour over."],
        "prep_min": 5, "cook_min": 25, "total_min": 30, "tags": ["quick"], "cuisine": "Indian",
        "source_url": "https://dal.example/red", "image_url": "", "notes": "Double it.", "prep_ahead": "Soak the lentils",
        "rating": 5, "favorite": True, "times_cooked": 7, "last_cooked": "2026-10-30", "added": "2026-07-01",
        "nutrition": {"calories": 320, "protein_g": 18, "carbs_g": 45, "fat_g": 8, "fiber_g": 11, "sugar_g": 3, "saturated_fat_g": 4, "sodium_mg": 410},
    }],
    "plan": [{"id": "m1", "date": "2026-11-05", "slot": "dinner", "recipe_id": "r_dal", "title": "Red lentil dal", "servings": None, "leftovers_of": None, "note": "", "cooked": False}],
}


async def old_file(db, u, title="Meal Planner"):
    """A file as it lies in the database from before, unvalidated."""
    from app.items.models import ItemDocument

    fid = await mk_item(db, u, "mealplan", {})
    row, _doc, _ = await items.load(db, u, fid, need="edit")
    doc = await db.scalar(select(ItemDocument).where(ItemDocument.file_id == fid))
    whole = {**copy.deepcopy(doc.data), **copy.deepcopy(OLD)}
    doc.data = whole
    row.filename = row.original_filename = row.filename.replace(items.title_of(row), title)
    assert items.title_of(row) == title
    await db.commit()
    return fid, whole


# --------------------------------------------------------------- the old file


async def test_a_meal_planner_file_opens_as_it_was(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    fid, whole = await old_file(db, ann)
    got = (await client.get(f"/api/items/{fid}", headers=H(ann))).json()
    assert got["kind"] == "mealplan" and got["data"] == whole
    # The launcher, the old links and the store all still lead to this file.
    opened = await client.post("/api/items/open/mealplan", headers=H(ann))
    assert opened.status_code == 200 and opened.json()["file_id"] == str(fid)
    # One edit writes that and nothing else a person could notice.
    data = copy.deepcopy(got["data"])
    data["recipes"][0]["rating"] = 4
    r = await client.put(f"/api/items/{fid}", headers=H(ann), json={"data": data, "base_revision": got["revision"]})
    assert r.status_code == 200, r.text
    after = (await client.get(f"/api/items/{fid}", headers=H(ann))).json()["data"]
    want = copy.deepcopy(whole)
    want["recipes"][0]["rating"] = 4
    for i in after["recipes"][0]["ingredients"]:
        assert i.pop("text", "") == ""
    assert after == want


def test_old_data_is_valid_and_reads_the_same_to_the_assistant():
    data = SPEC.validate(copy.deepcopy(OLD))
    assert data["recipes"][0]["ingredients"][0]["text"] == ""
    from app.items.ai import ai_view

    assert "text" not in json.dumps(ai_view(SPEC, data)["recipes"][0]["ingredients"][0])


async def test_the_file_and_folder_follow_the_new_name_unless_someone_chose_one(client, db):  # noqa: F811
    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    fid, _ = await old_file(db, ann)
    mine, _ = await old_file(db, bob, "Bob's dinners")
    assert (await client.get(f"/api/items/{fid}", headers=H(ann))).json()["title"] == "Recipes"
    assert (await client.get(f"/api/items/{mine}", headers=H(bob))).json()["title"] == "Bob's dinners"
    assert SPEC.name == "Recipes" and SPEC.kind == "mealplan"


def test_reminders_open_the_right_screen():
    from types import SimpleNamespace as NS

    from app.items.loops import _item_url

    f = NS(id="F", filename=items.filename_for(SPEC, "Recipes"))
    assert _item_url(NS(key="prep:2026-11-05"), f) == "/files/item/F?tab=plan"
    assert _item_url(NS(key="shop:2026-11-07"), f) == "/files/item/F?tab=groceries"
    assert _item_url(NS(key="other"), f) == "/files/item/F"


# ------------------------------------------------------------------- reading


def ld(title, **kw):
    return {"@context": "https://schema.org", "@type": "Recipe", "name": title, "recipeYield": "4",
            "recipeIngredient": ["1 cup plain flour", "2 eggs"],
            "recipeInstructions": [{"@type": "HowToStep", "text": "Mix it."}, {"@type": "HowToStep", "text": "Bake at 350F for 20 minutes."}], **kw}


def page(*nodes, body=""):
    return "<html><head><title>A page</title>" + "".join(f'<script type="application/ld+json">{json.dumps(n)}</script>' for n in nodes) + f"</head><body>{body}</body></html>"


MICRODATA = """<div itemscope itemtype="https://schema.org/Recipe"><h1 itemprop="name">Tea loaf</h1>
<ul><li itemprop="recipeIngredient">300 g mixed fruit</li><li itemprop="recipeIngredient">1 egg</li></ul>
<ol itemprop="recipeInstructions"><li>Soak the fruit.</li><li>Bake for an hour.</li></ol></div>"""

PLAIN = """<html><head><title>Nan's scones</title></head><body><nav>Home</nav><h1>Nan's scones</h1><p>We love these.</p>
<h2>Ingredients</h2><ul><li>2 cups self-raising flour</li><li>1 cup cream</li></ul>
<h2>Procedure</h2><ol><li>Heat the oven to 200C.</li><li>Mix, cut and bake for 12 minutes.</li></ol><h2>Comments</h2><p>Yum</p></body></html>"""


def test_pages_with_and_without_structured_data():
    [r] = parse.recipes_from_html(MICRODATA, "https://a.example/loaf")
    assert (r["title"], len(r["ingredients"]), r["steps"]) == ("Tea loaf", 2, ["Soak the fruit.", "Bake for an hour."])
    [r] = parse.recipes_from_html(PLAIN, "https://a.example/scones")
    assert r["title"] == "Nan's scones" and [i["text"] for i in r["ingredients"]] == ["2 cups self-raising flour", "1 cup cream"]
    assert r["steps"] == ["Heat the oven to 200C.", "Mix, cut and bake for 12 minutes."]
    assert parse.recipes_from_html("<h1>News</h1><p>Nothing to cook.</p>", "https://a.example/") == []


@pytest.mark.parametrize("bad", ["<" * 200_000, "<div>" * 60_000, "ingredients\n" * 20_000, "<script type='application/ld+json'>" + "[" * 50_000, "\x00\ud7ff<b"])
def test_a_hostile_page_is_quick_and_harmless(bad):
    import time

    t = time.monotonic()
    assert isinstance(parse.recipes_from_html(bad, "https://x.example/"), list)
    assert time.monotonic() - t < 5


# ------------------------------------------------------------ the save endpoint


async def post(client, u, code=200, **body):  # noqa: F811
    r = await client.post(SAVE, headers=H(u), json=body)
    assert r.status_code == code, r.text
    return r.json()


async def data_of(db, u, fid):
    from app.items.models import ItemDocument

    return await db.scalar(select(ItemDocument.data).where(ItemDocument.file_id == uuid.UUID(str(fid))))


async def test_save_makes_the_file_keeps_the_words_and_knows_a_repeat(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    url = "https://food.example/cake?utm_source=x"
    out = await post(client, ann, url=url, html=page(ld("Best plain cake")))
    assert out["status"] == "saved" and out["created_file"] is True and out["title"] == "Best plain cake"
    assert out["href"] == f"/apps/mealplan/{out['file_id']}?tab=recipes&recipe={out['recipe_id']}"
    data = await data_of(db, ann, out["file_id"])
    [r] = data["recipes"]
    # As the page had it: nothing converted.
    assert r["ingredients"][0]["text"] == "1 cup plain flour" and "350F" in r["steps"][1]
    assert data["preferences"]["onboarded"] is True

    again = await post(client, ann, url="http://www.food.example/cake#reviews", html=page(ld("Renamed since")))
    assert again["status"] == "duplicate" and again["duplicate"]["same"] == "page" and again["duplicate"]["recipe_id"] == r["id"]
    same_name = await post(client, ann, text="Plain cake\n\nIngredients\n1 cup flour\n\nMethod\nMix and bake.")
    assert same_name["status"] == "duplicate" and same_name["duplicate"]["same"] == "title"
    assert len((await data_of(db, ann, out["file_id"]))["recipes"]) == 1
    copy_ = await post(client, ann, url=url, html=page(ld("Best plain cake")), anyway=True, tags=["Cake"], servings=8)
    assert copy_["status"] == "saved" and copy_["created_file"] is False and copy_["file_id"] == out["file_id"]
    both = (await data_of(db, ann, out["file_id"]))["recipes"]
    assert len(both) == 2 and both[1]["servings"] == 8 and "cake" in both[1]["tags"]


async def test_several_recipes_ask_which_and_a_draft_saves_nothing(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    blocks = [ld("Soup"), json.dumps(ld("Bread", totalTime="PT1H"))]
    out = await post(client, ann, url="https://food.example/two", jsonld=blocks)
    assert out["status"] == "choose"
    assert [(c["pick"], c["title"], c["ingredients"], c["total_min"]) for c in out["candidates"]] == [(0, "Soup", 2, None), (1, "Bread", 2, 60)]
    assert await items.primary_file(db, ann, "mealplan") is None
    draft = await post(client, ann, url="https://food.example/two", jsonld=blocks, pick=1, save=False)
    assert draft["status"] == "draft" and draft["recipe"]["title"] == "Bread" and draft["duplicate"] is None
    assert await items.primary_file(db, ann, "mealplan") is None
    a = await post(client, ann, url="https://food.example/two", jsonld=blocks, pick=1)
    b = await post(client, ann, url="https://food.example/two", jsonld=blocks, pick=0)
    assert (a["status"], b["status"]) == ("saved", "saved")  # one page, two recipes: not a repeat
    await post(client, ann, 400, url="https://food.example/two", jsonld=blocks, pick=9)


async def test_a_recipe_already_in_fields_and_a_page_with_none(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    rec = {"title": "Toast", "ingredient_lines": ["2 slices bread"], "steps": ["Toast it."], "source_url": "https://t.example/toast"}
    out = await post(client, ann, recipe=rec)
    assert out["status"] == "saved"
    assert (await data_of(db, ann, out["file_id"]))["recipes"][0]["source_url"] == "https://t.example/toast"
    none = await post(client, ann, url="https://t.example/news", html="<title>News</title><p>Hello</p>")
    assert none["status"] == "none" and none["page_title"] == "News" and "News" in none["message"]


async def test_what_save_refuses(client, db):  # noqa: F811
    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    bobs, _ = await old_file(db, bob)
    text = "Soup\n\nIngredients\n1 onion\n\nMethod\nBoil."
    assert (await client.post(SAVE, json={"text": text})).status_code == 401
    await post(client, ann, 400)
    await post(client, ann, 400, text=text, url="https://a.example/")
    await post(client, ann, 400, html="<p>x</p>")  # a page needs its address
    await post(client, ann, 404, text=text, file_id=str(bobs))
    await post(client, ann, 404, text=text, file_id=str(uuid.uuid4()))
    await post(client, ann, 422, text=text, surprise=1)
    await post(client, ann, 413, text="x" * 60_001)
    r = await client.post(SAVE, headers=H(ann), content=b'{"html":"' + b"x" * (8 * 1024 * 1024) + b'"}')
    assert r.status_code == 413
    assert (await client.post(SAVE, headers=H(ann), content=b"nope")).status_code == 400
    assert await items.primary_file(db, ann, "mealplan") is None


async def test_a_page_cant_smuggle_markup_or_links(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    bad = ld("<b>Pie</b><script>alert(1)</script>", image="javascript:alert(1)", url="https://evil.example/pie",
             recipeIngredient=["1 <i>egg</i>", "x" * 5000])
    out = await post(client, ann, url="https://good.example/pie", jsonld=[bad])
    [r] = (await data_of(db, ann, out["file_id"]))["recipes"]
    assert "<" not in r["title"] and r["image_url"] == "" and r["source_url"] == "https://good.example/pie"
    assert "<" not in r["ingredients"][0]["text"] and all(len(i["text"]) <= 400 for i in r["ingredients"])


async def test_saving_to_a_shared_file_needs_edit(client, db):  # noqa: F811
    from app.files.models import ResourceGrant

    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    fid, _ = await old_file(db, ann)
    grant = ResourceGrant(resource_type="file", resource_id=fid, grantee_user_id=bob.id, granted_by_user_id=ann.id)
    db.add(grant)
    await db.commit()
    text = "Onion soup\n\nIngredients\n1 onion\n\nMethod\nBoil."
    await post(client, bob, 404, text=text, file_id=str(fid))
    grant.can_edit = True
    await db.commit()
    out = await post(client, bob, text=text, file_id=str(fid))
    assert out["status"] == "saved" and out["file_id"] == str(fid)


# ---------------------------------------------------------------- from a chat


async def test_the_chat_tool_saves_asks_and_waits_for_a_yes(db):
    from app.chat.tools.base import HoldForApproval
    from app.chat.tools.recipes import SaveRecipeTool

    ann = await mk_user(db, "ann")
    tool = SaveRecipeTool()
    text = "Soup\n\nIngredients\n1 onion\n\nMethod\nBoil."
    out = await tool.run(chat_ctx(db, ann), {"text": text})
    assert "Saved “Soup” to Recipes" in out.content and "/apps/mealplan/" in out.content
    out = await tool.run(chat_ctx(db, ann), {"text": text})
    assert out.content.startswith("Not saved: “Soup”")
    with pytest.raises(HoldForApproval):
        await tool.run(chat_ctx(db, ann, {"untrusted": True}), {"text": text})


# ------------------------------------------------------------ foods in Macros


def test_nutrition_in_macros_names():
    n = R.per_serving(OLD["recipes"][0]["nutrition"])
    assert (n["kcal"], n["protein"], n["fibre"], n["sat_fat"], n["sodium"]) == (320, 18, 11, 4, 410)
    assert R.per_serving(None) is None and R.per_serving({"sodium_mg": 3}) is None
    assert R.per_serving({"protein_g": 10, "carbs_g": 10, "fat_g": 10})["kcal"] == 170


async def foods(client, u):  # noqa: F811
    r = await client.get("/api/items/k/meals/recipes", headers=H(u))
    assert r.status_code == 200, r.text
    return r.json()["foods"]


async def act(client, u, fid, name, code=200, **args):  # noqa: F811
    r = await client.post(f"/api/items/{fid}/actions/{name}", headers=H(u), json={"args": args})
    assert r.status_code == code, r.text
    return r.json()


async def test_a_recipe_is_a_food_read_live_and_the_diary_keeps_its_numbers(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    plan, _ = await old_file(db, ann)
    macros = await mk_item(db, ann, "meals")
    [f] = await foods(client, ann)
    assert f["name"] == "Red lentil dal" and f["source"] == "recipe" and f["per100"]["kcal"] == 320
    assert f["recipe"]["known"] and f["recipe"]["from"] == "" and f["recipe"]["can_edit"] and len(f["id"]) <= 60

    found = (await act(client, ann, macros, "search_foods", query="lentil dal"))["result"]["foods"]
    assert found[0]["food_id"] == f["id"] and found[0]["source"] == "recipe" and "grams" not in json.dumps(found[0])
    await act(client, ann, macros, "log_foods", date="2026-11-05", items=[{"name": "Dal", "food_id": f["id"], "amount": 1.5, "unit": "serving"}])
    await act(client, ann, macros, "log_foods", 400, date="2026-11-05", items=[{"name": "Dal", "food_id": f["id"], "amount": 150, "unit": "g"}])

    async def entry():
        return (await data_of(db, ann, macros))["days"]["2026-11-05"]["entries"][0]

    e = await entry()
    assert e["n"]["kcal"] == 480 and e.get("grams") is None and e["food_ref"] == f["id"] and e["source"] == "mealplan" and not e.get("estimate")

    # The recipe changes: the food does too, what was eaten doesn't.
    row, doc, _ = await items.load(db, ann, plan, need="edit", lock=True)
    d = copy.deepcopy(doc.data)
    d["recipes"][0]["nutrition"]["calories"] = 500
    await items.save_data(db, ann, row, doc, d, base_revision=None)
    await db.commit()
    assert (await foods(client, ann))[0]["per100"]["kcal"] == 500
    assert (await entry())["n"]["kcal"] == 480
    await act(client, ann, macros, "edit_entry", entry_id=e["id"], amount=3)
    assert (await entry())["n"]["kcal"] == 960  # twice what it was, by its own numbers
    # Deleted: still in the diary.
    row, doc, _ = await items.load(db, ann, plan, need="edit", lock=True)
    await items.save_data(db, ann, row, doc, {**doc.data, "recipes": [], "plan": []}, base_revision=None)
    await db.commit()
    assert await foods(client, ann) == [] and (await entry())["n"]["kcal"] == 960


async def test_a_recipe_with_no_nutrition_isnt_logged_as_zero(client, db):  # noqa: F811
    ann = await mk_user(db, "ann")
    fid, whole = await old_file(db, ann)
    row, doc, _ = await items.load(db, ann, fid, need="edit", lock=True)
    whole["recipes"][0]["nutrition"] = None
    await items.save_data(db, ann, row, doc, whole, base_revision=None)
    await db.commit()
    macros = await mk_item(db, ann, "meals")
    [f] = await foods(client, ann)
    assert f["recipe"]["known"] is False
    r = await act(client, ann, macros, "log_foods", 400, items=[{"name": "Dal", "food_id": f["id"], "amount": 1, "unit": "serving"}])
    assert "no nutrition saved" in r["detail"]


async def test_only_recipes_from_files_you_can_open(client, db):  # noqa: F811
    from app.chat.tools.items import UseItemTool
    from app.files.models import ResourceGrant

    ann, bob = await mk_user(db, "ann"), await mk_user(db, "bob")
    fid, _ = await old_file(db, ann)
    macros = await mk_item(db, bob, "meals")
    assert await foods(client, bob) == []
    ref = R.ref_of(fid, "r_dal")
    line = {"name": "Dal", "food_id": ref, "amount": 1, "unit": "serving"}
    assert "No recipe" in (await act(client, bob, macros, "log_foods", 400, items=[line]))["detail"]

    grant = ResourceGrant(resource_type="file", resource_id=fid, grantee_user_id=bob.id, granted_by_user_id=ann.id)
    db.add(grant)
    await db.commit()
    [f] = await foods(client, bob)
    assert f["id"] == ref and f["recipe"]["from"] and f["recipe"]["can_edit"] is False
    # Ann's words in Bob's chat: the turn counts as having read outside content.
    c = chat_ctx(db, bob)
    await UseItemTool().run(c, {"file_id": str(macros), "action": "search_foods", "args": {"query": "dal"}})
    assert c.turn.get("untrusted") is True
    await db.commit()  # lets go of the file, as the end of a turn does
    await act(client, bob, macros, "log_foods", items=[line])
    await db.delete(grant)
    await db.commit()
    assert await foods(client, bob) == []


async def test_actions_away_from_a_database_say_so():
    from tests.test_item_meals import _ctx, _fresh, _run

    with pytest.raises(ActionError, match="No recipe"):
        await _run(_fresh(), "log_foods", {"items": [{"name": "x", "food_id": "r:abc:x", "amount": 1, "unit": "serving"}]}, _ctx())


def test_dry_goods_are_bought_by_weight_where_shops_are_metric():
    from app.items.kinds.mealplan import grocery

    def listed(units, pantry=()):
        data = SPEC.validate({
            "preferences": {"units": units, "household_size": 4},
            "recipes": [{"id": "r", "title": "Rice", "servings": 4, "ingredients": [
                {"id": "a", "qty": 2, "unit": "cup", "item": "long-grain rice"}, {"id": "b", "qty": 100, "unit": "g", "item": "long grain rice"},
                {"id": "c", "qty": 1, "unit": "cup", "item": "milk"}, {"id": "d", "qty": 1, "unit": "tbsp", "item": "sugar"}]}],
            "plan": [{"id": "m", "date": "2026-11-05", "slot": "dinner", "recipe_id": "r", "title": "Rice"}],
            "pantry": list(pantry),
        })
        rows, covered, _ = grocery.build(data, "2026-11-02", "2026-11-08")
        return {r["key"]: [(a["qty"], a["unit"]) for a in r["amounts"]] for r in rows}, covered

    got, _ = listed("metric")
    assert got["long grain rice"] == [(480, "g")] and got["milk"][0][1] == "ml" and got["sugar"] == [(1, "tbsp")]
    assert "cup" in {u for _q, u in listed("imperial")[0]["long grain rice"]}
    got, covered = listed("metric", [{"id": "p", "name": "Long grain rice", "qty": 1, "unit": "kg", "staple": False}])
    assert "long grain rice" not in got and "Long grain rice" in covered


def test_title_and_page_keys():
    assert A.same_title_key("The best plain cake recipe") == A.same_title_key("Plain cake")
    assert A.same_page_key("http://www.a.example/x/?utm_source=1#c") == A.same_page_key("https://a.example/x")
    assert A.same_page_key("https://a.example/?p=1") != A.same_page_key("https://a.example/?p=2")


def test_where_a_pasted_recipe_is_from_is_not_a_step():
    r = parse.recipe_from_text("Tea cake\n\nIngredients\n200 g flour\n\nMethod\n1. Mix.\n2. Bake.\n\nSource: https://a.example/cake")
    assert r["steps"] == ["Mix.", "Bake."] and r["source_url"] == "https://a.example/cake"
    r = parse.recipe_from_text("https://a.example/cake\nTea cake\nIngredients\n200 g flour\nMethod\nMix, see https://b.example/how")
    assert r["title"] == "Tea cake" and r["steps"] == ["Mix, see https://b.example/how"]
