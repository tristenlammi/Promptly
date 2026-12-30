"""The Matrix server a bridge talks to: only the calls it makes.

Not a Matrix server for anybody else. It is mounted under ``/api/internal/``,
which nginx refuses, and every call needs that bridge's own token.
"""
from __future__ import annotations

import hmac
import time
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from app.bridges.kinds import KINDS, Kind
from app.bridges.setup import DOMAIN, bot, installed, token

router = APIRouter()
C = "/{app}/_matrix/client/{v}"


class MatrixError(Exception):
    def __init__(self, status: int, code: str, text: str) -> None:
        self.status, self.code, self.text = status, code, text


async def matrix_error(_: Request, e: MatrixError) -> JSONResponse:
    return JSONResponse({"errcode": e.code, "error": e.text}, status_code=e.status)


class Caller:
    """Which bridge calls, and as whom (``?user_id=``, else its bot)."""

    def __init__(self, app: str, request: Request) -> None:
        kind = KINDS.get(app)
        if kind is None or not installed():
            raise MatrixError(404, "M_NOT_FOUND", "No such bridge")
        given = request.headers.get("authorization", "")
        if not given.lower().startswith("bearer "):
            raise MatrixError(401, "M_MISSING_TOKEN", "Missing access token")
        if not hmac.compare_digest(given[7:].strip().encode(), token(kind, "as").encode()):
            raise MatrixError(401, "M_UNKNOWN_TOKEN", "Unknown access token")
        self.kind: Kind = kind
        self.bot = f"@{bot(kind)}:{DOMAIN}"
        self.user = request.query_params.get("user_id") or self.bot
        local = self.user[1:].partition(":")
        if not self.user.startswith("@") or local[2] != DOMAIN or not (
            self.user == self.bot or local[0].startswith((f"{kind.id}_", "u_"))
        ):
            raise MatrixError(403, "M_EXCLUSIVE", "Not one of this bridge's people")


By = Annotated[Caller, Depends(Caller)]


@router.get("/{app}/_matrix/client/versions")
async def versions(by: By) -> dict[str, Any]:
    return {
        "versions": ["v1.1", "v1.4", "v1.7", "v1.11"],
        "unstable_features": {
            # History arrives in one piece, with ids that are the same each time.
            "com.beeper.batch_sending": True,
            "com.beeper.room_create_autojoin_invites": True,
            "com.beeper.arbitrary_member_change": True,
            "com.beeper.room_yeeting": True,
        },
    }


@router.get(C + "/account/whoami")
async def whoami(v: str, by: By) -> dict[str, Any]:
    return {"user_id": by.user}


@router.get(C + "/capabilities")
async def capabilities(v: str, by: By) -> dict[str, Any]:
    return {"capabilities": {"m.room_versions": {"default": "10", "available": {"10": "stable"}}}}


@router.post(C + "/register")
async def register(v: str, by: By, request: Request) -> dict[str, Any]:
    body = await request.json()
    return {"user_id": f"@{body.get('username', '')}:{DOMAIN}"}


@router.post(C + "/appservice/{appservice}/ping")
async def ping(v: str, appservice: str, by: By, request: Request) -> dict[str, Any]:
    """The bridge asks whether we reach it too."""
    body = await request.json()
    began = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=10, trust_env=False) as http:
            r = await http.post(
                f"{by.kind.url}/_matrix/app/v1/ping",
                json={"transaction_id": body.get("transaction_id")},
                headers={"Authorization": f"Bearer {token(by.kind, 'hs')}"},
            )
    except httpx.HTTPError as e:
        raise MatrixError(502, "M_CONNECTION_FAILED", "Couldn't reach the bridge") from e
    if r.status_code != 200:
        raise MatrixError(502, "M_BAD_STATUS", f"The bridge answered {r.status_code}")
    return {"duration_ms": int((time.monotonic() - began) * 1000)}
