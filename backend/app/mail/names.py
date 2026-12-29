"""What a mailbox is called where there's only room for a word: the switch in
Mail, its settings, the bell and Ask. Your own name for it, or one made from its
address that can't be mistaken for the next one's."""
from __future__ import annotations

import os.path
import re
import uuid
from collections.abc import Callable, Iterable
from typing import Any

#: The longest name of your own (``mail_accounts.name``).
MOST = 20
#: Two names that begin with this many of the same letters look the same once cut off.
SAME_START = 6

_KNOWN = {
    "gmail.com": "Gmail", "googlemail.com": "Gmail", "outlook.com": "Outlook", "hotmail.com": "Hotmail", "live.com": "Live", "icloud.com": "iCloud", "me.com": "iCloud",
    "proton.me": "Proton", "protonmail.com": "Proton", "pm.me": "Proton", "yahoo.com": "Yahoo", "fastmail.com": "Fastmail", "gmx.com": "GMX",
}


def _alike(a: str, b: str) -> bool:
    a, b = a.casefold(), b.casefold()
    return a == b or (min(len(a), len(b)) >= 3 and (a.startswith(b) or b.startswith(a))) or len(os.path.commonprefix([a, b])) >= SAME_START


def _split(email: str) -> tuple[str, str]:
    who, _, domain = email.lower().partition("@")
    return who, domain


def _word(domain: str) -> str:
    return domain.split(".")[0]


def _own_part(mine: str, others: Iterable[str]) -> str:
    """What's left of a word when another one's is taken off its front:
    "hartleygardens" beside "hartley", "lee-shop" beside "lee-school"."""
    left = mine
    for other in others:
        if other.startswith(mine):
            continue  # The shorter of the two keeps its whole word.
        if len(other) >= 3 and mine.startswith(other):
            cut = len(other)
        else:
            start = os.path.commonprefix([mine, other])
            cut = max(start.rfind(c) for c in "-_.+") + 1
        rest = mine[cut:].strip("-_.+")
        if len(rest) >= 3 and len(rest) < len(left):
            left = rest
    return left


def _cap(word: str) -> str:
    return word[:1].upper() + word[1:]


def short_names(accounts: Iterable[Any]) -> dict[uuid.UUID, str]:
    """``{account id: name}`` for one person's mailboxes, all of them together."""
    accounts = list(accounts)
    names = {a.id: a.name for a in accounts if a.name}
    auto = [a for a in accounts if not a.name]
    at = {a.id: _split(a.email) for a in auto}
    words = {i: _word(d) for i, (_, d) in at.items() if d not in _KNOWN}
    for a in auto:
        domain = at[a.id][1]
        names[a.id] = _KNOWN.get(domain) or _cap(_own_part(words[a.id], words.values())) or a.email

    def person(i: uuid.UUID) -> str:
        who = at[i][0]
        near = [w for j, (w, _) in at.items() if j != i and w != who and _alike(f"{w}@", f"{who}@")]
        own = _own_part(who, near)
        same = max((len(os.path.commonprefix([w, who])) for w in near if not w.startswith(who)), default=0)
        if same - (len(who) - len(own)) >= 3:
            # "kate.lee1" beside "kate.lee2": the end is what differs.
            own = who[max(0, same - 2):]
        return f"{'' if own == who else '…'}{own[:MOST - 3]}@…"

    # Still alike: who it's for, then where it is, then all of it.
    steps: list[tuple[Callable[[uuid.UUID], str], Callable[[str, str], bool]]] = [
        (person, _alike),
        (lambda i: at[i][1], _alike),
        (lambda i: "@".join(at[i]), lambda a, b: a.casefold() == b.casefold()),
    ]
    for make, alike in steps:
        clash = [a.id for a in auto if any(j != a.id and alike(names[a.id], other) for j, other in names.items())]
        for i in clash:
            names[i] = make(i)
    return names


def clean(name: str) -> str:
    return re.sub(r"\s+", " ", name).strip()
