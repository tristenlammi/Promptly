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
    #: Ways in that aren't offered: they need a browser's cookies copied by
    #: hand, or the app turns them away.
    not_offered: tuple[str, ...] = ()
    #: Our words for a way in, where the bridge's own are for insiders.
    flow_names: dict[str, str] = field(default_factory=dict)
    #: Looks at what was typed before it leaves: what is wrong with it, or
    #: nothing. A try that can't work is one the other app never hears of.
    check: Callable[[dict[str, str]], str | None] = lambda _typed: None
    #: A line under a box (by its id), and our words for a choice in a list.
    hints: dict[str, str] = field(default_factory=dict)
    choices: dict[str, str] = field(default_factory=dict)
    #: Our words for a refusal, by the bridge's code for it.
    refusals: dict[str, str] = field(default_factory=dict)
    #: Said when a step can only be done in the other app's own web page.
    only_on_the_web: str = ""
    #: Said before signing in, on top of what is true of every app.
    warnings: tuple[str, ...] = ()
    #: Said when the bridge is connected and a part of it isn't.
    partly: str = "Some of its chats aren't coming in just now. It tries again by itself."
    #: Is this a chat of the person's own, by what the bridge says of it
    #: (``m.bridge``)? What isn't stays over there: a word for why, or nothing.
    kept_out: Callable[[dict[str, Any]], str] = lambda info: "request" if (info.get("channel") or {}).get("com.beeper.message_request") else ""
    #: That, in a sentence for the person.
    leaves: str = ""
    #: Something the bridge couldn't bring over comes as a remark of its own.
    #: Our words instead; nothing ("") for "it can't be shown", None for an
    #: ordinary message.
    instead: Callable[[dict[str, Any]], str | None] = lambda _content: None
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
