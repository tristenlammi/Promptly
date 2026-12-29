"""A long file, kept in months.

Macros after five years is eight megabytes, nearly all of it days nobody looks
at. Reading, checking, writing and keeping a version of all that for one new
line took seconds. So an app that names its diary (``ItemSpec.months``: the key
of a ``{"YYYY-MM-DD": …}`` in its data) keeps only the last three months in
``item_documents``; each month before that is a row of ``item_parts``, written
once and never changed: a change makes a new row, and versions name the rows
they are made of.

Nothing else has to know. ``doc.data`` is the whole file, as ever. Whoever
wants to be quick loads it with ``recent=True``: then the diary in ``doc.data``
is :class:`Days`, in which the older months are *closed*. Asking it for a
closed day, or for every day, raises :class:`NeedsOlder` instead of answering
wrongly, and :func:`ask` (and ``service.run_action``) opens what was missing
and asks again. ``since`` and ``newest`` are how code says how far back it
really looks; they work on an ordinary dict too.
"""
from __future__ import annotations

import copy
import inspect
import json
import uuid
from collections.abc import Callable, Iterable
from datetime import date, datetime, timedelta, timezone
from typing import Any

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer, selectinload
from sqlalchemy.orm.attributes import set_committed_value

# How far back the days in the file itself go, at least.
KEEP_DAYS = 92


class NeedsOlder(Exception):
    """These months are in the file, but weren't opened."""

    def __init__(self, months: Iterable[str]) -> None:
        self.months = tuple(sorted(months))
        super().__init__(f"needs {', '.join(self.months)}")


class Days(dict):
    """A diary of which some months are closed: ``{month: (row id, days in it)}``."""

    __slots__ = ("closed",)

    def __init__(self, days: dict | None = None, closed: dict[str, tuple[str, int]] | None = None) -> None:
        super().__init__(days or {})
        self.closed = dict(closed or {})

    def _at(self, day: Any) -> None:
        if isinstance(day, str) and day[:7] in self.closed:
            raise NeedsOlder([day[:7]])

    def _all(self) -> None:
        if self.closed:
            raise NeedsOlder(self.closed)

    def __getitem__(self, day: Any) -> Any:
        self._at(day)
        return super().__getitem__(day)

    def __setitem__(self, day: Any, v: Any) -> None:
        self._at(day)
        super().__setitem__(day, v)

    def __delitem__(self, day: Any) -> None:
        self._at(day)
        super().__delitem__(day)

    def __contains__(self, day: object) -> bool:
        self._at(day)
        return super().__contains__(day)

    def get(self, day: Any, default: Any = None) -> Any:
        self._at(day)
        return super().get(day, default)

    def setdefault(self, day: Any, default: Any = None) -> Any:
        self._at(day)
        return super().setdefault(day, default)

    def pop(self, day: Any, *default: Any) -> Any:
        self._at(day)
        return super().pop(day, *default)

    def update(self, *a: Any, **k: Any) -> None:
        for day, v in dict(*a, **k).items():
            self[day] = v

    def __bool__(self) -> bool:
        return bool(self.closed) or super().__len__() > 0

    def __len__(self) -> int:
        return super().__len__() + sum(n for _, n in self.closed.values())

    def __iter__(self):  # noqa: ANN204
        self._all()
        return super().__iter__()

    def keys(self):  # noqa: ANN201
        self._all()
        return super().keys()

    def values(self):  # noqa: ANN201
        self._all()
        return super().values()

    def items(self):  # noqa: ANN201
        self._all()
        return super().items()

    def __eq__(self, other: object) -> bool:
        if isinstance(other, Days):
            return self.closed == other.closed and self.open_days() == other.open_days()
        self._all()
        return super().__eq__(other)

    def __ne__(self, other: object) -> bool:
        return not self == other

    __hash__ = None  # type: ignore[assignment]

    def open_days(self) -> dict:
        """What is open, as an ordinary dict (the days are the same objects)."""
        return {k: dict.__getitem__(self, k) for k in dict.__iter__(self)}

    def put(self, month: str, days: dict) -> None:
        self.closed.pop(month, None)
        super().update(days)

    def copy(self) -> Days:
        return Days(self.open_days(), self.closed)

    __copy__ = copy

    def __deepcopy__(self, memo: dict) -> Days:
        return Days(copy.deepcopy(self.open_days(), memo), self.closed)

    def __reduce_ex__(self, _protocol: Any) -> Any:
        return Days, (self.open_days(), self.closed)


# ------------------------------------------------------- how far back it looks


def opened(days: dict | None) -> dict:
    """The days at hand and no others: for looking up something recent, or for
    what is done to each day by itself."""
    return days.open_days() if isinstance(days, Days) else days or {}


def like(days: Any, plain: dict) -> dict:
    """``plain`` with the same months closed as ``days``."""
    return Days(plain, days.closed) if isinstance(days, Days) and days.closed else plain


def since(days: dict | None, first: str, last: str | None = None) -> list[str]:
    """The days from ``first`` to ``last`` that are in the diary, in order."""
    if isinstance(days, Days) and (need := [m for m in days.closed if m >= first[:7] and (last is None or m <= last[:7])]):
        raise NeedsOlder(need)
    return sorted(d for d in opened(days) if d >= first and (last is None or d <= last))


def newest(days: dict | None, n: int) -> list[str]:
    """The last ``n`` days in the diary, in order."""
    have = sorted(opened(days))
    if isinstance(days, Days) and days.closed:
        oldest = max(days.closed)
        # Days before a closed month don't count: that one is newer.
        solid = [d for d in have if d[:7] > oldest]
        need, short = [], n - len(solid)
        for m in sorted(days.closed, reverse=True):
            if short <= 0:
                break
            need.append(m)
            short -= days.closed[m][1]
        if need:
            raise NeedsOlder(need)
        return solid[-n:]
    return have[-n:]


def seek(days: dict | None, found: Callable[[dict], Any]) -> tuple[str, Any] | None:
    """The first day ``found`` says something about, with what it said. It's
    nearly always a recent one, so the older months are opened only for
    what isn't there."""
    for d, day in opened(days).items():
        if hit := found(day):
            return d, hit
    if isinstance(days, Days):
        days._all()
    return None


# --------------------------------------------------------------- of a document


def key_of(kind: str) -> str:
    from .registry import get_spec

    spec = get_spec(kind)
    return spec.months if spec is not None else ""


def _is_open(row: Any) -> bool:
    return "data" in row.__dict__


def recent() -> list[Any]:
    """Loader options: the file without its older months."""
    from .models import ItemDocument, ItemPart

    return [selectinload(ItemDocument.older).options(defer(ItemPart.data))]


def view(doc: Any, closed: Iterable[str] = ()) -> dict:
    """The document's data: the file and the months of it that are open."""
    rows = doc.older
    if not rows:
        return doc.kept
    shut = {r.month for r in rows if not _is_open(r)} | set(closed)
    made_of = ([r.id for r in rows], shut)
    had = doc.__dict__.get("_seen")
    if had is not None and had[0] is doc.kept and had[1] == made_of:
        return had[2]
    key = key_of(doc.kind)
    days: dict = {}
    for r in rows:
        if r.month not in shut:
            days.update(r.data)
    days.update(doc.kept.get(key) or {})
    days = dict(sorted(days.items()))
    if shut:
        days = Days(days, {r.month: (str(r.id), r.days) for r in rows if r.month in shut})
    out = {**doc.kept, key: days}
    doc.__dict__["_seen"] = (doc.kept, made_of, out)
    return out


async def open_months(db: AsyncSession, doc: Any, months: Iterable[str] | None = None) -> None:
    """Open these months of the document (all of them without ``months``)."""
    from .models import ItemPart

    want = None if months is None else set(months)
    rows = {r.id: r for r in doc.older if not _is_open(r) and (want is None or r.month in want)}
    if not rows:
        return
    for rid, data in (await db.execute(select(ItemPart.id, ItemPart.data).where(ItemPart.id.in_(rows)))).all():
        set_committed_value(rows[rid], "data", data)


async def open_in(db: AsyncSession, data: dict, months: Iterable[str]) -> None:
    """Open these months in ``data`` itself (a copy, or an earlier version)."""
    from .models import ItemPart

    for days in [v for v in data.values() if isinstance(v, Days)]:
        rows = {uuid.UUID(days.closed[m][0]): m for m in months if m in days.closed}
        if not rows:
            continue
        got = (await db.execute(select(ItemPart.id, ItemPart.data).where(ItemPart.id.in_(rows)))).all()
        if len(got) != len(rows):
            raise RuntimeError("a month of this file is missing")
        for rid, kept in got:
            days.put(rows[rid], kept)


def guard(data: Any) -> tuple[str, Days] | None:
    """The diary of ``data`` with its key, when some of it is closed."""
    if isinstance(data, dict):
        for k, v in data.items():
            if isinstance(v, Days) and v.closed:
                return k, v
    return None


def shut_in(data: dict) -> set[str]:
    return set(g[1].closed) if (g := guard(data)) else set()


def bare(data: dict) -> dict:
    """Only what is open, as ordinary dicts."""
    return {k: v.open_days() if isinstance(v, Days) else v for k, v in data.items()}


def apart(data: dict) -> dict:
    """``data`` whose diary can be opened further without the original's."""
    g = guard(data)
    return {**data, g[0]: g[1].copy()} if g else data


async def ask(db: AsyncSession, data: dict, fn: Callable[[dict], Any]) -> Any:
    """``fn(data)``, opening the older months it turns out to need. ``fn`` only
    reads: it may be called more than once."""
    data = apart(data)
    while True:
        try:
            out = fn(data)
            return await out if inspect.isawaitable(out) else out
        except NeedsOlder as e:
            await open_in(db, data, e.months)


async def patched(db: AsyncSession, doc: Any, ops: list[dict]) -> dict:
    """The document's data with a JSON patch applied, ready to save."""
    from .ai import apply_patch

    out = await ask(db, doc.data, lambda data: apply_patch(data, ops))
    if guard(out) is None:  # it touched every month there is
        await open_months(db, doc)
    return out


def in_patch(key: str, ops: Iterable[dict]) -> set[str]:
    """The months a patch touches."""
    lead = f"/{key}/"
    return {str(op.get("path"))[len(lead):][:7] for op in ops or [] if key and str(op.get("path") or "").startswith(lead)}


# --------------------------------------------------------------------- writing


def _size(v: Any) -> int:
    return len(json.dumps(v, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))


def cutoff(today: date | None = None) -> str:
    """Months before this one are kept apart."""
    return ((today or datetime.now(timezone.utc).date()) - timedelta(days=KEEP_DAYS)).isoformat()[:7]


async def settle(db: AsyncSession, doc: Any, clean: dict) -> tuple[dict, dict]:
    """(what the document holds, ``clean``), with the same months closed, and
    only those that are the same in both."""
    if not doc.older:
        if g := guard(clean):  # an earlier version, from when there were months
            clean = apart(clean)
            await open_in(db, clean, g[1].closed)
            clean = _plain(clean)
        return doc.data, clean
    key = key_of(doc.kind)
    days = clean.get(key) or {}
    if not isinstance(days, Days):
        if any(not _is_open(r) for r in doc.older):
            raise RuntimeError("a part of a file can't replace the whole")
        return doc.data, clean
    rows = {r.month: str(r.id) for r in doc.older}
    same = {m for m, (rid, _n) in days.closed.items() if rows.get(m) == rid}
    if other := set(days.closed) - same:
        clean = apart(clean)
        await open_in(db, clean, other)
    await open_months(db, doc, set(rows) - same)
    return view(doc, same), _plain(clean)


def _plain(data: dict) -> dict:
    """With an ordinary dict where nothing is closed any more, and in order."""
    return {k: (Days(dict(sorted(v.open_days().items())), v.closed) if v.closed else dict(sorted(v.open_days().items()))) if isinstance(v, Days) else v for k, v in data.items()}


def size_of(doc: Any, clean: dict) -> int:
    """How big the whole file is, as JSON, without writing the closed months."""
    g = guard(clean)
    if g is None:
        return _size(clean)
    key, days = g
    shut = [r.size for r in doc.older if r.month in days.closed]
    # Each month is a {…} of its own: two brackets less, and a comma between.
    return _size({**clean, key: days.open_days()}) + sum(s - 2 for s in shut) + len(shut) - (0 if dict.__len__(days) else 1)


async def put(db: AsyncSession, doc: Any, clean: dict) -> None:
    """Store ``clean`` (as :func:`settle` gave it)."""
    from .models import ItemPart

    key = key_of(doc.kind)
    if not key or not isinstance(clean.get(key), dict):
        doc.data = clean
        return
    days = clean[key]
    shut = days.closed if isinstance(days, Days) else {}
    rows = {r.month: r for r in doc.older}
    before = cutoff()
    months: dict[str, dict] = {}
    hot: dict = {}
    for d, day in opened(days).items():
        if d[:7] < before or d[:7] in rows:
            months.setdefault(d[:7], {})[d] = day
        else:
            hot[d] = day
    keep, gone = [], []
    for m, r in rows.items():
        if m in shut or months.get(m) == r.data:
            keep.append(r)
            months.pop(m, None)
        else:
            r.current = False
            gone.append(r)
    if gone:
        await db.flush()  # before the new row of the same month
    for m, had in months.items():
        r = ItemPart(id=uuid.uuid4(), file_id=doc.file_id, month=m, data=had, days=len(had), size=_size(had), current=True)
        db.add(r)
        keep.append(r)
    doc.kept = {**clean, key: hot}
    set_committed_value(doc, "older", sorted(keep, key=lambda r: r.month))
    if gone:
        await db.flush()
        await sweep(db, doc.file_id)


async def sweep(db: AsyncSession, file_id: uuid.UUID | None = None) -> None:
    """Months no file and no version is made of any more."""
    await db.execute(
        text(
            "DELETE FROM item_parts p WHERE NOT p.current" + (" AND p.file_id = :f" if file_id else "") + " AND NOT EXISTS ("
            "SELECT 1 FROM file_versions v WHERE v.file_id = p.file_id AND v.parts -> p.month ->> 0 = p.id::text)"
        ),
        {"f": file_id} if file_id else {},
    )


# ------------------------------------------------------------------- versions


def named(doc: Any) -> dict[str, list] | None:
    """The months a version of the document is made of, beside its own data."""
    return {r.month: [str(r.id), r.days] for r in doc.older} or None


def of_version(version: Any, kind: str) -> Any:
    """A version's data, its older months closed."""
    if not version.parts or not isinstance(version.data, dict):
        return version.data
    key = key_of(kind)
    return {**version.data, key: Days(version.data.get(key) or {}, {m: (str(i), int(n)) for m, (i, n) in version.parts.items()})}


async def whole_version(db: AsyncSession, version: Any, kind: str) -> Any:
    data = of_version(version, kind)
    if g := guard(data):
        await open_in(db, data, g[1].closed)
        data = _plain(data)
    return data


async def pair(db: AsyncSession, version: Any, doc: Any, also: Iterable[str] = ()) -> tuple[dict, dict, Callable[[dict], dict]]:
    """(the version, the document) to compare: the months that are the same in
    both left out, and what puts them back."""
    then = of_version(version, doc.kind)
    if guard(then) is None:
        await open_months(db, doc)
    now, then = await settle(db, doc, then)
    if (more := set(also) & set((guard(now) or ("", Days()))[1].closed)):
        then = apart(then)
        await open_in(db, then, more)
        await open_months(db, doc, more)
        now = view(doc, guard(then)[1].closed if guard(then) else ())
    g = guard(now)
    return bare(then), bare(now), lambda data: {**data, g[0]: like(g[1], data.get(g[0]) or {})} if g else data


__all__ = ["Days", "NeedsOlder", "ask", "newest", "opened", "seek", "since"]
