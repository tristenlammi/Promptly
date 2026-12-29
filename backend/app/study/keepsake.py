"""A finished lesson as a page in Notes: what they can do now, the
explanation, its points and where it came from. No answers, no marks."""
from __future__ import annotations

import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.study.base import StudyError
from app.study.models import StudyConcept, StudySession, StudyStep, StudySubject


def _place(c: dict) -> str:
    return f"{c['title']}, page {c['page']}" if c.get("page") else str(c["title"])


async def lesson_text(db: AsyncSession, se: StudySession) -> tuple[str, str]:
    """``(title, Markdown)`` of a lesson; the text is "" when nothing was explained."""
    q = (
        select(StudyStep, StudyConcept).join(StudyConcept, StudyConcept.id == StudyStep.concept_id)
        .where(StudyStep.session_id == se.id, StudyStep.status == "answered", StudyStep.role != "review").order_by(StudyStep.position)
    )
    parts: list[str] = []
    titles: list[str] = []
    seen = None
    for st, c in (await db.execute(q)).all():
        if st.kind != "explain":
            continue
        pub = st.payload["public"]
        if c.id != seen:
            seen = c.id
            titles.append(c.title)
            parts.append(f"## {c.title}" + (f"\n\n{c.can}" if c.can else ""))
        parts.append(pub["body_md"])
        if pub.get("key_points"):
            parts.append("\n".join(f"- {p}" for p in pub["key_points"]))
        if pub.get("cites"):
            parts.append("From: " + "; ".join(_place(x) for x in pub["cites"]))
    title = titles[0] if len(titles) == 1 else ""
    if len(titles) == 1:
        parts[0] = parts[0].split("\n\n", 1)[1] if "\n\n" in parts[0] else ""
    return title, "\n\n".join(p for p in parts if p)


async def keep(db: AsyncSession, user: User, se: StudySession, subject: StudySubject) -> str:
    """Make the page, once per lesson. Returns the note's id."""
    from app.notes import service as notes
    from app.notes.models import Note

    old = (se.plan or {}).get("note_id")
    if old and await db.scalar(select(Note.id).where(Note.id == old, Note.owner_id == user.id, Note.trashed_at.is_(None))) is not None:
        return old
    title, text = await lesson_text(db, se)
    if not text:
        raise StudyError("nothing", "There was nothing to keep in this lesson.", 409)
    note, _ = await notes.create(db, user, note_id=None, kind="text", title=(title or subject.title)[:200], body_doc=as_doc(text), source="chat")
    se.plan = {**se.plan, "note_id": str(note.id)}
    await db.commit()
    return str(note.id)


def as_doc(text: str) -> dict[str, Any]:
    """The Markdown a lesson uses, as Notes keeps text: paragraphs, headings,
    bold and italic."""
    blocks: list[dict[str, Any]] = []
    for para in re.split(r"\n\s*\n", text):
        for line in para.strip().split("\n"):
            line = line.strip()
            if not line:
                continue
            if m := re.match(r"^#{1,6}\s+(.*)", line):
                blocks.append({"type": "heading", "attrs": {"level": 2}, "content": _inline(m.group(1))})
                continue
            line = re.sub(r"^[-*]\s+", "• ", line)
            blocks.append({"type": "paragraph", "content": _inline(re.sub(r"^>\s?", "", line))})
        blocks.append({"type": "paragraph"})
    return {"type": "doc", "content": blocks[:-1]}


def _inline(text: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for part in re.split(r"(\*\*[^*]+\*\*|(?<!\*)\*[^*\s][^*]*\*(?!\*))", text):
        if part.startswith("**") and part.endswith("**") and len(part) > 4:
            out.append({"type": "text", "text": part[2:-2], "marks": [{"type": "bold"}]})
        elif len(part) > 2 and part.startswith("*") and part.endswith("*"):
            out.append({"type": "text", "text": part[1:-1], "marks": [{"type": "italic"}]})
        elif part:
            out.append({"type": "text", "text": part})
    return out
