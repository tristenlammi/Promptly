"""One budget for the house.

The one who has the budget asks somebody; a yes gives them the file (an
ordinary Drive grant, with editing) and makes it the budget *their* Budget
opens: ``service.primary_file`` asks :func:`file_for`, so Today, chat, the
calendar and the phone follow by themselves. Their own budget stays as it was,
and comes back when they leave.

Everybody in it sees everything in it. Nobody else does: an admin is nobody
here, and a grant without a yes only opens the file from Drive.
"""
from __future__ import annotations

import copy
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import DateTime, ForeignKey, Index, String, delete, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, mapped_column

from app.auth.models import User
from app.database import Base

MAX_PEOPLE = 8


class BudgetMember(Base):
    """Somebody asked into, or in, another person's budget (0570)."""

    __tablename__ = "budget_members"
    __table_args__ = (Index("uq_budget_members_joined", "user_id", unique=True, postgresql_where=text("status = 'joined'")),)

    file_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("files.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True, index=True)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="invited")  # invited | joined
    invited_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class Refused(Exception):
    """Said to the person as it is."""


async def file_for(db: AsyncSession, user: User) -> uuid.UUID | None:
    return (await db.execute(select(BudgetMember.file_id).where(BudgetMember.user_id == user.id, BudgetMember.status == "joined"))).scalar_one_or_none()


async def members(db: AsyncSession, file_id: uuid.UUID) -> list[uuid.UUID]:
    """Who joined this budget (not its owner)."""
    return list((await db.execute(select(BudgetMember.user_id).where(BudgetMember.file_id == file_id, BudgetMember.status == "joined").order_by(BudgetMember.created_at))).scalars())


async def people(db: AsyncSession, row: Any, user: User) -> list[dict]:
    """Everyone in the budget, the owner first: for its header and for who
    added what."""
    from app.porch.core import users_map

    rows = (await db.execute(select(BudgetMember).where(BudgetMember.file_id == row.id).order_by(BudgetMember.created_at))).scalars().all()
    who = await users_map(db, [row.user_id, *(m.user_id for m in rows)])
    out = [{**who[str(row.user_id)], "owner": True, "joined": True, "you": row.user_id == user.id}] if str(row.user_id) in who else []
    out += [{**who[str(m.user_id)], "owner": False, "joined": m.status == "joined", "you": m.user_id == user.id} for m in rows if str(m.user_id) in who]
    return out


async def invites(db: AsyncSession, user: User) -> list[dict]:
    """Budgets I'm asked into: who asks, nothing of what's in it."""
    from app.files.models import UserFile
    from app.porch.core import users_map

    rows = (
        await db.execute(
            select(BudgetMember).join(UserFile, UserFile.id == BudgetMember.file_id)
            .where(BudgetMember.user_id == user.id, BudgetMember.status == "invited", UserFile.trashed_at.is_(None))
            .order_by(BudgetMember.created_at)
        )
    ).scalars().all()
    who = await users_map(db, [m.invited_by for m in rows])
    return [{"file_id": str(m.file_id), "from": who.get(str(m.invited_by))} for m in rows]


async def invite(db: AsyncSession, user: User, row: Any, who: list[uuid.UUID]) -> None:
    from app.notifications.dispatch import notify_user
    from app.people.blocks import either
    from app.porch.core import display_name

    if row.user_id != user.id:
        raise Refused("Only the person whose budget it is can ask somebody in.")
    if await file_for(db, user) is not None:
        raise Refused("You're in somebody else's budget now. Leave that one first.")
    have = {m.user_id: m for m in (await db.execute(select(BudgetMember).where(BudgetMember.file_id == row.id))).scalars()}
    asked = (await db.execute(select(User).where(User.id.in_(set(who) - {user.id}), User.disabled.is_(False)))).scalars().all()
    asked = [u for u in asked if not await either(db, user.id, u.id)]
    if not asked:
        raise Refused("Pick somebody to ask.")
    if len(have) + sum(1 for u in asked if u.id not in have) + 1 > MAX_PEOPLE:
        raise Refused(f"One budget can have {MAX_PEOPLE} people.")
    for u in asked:
        if u.id in have:
            continue
        db.add(BudgetMember(file_id=row.id, user_id=u.id, status="invited", invited_by=user.id))
        await notify_user(
            user_id=u.id, category="invite", title="Budget", body=f"{display_name(user)} asks if you'd like to share one budget",
            url="/apps/budget", tag=f"budget-house:{row.id}", actor_user_id=user.id,
        )
    await db.flush()


async def join(db: AsyncSession, user: User, file_id: uuid.UUID) -> None:
    """Yes: from now on Budget opens this one."""
    from app.files.models import ResourceGrant, UserFile
    from app.items import service

    m = await db.get(BudgetMember, (file_id, user.id), with_for_update=True)
    row = await db.get(UserFile, file_id)
    if m is None or row is None or row.trashed_at is not None:
        raise Refused("That invite isn't there any more.")
    if m.status == "joined":
        return
    own = await _own(db, user)
    if own is not None and await members(db, own.id):
        raise Refused("Somebody is in your own budget. Take them off first, or ask the others into yours.")
    old = await file_for(db, user)
    if old is not None and old != file_id:
        await leave(db, user, old)
    grant = (
        await db.execute(select(ResourceGrant).where(ResourceGrant.resource_type == "file", ResourceGrant.resource_id == file_id, ResourceGrant.grantee_user_id == user.id))
    ).scalar_one_or_none()
    if grant is None:
        db.add(ResourceGrant(resource_type="file", resource_id=file_id, grantee_user_id=user.id, granted_by_user_id=row.user_id, can_copy=False, can_edit=True))
    else:
        grant.can_edit = True
    m.status = "joined"
    await service.install(db, user, "budget")
    await db.flush()
    await _remind(db, file_id)


async def _own(db: AsyncSession, user: User) -> Any:
    from app.items import service

    rows = await service.list_items(db, user, "budget", limit=1, archives=False)
    return rows[0][0] if rows else None


async def decline(db: AsyncSession, user: User, file_id: uuid.UUID) -> None:
    m = await db.get(BudgetMember, (file_id, user.id))
    if m is not None and m.status == "invited":
        await db.delete(m)
        await db.flush()


async def leave(db: AsyncSession, user: User, file_id: uuid.UUID, who: uuid.UUID | None = None) -> None:
    """Leave it, or (its owner) take somebody off. What they added stays."""
    from app.files.models import ResourceGrant, UserFile

    target = who or user.id
    row = await db.get(UserFile, file_id)
    if row is None:
        return
    if target != user.id and row.user_id != user.id:
        raise Refused("Only the person whose budget it is can do that.")
    m = await db.get(BudgetMember, (file_id, target))
    if m is None:
        return
    await db.delete(m)
    await db.execute(delete(ResourceGrant).where(ResourceGrant.resource_type == "file", ResourceGrant.resource_id == file_id, ResourceGrant.grantee_user_id == target))
    await db.flush()
    await _remind(db, file_id)


async def _remind(db: AsyncSession, file_id: uuid.UUID) -> None:
    """The reminders go to whoever is in it now."""
    from app.files.models import UserFile
    from app.items import service
    from app.items.models import ItemDocument, ItemReminder

    row, doc = await db.get(UserFile, file_id), await db.get(ItemDocument, file_id)
    if row is None or doc is None:
        return
    owner = await db.get(User, row.user_id)
    if owner is None:
        return
    keep = [owner.id, *await members(db, file_id)]
    await db.execute(delete(ItemReminder).where(ItemReminder.file_id == file_id, ItemReminder.user_id.not_in(keep), ItemReminder.sent_at.is_(None)))
    await service.refresh_reminders(db, row, doc, owner)


async def mine_to_bring(db: AsyncSession, user: User, file_id: uuid.UUID) -> int:
    """How many purchases of my own budget aren't in the house one."""
    own = await _own(db, user)
    if own is None or own.id == file_id:
        return 0
    from app.items.models import ItemDocument

    a, b = await db.get(ItemDocument, own.id), await db.get(ItemDocument, file_id)
    return len(_missing(a.data, b.data)) if a is not None and b is not None else 0


def _missing(mine: dict, house: dict) -> list[dict]:
    have = {t["id"] for t in house.get("transactions") or []}
    return [t for t in mine.get("transactions") or [] if t["id"] not in have and not t.get("transfer")]


async def bring(db: AsyncSession, user: User, file_id: uuid.UUID) -> int:
    """My own purchases into the house budget too (copies: my own budget
    keeps them)."""
    from app.items import service
    from app.items.kinds.budget import kinds, logic
    from app.items.kinds.budget.models import MAX_TRANSACTIONS
    from app.items.models import ItemDocument

    own = await _own(db, user)
    if own is None or own.id == file_id or await file_for(db, user) != file_id:
        return 0
    mine = (await db.get(ItemDocument, own.id)).data  # type: ignore[union-attr]
    row, doc, _a = await service.load(db, user, file_id, need="edit", lock=True)
    data = copy.deepcopy(doc.data)
    rows = _missing(mine, data)
    if not rows:
        return 0
    if len(data["transactions"]) + len(rows) > MAX_TRANSACTIONS:
        raise Refused("They don't all fit in one budget. Put older years away first.")
    ids = {c["id"] for c in data["categories"]}
    names = {c["name"].lower(): c["id"] for c in data["categories"]}
    old = logic.cat_index(mine)

    def place(cid: str | None) -> str | None:
        if cid in ids or cid not in old:
            return cid if cid in ids else None
        to = names.get(old[cid]["name"].lower()) or kinds.OLD_TO_NEW.get(cid)
        return to if to in ids else None

    for t in rows:
        t = copy.deepcopy(t)
        t.update(category_id=place(t.get("category_id")), account_id=None, transfer_account_id=None, trip_ref=t.get("trip_ref"))
        for s in t.get("splits") or []:
            s["category_id"] = place(s.get("category_id"))
        if t.get("source") in ("up", "csv"):
            # A copy: the bank's sync belongs to the other file.
            t.update(source="manual", external_id=None, pending=False)
        data["transactions"].append(t)
    data["transactions"].sort(key=lambda t: (t["date"], t.get("created_at") or "", t["id"]), reverse=True)
    await service.save_data(db, user, row, doc, data, base_revision=None, keep_version=True, version_label="Before bringing purchases in")
    return len(rows)
