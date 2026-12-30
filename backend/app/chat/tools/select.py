"""Which tools a message is sent with.

Promptly has some sixty tools and their descriptions are long: sent with every
message they cost more than most conversations, didn't fit a local model's
window at all, and made every model choose worse. So a chat gets the tools its
messages need:

* the **core** of what this person has switched on (``Tool.core``): the day,
  people, a search over the apps, memory, the web when it's on;
* what **this message** asks for: every tool says in its own file which words
  mean it (``Tool.words``, below), and brings the tools it needs with it;
* what the chat **already had**: a set only grows and keeps its order, so a
  provider's prompt cache keeps matching the start of the request;
* and ``more_tools``, which names everything else and brings it in for the
  model's next step. A wrong guess here costs one step, never an ability.

No model is asked, so it takes no time and gives the same answer twice.

**When it isn't sure** (nothing in a short message says what it needs, or it's
in a language the words don't cover) the everyday tools come too.

**What a chat already had** is written on each reply (``context_usage``'s
``offered``), so it follows the conversation's own line: a regenerated answer
gets what the first one got, an edited message starts from what was there
before it, and a new chat starts small. Replies from before this was kept
stand for the tools they used.

**A small window** (a local model) gets a budget: this message's tools first,
then the core, then what the chat had, as far as it goes.

The pattern language of ``words``::

    "pdf|printable"        any of these words or phrases
    "invoice*"             words that start so
    "add|put + calendar"   both parts somewhere in the message, any order
    "let ~ know"           up to five words in between
    {day} {time} {url} {money} {verb}   a day or date; a time; a web address; an
                                amount of money; a word that asks for a change
                                (move, add, cancel…)

Matching is on lower-case text without accents.
"""
from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Any

from app.chat.tools.base import Tool

MORE = "more_tools"

_MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?"
_CLASSES = {
    "{day}": (
        r"\b(?:today|tonight|tomorrow|yesterday|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|tues?|thurs?|fri|weekends?|"
        r"(?:this|next|last|coming|on|by) (?:week|month|mon|wed|sat|sun)|"
        r"\d{1,2}(?:st|nd|rd|th)|\d{1,2} (?:" + _MONTHS + r")|(?:" + _MONTHS + r") \d{1,2}|\d{1,2}[/.]\d{1,2}|\d{4}-\d{2}-\d{2}|"
        # The commonest neighbours: a day in Spanish, French, German, Italian, Portuguese, Dutch.
        r"hoy|manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|aujourd'hui|demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|"
        r"heute|morgen|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|oggi|domani|hoje|amanha|vandaag|zaterdag|zondag)\b"
    ),
    "{time}": r"\b(?:\d{1,2}(?::\d{2})? ?(?:am|pm)|\d{1,2}:\d{2}|at \d{1,2}|noon|midday|half past|quarter (?:to|past)|o'clock|this (?:morning|afternoon|evening))\b",
    "{url}": r"(?:https?://|www\.)\S+|\b[a-z0-9-]+\.(?:com|org|net|au|co|io|uk|nz|de|fr|es|it|nl|eu)(?:/\S*)?\b",
    "{money}": r"[$£€] ?\d|\b\d{1,5}\.\d{2}\b|\b\d+ (?:dollars?|bucks|euros?|pounds?)\b",
    "{verb}": (
        r"\b(?:add|put|book(?:ed)?|schedul\w*|reschedul\w*|plan|organi[sz]e|arrange|sort|set up|make|create|mov(?:e|ed|ing)|shift|push|pull|bring forward|postpone|"
        r"delay|chang\w*|swap|cancel\w*|call off|delet\w*|remov\w*|drop|invite|uninvite|accept|decline|rsvp|block out|pencil in|fix|update|edit|rename|"
        r"anade|agrega|mueve|cancela|cambia|ajoute|deplace|annule|verschieb\w*|trag|eintragen|absagen|aggiungi|sposta|adiciona|marca)\b"
    ),
}


def plain(text: str | None) -> str:
    """Lower case, no accents, straight quotes, single spaces."""
    t = unicodedata.normalize("NFKD", (text or "").replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"'))
    t = "".join(c for c in t if not unicodedata.combining(c)).casefold()
    return re.sub(r"\s+", " ", t).strip()


def _one(alt: str) -> str:
    alt = alt.strip()
    if alt in _CLASSES:
        return _CLASSES[alt]
    parts = []
    for piece in alt.split(" ~ "):
        words = [re.escape(w[:-1]) + r"\w*" if w.endswith("*") else re.escape(w) for w in piece.split()]
        parts.append(" ".join(words))
    body = r"(?: \S+){0,5}? ".join(parts)
    left = r"(?<!\w)" if re.match(r"\w", alt) else ""
    right = "" if alt.endswith("*") else (r"(?!\w)" if re.search(r"\w$", alt) else "")
    return f"{left}{body}{right}"


@lru_cache(maxsize=2048)
def _compiled(pattern: str) -> tuple[re.Pattern[str], ...]:
    """One pattern as the parts that must all be there."""
    return tuple(re.compile("|".join(_one(a) for a in part.split("|"))) for part in pattern.split(" + "))


def says(text: str, words: Iterable[str]) -> int:
    """How many of ``words`` the (plain) text says."""
    return sum(1 for w in words if all(rx.search(text) for rx in _compiled(w)))


# A pasted page would say every word there is; what the person wants stands
# before or after it.
_LONG = 220


def ask_of(text: str | None) -> str:
    t = plain(text)
    # A chip's own markup isn't something the person wrote.
    t = re.sub(r"@\[([^\]]*)\]\([^)]*\)", r"\1", t)
    words = t.split(" ")
    if len(words) > _LONG:
        t = " ".join([*words[:90], *words[-70:]])
    return t


# Said to be polite, or to agree: nothing to guess from.
_SMALL_TALK = re.compile(r"^(?:hi|hello|hey|thanks?|thank you|thx|ta|cheers|ok(?:ay)?|cool|great|nice|perfect|good (?:morning|night|evening)|bye|lol|haha)\b[\w ,.!']{0,30}$")
# Plainly a question about the world or a piece of writing, not about the person's things.
_GENERAL = re.compile(
    r"\b(?:write|rewrite|proofread|translate|explain|define|summari[sz]e|poem|story|essay|joke|code|python|javascript|sql|function|regex|"
    r"html|css|react|bug|error|equation|solve|calculate|what does|what is a|what's a|who was|why (?:is|are|do|does|did)|how (?:do|does) (?:a|the|you)|capital of|history of|"
    r"weather|forecast|news|exchange rate|who won|how (?:far|old|tall|big|many people))\b"
)


def _agrees(text: str) -> bool:
    """A short answer to what the assistant just asked ("yes please", "the second one")."""
    return len(text.split()) <= 8


@dataclass
class Offer:
    """The tools of one turn: what may be used, and what the model is shown.

    ``available`` is everything this person could use here (the categories and
    the switches decided that, as they always have); ``names`` is what the
    model has been shown so far, in order. Tools outside ``names`` but in
    ``available`` can still run when the model names one, and then stay."""

    available: dict[str, Tool]
    names: list[str] = field(default_factory=list)
    # Connector tools by advertised name: their schemas are ready-made.
    connectors: dict[str, dict[str, Any]] = field(default_factory=dict)
    # Connector tool -> the connector's own name, for ``more_tools``.
    connector_of: dict[str, str] = field(default_factory=dict)
    # Tokens the tool descriptions may take; None: no limit.
    budget: int | None = None

    # ------------------------------------------------------------- reading
    def schemas(self) -> list[dict[str, Any]]:
        return [s for s in (self.schema(n) for n in self.names) if s is not None]

    def schema(self, name: str) -> dict[str, Any] | None:
        if name in self.connectors:
            return self.connectors[name]
        tool = self.available.get(name)
        if tool is None:
            return None
        if name == MORE:
            from app.chat.tools.more import schema_for

            return schema_for(self)
        return tool.to_openai_schema()

    def allowed(self) -> set[str]:
        """Names the dispatcher may run."""
        return set(self.available) | set(self.connectors)

    def areas(self) -> dict[str, list[str]]:
        """Everything there is by area, in a fixed order that doesn't depend
        on what has been shown (so ``more_tools`` itself never changes)."""
        out: dict[str, list[str]] = {}
        for t in self.available.values():
            if t.name != MORE:
                out.setdefault(area_of(t), []).append(t.name)
        for name in self.connectors:
            out.setdefault(self.connector_of.get(name) or "connectors", []).append(name)
        return out

    def chosen(self) -> list[Tool]:
        """Our own tools among the shown ones, for the guidance."""
        return [self.available[n] for n in self.names if n in self.available]

    # ------------------------------------------------------------- growing
    def grow(self, names: Iterable[str]) -> list[str]:
        """Show these too (with what they bring). Returns the new ones. In a
        small window, what's least needed makes room."""
        want = self.expand(names)
        new = [n for n in want if n not in self.names]
        self.names += new
        if self.budget is not None and new:
            left = self.budget - sum(tokens(self.schema(n)) for n in self.names)
            for n in [x for x in reversed(self.names) if x not in want and x != MORE]:
                if left >= 0:
                    break
                left += tokens(self.schema(n))
                self.names.remove(n)
        return new

    def expand(self, names: Iterable[str]) -> list[str]:
        out: list[str] = []
        todo = list(names)
        while todo:
            n = todo.pop(0)
            if n in out or (n not in self.available and n not in self.connectors):
                continue
            out.append(n)
            tool = self.available.get(n)
            if tool is not None:
                todo.extend(tool.brings)
        order = {n: i for i, n in enumerate([*self.available, *self.connectors])}
        return sorted(out, key=lambda n: order[n])


    def connect(self, schemas: Iterable[dict[str, Any]], dispatch: dict[str, Any], connectors: Iterable[Any]) -> None:
        """Add connectors' ready-made tools. ``dispatch`` says whose each is."""
        names = {c.id: str(getattr(c, "name", "") or "") for c in connectors}
        for schema in schemas:
            name = str((schema.get("function") or {}).get("name") or "")
            if name and name not in self.available:
                self.connectors[name] = schema
                self.connector_of[name] = names.get((dispatch.get(name) or (None,))[0], "") or "connectors"


def area_of(tool: Tool) -> str:
    return tool.area or AREAS.get(tool.category, tool.category)


# A category's name for the model.
AREAS = {
    "artefact": "make a PDF or picture", "search": "web", "drive": "search my files", "files": "files",
    "agents": "deep research", "workspace": "workspace", "workspace_write": "workspace", "memory": "memory",
    "photos": "photos", "items": "app files", "open_app": "app files", "mail": "email", "phone": "email", "calendar": "calendar",
    "apps": "everyday", "rooms": "messages", "notes": "notes and lists", "home": "home", "device": "phone",
    "trip": "driving", "talk": "phone", "booking": "book appointments",
}


def tokens(value: Any) -> int:
    text = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)
    return len(text) // 4


def matched(available: Iterable[Tool], text: str) -> list[str]:
    """The tools whose words a (plain) text says (or that it names outright)."""
    return [t.name for t in available if (t.words and says(text, t.words)) or ("_" in t.name and t.name in text)]


# In a title, but no sign that the title is meant.
_COMMON = frozenset(
    "about after again also away back been before both call come coming could date days does doing done down each early even ever every "
    "first from give going good have here home hour hours into just keep last late later like list little long look make many meet meeting "
    "more most much must need next note only other over please some something soon still sure take talk tell than thank thanks that their them "
    "then there these they thing things think this time today tomorrow tonight under until very want week weekend weeks well were what when "
    "where which while will with work would write year your".split()
)


def telling(titles: Iterable[str | None]) -> list[str]:
    """The words of someone's titles ("Pay the car rego") that point at them
    when they're said ("rego"), for ``Tool.own_words``."""
    out = {w for t in titles for w in re.findall(r"[^\W\d_]{4,}", plain(t)) if w not in _COMMON}
    return sorted(out)


def _names_one(text: str, names: Iterable[str]) -> bool:
    """Whether the text has one of these names in it, as whole words."""
    padded = " " + re.sub(r"[^\w]+", " ", text) + " "
    for n in names:
        key = re.sub(r"[^\w]+", " ", plain(n)).strip()
        if len(key) > 2 and f" {key} " in padded:
            return True
    return False


def _connector_hits(offer: Offer, text: str) -> list[str]:
    words = set(re.findall(r"[a-z0-9]{3,}", text)) - {"the", "and", "for", "what", "with", "this", "that", "you", "can", "are"}
    out = []
    for name, schema in offer.connectors.items():
        fn = schema.get("function") or {}
        hay = plain(f"{offer.connector_of.get(name, '')} {name.replace('_', ' ')} {fn.get('description') or ''}")
        if words & set(re.findall(r"[a-z0-9]{3,}", hay)):
            out.append(name)
    return out


def choose(
    offer: Offer,
    *,
    message: str | None,
    asked: str | None = None,
    before: Sequence[str] = (),
    also: Iterable[str] = (),
    own_words: dict[str, Sequence[str]] | None = None,
    spoken: bool = False,
) -> Offer:
    """Fill ``offer.names`` for a turn. ``asked`` is the assistant's last
    reply (a short "yes" means what it asked), ``before`` what the chat
    already had, ``also`` tools the turn itself calls for (an attached file),
    ``own_words`` this person's names for things, by tool (``Tool.own_words``).
    ``spoken``: a Talk turn, where a second step is a silence and speech is
    written down wrongly at times, so the everyday tools always come."""
    tools = list(offer.available.values())
    text = ask_of(message)
    hits = matched(tools, text)
    named = [n for n, ws in (own_words or {}).items() if n in offer.available and _names_one(text, ws)]
    hits += named
    if not hits and asked and _agrees(text) and not _SMALL_TALK.match(text):
        # Only the end of what it said: that's where the question is.
        hits = matched(tools, ask_of(asked)[-400:])
    hits = offer.expand([*also, *hits])
    core = [t.name for t in tools if t.core]
    known = [n for n in before if n in offer.available or n in offer.connectors]
    unsure = not hits and not set(known) - set(core) and not _SMALL_TALK.match(text) and not _GENERAL.search(text)
    everyday = offer.expand(t.name for t in tools if t.everyday) if spoken or (unsure and text) else []

    if offer.budget is None:
        # What the chat had, in the order it got it; then what's new.
        offer.names = list(dict.fromkeys(known))
        for group in (core, list(offer.connectors) if not known else [], hits, everyday, list(offer.connectors)):
            offer.names += [n for n in offer.expand(group) if n not in offer.names]
        return offer

    # A small window: the most wanted first, until it's full.
    left = offer.budget
    picked: list[str] = []
    connectors = _connector_hits(offer, text)
    # What the message says most clearly comes first.
    wanted = sorted(hits, key=lambda n: -((says(text, offer.available[n].words) if n in offer.available else 0) + 2 * (n in named)))
    order = [MORE, *wanted, *connectors, *core, *everyday, *reversed(known)]
    for n in dict.fromkeys(order):
        schema = offer.schema(n)
        if schema is None:
            continue
        cost = tokens(schema)
        if cost > left and n != MORE:
            continue
        left -= cost
        picked.append(n)
    keep = set(picked)
    offer.names = [n for n in dict.fromkeys(known) if n in keep]
    offer.names += [n for n in offer.expand(keep) if n in keep and n not in offer.names]
    return offer


def for_files(files: Iterable[Any]) -> list[str]:
    """What attached files are usually for: logging what a document says, or
    changing a picture."""
    out: list[str] = []
    for f in files:
        mime = str(getattr(f, "mime_type", "") or "")
        out += ["generate_image", "use_item"] if mime.startswith("image/") else ["use_item"]
    return list(dict.fromkeys(out))


def had_before(replies: Iterable[Any]) -> list[str]:
    """What this line of the conversation was last shown: ``replies`` are its
    assistant messages, oldest first."""
    rows = list(replies)
    for m in reversed(rows):
        usage = getattr(m, "context_usage", None)
        names = usage.get("offered") if isinstance(usage, dict) else None
        if isinstance(names, list):
            return [str(n) for n in names if isinstance(n, str)]
    used: list[str] = []
    for m in rows:
        for c in getattr(m, "tool_calls", None) or []:
            name = c.get("name") if isinstance(c, dict) else None
            if isinstance(name, str) and name not in used:
                used.append(name)
    return used


__all__ = ["AREAS", "MORE", "Offer", "area_of", "ask_of", "choose", "for_files", "had_before", "matched", "plain", "says", "telling", "tokens"]
