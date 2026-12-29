"""Take one change back and keep everything done since.

The assistant's Undo used to put the whole file back to how it was before that
message, so a lunch logged by hand afterwards went with it. ``unmerge`` works
out what the message changed (``before`` → ``after``) and takes only that out of
the file as it is ``now``. Rows in lists are told apart by their ``id``.

Where the same value was changed again since, the newer one stays.
"""
from __future__ import annotations

from typing import Any

_GONE = object()


def _keyed(*lists: Any) -> bool:
    """Lists of rows that each have an id of their own."""
    for rows in lists:
        if not isinstance(rows, list):
            return False
        ids = [r.get("id") if isinstance(r, dict) else None for r in rows]
        if any(not isinstance(i, (str, int)) for i in ids) or len(set(ids)) != len(ids):
            return False
    return True


def unmerge(before: Any, after: Any, now: Any) -> Any:
    """``now`` without what changed between ``before`` and ``after``."""
    if before == after:
        return now
    if now == after:
        return before
    if isinstance(before, dict) and isinstance(after, dict) and isinstance(now, dict):
        out: dict = {}
        for k in [*now, *(k for k in before if k not in now)]:
            v = _one(before.get(k, _GONE), after.get(k, _GONE), now.get(k, _GONE))
            if v is not _GONE:
                out[k] = v
        return out
    if _keyed(before, after, now):
        return _rows(before, after, now)
    return now  # changed again since


def _one(b: Any, a: Any, n: Any) -> Any:
    if b is _GONE and a is _GONE:
        return n  # new since
    if b is _GONE:
        return _GONE  # the message added it
    if a is _GONE:
        return b if n is _GONE else n  # the message removed it (or it's back already)
    if n is _GONE:
        return _GONE  # removed since
    return unmerge(b, a, n)


def _rows(before: list, after: list, now: list) -> list:
    was, then = {r["id"]: r for r in before}, {r["id"]: r for r in after}
    here = {r["id"] for r in now}
    out = []
    for r in now:
        v = _one(was.get(r["id"], _GONE), then.get(r["id"], _GONE), r)
        if v is not _GONE:
            out.append(v)
    # What the message removed goes back after the row it used to follow.
    for i, r in enumerate(before):
        if r["id"] in then or r["id"] in here:
            continue
        earlier = {x["id"] for x in before[:i]}
        at = max((j + 1 for j, x in enumerate(out) if x["id"] in earlier), default=0)
        out.insert(at, r)
    if [r["id"] for r in now] == [r["id"] for r in after]:
        # Only the message moved rows about: back to the order they had.
        place = {r["id"]: i for i, r in enumerate(before)}
        if all(r["id"] in place for r in out):
            out.sort(key=lambda r: place[r["id"]])
    return out
