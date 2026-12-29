"""Send one request to a family's chat, the way the app does, and see what
came of it."""
from __future__ import annotations

import asyncio
import json
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import select

from evals.everyday.family import Family, everything
from evals.everyday.requests import Outcome, Request


@dataclass
class Result:
    request: Request
    problems: list[str] = field(default_factory=list)
    outcome: Outcome | None = None
    # Model calls, tokens in and out, and what they cost ($; None: no price known).
    calls: int = 0
    tokens_in: int = 0
    tokens_out: int = 0
    cost: float | None = None
    seconds: float = 0.0
    answers: list[str] = field(default_factory=list)
    # The provider refused or broke off, in its words.
    failed: str = ""

    @property
    def passed(self) -> bool:
        return not self.problems


def _head(user: Any) -> dict[str, str]:
    from app.auth.utils import create_access_token

    return {"Authorization": f"Bearer {create_access_token(user.id, token_version=user.token_version)}"}


async def ask(client: Any, db: Any, who: Family, request: Request, *, provider_id: uuid.UUID, model_id: str, wait_s: float = 180.0) -> Result:
    """``client`` is an httpx client on the app; ``db`` a session of its database."""
    from app.billing.models import UsageLedger
    from app.chat.models import Message

    res = Result(request)
    started = time.monotonic()
    before = await everything(db, who)
    await db.commit()
    head = _head(who.alex)
    # A title of its own, so no second model call is spent on making one.
    chat = await client.post("/api/chat/conversations", headers=head, json={"title": request.name, "provider_id": str(provider_id), "model_id": model_id})
    chat.raise_for_status()
    conv = uuid.UUID(chat.json()["id"])
    (await client.patch(f"/api/chat/conversations/{conv}", headers=head, json={"title": request.name})).raise_for_status()
    replies: list[Any] = []
    for said in request.says:
        sent = await client.post(f"/api/chat/conversations/{conv}/messages", headers=head, json={"content": said, "tools_enabled": True})
        sent.raise_for_status()
        # The answer is written in the background; following it ends when it does.
        try:
            async with asyncio.timeout(wait_s):
                told = (await client.get(f"/api/chat/stream/{sent.json()['stream_id']}", headers=head, timeout=wait_s)).text
        except TimeoutError:
            res.problems.append("no answer came in time")
            break
        for line in told.splitlines():
            if line.startswith("data: ") and '"error"' in line:
                event = json.loads(line[6:])
                if event.get("error") and not event.get("event"):
                    res.failed = str(event["error"])[:300]
                    res.problems.append(f"the model couldn't be asked: {res.failed}")
        rows = await db.execute(
            select(Message).where(Message.conversation_id == conv, Message.role == "assistant").order_by(Message.created_at).execution_options(populate_existing=True)
        )
        replies = list(rows.scalars())
        await db.commit()
        if res.problems:
            break
    calls = [c for m in replies for c in m.tool_calls or [] if isinstance(c, dict)]
    metas = [c.get("meta") or {} for c in calls]
    res.answers = [m.content or "" for m in replies]
    res.outcome = Outcome(
        who=who, before=before, after=await everything(db, who),
        waiting=[str(m.get("tool") or "") for m in metas if m.get("approval") == "pending"],
        held=[m for m in metas if m.get("approval") == "pending"],
        links=[str(m["url"]) for m in metas if m.get("url")],
        tools=[str(c.get("name") or "") for c in calls],
    )
    if not res.problems:
        res.problems = request.check(res.outcome)
    used = (await db.execute(select(UsageLedger).where(UsageLedger.user_id == who.alex.id))).scalars().all()
    await db.commit()
    res.calls = len(used)
    res.tokens_in = sum(u.input_tokens or 0 for u in used)
    res.tokens_out = sum(u.output_tokens or 0 for u in used)
    known = [u.cost_micros for u in used if u.cost_micros is not None]
    res.cost = sum(known) / 1_000_000 if used and len(known) == len(used) else None
    res.seconds = time.monotonic() - started
    return res


__all__ = ["Result", "ask"]
