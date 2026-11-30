"""A project's check commands, and suggesting one from the folder's own files.

A project may have up to ``MAX_CHECKS`` check commands. After the agent says
it is finished the engine runs them in order; all must pass for the work to
be called "checked" (``evidence.py``). A prompt may be given its own for that
one request.

Suggesting (``suggest``) is code, not a model: a few well-known files at the
top of the folder are read through the runner's ordinary read-only ops and
looked at for well-known things (a ``test`` script in ``package.json``, a
pytest section in ``pyproject.toml``, a ``Cargo.toml``, a ``test`` target in
a ``Makefile``). Every command offered is built from words in this file: the
only thing taken from the folder is *whether* a known name is there, never
the text of a command. Nothing is ever set from a suggestion without the
owner choosing it.
"""
from __future__ import annotations

import json
import re
from typing import Any

MAX_CHECKS = 5
MAX_CHECK_CHARS = 2_000
MAX_SUGGESTIONS = 3
# Files at the top of the folder that are read (the rest are only noticed).
READ = ("package.json", "pyproject.toml", "Makefile")
READ_CHARS = 60_000


def clean(commands: Any) -> list[str]:
    """Check commands as stored: one line each, no blanks, no repeats, at most ``MAX_CHECKS``."""
    if isinstance(commands, str):
        commands = commands.splitlines()
    out: list[str] = []
    for c in commands if isinstance(commands, list) else []:
        line = " ".join(str(c).split())[:MAX_CHECK_CHARS]
        if line and line not in out:
            out.append(line)
    return out[:MAX_CHECKS]


def of_project(settings: dict[str, Any] | None) -> list[str]:
    """A project's checks (``settings["checks"]``; ``"check"`` is the older single one)."""
    s = settings or {}
    return clean(s.get("checks") or ([s["check"]] if s.get("check") else []))


def of_turn(stored: str | None) -> list[str]:
    """A prompt's checks: kept on the turn one to a line."""
    return clean(stored or "")


def _node(names: set[str], text: str | None) -> list[tuple[str, str, str]]:
    try:
        scripts = json.loads(text or "").get("scripts")
    except (ValueError, AttributeError):
        return []
    if not isinstance(scripts, dict):
        return []
    pm = "pnpm" if "pnpm-lock.yaml" in names else "yarn" if "yarn.lock" in names else "bun" if names & {"bun.lockb", "bun.lock"} else "npm"
    run = f"{pm} run "
    out: list[tuple[str, str, str]] = []
    test = scripts.get("test")
    if isinstance(test, str) and test.strip() and "no test specified" not in test:
        out.append(("test", "bun run test" if pm == "bun" else f"{pm} test", 'package.json has a "test" script'))
    for name in ("typecheck", "type-check", "check-types", "tsc"):
        if isinstance(scripts.get(name), str):
            out.append(("types", run + name, f'package.json has a "{name}" script'))
            break
    if isinstance(scripts.get("lint"), str):
        out.append(("lint", run + "lint", 'package.json has a "lint" script'))
    if isinstance(scripts.get("build"), str):
        out.append(("build", run + "build", 'package.json has a "build" script'))
    return out


def _python(names: set[str], text: str | None) -> list[tuple[str, str, str]]:
    toml = text or ""
    out: list[tuple[str, str, str]] = []
    has_project = bool(names & {"pyproject.toml", "setup.py", "setup.cfg", "requirements.txt"})
    if re.search(r"^\[tool\.pytest", toml, re.M) or "pytest.ini" in names or "conftest.py" in names:
        out.append(("test", "python -m pytest", "the folder is set up for pytest"))
    elif has_project and (names & {"tests/", "test/"} or re.search(r"\bpytest\b", toml)):
        out.append(("test", "python -m pytest", "a Python project with a tests folder"))
    if re.search(r"^\[tool\.mypy", toml, re.M) or "mypy.ini" in names:
        out.append(("types", "mypy .", "the folder is set up for mypy"))
    if re.search(r"^\[tool\.ruff", toml, re.M) or names & {"ruff.toml", ".ruff.toml"}:
        out.append(("lint", "ruff check .", "the folder is set up for ruff"))
    return out


def _other(names: set[str], makefile: str | None) -> list[tuple[str, str, str]]:
    out: list[tuple[str, str, str]] = []
    if "Cargo.toml" in names:
        out.append(("test", "cargo test", "a Rust project (Cargo.toml)"))
    if "go.mod" in names:
        out.append(("test", "go test ./...", "a Go project (go.mod)"))
    for target in ("test", "check", "lint"):
        if re.search(rf"^{target}\s*:", makefile or "", re.M):
            out.append(("test" if target != "lint" else "lint", f"make {target}", f'the Makefile has a "{target}" target'))
    return out


def suggest(names: set[str], texts: dict[str, str]) -> list[dict[str, str]]:
    """Up to ``MAX_SUGGESTIONS`` check commands for a folder.

    ``names``: what is at the top of the folder (a folder's name ends in
    ``/``). ``texts``: the content of those of ``READ`` that are there.
    Tests first, then type checks, lint, build."""
    found = _node(names, texts.get("package.json")) if "package.json" in names else []
    found += _python(names, texts.get("pyproject.toml"))
    found += _other(names, texts.get("Makefile") if "Makefile" in names else None)
    order = {"test": 0, "types": 1, "lint": 2, "build": 3}
    out: list[dict[str, str]] = []
    for _kind, command, why in sorted(found, key=lambda f: order[f[0]]):
        if command not in [o["command"] for o in out]:
            out.append({"command": command, "why": why})
    return out[:MAX_SUGGESTIONS]


__all__ = ["MAX_CHECKS", "MAX_CHECK_CHARS", "MAX_SUGGESTIONS", "READ", "READ_CHARS", "clean", "of_project", "of_turn", "suggest"]


# ------------------------------------------------------------------ a check that is cut off

_EXCERPT = 24
_OPEN_WORDS = {"'": "the single quote (')", '"': 'the double quote (")', "`": "the backquote (`)", "$(": "the $( ", "(": "the bracket (", "${": "the ${ "}


def _around(text: str, at: int) -> str:
    start = max(0, at - _EXCERPT // 2)
    bit = text[start : at + _EXCERPT]
    return ("…" if start else "") + " ".join(bit.split()) + ("…" if at + _EXCERPT < len(text) else "")


# A program given inline in single quotes (node -e '...', python -c '...', sh -c '...') whose text goes on
# straight after the closing quote: the program itself held a single quote, which ended the shell's quote early.
_INLINE = re.compile(r"""(?:^|[\s;&|(])(?:node|nodejs|deno|bun|python3?|ruby|perl|php|sh|bash)\b[^'"\n;&|]*?\s-(?:e|c|r|p)\s+'([^']*)'(?=[^\s;&|)<>"\\])""")


def quote_in_quote(command: str) -> str | None:
    """Why an inline program in a check command is broken by its own quotes, or None. Nothing is run.
    ``node -e 'require('./a.js')'`` reaches node as ``require(./a.js)``: the single quote inside ended the quote."""
    m = _INLINE.search(command or "")
    if not m:
        return None
    return f"the program after -e/-c is in single quotes and has a single quote inside it, which ends it early ({_around(command, m.end())})"


def cut_off(command: str) -> str | None:
    """Why a check command looks cut off, in plain words, or None.

    Read the way a POSIX shell reads one line, without running anything: a
    quote, backquote, ``$(``, ``(`` or ``${`` that is never closed, a
    backslash at the very end, or a line that ends on ``|``, ``&&`` or
    ``||``. Anything after an unquoted ``#`` at the start of a word is a
    comment. A stray closing bracket is let through (``case`` patterns use
    one), so this only ever finds commands that can't be whole."""
    s = command or ""
    stack: list[tuple[str, int]] = []
    i, n = 0, len(s)
    while i < n:
        c = s[i]
        top = stack[-1][0] if stack else ""
        if top == '"':
            if c == "\\":
                i += 2
                continue
            if c == '"':
                stack.pop()
            elif c == "`":
                stack.append(("`", i))
            elif s.startswith("$(", i):
                stack.append(("$(", i))
                i += 2
                continue
            elif s.startswith("${", i):
                stack.append(("${", i))
                i += 2
                continue
            i += 1
            continue
        # Outside double quotes: at the top, or inside $( ( ${ or backquotes.
        if c == "\\":
            if i == n - 1:
                return f"it ends with a lone backslash ({_around(s, i)})"
            i += 2
            continue
        if c == "'":
            end = s.find("'", i + 1)
            if end < 0:
                return f"{_OPEN_WORDS[c]} at character {i + 1} is never closed ({_around(s, i)})"
            i = end + 1
            continue
        if c == '"':
            stack.append(('"', i))
        elif c == "`":
            if top == "`":
                stack.pop()
            else:
                stack.append(("`", i))
        elif s.startswith("$(", i):
            stack.append(("$(", i))
            i += 2
            continue
        elif s.startswith("${", i):
            stack.append(("${", i))
            i += 2
            continue
        elif c == "(":
            stack.append(("(", i))
        elif c == ")":
            if top in ("(", "$("):
                stack.pop()
        elif c == "}":
            if top == "${":
                stack.pop()
        elif c == "#" and top not in ("${",) and (i == 0 or s[i - 1] in " \t;&|("):
            break  # a comment: the rest of the line is not read by the shell
        i += 1
    if stack:
        kind, at = stack[0] if stack[0][0] in ("'", '"', "`") else stack[-1]
        return f"{_OPEN_WORDS[kind].strip()} at character {at + 1} is never closed ({_around(s, at)})"
    tail = s.rstrip()
    for op in ("&&", "||", "|"):
        if tail.endswith(op):
            return f"it ends with {op}, so the command after it is missing ({_around(tail, len(tail) - len(op))})"
    return None


def brief_cut_off(brief: str) -> str | None:
    """Why a brief looks cut off, or None. Only what is certain: a ``` block opened and never closed."""
    if (brief or "").count("```") % 2:
        at = brief.rfind("```")
        return f"a ``` block of it is opened at character {at + 1} and never closed ({_around(brief, at)})"
    return None
