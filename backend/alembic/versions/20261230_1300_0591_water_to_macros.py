"""Water moves from Health to Macros, for everybody who has both.

One number a day there. Where a day has water in both, the larger stays and
never the sum, because it may be the same glass. Without Macros it stays in
Health (it goes along when they get Macros: ``kinds/health/water.py``).
Archives keep what they have. A second run finds nothing left to move.

Revision ID: 0591_water_to_macros
"""
from __future__ import annotations

import json

import sqlalchemy as sa
from alembic import op

revision = "0591_water_to_macros"
down_revision = "0590_health_scope"
branch_labels = None
depends_on = None

MOST_DAYS = 4000  # what Macros can hold
MOST_ML = 20_000


def _move(health: dict, macros: dict) -> int:
    """Move every glass out of ``health`` into ``macros`` (both in place).
    Returns how many. A day Macros has no room for stays in Health."""
    readings = health.get("readings") or []
    glasses = [r for r in readings if r.get("metric") == "water" and r.get("value") is not None]
    if not glasses:
        return 0
    by_day: dict[str, list[dict]] = {}
    for r in glasses:
        # A reading's time has the person's own offset, so this is their day.
        by_day.setdefault(str(r["at"])[:10], []).append(r)
    days = macros.setdefault("days", {})
    gone: set[str] = set()
    for day in sorted(by_day, reverse=True):
        if day not in days and len(days) >= MOST_DAYS:
            continue
        ml = min(MOST_ML, round(sum(float(r["value"]) for r in by_day[day])))
        d = days.setdefault(day, {"entries": [], "water_ml": 0, "note": "", "complete": False})
        d["water_ml"] = max(int(d.get("water_ml") or 0), ml)
        notes = [str(r.get("note") or "").strip() for r in by_day[day]]
        for n in dict.fromkeys(n for n in notes if n):
            if n not in (d.get("note") or "") and len(d.get("note") or "") + len(n) < 1990:
                d["note"] = "\n".join(x for x in (d.get("note") or "", n) if x)
        gone.update(r["id"] for r in by_day[day])
    health["readings"] = [r for r in readings if r["id"] not in gone or r.get("metric") != "water"]
    return len(gone)


# Each person's own file of a kind: the one they changed last, not in the
# trash and not an archive (as ``service.primary_file`` picks it).
_FILES = """
    SELECT DISTINCT ON (f.user_id) f.user_id, d.file_id, {what}
    FROM item_documents d JOIN files f ON f.id = d.file_id
    WHERE d.kind = :kind AND f.trashed_at IS NULL {more}
      AND NOT EXISTS (SELECT 1 FROM item_state s WHERE s.file_id = f.id AND s.key = 'archive')
    ORDER BY f.user_id, f.modified_at DESC
"""


def run(db) -> int:
    """Returns how many people had something moved."""
    n = 0
    people = [r[0] for r in db.execute(sa.text(_FILES.format(what="NULL", more="")), {"kind": "health"})]
    one = sa.text(_FILES.format(what="d.data", more="AND f.user_id = :user"))
    save = sa.text("UPDATE item_documents SET data = CAST(:data AS jsonb), revision = revision + 1, updated_at = now() WHERE file_id = :id")
    for user in people:  # one at a time: ten years of somebody's file is big
        health = db.execute(one, {"kind": "health", "user": user}).first()
        macros = db.execute(one, {"kind": "meals", "user": user}).first()
        if health is None or macros is None:
            continue
        h, m = dict(health[2] or {}), dict(macros[2] or {})
        if not _move(h, m):
            continue
        for row, data in ((health, h), (macros, m)):
            db.execute(save, {"id": row[1], "data": json.dumps(data, ensure_ascii=False)})
        n += 1
    return n


def upgrade() -> None:
    run(op.get_bind())


def downgrade() -> None:
    pass  # it's in Macros, and a day's number can't be told apart into glasses
