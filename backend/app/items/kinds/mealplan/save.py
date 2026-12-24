"""Save a recipe from anywhere: the page someone is reading, text they
pasted, or a recipe already in fields. One endpoint, for the desktop
browser's side chat, the app's own import and the chat tool.

``POST /api/items/k/mealplan/save`` (signed in, like every ``/api`` call)

Request (JSON, at most 8 MB). Exactly one source:

  ``url`` + ``html`` and/or ``jsonld``
      The page as the browser has it. ``html`` is the whole document (up to
      6 million characters); ``jsonld`` is a list of its
      ``<script type="application/ld+json">`` contents, as strings or parsed.
      Nothing is fetched. Prefer this: it works on pages behind a sign-in.
  ``url`` alone
      The server fetches the page (public addresses only, ``safe_fetch``).
  ``text``
      Pasted text, up to 60,000 characters.
  ``recipe``
      Fields, the same shape as the ``add_recipes`` action: ``title``,
      ``servings``, ``ingredient_lines`` (one per line, "For the sauce:"
      starts a section), ``steps``, ``prep_min``, ``cook_min``, ``tags``,
      ``source_url``, ``image_url``, ``notes``, ``nutrition``… For a page
      nothing here could read: let the AI read it and send this.

Options:

  ``save``      true (default) saves it; false only returns the draft
  ``pick``      which recipe, after a ``choose`` answer
  ``anyway``    true saves it even though it looks like one already saved
  ``servings``  override; ``tags`` extra tags (up to 10)
  ``file_id``   a particular Recipes file (one shared with you for editing);
                without it, your own: the one you have, made if there's none

Response 200, by ``status``:

  ``saved``      ``{recipe_id, title, file_id, href, created_file, warning}``
                 ``href`` opens the recipe in the app; ``warning`` is a line
                 about allergies, or "".
  ``choose``     ``{candidates: [{pick, title, ingredients, steps, servings,
                 total_min, image_url}]}``: the page or text holds several.
                 Ask which, then send the same request again with ``pick``.
  ``duplicate``  ``{duplicate: {recipe_id, title, same, href}, recipe}``:
                 not saved. ``same`` is "page" (same address) or "title".
  ``draft``      ``{recipe, duplicate}`` for ``save: false`` (``duplicate``
                 as above, or null).
  ``none``       ``{message, page_title}``: nothing that reads as a recipe.

Errors: 400 no source, or more than one; 404 ``file_id`` isn't yours to
edit, or Recipes is turned off here; 413 too big; 422 a field is out of
range, or ``url`` alone couldn't be fetched (``detail`` says why).

Everything in a page is untrusted: it is parsed, never run; markup is
stripped, fields are cut to their limits, only web links are kept, and a
page can't choose the file, the duplicate rule or the address it's saved
under (that's ``url``, or a page on the same site)."""
from __future__ import annotations

import asyncio
import copy
import json
import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import get_current_user
from app.auth.models import User
from app.database import get_db
from app.items.kinds.mealplan import parse
from app.items.kinds.mealplan import actions as A
from app.items.kinds.mealplan.web import ImportFailed, fetch_page
from app.items.spec import ActionError

KIND = "mealplan"
MAX_BODY = 8 * 1024 * 1024


class SaveIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str | None = Field(None, max_length=2000)
    html: str | None = Field(None, max_length=6_000_000)
    jsonld: list[str | dict | list] | None = Field(None, max_length=60)
    text: str | None = Field(None, max_length=60_000)
    recipe: A.RecipeIn | None = None
    save: bool = True
    pick: int | None = Field(None, ge=0, le=50)
    anyway: bool = False
    servings: float | None = Field(None, gt=0, le=100)
    tags: list[str] = Field(default_factory=list, max_length=10)
    file_id: uuid.UUID | None = None


class BadSource(Exception):
    """→ 400."""


def href(file_id: uuid.UUID | str, recipe_id: str) -> str:
    return f"/apps/{KIND}/{file_id}?tab=recipes&recipe={recipe_id}"


def _read(p: SaveIn, page: str | None) -> tuple[list[dict], str]:
    """(drafts, the page's title). CPU only; run off the event loop."""
    url = (p.url or "").strip()
    if p.recipe is not None:
        rec = A.recipe_dict(p.recipe, "new", None)
        return ([rec] if rec["ingredients"] or rec["steps"] else []), ""
    if p.text and p.text.strip():
        return parse.recipes_from_text(p.text), ""
    found: list[dict] = []
    if p.jsonld:
        blocks = [parse.loads_lenient(b) if isinstance(b, str) else b for b in p.jsonld]
        found = parse.recipes_from_data([b for b in blocks if b is not None], url)
    if page and not any(r["ingredients"] and r["steps"] for r in found):
        found = parse.recipes_from_html(page, url) or found
    return found, parse.page_title(page) if page and not found else ""


async def save_recipe(db: AsyncSession, user: User, p: SaveIn) -> dict[str, Any]:
    """The endpoint's work, for the chat tool too. Commits when it saves.
    Raises :class:`BadSource`, :class:`ImportFailed`, ``ItemNotFound``,
    ``ItemError``, :class:`ActionError`."""
    from app.items import service

    url = (p.url or "").strip()
    from_page = bool(p.html or p.jsonld)
    sources = [from_page or bool(url), bool(p.text and p.text.strip()), p.recipe is not None]
    if sum(sources) != 1:
        raise BadSource("Send one of: a page, pasted text, or a recipe." if any(sources) else "Nothing to save: send a page, pasted text or a recipe.")
    if from_page and not url:
        raise BadSource("Send the page's address with it.")

    spec_ok = KIND in await service.available_specs(db)
    if not spec_ok:
        raise service.ItemNotFound()
    if p.file_id is not None:  # before any work: no answers about files you can't edit
        await service.load(db, user, p.file_id, need="edit")

    page = p.html
    if url and not from_page:
        page = await fetch_page(url)
    drafts, title = await asyncio.to_thread(_read, p, page)
    if not drafts:
        where = f"“{title}”" if title else ("that page" if url else "that text")
        return {"status": "none", "page_title": title, "message": f"No recipe found on {where}." if url else f"Couldn't find ingredients or steps in {where}."}
    if len(drafts) > 1 and p.pick is None:
        return {
            "status": "choose",
            "candidates": [
                {"pick": n, "title": d["title"], "ingredients": len(d["ingredients"]), "steps": len(d["steps"]), "servings": d["servings"],
                 "total_min": d["total_min"], "image_url": A.safe_link(d["image_url"])}
                for n, d in enumerate(drafts)
            ],
        }
    if p.pick is not None and p.pick >= len(drafts):
        raise BadSource("There's no recipe with that number here.")
    draft = drafts[p.pick or 0]
    if url and not draft.get("source_url"):
        draft["source_url"] = (url if "://" in url else f"https://{url}")[:1000]
    draft["source_url"] = A.safe_link(draft.get("source_url"))[:1000]
    draft["image_url"] = A.safe_link(draft.get("image_url"))[:2000]
    if p.servings:
        draft["servings"] = p.servings
    draft["tags"] = list(dict.fromkeys([*draft.get("tags", []), *(t.strip().lower()[:40] for t in p.tags if t.strip())]))[:20]

    def same(data: dict, fid: uuid.UUID) -> dict | None:
        dup = A.find_duplicate(data, draft, one_per_page=len(drafts) == 1)
        return {"recipe_id": dup[0]["id"], "title": dup[0]["title"], "same": dup[1], "href": href(fid, dup[0]["id"])} if dup else None

    shown = {k: v for k, v in draft.items() if k not in ("id", "added", "times_cooked", "last_cooked", "rating", "favorite")}
    if not p.save:
        if p.file_id is not None:
            row, doc, _access = await service.load(db, user, p.file_id, need="edit")
        else:
            row, doc = await service.primary_file(db, user, KIND) or (None, None)
        return {"status": "draft", "recipe": shown, "duplicate": same(doc.data, row.id) if row is not None else None}

    made = False
    fid = p.file_id
    if fid is None:
        own, made = await service.open_app(db, user, KIND)
        fid = own.id
    row, doc, _access = await service.load(db, user, fid, need="edit", lock=True)
    data = copy.deepcopy(doc.data)
    if not p.anyway and (dup := same(data, row.id)):
        return {"status": "duplicate", "duplicate": dup, "recipe": shown}
    today = service.make_context(db, user, row.id).today
    rec = A.put_recipe(data, draft, today)
    if made or not data["preferences"].get("onboarded"):
        # They're already using it: open on the recipe, not on set-up.
        data["preferences"]["onboarded"] = True
    warning, _details = A.allergen_warnings(data, [rec], today)
    await service.save_data(db, user, row, doc, data, base_revision=None, source="import")
    out = {
        "status": "saved", "recipe_id": rec["id"], "title": rec["title"], "file_id": str(row.id),
        "href": href(row.id, rec["id"]), "created_file": made, "warning": warning,
    }
    await db.commit()
    return out


router = APIRouter()


async def _payload(request: Request) -> SaveIn:
    size = 0
    parts: list[bytes] = []
    async for chunk in request.stream():
        size += len(chunk)
        if size > MAX_BODY:
            raise HTTPException(status_code=413, detail="That page is too big to save.")
        parts.append(chunk)
    try:
        return SaveIn.model_validate(json.loads(b"".join(parts) or b"{}"))
    except ValidationError as e:
        first = e.errors()[0]
        where = ".".join(str(x) for x in first.get("loc", ()))
        code = 413 if where in ("html", "text") and first.get("type") == "string_too_long" else status.HTTP_422_UNPROCESSABLE_ENTITY
        raise HTTPException(status_code=code, detail=f"{where}: {first.get('msg', 'invalid')}") from None
    except (ValueError, RecursionError):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="That isn't valid JSON.") from None


@router.post("/save")
async def save(request: Request, db: AsyncSession = Depends(get_db), user: User = Depends(get_current_user)) -> dict[str, Any]:
    from app.items import service

    p = await _payload(request)
    try:
        return await save_recipe(db, user, p)
    except BadSource as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from None
    except ImportFailed as e:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(e)) from None
    except service.ItemNotFound:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Recipes isn't available there.") from None
    except (service.ItemError, ActionError) as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from None
