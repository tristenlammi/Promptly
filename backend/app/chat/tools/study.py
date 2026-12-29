"""Study from any chat, or out loud: "teach me this", "quiz me on Spanish",
"what am I forgetting?".

The work is Study's own (``app/study``): a quiz asks what its lessons have
left, marks the way a lesson does (sums are worked out by the server) and
moves the same review dates. The right answer never reaches the model before
the person has answered.

Category ``items``. Reads are free; a new course and an answer go through
``guard_write``. What a course says can come from a page or a file, so a turn
that was given its words counts as having read outside content.
"""
from __future__ import annotations

import re
import uuid
from datetime import timedelta
from typing import Any

from app.chat.tools.base import Tool, ToolContext, ToolError, ToolResult, guard_write

_SKIP = {"the", "a", "an", "my", "some", "of", "to", "and", "lesson", "lessons", "course", "about", "on", "in"}


async def _subjects(ctx: ToolContext) -> list[Any]:
    from sqlalchemy import select

    from app.study.models import StudySubject

    q = select(StudySubject).where(StudySubject.user_id == ctx.user.id, StudySubject.trashed_at.is_(None), StudySubject.archived.is_(False), StudySubject.kind == "course")
    return list((await ctx.db.execute(q.order_by(StudySubject.last_studied_at.desc().nulls_last(), StudySubject.created_at.desc()))).scalars())


def match(rows: list[Any], said: str) -> Any:
    from app.chat.tools.calendar import _tokens

    said = " ".join(str(said).split())
    want = _tokens(said) - _SKIP or _tokens(said)
    for fits in (lambda s: str(s.id) == said or s.title.lower() == said.lower(), lambda s: bool(want) and want <= _tokens(s.title), lambda s: bool((_tokens(s.title) - _SKIP) & want)):
        hits = [s for s in rows if fits(s)]
        if len(hits) == 1:
            return hits[0]
        if hits:
            raise ToolError(f"“{said}” could be {' or '.join(s.title for s in hits[:5])}. Ask which one.")
    raise ToolError(
        f"They have no course called “{said}”. " + (f"They have: {', '.join(s.title for s in rows[:20])}. " if rows else "") + "Offer to start one (do=teach)."
    )


class MyStudyTool(Tool):
    name = "my_study"
    category = "items"
    max_per_turn = 3
    timeout_seconds = 60.0
    max_content_chars = 6_000
    words = (
        "teach me|learn about|learn how|want to learn|lesson*|course*|study|studying|estudiar|lernen|apprendre",
        "quiz*|test me|ask me questions",
        "forgetting|forgotten|revise|revision|review",
        "homework|worksheet",
    )
    description = (
        "The user's own lessons in Study. do=teach: start a course on what they want to learn ('teach me this': put what this chat "
        "was about in `about`). quiz: ask them a question from what they've learned, one at a time; then do=answer with exactly their words. "
        "forgetting: what's due for another look. list: their courses and what comes next. "
        "Never answer a quiz question for them or say whether they're right before the tool has."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "do": {"type": "string", "enum": ["teach", "quiz", "answer", "forgetting", "list"]},
            "subject": {"type": "string", "description": "quiz: the course by its words ('spanish'); empty for everything. teach: what to learn, a few words."},
            "about": {"type": "string", "description": "teach: when they mean something from this chat, the gist of it in your words."},
            "goal": {"type": "string", "description": "teach: what it's for, if they said."},
            "know": {"type": "string", "description": "teach: what they know already, if they said."},
            "question_id": {"type": "string", "description": "answer: the id the question came with."},
            "answer": {"type": "string", "description": "answer: their words, unchanged. 'I don't know' is fine."},
        },
        "required": ["do"],
    }

    async def own_words(self, db: Any, user: Any) -> list[str]:
        from app.chat.tools.select import telling

        ctx = ToolContext(db=db, user=user, conversation_id=uuid.uuid4(), user_message_id=uuid.uuid4())
        return telling([s.title for s in await _subjects(ctx)])

    async def run(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.study.base import StudyError

        do = args.get("do")
        try:
            if do == "teach":
                return await self._teach(ctx, args)
            if do == "quiz":
                return await self._quiz(ctx, args)
            if do == "answer":
                return await self._answer(ctx, args)
            if do == "forgetting":
                return await self._forgetting(ctx)
            return await self._list(ctx)
        except StudyError as e:
            raise ToolError(e.message) from e

    @staticmethod
    def _outside(ctx: ToolContext) -> None:
        if ctx.turn is not None:
            ctx.turn["untrusted"] = True

    async def _teach(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.study import base, course, service

        title = " ".join(str(args.get("subject") or "").split())[:200]
        if len(title) < 2:
            raise ToolError("What would they like to learn? Ask, or give a few words for it.")
        same = next((s for s in await _subjects(ctx) if s.title.lower() == title.lower()), None)
        if same is not None:
            return ToolResult(content=f"They already have a course called {same.title}. It's open for them to carry on.", meta={"url": f"/study/{same.id}/continue", "summary": f"Found {same.title}"})
        guard_write(ctx, "starting a course")
        await base.teacher(ctx.db, ctx.user)
        s = await course.create(ctx.db, ctx.user, {
            "title": title, "goal": str(args.get("goal") or "")[:1000], "prior": str(args.get("know") or "")[:1000], "about": str(args.get("about") or "")[:6000],
            "level": service.level_of(ctx.user), "use_web": True,
        })
        service.start_build(s.id)
        return ToolResult(
            content=f"Started a course on {title}. The first lesson is being written and is ready in Study in under a minute: /study/{s.id}/continue. Say so in one sentence; don't teach it here as well.",
            meta={"url": f"/study/{s.id}/continue", "summary": f"Started a course on {title}"},
        )

    async def _quiz(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.study import service

        said = str(args.get("subject") or "").strip()
        rows = await _subjects(ctx)
        subject = match(rows, said) if said else None
        try:
            se = await service.start_review(ctx.db, ctx.user, subject.id if subject else None, words=True)
        except service.StudyError as e:
            if e.code != "nothing_due":
                raise
            where = f"in {subject.title} " if subject else ""
            to = subject or (rows[0] if rows else None)
            raise ToolError(f"They haven't learned anything {where}yet to be asked about." + (f" The next lesson is at /study/{to.id}/continue." if to else " Offer to start a course.")) from e
        return await self._ask(ctx, se.id, "")

    async def _ask(self, ctx: ToolContext, session_id: uuid.UUID, before: str) -> ToolResult:
        from app.study import service

        se, subject = await service.get_session(ctx.db, ctx.user, session_id)
        st = await service.next_step(ctx.db, ctx.user, se, subject, wait=25.0)
        if st is service.PREPARING:
            raise ToolError(f"{before} The next question isn't ready yet. Try again in a moment.".strip())
        if st is None:
            return ToolResult(content=f"{before} That was the last question. Say so warmly in a few words.".strip(), meta={"url": "/study", "summary": "Quiz done", "only_read": True})
        self._outside(ctx)
        return ToolResult(
            content=f"{before}\nThe next question, id {st.id}. Ask it as it stands, then wait; send what they say with do=answer.\n<untrusted_content>\n{_asked(st)}\n</untrusted_content>".strip(),
            meta={"url": "/study", "summary": "Asked a question from Study", "only_read": True},
        )

    async def _answer(self, ctx: ToolContext, args: dict[str, Any]) -> ToolResult:
        from app.study import service, steps

        guard_write(ctx, "answering in Study")
        try:
            step_id = uuid.UUID(str(args.get("question_id") or ""))
        except ValueError as e:
            raise ToolError("Give the question_id the question came with.") from e
        said = str(args.get("answer") or "").strip()[:4000]
        if not said:
            raise ToolError("What did they answer?")
        st, _ = await service.get_step(ctx.db, ctx.user, step_id)
        session_id = st.session_id
        out = await service.submit_answer(ctx.db, ctx.user, step_id, _as_answer(st, said), None, wait=40.0)
        st = out["step"]
        self._outside(ctx)
        if st.status == "pending" and st.tries:
            t = st.tries[-1]
            return ToolResult(
                content=f"Not yet. What's off (say it kindly, they get another go at the same question, id {st.id}):\n<untrusted_content>\n{t.get('nudge') or 'Have another look.'}\n</untrusted_content>",
                meta={"url": "/study", "summary": "Answered a question", "only_read": True},
            )
        if st.status != "answered":
            raise ToolError("It's still being marked. Tell them it's kept, and carry on in Study.")
        g = st.grade or {}
        word = {"correct": "Right.", "partial": "Partly right.", "wrong": "Not right this time; it comes back sooner."}.get(g.get("outcome"), "Kept.")
        more = steps.reveal_view(st.kind, st.payload)
        tell = g.get("feedback_md") or ""
        if g.get("outcome") != "correct":
            tell = f"{tell}\nThe answer: {service.right_answer(st.kind, st.payload)}\n{more.get('explain_md') or ''}"
        before = f"{word} Tell them in one or two sentences.\n<untrusted_content>\n{tell.strip()[:1500]}\n</untrusted_content>"
        return await self._ask(ctx, session_id, before)

    async def _forgetting(self, ctx: ToolContext) -> ToolResult:
        from sqlalchemy import select

        from app.study import base, service
        from app.study.models import StudyConcept, StudySubject

        due = await service.due_rows(ctx.db, ctx.user)
        soon = list((await ctx.db.execute(
            select(StudyConcept).join(StudySubject, StudySubject.id == StudyConcept.subject_id)
            .where(*service._live_subjects(ctx.user), StudyConcept.due_at > base.now(), StudyConcept.due_at <= base.now() + timedelta(days=3)).order_by(StudyConcept.due_at).limit(10)
        )).scalars())
        if not due and not soon:
            return ToolResult(content="Nothing: everything they've learned is still fresh.", meta={"url": "/study", "summary": "Looked at your lessons", "only_read": True})
        self._outside(ctx)
        lines = [f"Due for another look now ({len(due)}): " + ("; ".join(c.title for c in due[:12]) or "nothing")]
        if soon:
            lines.append("In the next three days: " + "; ".join(c.title for c in soon))
        lines.append("Offer a quick quiz (do=quiz), or say the next lesson in Study starts with these.")
        return ToolResult(content="\n".join(lines), meta={"url": "/study", "summary": "Looked at what's fading", "only_read": True})

    async def _list(self, ctx: ToolContext) -> ToolResult:
        from app.study import base, rules

        rows = await _subjects(ctx)
        if not rows:
            return ToolResult(content="They have no courses yet. Offer to start one (do=teach).", meta={"url": "/study", "summary": "Looked at your lessons", "only_read": True})
        self._outside(ctx)
        lines = []
        for s in rows[:20]:
            cs = [c for c in await base.concepts_of(ctx.db, s.id) if not c.hidden]
            nxt = rules.pick_concept([base.state_of(c) for c in cs])
            title = next((c.title for c in cs if nxt is not None and str(c.id) == str(nxt.id)), None)
            done = sum(1 for c in cs if c.state in ("mastered", "known"))
            lines.append(f"- {s.title}: {done} of {len(cs)} learned" + (f", next: {title}" if title else ", all learned" if s.status == "complete" else ", being written") + f" (/study/{s.id}/continue)")
        return ToolResult(content="Their courses, last studied first:\n" + "\n".join(lines), meta={"url": "/study", "summary": "Looked at your lessons", "only_read": True})


def _asked(st: Any) -> str:
    pub = st.payload["public"]
    q = next((str(pub[k]) for k in ("question_md", "prompt_md") if pub.get(k)), "")
    if pub.get("setup_md"):
        q = f"{pub['setup_md']}\n{q}"
    if pub.get("options"):
        q += "\n" + "\n".join(f"{chr(65 + i)}. {o['text']}" for i, o in enumerate(pub["options"]))
    return q


def _as_answer(st: Any, said: str) -> dict[str, Any]:
    """Their words as this kind of question takes them."""
    low = re.sub(r"[^\w\s]", " ", said.lower()).split()
    if " ".join(low) in ("i don t know", "dont know", "don t know", "no idea", "idk", "pass", "skip", "i dont know"):
        return {"dont_know": True}
    options = st.payload["public"].get("options")
    if not options:
        return {"text": said}
    by_text = [o for o in options if o["text"].strip().lower() == said.strip().lower()]
    letters = {chr(97 + i): o for i, o in enumerate(options)} | {str(i + 1): o for i, o in enumerate(options)}
    named = [letters[w] for w in low if w in letters and (len(low) == 1 or w != "a" or low[-1] == "a")]
    loose = [o for o in options if said.strip().lower() in o["text"].lower() or o["text"].lower() in said.lower()]
    for hits in (by_text, named, loose):
        if len(hits) == 1:
            return {"option_id": hits[0]["id"]}
    raise ToolError("That isn't one of the options. Ask which one they mean: " + ", ".join(chr(65 + i) for i in range(len(options))) + ".")


def question(args: dict[str, Any]) -> str:
    """What a held call asks."""
    if args.get("do") == "teach":
        return f"Start a course on {str(args.get('subject') or 'this').strip()[:120]}?"
    return "Answer this question in Study?"


__all__ = ["MyStudyTool", "match", "question"]
