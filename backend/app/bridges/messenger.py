"""What is particular to Messenger: the only file that knows it is Messenger.

The bridge is mautrix-meta (AGPL-3.0), run unchanged from its own image; see
docker-compose.yml. Nothing of it is copied here.
"""
from __future__ import annotations

from app.bridges.kinds import Kind


def _profile(remote_id: str) -> str | None:
    return f"https://www.facebook.com/{remote_id}" if remote_id.isdigit() else None


MESSENGER = Kind(
    id="messenger",
    name="Messenger",
    url="http://bridge-messenger:29319",
    network={
        "displayname_template": "{{or .DisplayName .Username \"Someone\"}}",
        # Never tell anybody the person is online because they typed here.
        "send_presence_on_typing": False,
        # The history of encrypted chats is kept behind a PIN at Meta: with
        # this on, signing in asks for it (and can be told "skip").
        "e2ee_backfill": True,
        "marketplace_space": False,
        "log_redacted_login_responses": False,
        # A real account is treated gently: one page of chats to begin with,
        # and slowly. Nothing asks for the rest by itself.
        "thread_backfill": {"batch_count": 1, "batch_delay": "15s"},
        # At most one full reconnect an hour.
        "min_full_reconnect_interval_seconds": 3600,
    },
    flows=("messenger-lite", "messenger-lite-android", "messenger", "facebook"),
    flow_names={
        "messenger-lite": "Email or phone number, and password",
        "messenger-lite-android": "The same, as an Android phone",
        "messenger": "Cookies from messenger.com",
        "facebook": "Cookies from facebook.com",
    },
    warnings=(
        "Meta may ask you to prove it's you, or limit your account.",
        "Two-factor sign-in on your Facebook account makes that less likely.",
    ),
    profile_link=_profile,
    program="mautrix-meta",
    licence="AGPL-3.0",
    source="https://github.com/mautrix/meta",
)
