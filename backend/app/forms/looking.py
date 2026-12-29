"""A form open beside the Ask panel. The answers are other people's words:
``read_form_responses`` reads them and marks the turn."""
from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.looking import Look, as_uuid, one_line, thing


@thing("form")
async def form(db: AsyncSession, user: User, id: str) -> Look | None:
    from app.forms.access import load_form
    from app.forms.definition import questions

    shell, f, access = await load_form(db, as_uuid(id), user)
    if shell.trashed_at is not None:
        return None
    says = f"a form (id {shell.id}). Use read_form_responses with form={shell.id} for its answers"
    if shell.user_id == user.id:
        d = f.definition or {}
        asked = [one_line(q.get("title")) for q in questions(d) if q.get("title")]
        says = f"their form “{one_line(d.get('title')) or 'Untitled form'}” (id {shell.id})"
        if asked:
            says += ". It asks:\n" + "\n".join(f"- {q}" for q in asked[:60]) + "\n"
        else:
            says += ". "
        says += f"Use read_form_responses with form={shell.id} for its answers. You can't change its questions: they do that on the page"
    elif access != "edit":
        says = "a form somebody shared with them. You can't open it"
    return Look(says, tools=("read_form_responses", "draft_form"))
