"""Hiding values that look like secrets before anything is stored, shown or
handed to a model.

What a tool returns (a file that was read, a search hit, a command's output,
a check's output, a file's differences) passes through :func:`deep` on its
way from the runner, and a running command's live output through a
:class:`Stream`. So a secret that was in a file or printed by a command is
never in ``proj_steps``, never on a page, and never in a model's context.
The original is not kept anywhere on the server and is never logged (nothing
here logs at all).

Conservative on purpose: it is better to hide a harmless value than to show
a key. What is hidden:

* well-known key and token shapes (``sk-…``, ``ghp_…``, ``github_pat_…``,
  ``AKIA…``, ``xoxb-…``, ``AIza…``, ``glpat-…``, Stripe keys, npm tokens,
  JSON Web Tokens);
* ``Authorization: Bearer …`` and bare ``Bearer <long token>``;
* a password inside a URL (``scheme://user:password@host``);
* private key blocks (``-----BEGIN … PRIVATE KEY-----`` to its END);
* ``NAME=value`` lines the way ``.env`` files and shells write them, when
  NAME is in capitals and contains KEY, TOKEN, SECRET, PASSWORD, PASSWD,
  PWD or CREDENTIAL; and ``NAME = "literal"`` for such a name;
* ``"name": "value"`` in JSON/YAML-like text when the name ends in a
  secret-looking word (``api_key``, ``token``, ``secret``, ``password``…).

Ordinary source code is left alone: ``password = get_password()`` or
``const token = req.headers.x`` are not ``.env`` lines (lower case, spaces
round the ``=``), so the agent can still read and edit code about secrets.

The mark left behind is ``MARK``. A write or an edit whose text contains
the mark is refused (``tools.parse``), so a hidden value can't be written
back over the real one by mistake.
"""
from __future__ import annotations

import re
from typing import Any

MARK = "[secret hidden]"
# Ops whose answers carry file content or program output.
OPS = frozenset({"fs.read", "fs.read_many", "fs.search", "proc.run", "check.run", "view.file", "cp.diff", "copy.diff", "copy.rebase"})

_KEY_BLOCK = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|\Z)", re.S)
_KEY_BEGIN = re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")
_KEY_END = re.compile(r"-----END [A-Z0-9 ]*PRIVATE KEY-----")

_SHAPES = re.compile(
    r"""(?<![A-Za-z0-9_-])(?:
        sk-[A-Za-z0-9_-]{20,}
      | gh[pousr]_[A-Za-z0-9]{30,}
      | github_pat_[A-Za-z0-9_]{40,}
      | glpat-[A-Za-z0-9_-]{20,}
      | (?:AKIA|ASIA)[0-9A-Z]{16}
      | xox[abprs]-[A-Za-z0-9-]{10,}
      | AIza[0-9A-Za-z_-]{35}
      | [sr]k_(?:live|test)_[A-Za-z0-9]{16,}
      | npm_[A-Za-z0-9]{36}
      | eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}
    )""",
    re.X,
)
_AUTH = re.compile(r"(?i)\b(authorization\s*[:=]\s*[\"']?\s*(?:bearer|basic|token)\s+)([A-Za-z0-9._~+/=-]{8,})")
_BEARER = re.compile(r"\b(Bearer\s+)([A-Za-z0-9._~+/=-]{20,})")
_URL_PASSWORD = re.compile(r"(\b[a-z][a-z0-9+.-]*://[^\s/:@]+:)([^\s/@]{3,})(@)")
_SECRET_WORD = r"(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|CREDENTIAL)"
# NAME=value as .env files and shells write it: capitals, nothing round the "=".
_ENV = re.compile(rf"(?m)^([ \t]*(?:export[ \t]+|set[ \t]+|\$env:)?[A-Z][A-Z0-9_]*{_SECRET_WORD}[A-Z0-9_]*=)([^\s=][^\r\n]*)$")
# NAME = "literal": a capital name given a quoted value, spaces or not (a settings file).
_ASSIGN = re.compile(rf"""(?m)^([ \t]*[A-Z][A-Z0-9_]*{_SECRET_WORD}[A-Z0-9_]*[ \t]*[=:][ \t]*)(["'])([^"'\r\n]{{6,}})\2""")
_ENV_INLINE = re.compile(rf"(?<![A-Za-z0-9_])([A-Z][A-Z0-9_]*{_SECRET_WORD}[A-Z0-9_]*=)([^\s\"']{{6,}})")
_PAIR = re.compile(
    r"""(?i)(["']?[\w.-]*(?:api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|token|secret|password|passwd)["']?\s*:\s*)(["'])([^"'\s]{8,})\2"""
)
_NOT_SECRET = re.compile(r"(?i)^[\"']?(|true|false|null|none|yes|no|\d{1,5}|changeme|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|<[^>]*>|%[A-Za-z_]+%)[\"']?$")


def text(value: str) -> tuple[str, int]:
    """``value`` with what looks like a secret replaced by ``MARK``, and how
    many places were hidden."""
    if not value or (len(value) < 12 and "=" not in value):
        return value, 0
    n = 0

    def whole(_m: re.Match) -> str:
        nonlocal n
        n += 1
        return MARK

    def after(m: re.Match) -> str:
        nonlocal n
        if MARK in m.group(2) or m.group(2).startswith(MARK.split()[0]) or _NOT_SECRET.match(m.group(2).strip()):
            return m.group(0)
        n += 1
        return m.group(1) + MARK + (m.group(3) if m.lastindex and m.lastindex >= 3 else "")

    def pair(m: re.Match) -> str:
        nonlocal n
        if MARK in m.group(3) or _NOT_SECRET.match(m.group(3)):
            return m.group(0)
        n += 1
        return m.group(1) + m.group(2) + MARK + m.group(2)

    out = _KEY_BLOCK.sub(whole, value)
    out = _SHAPES.sub(whole, out)
    out = _AUTH.sub(after, out)
    out = _BEARER.sub(after, out)
    out = _URL_PASSWORD.sub(after, out)
    out = _ENV.sub(after, out)
    out = _ASSIGN.sub(pair, out)
    out = _ENV_INLINE.sub(after, out)
    out = _PAIR.sub(pair, out)
    return out, n


def deep(value: Any) -> tuple[Any, int]:
    """Every string anywhere in ``value`` scrubbed. ``(value, how many hidden)``."""
    if isinstance(value, str):
        return text(value)
    if isinstance(value, list):
        got = [deep(v) for v in value]
        return [g[0] for g in got], sum(g[1] for g in got)
    if isinstance(value, dict):
        out: dict[Any, Any] = {}
        n = 0
        for k, v in value.items():
            if k in ("hash", "tree", "path"):  # not content: left exactly as it is
                out[k] = v
                continue
            out[k], m = deep(v)
            n += m
        return out, n
    return value, 0


def answer(op: str, data: Any) -> tuple[Any, int]:
    """A runner's answer to ``op``, scrubbed if that op carries content."""
    return deep(data) if op in OPS else (data, 0)


class Stream:
    """A running command's output, scrubbed as it arrives.

    Whole lines only are let through (a secret can be split across two
    chunks), and a private key block is hidden from its BEGIN line to its
    END line however many chunks it spans. :meth:`end` gives what is left."""

    MAX_HELD = 8_000

    def __init__(self) -> None:
        self._held = ""
        self._in_key = False
        self.hidden = 0

    def _lines(self, block: str) -> str:
        out: list[str] = []
        for line in block.splitlines(keepends=True):
            if self._in_key:
                if _KEY_END.search(line):
                    self._in_key = False
                continue
            if _KEY_BEGIN.search(line) and not _KEY_END.search(line):
                self._in_key = True
                self.hidden += 1
                out.append(MARK + "\n")
                continue
            clean, n = text(line)
            self.hidden += n
            out.append(clean)
        return "".join(out)

    def feed(self, chunk: str) -> str:
        self._held += chunk
        cut = self._held.rfind("\n")
        if cut < 0:
            if len(self._held) <= self.MAX_HELD:
                return ""
            cut = len(self._held) - 1  # a very long line: let it go rather than hold it for ever
        ready, self._held = self._held[: cut + 1], self._held[cut + 1 :]
        return self._lines(ready)

    def end(self) -> str:
        ready, self._held = self._held, ""
        return self._lines(ready) if ready else ""


__all__ = ["MARK", "OPS", "Stream", "answer", "deep", "text"]
