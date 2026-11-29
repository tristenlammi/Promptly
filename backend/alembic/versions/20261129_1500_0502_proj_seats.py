"""Promptly Projects: a crew member is a seat.

Until now a member was a permission ("this model may be a builder") and any
number of jobs could go to it at once. From here a member is **one named
agent**: a seat. It works one job at a time, the same model may sit in any
number of seats, and each seat keeps a short notebook from one job to the next.

* ``proj_crew.name``: the seat's name, one of its own within the crew. Every
  member there is gets a generated one here ("Builder 1", "Scout 1",
  "Orchestrator", "Builder fallback"): an old crew keeps working, each of its
  members as one seat.
* ``proj_crew.pos``: where the member stands in the crew as the owner saved it.
* ``proj_crew.notebook``: the seat's notes (short text, capped by code).
* ``uq_proj_crew_member`` goes: the same model may be in a role more than once.
* ``proj_agents.seat``: the seat's name when a job was given to it.
* ``proj_jobs.seat_notes``: what a job's agent asked to be kept in its seat's
  notebook, written there only when the job ends well.

Revision ID: 0502_proj_seats
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0502_proj_seats"
down_revision = "0501_proj_propose"
branch_labels = None
depends_on = None

_TITLES = {"orchestrator": "Orchestrator", "builder": "Builder", "scout": "Scout", "reviewer": "Reviewer", "adviser": "Adviser"}


def seat_names(rows: list[tuple[str, int]]) -> list[str]:
    """The names an existing crew's members are given, in order. ``rows``:
    (role, rank) of one project's members. The same rule as
    ``crewrules.fill_names`` (written out here so the migration never changes
    under a later edit of the app)."""
    taken: set[str] = set()
    out: list[str] = []
    for role, rank in rows:
        title = _TITLES.get(role, "Member")
        # "Builder 1", "Builder 2"; the one orchestrator and a role's fallback carry no number.
        base, n = (f"{title} fallback", 0) if rank else (title, 0) if role == "orchestrator" else (title, 1)
        name = base if n == 0 else f"{base} {n}"
        while name.lower() in taken:
            n = max(n, 1) + 1
            name = f"{base} {n}"
        taken.add(name.lower())
        out.append(name)
    return out


def name_existing(conn) -> int:
    """Give every crew member that has no name one, project by project (and its place in the list). How many were named."""
    found = conn.execute(sa.text("select id, project_id, role, rank, name from proj_crew order by project_id, rank, role, created_at, id")).fetchall()
    by_project: dict[object, list[tuple[object, str, int, str]]] = {}
    for row_id, project_id, role, rank, name in found:
        by_project.setdefault(project_id, []).append((row_id, role, int(rank or 0), name or ""))
    named = 0
    for rows in by_project.values():
        if all(name for _id, _role, _rank, name in rows):
            continue
        names = seat_names([(role, rank) for _id, role, rank, _name in rows])
        for pos, ((row_id, _role, _rank, _name), name) in enumerate(zip(rows, names)):
            conn.execute(sa.text("update proj_crew set name = :name, pos = :pos where id = :id"), {"name": name, "pos": pos, "id": row_id})
            named += 1
    return named


def upgrade() -> None:
    op.add_column("proj_crew", sa.Column("name", sa.String(40), nullable=False, server_default=""))
    op.add_column("proj_crew", sa.Column("pos", sa.SmallInteger(), nullable=False, server_default="0"))
    op.add_column("proj_crew", sa.Column("notebook", sa.Text(), nullable=False, server_default=""))
    op.add_column("proj_agents", sa.Column("seat", sa.String(40), nullable=True))
    op.add_column("proj_jobs", sa.Column("seat_notes", sa.Text(), nullable=True))
    op.drop_constraint("uq_proj_crew_member", "proj_crew", type_="unique")
    # Every member there is becomes one seat, with a name of its own.
    name_existing(op.get_bind())


def downgrade() -> None:
    # The old rule again: a model once per role. Seats beyond the first on the same model go.
    op.execute(
        "delete from proj_crew a using proj_crew b "
        "where a.project_id = b.project_id and a.role = b.role and a.provider_id = b.provider_id and a.model_id = b.model_id and a.rank = b.rank "
        "and (a.pos, a.id::text) > (b.pos, b.id::text)"
    )
    op.create_unique_constraint("uq_proj_crew_member", "proj_crew", ["project_id", "role", "provider_id", "model_id", "rank"])
    op.drop_column("proj_jobs", "seat_notes")
    op.drop_column("proj_agents", "seat")
    op.drop_column("proj_crew", "notebook")
    op.drop_column("proj_crew", "pos")
    op.drop_column("proj_crew", "name")
