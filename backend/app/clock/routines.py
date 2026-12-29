"""The home routine an alarm may start ("open the blinds, warm the bedroom").

**Never a door, a lock, a garage or a gate.** An alarm goes off with nobody at the phone, so
nothing it starts may let somebody in, whatever the routine was allowed when it was saved:
the home's PIN, or "start it by voice", counts for nothing here. The rules for what is a door
are Home's own (``home/relay.py``, ``home/ours.py``). This is stricter in one way: a routine
that only *locks* one is refused as well, so the rule is one a person can remember.

It is looked at when the alarm is saved, and again when it rings, as things are then: a
switch may have been marked as a door since. What can't be looked at (Home is off, a device is
gone, a step this doesn't know) is refused when it rings.
"""
from __future__ import annotations

import logging
import uuid
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.tasks.flow_graph import HomeDeviceData, HomeMusicData, NodeType
from app.tasks.models import Task

logger = logging.getLogger("promptly.clock")

FINE, OPENS, UNSURE, OFF = "fine", "opens", "unsure", "off"
WHY = {
    OPENS: "“{name}” has something to do with a door, a lock or a garage. An alarm never starts one of those.",
    UNSURE: "“{name}” can't be checked right now, so the alarm didn't start it.",
    OFF: "“{name}” is switched off.",
}
#: Steps that can't touch a door: they wait, look at something, or are lights.
_HARMLESS = frozenset({
    NodeType.TRIGGER_MANUAL, NodeType.TRIGGER_SCHEDULE, NodeType.TRIGGER_HOME_STATE, NodeType.HOME_LIGHTS,
    NodeType.HOME_STATE, NodeType.TIME_WINDOW, NodeType.DELAY, NodeType.MERGE,
})


async def verdict(db: AsyncSession, task: Task) -> str:
    from app.home import automations, flow_nodes

    if task.home_id is None:
        return UNSURE
    if task.home_opens:
        return OPENS
    unsure = False
    try:
        for n in automations.graph_of(task).nodes:
            if n.type in _HARMLESS:
                continue
            if n.type == NodeType.HOME_DEVICE:
                d: Any = HomeDeviceData.model_validate(n.data)
            elif n.type == NodeType.HOME_MUSIC:
                d = HomeMusicData.model_validate(n.data)
            else:
                unsure = True
                continue
            if str(d.entity).startswith(("lock.", "alarm_control_panel.")):
                return OPENS
            try:
                dev = await flow_nodes.device(db, task.home_id, d.box, d.entity, d.name)
            except flow_nodes.StepFailed:
                unsure = True
                continue
            if dev.get("careful") or (n.type == NodeType.HOME_DEVICE and flow_nodes.opening(dev, d.action) is not None):
                return OPENS
    except Exception:  # noqa: BLE001 - whatever is wrong with it, it doesn't run
        logger.warning("clock: a routine couldn't be checked", exc_info=True)
        return UNSURE
    if unsure:
        return UNSURE
    return FINE if task.enabled else OFF


async def choices(db: AsyncSession, user: User) -> list[dict[str, Any]]:
    """The person's routines that an alarm may start."""
    from app.home import automations

    rows = await automations.mine(db, user.id)
    homes = {h.id for _t, h in rows}
    return [
        {"id": str(t.id), "name": t.title, "home": h.name if len(homes) > 1 else ""}
        for t, h in rows
        if await verdict(db, t) == FINE
    ]


async def allowed(db: AsyncSession, user: User, routine: uuid.UUID) -> Task | None:
    """This one of theirs, if an alarm may be set to start it. One that can't be looked at just
    now stays: it's looked at again before it runs."""
    task = await find(db, user.id, routine)
    return task if task is not None and await verdict(db, task) != OPENS else None


async def find(db: AsyncSession, user_id: uuid.UUID, routine: uuid.UUID) -> Task | None:
    from app.home import automations

    return next((t for t, _h in await automations.mine(db, user_id) if t.id == routine), None)


async def start(db: AsyncSession, user_id: uuid.UUID, routine: uuid.UUID) -> tuple[bool, str]:
    """An alarm rang: ``(it was started, why not)``."""
    from app.home import automations

    task = await find(db, user_id, routine)
    if task is None:
        return False, "That routine isn't in your home any more."
    found = await verdict(db, task)
    if found != FINE:
        return False, WHY[found].format(name=task.title)
    try:
        await automations.run_now(db, task, "alarm")
    except automations.Problem as e:
        return False, str(e)
    return True, ""
