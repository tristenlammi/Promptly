"""Models on your computer: a person's own AI subscriptions, lent to their
own Promptly account by the Promptly Projects app on their PC.

The PC has Claude Code, Codex, Antigravity and so on, each signed in by the
person themselves. The app there dials out to this server and answers this one
person's chat messages with them. The rules, and where each is kept:

* **The server never sees a sign-in.** Only text goes over the line: a
  prompt down, an answer back, and a tool's call and result in between (``link.py``). There is no route or field that
  takes a vendor's key or token.
* **One person's computer answers that person and nobody else**, admins
  included (``core.check``). A line is only ever looked up by its owner.
* **Only a message the person sent themselves**, one at a time. Titles,
  memory, summaries, automations and every other background caller are
  refused (``core.check``) and use the server's own model instead
  (``service.helper_model``).
* **Promptly's tools, not the PC's.** These models get the tools any model in
  the chat gets, and Promptly runs them here, with this person's rights and
  the same rules about what needs their yes. The app on the PC starts each
  program with its own tools off: a chat reaches nothing on that computer.

``COMPUTER_MODELS_DISABLED=1`` in the server's environment removes all of it.
"""
from __future__ import annotations

import os

# ``model_providers.type`` of the per-person row.
TYPE = "computer"
NAME = "Your computer"
MODEL_PREFIX = "computer/"


def disabled() -> bool:
    return os.environ.get("COMPUTER_MODELS_DISABLED", "").strip().lower() in ("1", "true", "yes", "on")


def is_model(model_id: str | None) -> bool:
    return bool(model_id) and str(model_id).startswith(MODEL_PREFIX)
