"""Markdown → a note's body. A note knows paragraphs, two sizes of heading,
bold, italic and links; everything else keeps its words (a list becomes lines
with a bullet, a table a line per row). ``notes.body.clean_doc`` has the last
word on what is stored."""
from __future__ import annotations

import re
from typing import Any

_INLINE = re.compile(
    r"\[(?P<label>[^\]\n]{1,500})\]\((?P<href>https?://[^\s)]{1,2000})\)"
    r"|\*\*(?P<bold>(?!\s)[^*\n]+(?<!\s))\*\*|(?<!\w)__(?P<bold2>(?!\s)[^_\n]+(?<!\s))__(?!\w)"
    r"|(?<![\w*])\*(?P<it>(?!\s)[^*\n]+(?<!\s))\*(?![\w*])|(?<![\w_])_(?P<it2>(?!\s)[^_\n]+(?<!\s))_(?![\w_])"
    r"|`(?P<code>[^`\n]+)`|(?P<url>https?://[^\s<>\"')\]]+[^\s<>\"')\].,;:!?])"
)
_HEAD = re.compile(r"^(#{1,6})\s+(.+?)\s*#*$")
_ITEM = re.compile(r"^(\s*)(?:[-*+]|(\d{1,3})[.)])\s+(.*)$")
_BOX = re.compile(r"^\[([ xX])\]\s+")
_RULE = re.compile(r"^\s*([-*_])(\s*\1){2,}\s*$")
_TABLE_RULE = re.compile(r"^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$")


def _text(s: str, *marks: dict[str, Any]) -> dict[str, Any]:
    node: dict[str, Any] = {"type": "text", "text": s}
    if marks:
        node["marks"] = list(marks)
    return node


def inline(s: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    at = 0
    for m in _INLINE.finditer(s):
        if m.start() > at:
            out.append(_text(s[at:m.start()]))
        at = m.end()
        if m["label"]:
            out.append(_text(m["label"], {"type": "link", "attrs": {"href": m["href"]}}))
        elif m["url"]:
            out.append(_text(m["url"], {"type": "link", "attrs": {"href": m["url"]}}))
        elif bold := m["bold"] or m["bold2"]:
            out.append(_text(bold, {"type": "bold"}))
        elif it := m["it"] or m["it2"]:
            out.append(_text(it, {"type": "italic"}))
        else:
            out.append(_text(m["code"]))
    if at < len(s):
        out.append(_text(s[at:]))
    return out


def note_doc(md: str) -> dict[str, Any]:
    blocks: list[dict[str, Any]] = []
    fenced = False

    def para(s: str) -> None:
        blocks.append({"type": "paragraph", "content": inline(s)} if s else {"type": "paragraph"})

    for raw in (md or "").replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = raw.rstrip()
        if line.lstrip().startswith("```"):
            fenced = not fenced
            continue
        if fenced:
            blocks.append({"type": "paragraph", "content": [_text(line)]} if line else {"type": "paragraph"})
            continue
        if not line.strip():
            # One empty line between blocks is Markdown's own; a note has none.
            continue
        if _RULE.match(line) or _TABLE_RULE.match(line):
            continue
        if h := _HEAD.match(line):
            blocks.append({"type": "heading", "attrs": {"level": 1 if len(h[1]) == 1 else 2}, "content": inline(h[2])})
        elif i := _ITEM.match(line):
            words = i[3]
            sign = f"{i[2]}." if i[2] else "•"
            if box := _BOX.match(words):
                sign, words = ("☐" if box[1] == " " else "☑"), words[box.end():]
            para(f"{'   ' * min(len(i[1].expandtabs(4)) // 2, 4)}{sign} {words}")
        elif line.lstrip().startswith("|"):
            para("  |  ".join(c.strip() for c in line.strip().strip("|").split("|")))
        else:
            para(re.sub(r"^\s*(>\s*)+", "", line).strip())
    return {"type": "doc", "content": blocks}
