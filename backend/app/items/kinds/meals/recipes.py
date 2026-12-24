"""Recipes as foods: every recipe a person can open (their own Recipes, and
ones shared with them) is a food in Macros, one serving at a time.

Nothing is copied into the Macros file. Each is made when it's asked for,
from the recipe as it is now, so there's nothing to drift. What gets stored is
the diary entry's own numbers, as for any food, so a recipe changed or
deleted later leaves the days already logged alone.

A recipe food's id is ``r:<start of the file's id>:<recipe id>``. Its
``per100`` holds one *serving* (a recipe doesn't know its weight), which is
why it's only ever measured in servings: see :func:`portion`.
"""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.items.kinds.meals import science

KIND = "mealplan"
PREFIX = "r:"
MAX_FILES = 12
_FROM = {
    "kcal": "calories", "protein": "protein_g", "carbs": "carbs_g", "fat": "fat_g", "fibre": "fiber_g",
    "sugar": "sugar_g", "sat_fat": "saturated_fat_g", "sodium": "sodium_mg",
}


def ref_of(file_id: uuid.UUID | str, recipe_id: str) -> str:
    return f"{PREFIX}{uuid.UUID(str(file_id)).hex[:12]}:{recipe_id}"


def is_recipe(ref: str | None) -> bool:
    return bool(ref) and str(ref).startswith(PREFIX)


def per_serving(nutrition: dict | None) -> dict | None:
    """A recipe's nutrition in Macros' names, or None when it isn't known
    (no calories, and nothing to work them out from)."""
    n = nutrition or {}
    out: dict[str, Any] = {k: float(n.get(src) or 0) for k, src in _FROM.items()}
    if n.get("calories") is None:
        if all(n.get(_FROM[k]) is None for k in ("protein", "carbs", "fat")):
            return None
        out["kcal"] = science.kcal_from_macros(out["protein"], out["carbs"], out["fat"])
    return {**{k: round(v, 1) for k, v in out.items()}, "micros": {}}


def as_food(file_id: uuid.UUID, recipe: dict, *, file_title: str, own: bool, can_edit: bool) -> dict:
    n = per_serving(recipe.get("nutrition"))
    return {
        "id": ref_of(file_id, recipe["id"]),
        "name": " ".join((recipe.get("title") or "Recipe").split())[:120],
        "brand": "", "barcode": None, "servings": [], "default_serving": None,
        "per100": n or science.zero(), "liquid": False, "density": None, "source": "recipe", "notes": "", "created": recipe.get("added"),
        "recipe": {
            "known": n is not None, "servings": recipe.get("servings") or 1, "image_url": recipe.get("image_url") or "",
            "href": f"/apps/{KIND}/{file_id}?tab=recipes&recipe={recipe['id']}",
            "from": "" if own else file_title, "can_edit": can_edit,
        },
    }


async def _files(db: AsyncSession, user: User) -> list[tuple[Any, Any, str]]:
    """(file, document, access) for each Recipes file ``user`` can open,
    their own first."""
    from app.files.models import UserFile
    from app.files.office import get_office_access
    from app.files.sharing import expand_folder_subtree, file_ids_caller_is_granted, folder_ids_caller_is_granted
    from app.items import service
    from app.items.models import ItemDocument

    if KIND not in await service.available_specs(db):
        return []
    out = [(row, doc, "edit") for row, doc in await service.list_items(db, user, KIND, limit=MAX_FILES, archives=False)]
    files = await file_ids_caller_is_granted(db, user)
    folders = await expand_folder_subtree(db, await folder_ids_caller_is_granted(db, user))
    if not files and not folders:
        return out
    rows = (
        await db.execute(
            select(UserFile, ItemDocument)
            .join(ItemDocument, ItemDocument.file_id == UserFile.id)
            .where(
                ItemDocument.kind == KIND, UserFile.trashed_at.is_(None), UserFile.user_id != user.id,
                or_(UserFile.id.in_(files), UserFile.folder_id.in_(folders)),
            )
            .order_by(UserFile.modified_at.desc())
            .limit(MAX_FILES)
        )
    ).all()
    for row, doc in rows:
        # The one answer on who may open a file (an ended link, a private draft…).
        access = await get_office_access(db, row, user)
        if access != "none":
            out.append((row, doc, access))
    return out


async def recipe_foods(db: AsyncSession, user: User) -> list[dict]:
    from app.items.service import title_of

    out: list[dict] = []
    for row, doc, access in await _files(db, user):
        own = row.user_id == user.id
        title = title_of(row)
        out.extend(
            as_food(row.id, r, file_title=title, own=own, can_edit=access == "edit")
            for r in (doc.data or {}).get("recipes", []) if r.get("id")
        )
    return out


async def for_action(ctx: Any) -> dict[str, dict]:
    """Recipe foods by id, for an action. Someone else's recipe names are
    their words: noted on the context, so a chat treats the turn that way."""
    if ctx.db is None or ctx.user is None:
        return {}
    foods = await recipe_foods(ctx.db, ctx.user)
    if any(f["recipe"]["from"] for f in foods):
        ctx.read_shared = True
    return {f["id"]: f for f in foods}


def portion(food: dict, servings: float) -> dict:
    """What a diary entry keeps: servings, their numbers, no made-up grams."""
    return {
        "name": food["name"], "brand": "", "food_ref": food["id"], "amount": servings, "unit": "serving",
        "serving_id": None, "serving_label": "", "grams": None,
        "n": science.scale_totals(food["per100"], servings), "estimate": False,
    }
