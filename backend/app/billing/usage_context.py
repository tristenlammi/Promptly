"""Who pays for the model calls made while handling this request (R-276).

The usage ledger records every AI call against a person. Most calls are
made while handling a signed-in request, so the signed-in user is set here
when the request is authenticated (single-user mode included), and an
automation run or a worker job sets the person it is working for. The
recording code (``models_config.provider``, ``custom_models.embedding``,
``voice.service``, ``search.providers``) asks ``payer()``.

Two levels, both ContextVars (tasks started during a request, such as the
background reply stream, inherit them):

* ``bill_usage_to(user)`` — the person the request or job is FOR. Wins.
* ``bill_fallback_to(user)`` — the owner of the thing being worked on (a
  workspace being re-indexed, a file being embedded). Used only when nobody
  is set above, which is the case in background sweeps; each unit of work
  overwrites it, so a loop over many owners bills each its own.

A caller that knows better passes ``bill_to=`` to the call itself.
"""
from __future__ import annotations

import uuid
from contextvars import ContextVar

_bill_to: ContextVar[uuid.UUID | None] = ContextVar("promptly_bill_to", default=None)
_fallback: ContextVar[uuid.UUID | None] = ContextVar("promptly_bill_fallback", default=None)


def bill_usage_to(user_id: uuid.UUID | None) -> None:
    _bill_to.set(user_id)


def billed_user() -> uuid.UUID | None:
    return _bill_to.get()


def bill_fallback_to(user_id: uuid.UUID | None) -> None:
    _fallback.set(user_id)


def payer() -> uuid.UUID | None:
    """Who the next call is recorded against, or None (no one to bill)."""
    return _bill_to.get() or _fallback.get()
