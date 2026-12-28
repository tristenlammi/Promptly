"""Music by name: "play Miles Davis in the lounge".

This is Home Assistant's own Music Assistant integration, in a home whose
Home Assistant has it: it searches the services linked there and plays on
the home's speakers (``ha.py``: ``music.*``). A home without it still has
play, pause, volume and what's playing, and the assistant says in a sentence
what playing by name takes (``NO_NAMES``).

This module is the server's side: what an answer may contain, and choosing
what to play.

Choosing never guesses. One search result is played only when it is plainly
the thing asked for; otherwise the person is asked which one they meant.

A kind of music is different ("some jazz", "something relaxing", "90s rock",
or just "music"): nobody named a thing, so there is no wrong one to pick.
That starts a mix straight away (``mix``, ``topic``, ``pick_mix``).
"""
from __future__ import annotations

import re
from typing import Any

from . import quick

KINDS = ("artist", "album", "track", "playlist", "radio")
# What a search looks through when the person didn't say which.
DEFAULT_KINDS = ("artist", "album", "track", "playlist")
_URI = re.compile(r"^[a-z0-9_]{1,40}(?:--[A-Za-z0-9]{1,24})?://(artist|album|track|playlist|radio)/[^\x00-\x1f\x7f]{1,200}$")
# When a speaker can't play by name. For the person, by way of the assistant.
NO_NAMES = (
    "{who} can't play music by name: that takes the Music Assistant integration in the home's Home Assistant. "
    "They can start music from their music app, and pause, skip and volume work from here."
)
MAX_OPTIONS = 6


def _text(v: Any, limit: int) -> str:
    return v.strip()[:limit] if isinstance(v, str) else ""


def clean_results(raw: Any) -> list[dict[str, str]]:
    """What was found: only the fields we know, at sizes we choose."""
    out: list[dict[str, str]] = []
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        uri, name = _text(item.get("uri"), 260), _text(item.get("name"), 120)
        m = _URI.match(uri)
        if not m or not name or item.get("kind") != m.group(1):
            continue
        one = {"uri": uri, "kind": m.group(1), "name": name}
        for key, limit in (("artist", 120), ("album", 120), ("by", 80), ("version", 60)):
            if _text(item.get(key), limit):
                one[key] = _text(item.get(key), limit)
        out.append(one)
        if len(out) >= 40:
            break
    return out


# ------------------------------------------------------------------ choosing


_LEADS = ("some ", "song ", "album ", "playlist ", "artist ", "track ")
_BY = ("songs by ", "music by ", "something by ", "anything by ", "some ")


def _wanted(query: str) -> list[tuple[str, str]]:
    """The ways to read what was asked for, most literal first, each as
    ``(what, by whom)``: "blue in green by miles davis" is the song and the
    artist; "the album kind of blue" is "kind of blue"; "something by miles
    davis" is Miles Davis himself."""
    q = quick.key(query)
    out: list[tuple[str, str]] = [(q, "")]
    for lead in _BY:
        if q.startswith(lead) and lead.endswith("by "):
            out.append(("", q[len(lead):].strip()))
    for lead in _LEADS:
        if q.startswith(lead):
            out.append((quick.key(q[len(lead):]), ""))
    for what, _who in list(out):
        if what and " by " in what:
            title, who = what.rsplit(" by ", 1)
            out.append((title.strip(), quick.key(who)))
    return [w for w in dict.fromkeys(out) if w[0] or w[1]]


def _is(item: dict[str, str], what: str, who: str) -> bool:
    """This result is, by name, the thing asked for."""
    name = quick.key(item["name"])
    artist = quick.key(item.get("artist") or "")
    if not what:  # "something by X": X themselves
        return item["kind"] == "artist" and name == who
    if name != what:
        return False
    return not who or who in artist or artist in who if artist else not who


def _same_thing(items: list[dict[str, str]]) -> bool:
    """The same song or album several times over (a remaster, a single, the
    album version): any of them is what was asked for."""
    if len({i["kind"] for i in items}) != 1 or items[0]["kind"] not in ("track", "album"):
        return False
    return len({quick.key(i.get("artist") or "") for i in items}) == 1 and bool(items[0].get("artist"))


def choose(results: list[dict[str, str]], query: str, kind: str | None = None) -> tuple[dict[str, str] | None, list[dict[str, str]]]:
    """``(the one to play, or None; the ones to ask about)``.

    Played without asking only when one result is plainly it: the only one
    with that exact name (and that artist, when one was said), or the same
    song or album listed more than once. Two different things with the name
    asked for, or nothing with it, is a question for the person."""
    pool = [r for r in results if kind is None or r["kind"] == kind]
    if not pool:
        return None, []
    exact: list[dict[str, str]] = []
    for what, who in _wanted(query):
        exact = [r for r in pool if _is(r, what, who)]
        if exact:
            break
    if len(exact) == 1 or (exact and _same_thing(exact)):
        return exact[0], []
    if exact:
        return None, exact[:MAX_OPTIONS]
    if kind is not None and len(pool) == 1:
        return pool[0], []
    # Nothing has that name: the best few of each kind, to ask about.
    seen: dict[str, int] = {}
    few = []
    for r in pool:
        seen[r["kind"]] = seen.get(r["kind"], 0) + 1
        if seen[r["kind"]] <= (MAX_OPTIONS if kind else 2):
            few.append(r)
    return None, few[:MAX_OPTIONS]


# ------------------------------------------------------------------ a kind of music


# Words around the kind of music that aren't part of it.
_FRONT = (
    "play ", "put on ", "me ", "us ", "some ", "a bit of ", "a little ", "something ", "anything ", "any ", "a ", "the ",
    "good ", "nice ", "more ",
)
_BACK = (" music", " songs", " song", " tunes", " tracks", " stuff", " mix", " playlist", " radio", " vibes", " please", " for me", " for us")
_NOTHING = {"", "music", "something", "anything", "whatever", "good", "nice", "some", "tunes", "songs", "a song", "stuff"}
_VAGUE_FRONT = ("some ", "something ", "anything ", "a bit of ", "any ", "a little ")
_VAGUE_BACK = (" music", " songs", " tunes", " vibes", " mix", " radio", " stuff")


def topic(query: str, whole: bool = False) -> str:
    """The kind of music in a loose request: "some relaxing jazz music" is
    "relaxing jazz"; "something good" and "music" are nothing in
    particular (``""``). ``whole`` keeps the last word ("jazz music",
    "roxy music"): a band can be called that."""
    q = quick.key(query)
    changed = True
    while changed:
        changed = False
        for lead in _FRONT:
            if q.startswith(lead):
                q, changed = q[len(lead):].strip(), True
        for tail in () if whole else _BACK:
            if q.endswith(tail):
                q, changed = q[: -len(tail)].strip(), True
        if q in _NOTHING:
            return ""
    return q


def vague(query: str, plainly: bool = False) -> bool:
    """The words themselves say no one thing was named: "some jazz",
    "something relaxing", "music" (``plainly``), and also "90s rock music"
    or "a jazz mix", which could still be somebody's name ("Roxy Music",
    "Little Mix"): those are a kind of music only when nothing is called
    that. "Something by Miles Davis" names him, so that isn't."""
    q = quick.key(query)
    if q in _NOTHING or not topic(query):
        return True
    if " by " in f" {q} ":
        return False
    return q.startswith(_VAGUE_FRONT) or (not plainly and q.endswith(_VAGUE_BACK))


def named(results: list[dict[str, str]], query: str, kind: str | None = None) -> bool:
    """Something in the results has, by name, exactly what was asked for."""
    pool = [r for r in results if kind is None or r["kind"] == kind]
    return any(_is(r, what, who) for what, who in _wanted(query) for r in pool)


def pick_called(results: list[dict[str, str]], name: str) -> tuple[dict[str, str], bool] | None:
    """The artist or playlist called exactly this ("Roxy Music"), for a
    request that read like a kind of music."""
    for r in results:
        if r["kind"] in ("artist", "playlist") and quick.key(r["name"]) == quick.key(name):
            return r, r["kind"] == "artist"
    return None


def pick_mix(results: list[dict[str, str]], about: str) -> tuple[dict[str, str], bool] | None:
    """What to put on for a kind of music, and whether to grow it into a mix
    that doesn't end (``True``) or play it as it is, shuffled (``False``).

    A playlist named for it comes first (a service's "Jazz Essentials" is
    exactly this), then the artist by that name, then whatever playlist,
    artist or song the service thought closest. Never a question: nobody
    named a thing, so the closest fit is the answer."""
    words = [w for w in quick.key(about).split() if w]
    by_kind: dict[str, list[dict[str, str]]] = {}
    for r in results:
        by_kind.setdefault(r["kind"], []).append(r)
    for p in by_kind.get("playlist", []):
        name = f" {quick.key(p['name'])} "
        if words and all(f" {w} " in name or f" {w}s " in name for w in words):
            return p, False
    for a in by_kind.get("artist", []):
        if quick.key(a["name"]) == quick.key(about):
            return a, True
    for kind, grow in (("playlist", False), ("artist", True), ("track", True), ("album", False)):
        if by_kind.get(kind):
            return by_kind[kind][0], grow
    return None


def pick_any(listed: list[dict[str, str]]) -> tuple[dict[str, str], bool] | None:
    """What to put on when they only said "music": the first of what
    was suggested (their own playlists, then their songs).
    A song or an artist grows into a mix; a playlist or album plays as it is."""
    for item in listed:
        if item["kind"] in ("playlist", "album"):
            return item, False
        if item["kind"] in ("artist", "track"):
            return item, True
    return None


def describe_mix(item: dict[str, str], grown: bool) -> str:
    """What started, in a few words: "a mix based on Miles Davis", "the
    playlist Jazz Essentials"."""
    if grown:
        by = f" by {item['artist']}" if item["kind"] == "track" and item.get("artist") else ""
        return f"a mix based on {item['name']}{by}"
    kind = {"playlist": "the playlist", "album": "the album", "track": "the song", "artist": "", "radio": "the station"}[item["kind"]]
    return f"{kind} {item['name']}".strip()


def describe(item: dict[str, str]) -> str:
    """"Kind of Blue, the album by Miles Davis"."""
    kind = {"track": "the song", "album": "the album", "playlist": "the playlist", "artist": "the artist", "radio": "the station"}[item["kind"]]
    if item["kind"] == "artist":
        return item["name"]
    by = item.get("artist") or item.get("by") or ""
    return f"{item['name']}, {kind}" + (f" by {by}" if by else "")
