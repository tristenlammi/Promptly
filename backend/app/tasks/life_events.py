"""Automations that start from your email or your calendar.

* ``email_received``: an email arrives in one of your inboxes (told by the mail
  worker, ``app/mail/worker.py``).
* ``calendar_event``: an event of yours is about to start (looked at with the
  calendar's reminders, every 30 seconds).

Both are for personal automations only: your mail and your calendar are yours,
not a workspace's. How such a run treats what it was given: ``tasks/outside.py``.
"""
from __future__ import annotations

import json
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import String, cast, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.tasks.events import _MAX_QUEUED, EVENT_CALENDAR, EVENT_EMAIL, emit_user_event
from app.tasks.models import Task, TaskRun
from app.tasks.queue import enqueue_run

logger = logging.getLogger("promptly.tasks.events")

TEXT_KEPT = 8000
LATE = timedelta(minutes=10)  # the server was down: later than this, it isn't sent at all
LONGEST_BEFORE = 7 * 24 * 60

# What was started lately. The runs say so too, and survive a restart, but an
# automation may keep as few as one of them. (One server process looks at these.)
_started: dict[tuple[uuid.UUID, str], datetime] = {}


def email_arrived(user_id: uuid.UUID, own: set[str], messages: list[Any]) -> None:
    """New email in an inbox. Never your own: an automation that ends in an
    email to you would start itself for ever."""
    for m in messages:
        if (m.from_addr or "").lower() in own:
            continue
        emit_user_event(
            user_id=user_id,
            event=EVENT_EMAIL,
            payload={
                "from_name": m.from_name or "", "from": m.from_addr or "", "subject": m.subject or "", "text": (m.body_text or "")[:TEXT_KEPT],
                "sent_at": m.sent_at.isoformat(), "attachments": [str(a.get("name") or "") for a in (m.attachments or []) if isinstance(a, dict)],
                "url": f"/mail?open={m.account_id}/{m.thread_key}",
            },
        )


def _wanted(task: Task) -> dict[str, Any] | None:
    for n in (task.flow_graph or {}).get("nodes", []):
        data = n.get("data") or {}
        if n.get("type") == "trigger.event" and data.get("event") == EVENT_CALENDAR:
            return data
    return None


async def calendar_due(db: AsyncSession, now: datetime | None = None) -> int:
    """Start the automations whose event is due. Once each: a run that is there
    already for this start of the event is not made again."""
    from app.calendars.loops import _due
    from app.items.service import zone_for
    from app.today.core import occurrences_between

    now = now or datetime.now(timezone.utc)
    tasks = (await db.execute(
        select(Task).where(Task.enabled.is_(True), Task.workspace_id.is_(None), Task.home_id.is_(None), cast(Task.flow_graph, String).contains(EVENT_CALENDAR))
    )).scalars().all()
    fired: list[uuid.UUID] = []
    for old in [k for k, at in _started.items() if at < now - 3 * LATE]:
        del _started[old]
    for task in tasks:
        want = _wanted(task)
        user = await db.get(User, task.user_id) if want is not None else None
        if want is None or user is None or user.disabled:
            continue
        before = min(max(int(want.get("minutes_before") or 0), 0), LONGEST_BEFORE)
        words = str(want.get("contains") or "").strip().lower()
        zone = zone_for(user)
        first = (now - LATE).astimezone(zone).date()
        last = (now + timedelta(minutes=before)).astimezone(zone).date() + timedelta(days=1)
        for o, day, _last in await occurrences_between(db, user, first, last, zone):
            if words and words not in f"{o.get('title') or ''}\n{o.get('description') or ''}".lower():
                continue
            whole = bool(o.get("all_day"))
            start = datetime(day.year, day.month, day.day, tzinfo=timezone.utc) if whole else datetime.fromisoformat(str(o["start"]).replace("Z", "+00:00"))
            if not now - LATE < _due(start, before, whole, str(zone), user) <= now:
                continue
            key = f"{o['id']}@{start.isoformat()}"
            if (task.id, key) in _started or await db.scalar(select(TaskRun.id).where(TaskRun.task_id == task.id, TaskRun.trigger == "event", TaskRun.trigger_payload.contains(json.dumps(key), autoescape=True)).limit(1)):
                continue
            if int(await db.scalar(select(func.count()).where(TaskRun.task_id == task.id, TaskRun.status.in_(("pending", "running")))) or 0) >= _MAX_QUEUED:
                continue
            run = TaskRun(task_id=task.id, status="pending", trigger="event", trigger_payload=json.dumps({
                "event": EVENT_CALENDAR, "title": o.get("title") or "", "start": str(o["start"]), "end": str(o.get("end") or ""), "all_day": whole,
                "location": o.get("location") or "", "description": str(o.get("description") or "")[:TEXT_KEPT], "minutes_before": before,
                "url": f"/calendar?event={o.get('event_id')}", "occurrence_key": key,
            }, default=str))
            db.add(run)
            await db.flush()
            _started[(task.id, key)] = now
            fired.append(run.id)
    await db.commit()
    for run_id in fired:
        await enqueue_run(run_id)
    return len(fired)
