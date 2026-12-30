"""What is particular to Messenger: the only file that knows it is Messenger.

The bridge is mautrix-meta (AGPL-3.0), a program of its own; see
``bridges/messenger`` and docker-compose.yml. Nothing of it is copied here.
"""
from __future__ import annotations

import re
from typing import Any

from app.bridges.kinds import Kind


def _profile(remote_id: str) -> str | None:
    return f"https://www.facebook.com/{remote_id}" if remote_id.isdigit() else None


_PROVE = "Meta wants to know it's really you. Open facebook.com or the Facebook app, do what it asks there, and then start again here."
_OTHER_CODE = "Your account asks for something only Meta's own app can do. Add an authenticator app to your two-factor sign-in on Facebook, then start again here."
_NOT_A_NUMBER = "Use the email address of your Facebook account. With a phone number Meta wants more than Promptly can give it."


def _check(typed: dict[str, str]) -> str | None:
    """A phone number leads to a step in a browser, after Meta has already
    seen the try. So it never gets that far."""
    who = typed.get("username")
    return _NOT_A_NUMBER if who and "@" not in who and not any(c.isalpha() for c in who) else None


def _kept_out(info: dict[str, Any]) -> str:
    """Message requests are marked by the bridge. Marketplace it only tells by
    putting the chat in a folder (``marketplace_space`` below), and in v26.12
    those are the only chats it puts in one."""
    if (info.get("channel") or {}).get("com.beeper.message_request"):
        return "request"
    return "folder" if (info.get("network") or {}).get("id") else ""


#: How the bridge's own remarks begin, in v26.12, for what it couldn't bring.
_CANT = re.compile(r"Unsupported |Failed to (transfer|decode|convert) |Unrecognized .{0,40}attachment type|Too large attachment|This .{0,40} can only be .{0,20} once|Decrypting message failed")


def _instead(content: dict[str, Any]) -> str | None:
    if content.get("msgtype") != "m.notice":
        return None
    if not (content.get("fi.mau.unsupported") or content.get("fi.mau.meta.undecryptable") or content.get("fi.mau.meta.temporary_unsupported_type") or _CANT.match(str(content.get("body") or ""))):
        return None
    # A post somebody shared, without its picture: what it is and where.
    link = str(content.get("external_url") or "")
    if link.startswith("https://"):
        return "\n".join((str(content.get("com.beeper.meta.full_post_title") or "").strip()[:500] or "Shared a post", link))
    return ""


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
        # So that it says which chats are Marketplace. (The folder itself
        # isn't made here, and those chats stay in Messenger.)
        "marketplace_space": True,
        "log_redacted_login_responses": False,
        # A real account is treated gently: one page of chats to begin with,
        # and slowly. Nothing asks for the rest by itself.
        "thread_backfill": {"batch_count": 1, "batch_delay": "15s"},
        # At most one full reconnect an hour.
        "min_full_reconnect_interval_seconds": 3600,
    },
    # v26.12 has four ways in. "facebook" and "messenger" want the cookies of a
    # browser that is signed in. "messenger-lite" says it is an iPhone with
    # iOS 16.7, and Meta has turned that away as too old since the middle of
    # December 2026; mended in the bridge on 23 December (its #827), so it can
    # be offered again with the first version after v26.12.
    flows=("messenger-lite-android",),
    not_offered=("messenger-lite", "messenger", "facebook"),
    flow_names={"messenger-lite-android": "Email and password"},
    check=_check,
    hints={
        "username": "The email address you sign in to Facebook with, not your phone number.",
        "pin": "The six numbers you chose in Messenger for your older encrypted messages. Leave it empty to go on without them.",
    },
    choices={"restore": "Bring my older encrypted messages too", "skip": "Go on without them"},
    refusals={
        "FI.MAU.META_CHECKPOINT_ERROR": _PROVE,
        "FI.MAU.META_CHALLENGE_ERROR": _PROVE,
        "FI.MAU.META_CONSENT_ERROR": _PROVE,
        "FI.MAU.META_UNSUPPORTED_LOGIN_STEP": _PROVE,
        "FI.MAU.META_ACCOUNT_RECOVERY_REQUIRED": "Meta has locked your account until you prove it's you. Open facebook.com or the Facebook app and do what it asks there. Wait a day before you try again here.",
        "FI.MAU.META_PASSWORD_RESET_REQUIRED": "Meta wants you to choose a new password first. Do that on facebook.com or in the Facebook app, then start again here.",
        "FI.MAU.META_RATE_LIMITED": "Meta says there were too many tries. Leave it alone for a few hours: trying again now makes it worse.",
        "FI.MAU.META_AFAD_STOPPED": "The question on your phone was answered with no, or it ran out. Start again when you have your phone in your hand.",
        "FI.MAU.META_NO_SMS_AVAILABLE": "Meta isn't sending text messages just now. Try again later, or use an authenticator app.",
        "FI.MAU.META_NO_SUPPORTED_MFA": _OTHER_CODE,
        "FI.MAU.META_OAUTH_MANDATORY": _OTHER_CODE,
        "FI.MAU.META_PASSKEY_MANDATORY": _OTHER_CODE,
        "FI.MAU.META_GOOGLE_RECAPTCHA": "Meta wants you to solve a puzzle that only works on its own page. Leave it for a day, then start again.",
        "FI.MAU.META_PHONE_NUMBER": _NOT_A_NUMBER,
        "FI.MAU.META_TOKEN_ERROR": "Meta let you in and signed you out again at once. Open facebook.com or the Facebook app, see if it asks you something, and wait a day before you try again here.",
        "FI.MAU.META_TOKEN_EXCHANGE_FAILED": "Meta took your password but didn't let you all the way in. Open Messenger on your phone once, then start again in an hour.",
        "FI.MAU.META_INBOX_LOAD_FAILED": "Meta let you in but wouldn't show your chats. Open Messenger on your phone once, then start again in an hour.",
        "FI.MAU.META_HISTORY_PIN_EXHAUSTED": "That number was wrong too many times. Set a new one in Messenger, or start again and go on without your older messages.",
    },
    only_on_the_web="Meta wants to finish this on its own web page, and Promptly can't do that. Open facebook.com, see if it asks you something, and wait a day before you start again here.",
    warnings=(
        "Meta may ask you to prove it's you, or limit your account.",
        "Two-factor sign-in on your Facebook account makes that less likely.",
    ),
    partly="Encrypted chats aren't coming in just now. It tries again by itself.",
    kept_out=_kept_out,
    leaves="Message requests and Marketplace stay in Messenger.",
    instead=_instead,
    profile_link=_profile,
    program="mautrix-meta",
    licence="AGPL-3.0",
    source="https://github.com/mautrix/meta",
)
