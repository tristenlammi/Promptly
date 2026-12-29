"""Who someone means: "Sam", "mum", "my wife", "@sam".

One way to turn a person's own words into a person, for every tool that
tells, invites or looks someone up. It looks in their contacts (names,
nicknames), in what people in their photos are to them ("Wife") and at the
accounts on this Promptly. When two people fit it never picks: the error
names them, for the assistant to ask.
"""
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from app.chat.tools.base import ToolContext, ToolError

if TYPE_CHECKING:
    from app.people.directory import Person

_FAMILY = {
    "mum": {"mother", "mom", "mam", "mama"}, "mom": {"mother", "mum"}, "mother": {"mum", "mom"},
    "dad": {"father", "papa", "daddy"}, "father": {"dad", "papa"},
    "nan": {"grandmother", "grandma", "nana", "gran"}, "grandma": {"grandmother", "nan", "nana", "gran", "granny"},
    "grandpa": {"grandfather", "pop", "grandad"}, "husband": {"partner", "spouse"}, "wife": {"partner", "spouse"},
}


def clean(words: Any) -> str:
    n = " ".join(str(words or "").split()).lower().strip(" .,!?\"'")
    for lead in ("my ", "our ", "@"):
        n = n.removeprefix(lead).strip()
    return n


def _shown(user: Any) -> str:
    return str((user.settings or {}).get("display_name") or user.username).strip()


def called(p: Person) -> str:
    """Their name as the user knows it, else the one they gave themselves."""
    return p.contact_name or p.person_name or (_shown(p.user) if p.user is not None else "") or p.name


def _another_surname(p: Person) -> bool:
    mine, theirs = str((p.contact or {}).get("last") or "").strip().lower(), _shown(p.user).lower().split()
    return bool(mine) and len(theirs) > 1 and theirs[-1] != mine.split()[-1]


def _keys(p: Person) -> tuple[set[str], set[str]]:
    """(what they're called in full, the words in it)."""
    full = {p.contact_name, p.person_name, p.label}
    if p.user is not None:
        full |= {p.user.username, _shown(p.user), p.user.email}
    if p.contact:
        c = p.contact
        full |= {c.get("nickname"), c.get("first"), c.get("last"), f"{c.get('first') or ''} {c.get('last') or ''}"}
        full |= {e.get("value") for e in c.get("emails", [])}
    whole = {str(x).strip().lower() for x in full if x and str(x).strip()}
    return whole, {w for x in whole for w in x.replace("@", " ").split()}


def describe(p: Person) -> str:
    bits = [called(p)]
    if p.label:
        bits.append(p.label)
    if p.contact and p.contact.get("company"):
        bits.append(str(p.contact["company"]))
    bits.append(f"@{p.user.username} on Promptly" if p.user is not None else "not on Promptly")
    return ", ".join(bits)


async def candidates(ctx: ToolContext, words: Any) -> list[Person]:
    """Everyone the words could mean, the best kind of match only."""
    from sqlalchemy import select

    from app.auth.models import User
    from app.people.directory import Person, directory

    want = clean(words)
    if len(want) < 2:
        raise ToolError("Say who: a name, a nickname or what they are to the user (mum, wife).")
    # The chat beside a web page and a project's agents know the accounts here,
    # never the person's contacts (app/clips/apps.py).
    accounts_only = bool((ctx.turn or {}).get("accounts_only"))
    people = [] if accounts_only else [p for p in await directory(ctx.db, ctx.user) if p.user is None or p.user.id != ctx.user.id]
    known = {p.user.id for p in people if p.user is not None}
    accounts = (await ctx.db.execute(select(User).where(User.disabled.is_(False), User.id != ctx.user.id))).scalars().all()
    for p in people:
        # "Chris Nolan" in the contacts was matched to the account "chris" by
        # the first name alone, and that account is Chris Baker: two people.
        if p.user is not None and p.match == "name" and _another_surname(p):
            known.discard(p.user.id)
            p.user = p.match = None
    people += [Person(user=u) for u in accounts if u.id not in known]
    wants = {want} | _FAMILY.get(want, set())
    keyed = [(p, *_keys(p)) for p in people]
    # A username is one person, whatever anyone is nicknamed.
    if str(words).strip().startswith("@"):
        return [p for p, _w, _p in keyed if p.user is not None and p.user.username.lower() == want]
    for fits in (
        lambda whole, _parts: want in whole,
        lambda whole, _parts: bool(wants & whole),
        lambda _whole, parts: set(want.split()) <= parts,
        lambda whole, _parts: any(w.startswith(want) for w in whole),
    ):
        hits = [p for p, whole, parts in keyed if fits(whole, parts)]
        if hits:
            return _once(hits)
    return []


def _once(people: list[Person]) -> list[Person]:
    """The same person from two places counts once (one account, one name)."""
    out: list[Person] = []
    for p in people:
        if p.user is not None and any(q.user is not None and q.user.id == p.user.id for q in out):
            continue
        out.append(p)
    return out


def named(p: Person, words: Any) -> bool:
    """Whether that's really what they're called ("Al" is not Alice)."""
    want = clean(words)
    whole, parts = _keys(p)
    return bool(({want} | _FAMILY.get(want, set())) & whole) or set(want.split()) <= parts


async def one(ctx: ToolContext, words: Any, *, sending: bool = False) -> Person:
    """The one person the words mean. ``sending``: it goes to them at once, so
    a name that only starts the same is asked about first."""
    hits = await candidates(ctx, words)
    said = " ".join(str(words).split())[:60]
    if not hits:
        raise ToolError(
            f"No one called “{said}” in the user's contacts or on this Promptly. Ask who they mean, or for the name they're saved under."
        )
    if len(hits) > 1:
        listed = "; ".join(describe(p) for p in hits[:5])
        raise ToolError(f"“{said}” could be {len(hits)} people: {listed}. Ask the user which one, then use the full name.")
    if sending and not named(hits[0], words):
        raise ToolError(f"Nothing sent: no one is called “{said}”. The nearest is {describe(hits[0])}. Ask the user if that's who they mean, then use the full name.")
    return hits[0]


async def account(ctx: ToolContext, words: Any, *, sending: bool = False) -> Any:
    """The Promptly account the words mean, for an invitation."""
    p = await one(ctx, words, sending=sending)
    if p.user is None:
        raise ToolError(f"{called(p)} isn't on this Promptly, so they can't be invited here. Say so, or offer to write them an email.")
    return p.user


__all__ = ["account", "called", "candidates", "clean", "describe", "named", "one"]
