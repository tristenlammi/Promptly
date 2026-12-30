"""A bridge's settings and shared tokens.

Both sides need the same tokens. Like the backend <-> collab token they are
worked out from ``SECRET_KEY`` (one per bridge and purpose), so there is
nothing to fill in and nothing to keep in step. On start the backend writes the
bridge's settings file into the bridge's own folder; the bridge waits for it.

``installed()`` says whether this server runs the bridge at all (the compose
profile ``bridges``). Without it nothing here does anything.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
from pathlib import Path
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.bridges.kinds import KINDS, Kind
from app.config import get_settings

logger = logging.getLogger("promptly.bridges")

#: The name after the colon in every Matrix id. Never leaves this server.
DOMAIN = "promptly"
#: Where the backend is, seen from a bridge. nginx refuses this path.
OUR_URL = "http://backend:8000/api/internal/bridges"
#: Each bridge's own folder, mounted here and at /data in the bridge.
FOLDER = Path("/app/bridges")
#: Who the bridge's program runs as; the folder is theirs alone.
BRIDGE_UID = 1337

#: Older messages, kept small: a real account notices somebody reading years of
#: chats in a minute. The rest comes when a chat is scrolled up.
FIRST_MESSAGES = 20
#: Messages missed while the bridge was off, per chat.
CATCH_UP = 200
OLDER_AT_ONCE = 30


def installed() -> bool:
    raw = get_settings().PROMPTLY_PROFILES or ""
    return "bridges" in {p.strip().lower() for p in raw.split(",")}


async def on(db: AsyncSession) -> bool:
    """Other chat apps are there and the admin has them on. Off: nobody sees
    any of it, and nothing about it is asked or sent."""
    if not installed():
        return False
    from app.rooms import settings

    return bool((await settings.load(db))["other_apps"])


def token(kind: Kind, purpose: str) -> str:
    """``as``: the bridge to us. ``hs``: us to the bridge. ``provision``: us,
    signing people in and out."""
    key = get_settings().SECRET_KEY.encode()
    return hmac.new(key, f"promptly:bridge:{kind.id}:{purpose}".encode(), hashlib.sha256).hexdigest()


def bot(kind: Kind) -> str:
    return f"{kind.id}bot"


def config(kind: Kind) -> dict[str, Any]:
    as_token = token(kind, "as")
    port = int(kind.url.rsplit(":", 1)[1])
    return {
        "network": kind.network,
        "bridge": {
            # Everybody their own rooms, also in a group two of us are in.
            "split_portals": True,
            "personal_filtering_spaces": False,
            # Words that begin like a command are words: nobody types this one.
            "command_prefix": f"!{token(kind, 'words')[:32]}",
            "private_chat_portal_meta": True,
            "bridge_status_notices": "none",
            # A message we hand over twice after a cut is sent once.
            "deduplicate_matrix_messages": True,
            # A send while it is reconnecting waits a little before it fails.
            "send_reconnect_wait": "20s",
            # What it doesn't understand it tries again after a good while, and
            # not for ever. A refused sign-in is never tried again by itself.
            "unknown_error_auto_reconnect": "15m",
            "unknown_error_max_auto_reconnects": 5,
            # How chats look over there is theirs; here it is chosen here.
            "bridge_matrix_leave": False,
            "bridge_mute": False,
            "only_bridge_tags": ["com.promptly.none"],
            # Signing out takes the bridge's own records of the chats too. (What
            # is here stays, unless the person says otherwise.) A sign-in that
            # stopped working takes nothing.
            "cleanup_on_logout": {
                "enabled": True,
                "manual": {"private": "unbridge", "relayed": "unbridge", "shared_no_users": "unbridge", "shared_has_users": "nothing"},
                "bad_credentials": {"private": "nothing", "relayed": "nothing", "shared_no_users": "nothing", "shared_has_users": "nothing"},
            },
            "permissions": {DOMAIN: "user"},
        },
        "database": {"type": "sqlite3-fk-wal", "uri": "file:/data/bridge.db?_txlock=immediate"},
        "homeserver": {
            "address": f"{OUR_URL}/{kind.id}",
            "domain": DOMAIN,
            "software": "standard",
            "status_endpoint": f"{OUR_URL}/{kind.id}/status",
            "async_media": False,
            "retry_limit": 6,
        },
        "appservice": {
            "address": kind.url,
            "hostname": "0.0.0.0",
            "port": port,
            "id": kind.id,
            "bot": {"username": bot(kind), "displayname": kind.name, "avatar": "remove"},
            "ephemeral_events": True,
            "as_token": as_token,
            "hs_token": token(kind, "hs"),
            "username_template": f"{kind.id}_{{{{.}}}}",
        },
        "matrix": {
            "message_status_events": True,
            "delivery_receipts": False,
            "message_error_notices": False,
            "sync_direct_chat_list": False,
            "federate_rooms": False,
        },
        "analytics": {"token": None},
        "provisioning": {"shared_secret": token(kind, "provision"), "allow_matrix_auth": False},
        "backfill": {
            "enabled": True,
            "max_initial_messages": FIRST_MESSAGES,
            "max_catchup_messages": CATCH_UP,
            # A chat you left unread for days doesn't come in as news.
            "unread_hours_threshold": 72,
            "threads": {"max_initial_messages": 0},
            # ``manual``: older messages only when we ask, for one chat, and
            # never by itself.
            "queue": {"enabled": False, "manual": True, "batch_size": OLDER_AT_ONCE, "batch_delay": 20},
        },
        # What a person sends from the app's own phone app arrives as them.
        "double_puppet": {"secrets": {DOMAIN: f"as_token:{as_token}"}, "allow_discovery": False},
        "encryption": {"allow": False},
        # Only errors. Below that it can write down names, and even as a
        # warning ("No transactions found") a whole answer with messages.
        "logging": {"min_level": "error", "writers": [{"type": "stdout", "format": "json"}]},
    }


def write_config() -> None:
    """Every known bridge's settings, on start. JSON is YAML too, so there is
    nothing to quote wrongly."""
    if not installed():
        return
    for kind in KINDS.values():
        folder = FOLDER / kind.id
        try:
            folder.mkdir(parents=True, exist_ok=True)
            path, fresh = folder / "config.yaml", folder / ".config.new"
            text = json.dumps(config(kind), indent=1)
            if not path.exists() or path.read_text("utf-8") != text:
                fresh.write_text(text, "utf-8")
                os.chmod(fresh, 0o600)
                os.chown(fresh, BRIDGE_UID, BRIDGE_UID)
                fresh.replace(path)
            # A restored store is root's until here.
            for f in folder.glob("bridge.db*"):
                os.chown(f, BRIDGE_UID, BRIDGE_UID)
            os.chown(folder, BRIDGE_UID, BRIDGE_UID)
            os.chmod(folder, 0o700)
        except OSError as e:
            logger.error("Couldn't write the settings of the %s bridge: %s", kind.id, e)
