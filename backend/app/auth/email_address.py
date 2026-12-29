"""One rule for what counts as an email address (R-136).

Self-hosted accounts often live on internal domains — ``bob@corp.local``,
``x@home.arpa`` — which strict validators reject as special-use. CSV import
accepted them while the add-user form refused them, and every response that
re-validated the address on the way *out* returned a 500, so those users
couldn't even sign in. Inputs now share this lenient check; outputs don't
validate at all.
"""
from __future__ import annotations

import re
import secrets
from typing import Annotated

from pydantic import AfterValidator

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+$")
MAX_EMAIL_LENGTH = 320


def normalise_email(value: str) -> str:
    """Trimmed and lower-cased, or ``ValueError`` if it isn't an address."""
    email = (value or "").strip().lower()
    if len(email) > MAX_EMAIL_LENGTH or not _EMAIL_RE.match(email):
        raise ValueError("Enter an email address like name@example.com.")
    local, _, domain = email.partition("@")
    if not local or not domain or domain.startswith(".") or domain.endswith(".") or ".." in domain:
        raise ValueError("Enter an email address like name@example.com.")
    return email


EmailAddress = Annotated[str, AfterValidator(normalise_email)]


# Someone who joined with an invite may not have given an address at all. The
# column has to hold something of its own, so it holds one that can't exist
# (``.invalid`` is reserved for that): it's never mailed (``mfa/smtp.py``) and
# never shown.
NO_EMAIL_DOMAIN = "no-email.invalid"


def no_email(username: str) -> str:
    return f"{username.lower()}.{secrets.token_hex(8)}@{NO_EMAIL_DOMAIN}"


def is_real_email(email: str | None) -> bool:
    return bool(email) and not str(email).lower().endswith("@" + NO_EMAIL_DOMAIN)


def shown_email(email: str | None) -> str:
    """What a person sees: their address, or nothing."""
    return str(email) if is_real_email(email) else ""


ShownEmail = Annotated[str, AfterValidator(shown_email)]
