"""Tells one phone that a tab was sent to it: from which device, and never which page.

Google's push service gets it encrypted for that phone, like every push. This server writes it, so
it holds only what this server knows anyway. The phone fetches the tab itself and opens it with
its own key.
"""
from __future__ import annotations

import logging
import uuid

from app.notifications import devices, dispatch

logger = logging.getLogger(__name__)


async def sent(user_id: uuid.UUID, install: str, sender: str, record_id: uuid.UUID) -> None:
    payload = dispatch.PushPayload(
        title=f"A tab from {sender[:60]}",
        body="Tap to open it.",
        tag=f"sent-tab-{record_id}",
        category="sent_tab",
        extra={"kind": "sent_tab", "id": str(record_id)},
        # They have just sent it, and pick up the phone: now, or when it is on again.
        urgency="high",
        ttl=30 * 24 * 3600,
    )
    try:
        async with dispatch._session_maker() as db:
            prefs = await dispatch._get_prefs(db, user_id)
            if not dispatch._should_send(prefs, "sent_tab"):
                return
            # Asked for a moment ago by the person themselves: quiet hours don't hold it.
            await dispatch.deliver(db, user_id, payload, only=lambda row: devices.native_install(row.user_agent) == install)
    except Exception:  # noqa: BLE001 - the tab is there when the phone next looks
        logger.warning("a sent tab's notification did not go out", exc_info=True)
