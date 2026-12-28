"""Internal workspace-event dispatch for automations (E-batch).

The counterpart to the inbound webhook: instead of the outside world
POSTing a URL, the app itself fires flows when something happens in a
workspace — a file lands in the drive, a board card changes column, an
item is created.

Design:

* **Fire-and-forget.** :func:`emit_workspace_event` schedules a
  background task and returns immediately — an emit can never slow down
  or fail the request that caused the event (same contract as
  ``notify_user``). The dispatcher owns its own DB session, so it also
  never entangles with the host transaction.
* **Matching.** A task fires when it's enabled, homed in the event's
  workspace, and its stored Advanced graph contains a ``trigger.event``
  node whose ``event`` kind matches (plus optional filters: ``column``
  for card moves, ``item_kind`` for item creations).
* **Flood guard.** Mirrors the webhook rule: a task with too many
  unfinished runs is skipped rather than queued deeper — a hot board
  can't wedge the worker.
* **Payload.** The event dict is serialised into
  ``TaskRun.trigger_payload`` so flows read it via
  ``{{trigger.json.*}}`` exactly like webhook bodies.
"""
from __future__ import annotations

import asyncio
import json
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import func, select

from app.background import spawn
from app.database import SessionLocal
from app.files.models import FileFolder
from app.tasks.models import Task, TaskRun
from app.tasks.queue import enqueue_run

logger = logging.getLogger("promptly.tasks.events")

# Event kinds — keep in lockstep with ``EventTriggerData`` docs and the
# frontend picker.
EVENT_FILE_ADDED = "file_added"
EVENT_CARD_MOVED = "card_moved"
EVENT_ITEM_CREATED = "item_created"
EVENT_EMAIL = "email_received"
EVENT_CALENDAR = "calendar_event"
# Started by what somebody else may have written (``tasks/outside.py``).
OUTSIDE_EVENTS = (EVENT_EMAIL, EVENT_CALENDAR)

# An inbox can be flooded by anyone: past this many in an hour, one automation
# starts no more runs from email until it is quieter.
_EMAIL_PER_HOUR = 30

# Same ceiling as the webhook flood guard: more unfinished runs than this
# and the event is dropped for that task (logged, not queued).
_MAX_QUEUED = 10


def emit_workspace_event(
    *,
    workspace_id: uuid.UUID,
    event: str,
    payload: dict[str, Any],
) -> None:
    """Schedule event dispatch for every matching automation homed in this
    workspace. Non-blocking; all failures are logged and swallowed —
    emitting an event must never break the request that caused it."""
    spawn(
        _dispatch(workspace_id=workspace_id, event=event, payload=payload),
        name=f"ws-event-{event}-{workspace_id}",
    )


def emit_user_event(
    *,
    user_id: uuid.UUID,
    event: str,
    payload: dict[str, Any],
) -> None:
    """Personal-scope twin of :func:`emit_workspace_event` — matches the
    user's *personal* automations (``workspace_id IS NULL``), e.g. a file
    uploaded to their own Drive."""
    spawn(
        _dispatch(user_id=user_id, event=event, payload=payload),
        name=f"user-event-{event}-{user_id}",
    )


def _trigger_matches(
    node_data: dict[str, Any], event: str, payload: dict[str, Any]
) -> bool:
    """Does one ``trigger.event`` node's config match this event?"""
    if str(node_data.get("event") or "").strip() != event:
        return False
    if event == EVENT_CARD_MOVED:
        want_board = str(node_data.get("board_item_id") or "").strip()
        if want_board and want_board != str(payload.get("board_item_id") or ""):
            return False
        want = str(node_data.get("column") or "").strip().lower()
        if want:
            got = str(payload.get("column") or "").strip().lower()
            got_name = str(payload.get("column_name") or "").strip().lower()
            if want not in (got, got_name):
                return False
    if event == EVENT_ITEM_CREATED:
        want_kind = str(node_data.get("item_kind") or "").strip().lower()
        if want_kind and want_kind != str(payload.get("kind") or "").lower():
            return False
    if event == EVENT_EMAIL:
        sender = str(node_data.get("from_contains") or "").strip().lower()
        if sender and sender not in f"{payload.get('from_name') or ''} {payload.get('from') or ''}".lower():
            return False
        words = str(node_data.get("contains") or "").strip().lower()
        if words and words not in str(payload.get("subject") or "").lower():
            return False
    return True


async def _folder_matches(
    db, want_folder_id: str, payload_folder_id: Any
) -> bool:
    """True when the file landed in the filtered folder *or anywhere
    beneath it* — a filter on "Invoices" should catch a drop into
    "Invoices / 2026". Walks the ``parent_id`` chain upward (bounded)."""
    try:
        want = uuid.UUID(want_folder_id)
    except (ValueError, TypeError):
        return True  # unparseable filter — don't silently kill the trigger
    if not payload_folder_id:
        return False  # file landed at the root; a folder filter can't match
    try:
        cur: uuid.UUID | None = uuid.UUID(str(payload_folder_id))
    except ValueError:
        return False
    for _ in range(25):  # depth bound — no folder tree is this deep
        if cur is None:
            return False
        if cur == want:
            return True
        cur = await db.scalar(
            select(FileFolder.parent_id).where(FileFolder.id == cur)
        )
    return False


async def _owner_may_see(
    db, task: Task, workspace_id: uuid.UUID, payload: dict[str, Any]
) -> bool:
    from app.auth.models import User
    from app.chat.models import WorkspaceItem
    from app.workspaces.shares import workspace_role

    owner = await db.get(User, task.user_id)
    if owner is None or await workspace_role(db, workspace_id, owner) is None:
        return False
    for key in ("item_id", "board_item_id"):
        raw = payload.get(key)
        if not raw:
            continue
        try:
            item = await db.get(WorkspaceItem, uuid.UUID(str(raw)))
        except ValueError:
            continue
        if item is not None and item.visibility == "private" and item.created_by != owner.id:
            return False
    return True


async def _dispatch(
    *,
    event: str,
    payload: dict[str, Any],
    workspace_id: uuid.UUID | None = None,
    user_id: uuid.UUID | None = None,
) -> None:
    try:
        async with SessionLocal() as db:
            scope = (
                Task.workspace_id == workspace_id
                if workspace_id is not None
                # Personal automations: owned by the actor, no home workspace.
                else (Task.user_id == user_id) & Task.workspace_id.is_(None) & Task.home_id.is_(None)
            )
            tasks = (
                await db.execute(
                    select(Task).where(
                        scope,
                        Task.enabled.is_(True),
                        Task.flow_graph.is_not(None),
                    )
                )
            ).scalars().all()

            fired: list[uuid.UUID] = []
            for task in tasks:
                nodes = (task.flow_graph or {}).get("nodes", [])
                trigger = next(
                    (
                        n
                        for n in nodes
                        if n.get("type") == "trigger.event"
                        and _trigger_matches(n.get("data") or {}, event, payload)
                    ),
                    None,
                )
                if trigger is None:
                    continue
                # The owner must still be in the workspace, and must be able
                # to see what the event is about — a removed member's flow
                # used to keep receiving card titles, item titles and file
                # names, and any flow saw other members' private drafts (R-007).
                if workspace_id is not None and not await _owner_may_see(
                    db, task, workspace_id, payload
                ):
                    continue
                # Folder filter (file_added only) — needs the DB for the
                # ancestor walk, so it runs after the pure-config match.
                want_folder = str(
                    (trigger.get("data") or {}).get("folder_id") or ""
                ).strip()
                if event == EVENT_FILE_ADDED and want_folder:
                    if not await _folder_matches(
                        db, want_folder, payload.get("folder_id")
                    ):
                        continue
                # Flood guard — a busy workspace can't queue-bomb one task.
                queued = await db.scalar(
                    select(func.count()).where(
                        TaskRun.task_id == task.id,
                        TaskRun.status.in_(("pending", "running")),
                    )
                )
                if int(queued or 0) >= _MAX_QUEUED:
                    logger.warning(
                        "event %s skipped for task %s: %d runs already queued",
                        event,
                        task.id,
                        queued,
                    )
                    continue
                if event == EVENT_EMAIL:
                    recent = await db.scalar(
                        select(func.count()).where(
                            TaskRun.task_id == task.id,
                            TaskRun.trigger == "event",
                            TaskRun.created_at > datetime.now(timezone.utc) - timedelta(hours=1),
                        )
                    )
                    if int(recent or 0) >= _EMAIL_PER_HOUR:
                        logger.warning("event %s skipped for task %s: %d runs in the last hour", event, task.id, recent)
                        continue
                run = TaskRun(
                    task_id=task.id,
                    status="pending",
                    trigger="event",
                    trigger_payload=json.dumps(
                        {"event": event, **payload}, default=str
                    ),
                )
                db.add(run)
                await db.flush()
                fired.append(run.id)
            await db.commit()

        for run_id in fired:
            await enqueue_run(run_id)
        if fired:
            logger.info(
                "workspace event %s fired %d automation run(s)", event, len(fired)
            )
    except Exception:  # noqa: BLE001 — dispatch is always best-effort
        logger.exception("workspace event dispatch failed (%s)", event)


__all__ = [
    "emit_workspace_event",
    "emit_user_event",
    "EVENT_FILE_ADDED",
    "EVENT_CARD_MOVED",
    "EVENT_ITEM_CREATED",
    "EVENT_EMAIL",
    "EVENT_CALENDAR",
]
