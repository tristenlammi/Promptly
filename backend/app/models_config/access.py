"""Shared model-access logic.

A user's effective allow-set (their own ``allowed_models`` UNIONed with the
models granted by every group they belong to) and the per-model
authorization check used by every chat send path. Kept in ONE place so
the picker (``list_available_models_for``) and the send-time guards can never
diverge — otherwise a group-granted model shows in the dropdown but 403s on
use.
"""
from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User


async def group_granted_models(
    user_id: uuid.UUID, db: AsyncSession
) -> set[str]:
    """Union of ``allowed_models`` across every group the user belongs to."""
    from app.groups.models import UserGroup, UserGroupMember

    rows = (
        (
            await db.execute(
                select(UserGroup.allowed_models)
                .join(
                    UserGroupMember,
                    UserGroupMember.group_id == UserGroup.id,
                )
                .where(UserGroupMember.user_id == user_id)
            )
        )
        .scalars()
        .all()
    )
    out: set[str] = set()
    for lst in rows:
        if lst:
            out.update(lst)
    return out


async def effective_allow_set(
    user: User, db: AsyncSession
) -> set[str] | None:
    """Model ids the user may use, or ``None`` = unrestricted.

    ``None`` for admins and for any user whose ``allowed_models`` is NULL
    (full access). Groups can only WIDEN a custom list, never narrow full
    access.

    The built-in Promptly model is an ordinary entry (``custom:<uuid>``): an
    admin ticks or unticks it per person like any other model. It is ticked
    by default in the admin's "new person" form, and added once to the lists
    that existed when it was first made (``custom_models.builtin.provision``).
    """
    if user.role == "admin" or user.allowed_models is None:
        return None
    if user.model_locked:
        # Locked to what the admin picked — groups can't widen it.
        return set(user.allowed_models)
    return set(user.allowed_models) | await group_granted_models(user.id, db)


async def is_model_allowed(
    user: User,
    db: AsyncSession,
    *,
    model_id: str,
    base_model_id: str,
) -> bool:
    """Whether ``user`` may use the chosen model.

    ``model_id`` is what the user picked (possibly a synthetic
    ``custom:<uuid>``); ``base_model_id`` is the resolved underlying model.
    Allowed when the user is unrestricted, or the allow-set names the custom
    id directly OR its base model (the legacy piggyback).
    """
    allow = await effective_allow_set(user, db)
    if allow is None:
        return True
    # The models on a person's own computer are not the admin's to grant.
    # These ids only ever resolve on the person's OWN provider row
    # (``computer_models``: ``service.check_send`` and ``core.check``), so
    # naming one unlocks nothing that is anyone else's.
    from app import computer_models

    if computer_models.is_model(model_id) and not user.model_locked:
        return True
    return model_id in allow or base_model_id in allow
