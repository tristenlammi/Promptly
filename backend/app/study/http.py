"""What Study's routes share: an error as an answer, and what a call costs."""
from __future__ import annotations

from fastapi import HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.models import User
from app.study.base import StudyError


def as_http(e: StudyError) -> HTTPException:
    return HTTPException(status_code=e.status, detail={"code": e.code, "message": e.message})


async def quotas(request: Request, user: User, db: AsyncSession) -> None:
    """Study's own rate count (a lesson spends many calls), chat's budget check."""
    from app.chat.router import _enforce_send_quotas
    from app.rate_limit import enforce_user_study_rate

    await _enforce_send_quotas(request, user, db, rate=enforce_user_study_rate)
