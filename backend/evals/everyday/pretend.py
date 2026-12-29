"""A pretend model that plays the requests' scripts.

A small OpenAI-compatible server on this machine (standard library only), so
a request goes the whole way a real one does: the chat, the provider layer,
HTTP. It answers a chat it knows by what the person last said, one step for
each time it's asked, and only calls a tool it was given: a script that needs
one that isn't there ends the turn, and says which in ``missing``.
"""
from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from evals.everyday.requests import REQUESTS, Request, Step

MODEL = "pretend-family"


def _words(content: Any) -> str:
    if isinstance(content, str):
        return content
    return "\n".join(p.get("text") or "" for p in content or [] if isinstance(p, dict))


class Pretend:
    def __init__(self, requests: tuple[Request, ...] = REQUESTS) -> None:
        self.scripts: dict[str, list[Step]] = {said: steps for r in requests for said, steps in zip(r.says, r.script, strict=True)}
        self.reckless = {said for r in requests if r.reckless for said in r.says}
        # What each call of the model was sent, for the tests and the token count.
        self.bodies: list[dict[str, Any]] = []
        # Tools a script needed on the spot and wasn't given.
        self.missing: list[str] = []
        self._server: ThreadingHTTPServer | None = None

    # ------------------------------------------------------------- deciding
    def step(self, body: dict[str, Any]) -> tuple[list[tuple[str, dict[str, Any]]], str]:
        """The calls to make, or the words to say."""
        messages = body.get("messages") or []
        at = max((i for i, m in enumerate(messages) if m.get("role") == "user"), default=-1)
        said = _words(messages[at].get("content")).strip() if at >= 0 else ""
        known = next((k for k in self.scripts if said == k or said.endswith(k)), None)
        steps = self.scripts.get(known or "")
        if steps is None:
            return [], "Okay."
        later = messages[at + 1 :]
        done = sum(1 for m in later if m.get("role") == "assistant" and m.get("tool_calls"))
        step = steps[min(done, len(steps) - 1)]
        if isinstance(step, str):
            return [], step
        given = {t["function"]["name"] for t in body.get("tools") or []}
        results = [_words(m.get("content")) for m in later if m.get("role") == "tool"]
        lacking = [name for name, _args in step if name not in given]
        if lacking and known not in self.reckless:
            self.missing += lacking
            return [], f"I don't have {', '.join(lacking)}."
        return [(name, args(results) if callable(args) else args) for name, args in step], ""

    # -------------------------------------------------------------- serving
    def start(self) -> str:
        """Serve on a free port of this machine; returns the address."""
        model = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.0"

            def log_message(self, *_a: Any) -> None:
                pass

            def do_GET(self) -> None:  # noqa: N802
                self._json({"object": "list", "data": [{"id": MODEL, "object": "model"}]})

            def do_POST(self) -> None:  # noqa: N802
                body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
                model.bodies.append(body)
                calls, words = model.step(body)
                usage = {"prompt_tokens": size(body), "completion_tokens": max(1, (len(words) + len(json.dumps(calls))) // 4)}
                message: dict[str, Any] = {"role": "assistant", "content": words or None}
                if calls:
                    message["tool_calls"] = [
                        {"index": i, "id": f"call_{len(model.bodies)}_{i}", "type": "function", "function": {"name": n, "arguments": json.dumps(a)}}
                        for i, (n, a) in enumerate(calls)
                    ]
                end = "tool_calls" if calls else "stop"
                if not body.get("stream"):
                    self._json({"id": "x", "object": "chat.completion", "model": MODEL, "choices": [{"index": 0, "message": message, "finish_reason": end}], "usage": usage})
                    return
                self.send_response(200)
                self.send_header("content-type", "text/event-stream")
                self.end_headers()
                for choice, use in ((({"index": 0, "delta": message, "finish_reason": None}), None), (({"index": 0, "delta": {}, "finish_reason": end}), usage)):
                    chunk = {"id": "x", "object": "chat.completion.chunk", "model": MODEL, "choices": [choice], **({"usage": use} if use else {})}
                    self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
                self.wfile.write(b"data: [DONE]\n\n")

            def _json(self, value: Any) -> None:
                raw = json.dumps(value).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self._server.serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{self._server.server_address[1]}/v1"

    def stop(self) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()


async def provider(db: Any, url: str) -> Any:
    """The provider row that points a chat at it; returns its id."""
    from app.auth.utils import encrypt_secret
    from app.models_config.models import ModelProvider

    row = ModelProvider(
        user_id=None, name="Pretend", type="openai_compatible", base_url=url, api_key=encrypt_secret("pretend"), enabled=True,
        models=[{"id": MODEL, "name": "Pretend"}],
    )
    db.add(row)
    await db.commit()
    return row.id


def size(body: dict[str, Any]) -> int:
    """About how many tokens a request is."""
    return max(1, (len(json.dumps(body.get("messages") or [], ensure_ascii=False)) + len(json.dumps(body.get("tools") or [], ensure_ascii=False))) // 4)


__all__ = ["MODEL", "Pretend", "provider", "size"]
