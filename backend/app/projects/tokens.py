"""The secrets of pairing: the short code a computer shows, the secret it
polls with, and the credential it ends up with. Only hashes are stored."""
from __future__ import annotations

import hashlib
import hmac
import re
import secrets

# No I, L, O, U, 0 or 1: nothing that reads two ways off a screen.
_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789"
CODE_LEN = 8
TOKEN_PREFIX = "prn_"


def new_code() -> str:
    return "".join(secrets.choice(_ALPHABET) for _ in range(CODE_LEN))


def clean_code(typed: str) -> str | None:
    """What was typed, as the bare code; None if it can't be one. Spaces,
    dashes and case don't matter."""
    raw = re.sub(r"[^A-Za-z0-9]", "", typed or "").upper()
    if len(raw) != CODE_LEN or any(c not in _ALPHABET for c in raw):
        return None
    return raw


def show_code(code: str) -> str:
    return f"{code[:4]}-{code[4:]}"


def new_secret() -> str:
    return secrets.token_urlsafe(32)


def new_token() -> str:
    return TOKEN_PREFIX + secrets.token_urlsafe(32)


def digest(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def same(a: str, b: str) -> bool:
    return hmac.compare_digest(a, b)
