"""The chat apps that can show up in Rooms: one description each.

Adding one (WhatsApp, say) is a file like ``messenger.py`` with a ``Kind`` in
it, a line in ``KINDS`` below and a service in docker-compose.yml. Nothing
outside that file may ask which app it is dealing with.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any


@dataclass(frozen=True)
class Kind:
    #: Used in ids, addresses and folders, so never changed once it is out.
    id: str
    #: What people call the app.
    name: str
    #: The bridge's address on the inner network.
    url: str
    #: Settings of the bridge that only this app has (its ``network`` section).
    network: dict[str, Any]
    #: What the bridge gives as the id of each way in, the plainest one first.
    #: One it doesn't name comes after these, in the bridge's own order.
    flows: tuple[str, ...] = ()
    #: Ways in that need a browser's cookies copied by hand: not offered.
    not_offered: tuple[str, ...] = ()
    #: Our words for a way in, where the bridge's own are for insiders.
    flow_names: dict[str, str] = field(default_factory=dict)
    #: Said before signing in, on top of what is true of every app.
    warnings: tuple[str, ...] = ()
    #: The page of a person on that app, from what the bridge calls them.
    profile_link: Callable[[str], str | None] = lambda _id: None
    #: Named wherever Promptly lists what it uses.
    program: str = ""
    licence: str = ""
    source: str = ""


def _kinds() -> dict[str, Kind]:
    from app.bridges.messenger import MESSENGER

    return {k.id: k for k in (MESSENGER,)}


KINDS: dict[str, Kind] = _kinds()
