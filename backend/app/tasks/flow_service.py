"""Persistence + reversibility for Task flow graphs (Automations Phase 1).

Keeps the Simple (columns) and Advanced (``tasks.flow_graph`` JSONB)
representations coherent, so a task can move between them without a second
data model. See :mod:`app.tasks.flow_graph` for the graph schema.
"""
from __future__ import annotations

import uuid

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.tasks.flow_graph import (
    AIPromptData,
    FlowGraph,
    NodeType,
    ReportOutputData,
    ScheduleTriggerData,
    dag_ai_nodes,
    graph_to_task_fields,
    is_executable_graph,
    is_simple_graph,
    output_nodes,
    task_to_graph,
)
from app.tasks.models import FlowGraphVersion, Task, TaskConnector

# How many saved graph snapshots to keep per task (A3). Enough to undo a run of
# edits without letting history grow unbounded.
_VERSIONS_KEPT = 20


async def _selected_connector_ids(
    db: AsyncSession, task_id: uuid.UUID
) -> list[uuid.UUID]:
    return list(
        (
            await db.execute(
                select(TaskConnector.connector_id).where(
                    TaskConnector.task_id == task_id
                )
            )
        )
        .scalars()
        .all()
    )


async def load_or_derive_graph(db: AsyncSession, task: Task) -> FlowGraph:
    """The task's flow graph: the stored Advanced graph if present, else the
    canonical ``trigger → AI → output`` graph derived from the Simple columns."""
    if task.flow_graph:
        return FlowGraph.model_validate(task.flow_graph)
    cids = await _selected_connector_ids(db, task.id)
    return task_to_graph(task, cids)


async def _sync_task_connectors(
    db: AsyncSession, task: Task, connector_ids: set[uuid.UUID]
) -> None:
    await db.execute(
        delete(TaskConnector).where(TaskConnector.task_id == task.id)
    )
    for cid in connector_ids:
        db.add(TaskConnector(task_id=task.id, connector_id=cid))


async def apply_graph(db: AsyncSession, task: Task, graph: FlowGraph) -> None:
    """Persist an edited graph onto the task.

    * A graph in ``simple`` mode that is structurally a single-AI flow writes
      back the task columns and clears ``flow_graph`` — it stays a reversible
      Simple task.
    * Any other executable graph is stored in ``flow_graph`` as the source of
      truth, while the columns are kept as a faithful *projection* of the first
      AI node so column-only consumers (list view, scheduler labels) still show
      a sensible model + prompt.

    Raises ``ValueError`` if the graph isn't an executable DAG.
    """
    if not is_executable_graph(graph):
        raise ValueError(
            "This flow can't be saved to run yet — it needs one trigger, at "
            "least one output, no loops, and every step connected."
        )

    if graph.mode == "simple" and is_simple_graph(graph):
        f = graph_to_task_fields(graph)
        task.frequency = f.frequency
        task.hour = f.hour
        task.minute = f.minute
        task.weekday = f.weekday
        task.day_of_month = f.day_of_month
        task.interval_minutes = f.interval_minutes
        task.weekdays = f.weekdays
        task.timezone = f.timezone
        task.prompt = f.prompt
        task.provider_id = f.provider_id
        task.model_id = f.model_id
        task.reasoning_effort = f.reasoning_effort
        task.use_web_search = f.use_web_search
        task.notify = f.notify
        if not f.notify:
            task.notify_mode = "never"
        elif task.notify_mode == "never":
            task.notify_mode = "failures"
        task.flow_graph = None
        await _sync_task_connectors(db, task, set(f.connector_ids))
        return

    # Advanced flow. Store the graph; project the trigger onto the schedule
    # columns (the scheduler fires on those, so the canvas schedule is
    # authoritative) and the first AI node onto the prompt/model columns
    # (so column-only consumers — the list view, scheduler labels — stay sane).
    trig = next(
        (
            n
            for n in graph.nodes
            if n.type in (NodeType.TRIGGER_SCHEDULE, NodeType.TRIGGER_MANUAL)
        ),
        None,
    )
    if trig is not None:
        s = ScheduleTriggerData.model_validate(trig.data)
        task.frequency = s.frequency
        task.hour = s.hour
        task.minute = s.minute
        task.weekday = s.weekday
        task.day_of_month = s.day_of_month
        task.interval_minutes = s.interval_minutes
        task.weekdays = s.weekdays
        task.timezone = s.timezone

    # Project a report node's notify flag onto the column (if the graph has
    # one — a fan-out flow may have several outputs; take the first report).
    report_node = next(
        (o for o in output_nodes(graph) if o.type == NodeType.OUTPUT_REPORT),
        None,
    )
    if report_node is not None:
        task.notify = ReportOutputData.model_validate(report_node.data).notify
        # The mode follows the switch (R-152): off means never; switching
        # it back on restores the default rather than "every run".
        if not task.notify:
            task.notify_mode = "never"
        elif task.notify_mode == "never":
            task.notify_mode = "failures"

    # Project the first AI node onto the prompt/model columns when there is one.
    # A flow can now be AI-free (e.g. search → report), in which case the
    # column projection just keeps whatever the task already had.
    ai_nodes = dag_ai_nodes(graph)
    if ai_nodes:
        first = AIPromptData.model_validate(ai_nodes[0].data)
        task.prompt = first.prompt
        task.provider_id = (
            uuid.UUID(first.provider_id) if first.provider_id else None
        )
        task.model_id = first.model_id
        task.reasoning_effort = first.reasoning_effort
        task.use_web_search = first.use_web_search
    task.flow_graph = graph.model_dump(mode="json")

    union: set[uuid.UUID] = set()
    for n in ai_nodes:
        for c in AIPromptData.model_validate(n.data).connector_ids:
            union.add(uuid.UUID(c))
    await _sync_task_connectors(db, task, union)


def has_schedule_trigger(task: Task) -> bool:
    """Whether the clock may start this automation. A Simple task always
    has a schedule; a flow only if its trigger is a schedule — its stale
    schedule columns used to start webhook/event flows on the clock (R-010)."""
    if task.flow_graph is None:
        return True
    return any(
        n.get("type") == NodeType.TRIGGER_SCHEDULE for n in task.flow_graph.get("nodes", [])
    )


_EVENT_LABELS = {
    "file_added": "When a file is added",
    "card_moved": "When a card moves",
    "item_created": "When something is created",
    "email_received": "When an email arrives",
    "calendar_event": "When a calendar event is about to start",
}


def trigger_label(task: Task) -> str | None:
    """How a non-schedule flow starts, for the list view; None when the
    schedule columns describe it."""
    if task.flow_graph is None:
        return None
    for n in task.flow_graph.get("nodes", []):
        t = n.get("type")
        if t == NodeType.TRIGGER_SCHEDULE:
            return None
        if t == NodeType.TRIGGER_WEBHOOK:
            return "On webhook"
        if t == NodeType.TRIGGER_MANUAL:
            return "Run manually"
        if t == NodeType.TRIGGER_EVENT:
            ev = str((n.get("data") or {}).get("event") or "")
            return _EVENT_LABELS.get(ev, "On a workspace event")
    return None


async def promote_task(db: AsyncSession, task: Task) -> FlowGraph:
    """Materialise the derived graph as a stored Advanced graph (``mode`` flips
    to ``advanced``) so the editor has an explicit graph to edit. Idempotent:
    returns the existing graph if the task is already advanced."""
    graph = await load_or_derive_graph(db, task)
    graph.mode = "advanced"
    task.flow_graph = graph.model_dump(mode="json")
    return graph


def _summarise_graph(graph: FlowGraph) -> str:
    """A short "6 nodes · schedule" label for the version list."""
    n = len(graph.nodes)
    trig = next(
        (
            x.type.split(".", 1)[-1]
            for x in graph.nodes
            if x.type.startswith("trigger.")
        ),
        "flow",
    )
    return f"{n} node{'s' if n != 1 else ''} · {trig}"


async def snapshot_flow_version(
    db: AsyncSession, task: Task, graph: FlowGraph
) -> None:
    """Append a snapshot of ``graph`` to the task's version history (A3), then
    prune to the newest ``_VERSIONS_KEPT``. Called on every graph save so an
    edit can be undone across saves. Best-effort: never the reason a save fails.
    """
    db.add(
        FlowGraphVersion(
            task_id=task.id,
            graph=graph.model_dump(mode="json"),
            summary=_summarise_graph(graph),
        )
    )
    await db.flush()
    stale = (
        await db.execute(
            select(FlowGraphVersion.id)
            .where(FlowGraphVersion.task_id == task.id)
            .order_by(FlowGraphVersion.created_at.desc())
            .offset(_VERSIONS_KEPT)
        )
    ).scalars().all()
    if stale:
        await db.execute(
            delete(FlowGraphVersion).where(FlowGraphVersion.id.in_(stale))
        )


__all__ = [
    "load_or_derive_graph",
    "apply_graph",
    "promote_task",
    "snapshot_flow_version",
]
