"""What a prompt's run can honestly be said to have done.

Nothing here is written by a model. The end-of-run summary is built by code
from the step records, and the one claim that matters ("checked") is decided
by three facts the engine itself collected:

* a check command was set, and **the engine ran it** (an agent running its
  own tests through ``run_command`` is not evidence and is not counted);
  when there are several, the engine ran every one of them, in order;
* it ended with exit code 0 (every one of them did);
* the folder at the end is the folder the check ran on: the runner gives a
  hash of the folder's contents with the check's result and again with the
  closing checkpoint, and the two must be equal. So "after the last change"
  is decided by content, not by a clock or by counting edit calls.

No check command means ``not_checked``, and the page says "not checked".

A check that passes proves the check passed, not that the work is right:
an agent can make one pass by weakening the tests. That can't be prevented
here, only flagged: the summary says when the run changed files its own
check reads (test files, CI files, anything the command names).
"""
from __future__ import annotations

import re
from typing import Any

STATES = ("checked", "check_failed", "not_checked", "stopped", "failed")

_TESTY = re.compile(r"(^|/)(tests?|__tests__|spec|specs|e2e)(/|$)|(\.|_)(test|spec)\.|(^|/)test_[^/]+$|^\.github/|(^|/)(conftest\.py|pytest\.ini|jest\.config\.[cm]?[jt]s|vitest\.config\.[cm]?[jt]s)$", re.I)
_WORD = re.compile(r"[A-Za-z0-9_.\-/]{3,}")


def verdict(*, check_command: str | None, last_check: dict[str, Any] | None, final_tree: str | None) -> tuple[str, bool]:
    """``(state, after_last_change)`` for a run that got to its end."""
    if not check_command or last_check is None:
        return "not_checked", False
    # Every command of the round must have run on the folder as it was left:
    # one that changed files (a formatter) means the ones before it did not.
    trees = [p.get("tree") for p in last_check.get("parts") or [] if p.get("ran")] or [last_check.get("tree")]
    same = bool(final_tree) and last_check.get("tree") == final_tree and all(t == final_tree for t in trees)
    if last_check.get("passed") is True and same:
        return "checked", True
    return "check_failed", same


def touched_its_check(check_command: str | None, files: list[dict[str, Any]]) -> list[str]:
    """Changed files the check itself reads or is: reasons to look twice at a pass."""
    if not check_command:
        return []
    named = {w.strip("./") for w in _WORD.findall(check_command)}
    hits = []
    for f in files:
        path = str(f.get("path") or "")
        base = path.rsplit("/", 1)[-1]
        if _TESTY.search(path) or path in named or base in named:
            hits.append(path)
    return hits[:50]


def summarise(
    *,
    status: str,
    check_command: str | None,
    steps: list[dict[str, Any]],
    files: list[dict[str, Any]] | None,
    final_tree: str | None,
    checkpoint_after: str | None,
    cost_micros: int | None,
    model: str | None,
    error: str | None = None,
    error_detail: str | None = None,
    error_code: str | None = None,
    not_started: str | None = None,
    jobs: list[dict[str, Any]] | None = None,
    by_model: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """The summary stored on the turn. ``steps`` as ``{"kind", "payload"}``.
    ``files`` is None when the computer couldn't be asked what changed."""
    checks = [s["payload"] for s in steps if s["kind"] == "check_result"]
    last = checks[-1] if checks else None
    if status == "done":
        state, after_last = verdict(check_command=check_command, last_check=last, final_tree=final_tree)
    else:
        state, after_last = ("stopped" if status == "stopped" else "failed"), False

    models = [s["payload"] for s in steps if s["kind"] == "model"]
    results = [s["payload"] for s in steps if s["kind"] == "result"]
    commands = [
        {"command": str((r.get("args") or {}).get("command", ""))[:300], "exit": (r.get("data") or {}).get("exit") if isinstance(r.get("data"), dict) else None, "ok": bool(r.get("ok"))}
        for r in results
        if r.get("name") == "run_command"
    ]
    words = next((m.get("text") for m in reversed(models) if not m.get("calls") and m.get("text")), None)
    out: dict[str, Any] = {
        "state": state,
        "check": None,
        "files": files,
        "counts": {
            "model_calls": len(models),
            "tool_calls": len(results),
            "edits": sum(1 for r in results if r.get("name") in ("write_file", "edit_file") and r.get("ok")),
            "commands": len(commands),
            "failed_calls": sum(1 for r in results if not r.get("ok")),
        },
        "commands": commands[-30:],
        "tokens": {
            "input": sum(int((m.get("usage") or {}).get("input") or 0) for m in models),
            "output": sum(int((m.get("usage") or {}).get("output") or 0) for m in models),
        },
        "cost_micros": cost_micros,
        # By how much calls ran past what was held for them, in all (each is bounded to its own call).
        "over_hold_micros": sum(int((m.get("usage") or {}).get("over_hold_micros") or 0) for m in models),
        "model": model,
        "checkpoint_after": checkpoint_after,
        "flags": [],
        # The model's own closing words. Shown under the summary, apart from it.
        "words": words,
    }
    if check_command:
        out["check"] = {
            "command": check_command,
            "ran": len(checks),
            "passed": bool(last and last.get("passed")),
            "exit": last.get("exit") if last else None,
            "timed_out": bool(last and last.get("timed_out")),
            "tail": (last.get("tail") if last else None),
            "after_last_change": after_last,
            # A first run that failed and a straight re-run that passed.
            "passed_on_rerun": bool(last and last.get("passed") and last.get("attempt") == 2),
            "fix_rounds": sum(1 for c in checks if c.get("to_model")),
            # Each command of the last round: whether it ran, and how it ended.
            "parts": [
                {k: p.get(k) for k in ("command", "ran", "passed", "exit", "timed_out", "tail") if k in p}
                for p in ((last or {}).get("parts") or [])
            ],
        }
    if files:
        hit = touched_its_check(check_command, files)
        if hit:
            out["flags"].append({"code": "changed_check_files", "files": hit})
        if any(str(f.get("path")) == "PROMPTLY.md" for f in files):
            out["flags"].append({"code": "changed_rules"})
    if jobs is not None:
        # With a crew: one record per job, as code kept it (state, check, files,
        # models, cost), and what each model used. The orchestrator's own words
        # are ``words`` above and are shown apart from these.
        out["jobs"] = jobs
        mine = {
            "provider_id": None,
            "model_id": model,
            "role": "orchestrator",
            "input": out["tokens"]["input"],
            "output": out["tokens"]["output"],
            "cost_micros": sum(int((m.get("usage") or {}).get("cost_micros") or 0) for m in models),
            "agents": 1,
        }
        out["by_model"] = [mine, *(by_model or [])]
        out["tokens"] = {k: sum(int(r.get(k) or 0) for r in out["by_model"]) for k in ("input", "output")}
    if error:
        out["error"] = error
        if error_code:
            # A short word the page goes by to offer the right way out (a Docker project on a computer that can't).
            out["error_code"] = error_code
        if error_detail:
            # The computer's own reason (an engine's error line), already scrubbed and cut to size.
            out["error_detail"] = error_detail
    if not_started and status != "done":
        # The prompt ended before anything was done in the folder: "sandbox"
        # (the sandbox never started) or "work" (it never got that far).
        # Nothing changed, and that is known.
        out["not_started"] = not_started
        out["files"] = []
    return out


def outcome_line(summary: dict[str, Any] | None, status: str) -> str:
    """One line about how an earlier prompt ended, for the model's history."""
    if status == "stopped":
        return "The owner stopped this run before it finished."
    if status != "done" or not summary:
        return "This run did not finish."
    n = len(summary.get("files") or [])
    state = summary.get("state")
    jobs = summary.get("jobs") or []
    if jobs:
        said = ", ".join(f"job {j.get('n')} ({j.get('role')}: {str(j.get('title'))[:60]}) {str(j.get('state')).replace('_', ' ')}" for j in jobs[:20])
        whole = {"checked": "the project's check passed", "check_failed": "the project's check did NOT pass", "not_checked": "the folder as a whole was not checked"}.get(state, "")
        return f"Finished: {n} file{'s' if n != 1 else ''} changed; {said}; {whole}."
    said = {"checked": "the check passed", "check_failed": "the check did NOT pass", "not_checked": "it was not checked"}.get(state, "")
    return f"Finished: {n} file{'s' if n != 1 else ''} changed; {said}."


__all__ = ["STATES", "outcome_line", "summarise", "touched_its_check", "verdict"]
