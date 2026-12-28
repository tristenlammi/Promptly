"""Graph execution for Scheduled Tasks (Automations Phase 1).

Executes a Task's flow graph. The supported shape today is a linear chain
``trigger → ai(+) → output`` (:func:`app.tasks.flow_graph.is_linear_flow`) — one
or more AI steps in sequence, where each step's output can be injected into the
next via ``{{upstream_output}}`` (the Prompt-Injection node in its linear form).
A plain Simple task derives to a single-AI chain, so it runs through exactly
this path with identical behaviour. Branching, loops, and the wider node
catalogue are later phases.

All model/tool work is delegated to the existing :mod:`app.tasks.runner`
helpers, so the LLM behaviour is unchanged — this module only sequences the
nodes and wires their outputs together.
"""
from __future__ import annotations

import asyncio
import contextvars
import json
import logging
import re
import time
import uuid
from datetime import datetime, timezone as _tz

from sqlalchemy import func, select
from sqlalchemy.orm.attributes import flag_modified

from app.auth.models import User
from app.chat.models import (
    Conversation,
    Message,
    Spreadsheet,
    Workspace,
    WorkspaceItem,
    WorkspaceTask,
)
from app.tasks.flow_graph import (
    AIPromptData,
    BoardCardOutputData,
    ChatMessageOutputData,
    ConditionData,
    CONTROL_TYPES,
    DeepResearchData,
    ExtractData,
    FetchPageData,
    WorkspaceReadData,
    FlowGraph,
    FlowNode,
    HttpRequestData,
    LoopData,
    McpActionData,
    MemoryData,
    MergeData,
    DelayData,
    HOME_ACTION_TYPES,
    NodeType,
    NoteOutputData,
    OUTPUT_TYPES,
    TRIGGER_TYPES,
    RouterData,
    ScheduleTriggerData,
    SheetOutputData,
    SummariseData,
    WebSearchData,
    ancestors_of,
    is_executable_graph,
    topological_order,
)
from app.tasks.models import Task
from app.tasks.runner import (
    TaskRunError,
    _build_system_prompt,
    _generate,
    _resolve_connectors_by_ids,
    _resolve_provider,
)

logger = logging.getLogger("promptly.tasks.graph_runner")

# A Delay node caps its pause here so a long sleep can't tie up a worker slot.
# Longer waits belong to a future durable-reschedule mechanism, not a blocking
# sleep inside the run.
_DELAY_CAP_SECONDS = 600
_HOME_DELAY_CAP_SECONDS = 1800

# ``{{ var }}`` — literal, no-eval interpolation. Only whitelisted keys resolve;
# an unknown reference is left verbatim so a stray brace can never blow up a run
# (and there is no code execution path — just string substitution). Hyphens are
# allowed so React-Flow node ids (``ai_ab12``, ``node-3``) resolve in
# ``{{node_<id>.output}}`` references.
_VAR_RE = re.compile(r"\{\{\s*([a-zA-Z0-9_.\-]+)\s*\}\}")


# Variables a step referenced that had no value — shown on the step in the
# run inspector instead of failing silently with literal "{{json.x}}" (R-150).
_UNRESOLVED: "contextvars.ContextVar[set[str] | None]" = contextvars.ContextVar(
    "promptly_flow_unresolved", default=None
)


def _note_unresolved(template: str, context: dict[str, str]) -> None:
    bucket = _UNRESOLVED.get()
    if bucket is None or not template:
        return
    for m in _VAR_RE.finditer(template):
        name = m.group(1)
        if name not in context and not name.startswith("secret."):
            bucket.add(name)


def _interpolate(template: str, context: dict[str, str]) -> str:
    _note_unresolved(template, context)
    return _VAR_RE.sub(
        lambda m: context.get(m.group(1), m.group(0)), template
    )


def _try_json(text: str):
    """Parse ``text`` as JSON (tolerating a ```code fence```); returns a dict/list
    or None. Lets any node that emits JSON expose fields as ``{{...json.path}}``."""
    t = (text or "").strip()
    if not t:
        return None
    if t.startswith("```"):
        t = re.sub(r"^```[a-zA-Z]*\s*", "", t)
        t = re.sub(r"\s*```$", "", t.strip())
    if not (t.startswith("{") or t.startswith("[")):
        return None
    try:
        obj = json.loads(t)
    except (json.JSONDecodeError, ValueError):
        return None
    return obj if isinstance(obj, (dict, list)) else None


_JSON_LEAVES_PER_VALUE = 2000


def _flatten_json(obj, prefix: str, out: dict[str, str], depth: int = 0, budget: list | None = None) -> None:
    """Flatten a JSON value into ``prefix.path`` → string leaves so templates can
    reference fields: ``{{json.status}}``, ``{{json.items.0.name}}``. Bounded so a
    huge object can't explode the context — per value, not across the whole
    context: one shared 400-entry cap meant a GitHub-sized webhook body used
    it all up and later ``{{json.*}}`` references silently stopped
    resolving (R-150)."""
    if budget is None:
        budget = [_JSON_LEAVES_PER_VALUE]
    if budget[0] <= 0 or depth > 8:
        return
    if isinstance(obj, dict):
        for k, v in obj.items():
            _flatten_json(v, f"{prefix}.{k}", out, depth + 1, budget)
    elif isinstance(obj, list):
        for i, v in enumerate(obj[:100]):
            _flatten_json(v, f"{prefix}.{i}", out, depth + 1, budget)
    else:
        out[prefix] = "" if obj is None else str(obj)
        budget[0] -= 1


def _json_dumps(obj) -> str:
    try:
        return json.dumps(obj, ensure_ascii=False)
    except (TypeError, ValueError):
        return ""


def _as_utc(iso: str) -> str:
    try:
        return datetime.fromisoformat(iso).astimezone(_tz.utc).isoformat(timespec="minutes")
    except (TypeError, ValueError):
        return iso


def _step_context(
    *,
    upstream: str,
    trigger_payload: str,
    now_local: str,
    outputs: dict[str, str],
    structured: dict | None = None,
    upstream_struct=None,
) -> dict[str, str]:
    """The variable context a node's templates resolve against: the immediate
    upstream text, trigger payload/timestamp, run date/time, every completed
    node's ``node_<id>.output`` — and, when a node emitted JSON, its fields via
    ``{{json.path}}`` (immediate upstream) and ``{{node_<id>.json.path}}``."""
    ctx = {
        "upstream_output": upstream,
        "trigger.payload": trigger_payload,
        "trigger.timestamp": now_local,
        # Run-time date/time (from the schedule's timezone) for templated titles.
        "datetime": now_local,
        "date": now_local[:10],
        "time": now_local[11:16] if len(now_local) >= 16 else "",
        "utc_datetime": _as_utc(now_local),
    }
    # Webhook payloads that are JSON get field access anywhere in the flow:
    # ``{{trigger.json.<path>}}`` — not just on the node right after the trigger.
    trig_struct = _try_json(trigger_payload) if trigger_payload else None
    if trig_struct is not None:
        ctx["trigger.json"] = _json_dumps(trig_struct)
        _flatten_json(trig_struct, "trigger.json", ctx)
    for nid, txt in outputs.items():
        ctx[f"node_{nid}.output"] = txt
    # Structured (JSON) field access.
    if upstream_struct is not None:
        ctx["json"] = _json_dumps(upstream_struct)
        _flatten_json(upstream_struct, "json", ctx)
    for nid, val in (structured or {}).items():
        if val is not None:
            ctx[f"node_{nid}.json"] = _json_dumps(val)
            _flatten_json(val, f"node_{nid}.json", ctx)
    return ctx


# Empty usage record shared by non-AI steps (they don't spend model tokens).
def _empty_usage() -> dict:
    return {"prompt_tokens": 0, "completion_tokens": 0, "cost_usd": None}


# First http(s) URL in a blob of text — how Fetch Page finds its target when
# fed the output of a Web Search step.
_URL_IN_TEXT_RE = re.compile(r"https?://[^\s<>\"'\)\]]+")


async def _run_search_node(
    node: FlowNode,
    ctx: dict[str, str],
    *,
    db,
    user: User,
) -> tuple[str, list[dict], dict]:
    """Execute a ``search.web`` node → (text, sources, record). Queries the
    configured search provider (SearXNG et al.) and renders numbered hits the
    next node can read."""
    from app.search.providers import SearchError
    from app.search.service import (
        pick_search_provider,
        run_search_with_failover,
    )

    data = WebSearchData.model_validate(node.data)
    query = (
        _interpolate(data.query, ctx).strip()
        if data.query.strip()
        else ctx.get("upstream_output", "").strip()
    )
    query = query[:400]
    if not query:
        raise TaskRunError(
            "The web-search step has no query and no upstream text to search for."
        )
    provider = await pick_search_provider(db, user)
    if provider is None:
        raise TaskRunError(
            "No web-search provider is configured — add one in Search settings."
        )
    count = max(1, min(20, data.count or 5))
    try:
        results, _used = await run_search_with_failover(
            db, user, query, count=count, primary=provider
        )
    except SearchError as e:
        raise TaskRunError(f"Web search failed: {e}") from e

    lines: list[str] = []
    sources: list[dict] = []
    for i, r in enumerate(results, 1):
        snippet = (r.snippet or "").strip()
        block = f"[{i}] {r.title}\n{r.url}"
        if snippet:
            block += f"\n{snippet}"
        lines.append(block)
        sources.append({"title": r.title, "url": r.url, "snippet": snippet})
    body = "\n\n".join(lines) if lines else "(no results)"
    text = f'Web search results for "{query}":\n\n{body}'
    record = {
        "node_id": node.id,
        "type": NodeType.SEARCH_WEB,
        "label": "Web search",
        "status": "success",
        "output": text,
    }
    return text, sources, record


async def _run_workspace_read_node(
    node: FlowNode, ctx: dict[str, str], *, db, task: Task, user: User
) -> tuple[str, dict, dict]:
    """Execute a ``workspace.read`` node (R-153) → (text, structured, record).
    Reads only what the automation's owner may see in its workspace."""
    from app.chat.models import WorkspaceFile, WorkspaceItem
    from app.files.models import UserFile
    from app.workspaces.knowledge import (
        _item_backing_text,
        read_workspace_item_text,
        retrievable_workspace_file_ids,
    )
    from app.workspaces.shares import workspace_role

    data = WorkspaceReadData.model_validate(node.data)
    if task.workspace_id is None:
        raise TaskRunError("The workspace step only works in a workspace's automations.")
    if await workspace_role(db, task.workspace_id, user) is None:
        raise TaskRunError("The automation's owner no longer has access to its workspace.")
    wid = task.workspace_id
    cap = max(500, min(int(data.max_chars or 20000), 100_000))
    mode = (data.mode or "search").lower()

    if mode == "file":
        raw = _interpolate(data.file_id or "", ctx).strip() or ctx.get("trigger.json.file_id", "")
        try:
            fid = uuid.UUID(raw)
        except ValueError as e:
            raise TaskRunError("The workspace step needs a file id (e.g. {{trigger.json.file_id}}).") from e
        uf = await db.get(UserFile, fid)
        in_ws = await db.scalar(
            select(WorkspaceFile.file_id).where(WorkspaceFile.workspace_id == wid, WorkspaceFile.file_id == fid)
        )
        allowed = uf is not None and uf.trashed_at is None and (
            in_ws is not None or fid in await retrievable_workspace_file_ids(db, wid) or uf.user_id == user.id
        )
        if not allowed:
            raise TaskRunError("That file isn't in this workspace (or was deleted).")
        text = (uf.content_text or "").strip()
        if not text:
            raise TaskRunError(f"“{uf.filename}” has no readable text (an image, or not indexed yet).")
        text = text[:cap]
        return text, {"file_id": str(uf.id), "filename": uf.filename, "text": text}, {
            "node_id": node.id, "type": node.type, "label": "Read file", "status": "success",
            "output": f"{uf.filename}: {len(text)} characters",
        }

    if mode == "item":
        item = None
        text = None
        if data.item_id:
            try:
                item = await db.get(WorkspaceItem, uuid.UUID(str(data.item_id)))
            except ValueError:
                item = None
            if item is not None and (
                item.workspace_id != wid
                or item.trashed_at is not None
                or (item.visibility == "private" and item.created_by != user.id)
            ):
                item = None
            if item is not None:
                text = await _item_backing_text(db, item)
        else:
            title = _interpolate(data.title or "", ctx).strip()
            if title:
                hit = await read_workspace_item_text(db, workspace_id=wid, user_id=user.id, title=title)
                if hit is not None:
                    item, text = hit
        if item is None:
            raise TaskRunError("The workspace step couldn't find that item (check its title).")
        text = (text or "").strip()[:cap]
        return text, {"item_id": str(item.id), "title": item.title, "kind": item.kind, "text": text}, {
            "node_id": node.id, "type": node.type, "label": f"Read {item.kind}", "status": "success",
            "output": text[:2000] or "(empty)",
        }

    # search
    from app.chat.semantic_search import get_embedding_config
    from app.custom_models.retrieval import retrieve_workspace_context
    from app.workspaces.knowledge import build_workspace_injection, format_retrieved_block

    query = _interpolate(data.query or "", ctx).strip() or ctx.get("upstream_output", "").strip()
    if not query:
        raise TaskRunError("The workspace search has nothing to search for.")
    query = query[:2000]
    if await get_embedding_config(db) is None:
        # No embedder: hand over the workspace's content itself.
        inj = await build_workspace_injection(db, workspace_id=wid, query=query)
        text = (inj.system_block or "").strip()[:cap]
        hits: list[dict] = []
    else:
        allowed = await retrievable_workspace_file_ids(db, wid)
        chunks = (
            await retrieve_workspace_context(
                db, workspace_id=wid, query=query,
                top_k=max(1, min(int(data.top_k or 6), 20)), file_ids=list(allowed),
            )
            if allowed
            else []
        )
        text = format_retrieved_block(chunks)[:cap] if chunks else ""
        hits = [{"file": c.filename, "text": c.text[:500], "score": round(float(c.score), 3)} for c in chunks]
    return text or "Nothing in this workspace matched.", {"query": query, "results": hits}, {
        "node_id": node.id, "type": node.type, "label": "Search workspace", "status": "success",
        "output": (text or "Nothing matched.")[:2000],
    }


async def _run_fetch_node(
    node: FlowNode, ctx: dict[str, str]
) -> tuple[str, list[dict], dict, dict]:
    """Execute a ``fetch.page`` node → (text, sources, structured, record).
    Fetches a URL (SSRF-guarded) and extracts its readable main text via
    trafilatura. ``structured`` = ``{url, text}`` for downstream field access."""
    import httpx
    import trafilatura

    from app.net.safe_fetch import UnsafeURLError, safe_fetch

    data = FetchPageData.model_validate(node.data)
    raw = (
        _interpolate(data.url, ctx).strip()
        if data.url.strip()
        else ctx.get("upstream_output", "")
    )
    from app.tasks import outside

    if not data.url.strip() and outside.own_words() is not None:
        raise TaskRunError(
            "An email or a calendar event started this run, so the fetch step doesn't open links by itself. "
            "Give it the address to open."
        )
    m = _URL_IN_TEXT_RE.search(raw)
    if not m:
        raise TaskRunError(
            "The fetch step has no URL — none was configured and none was found "
            "in the upstream text."
        )
    url = m.group(0)
    try:
        resp = await safe_fetch("GET", url)
        resp.raise_for_status()
    except UnsafeURLError as e:
        raise TaskRunError(f"Refused to fetch an unsafe URL ({url}).") from e
    except httpx.HTTPError as e:
        raise TaskRunError(f"Couldn't fetch {url}: {type(e).__name__}.") from e

    extracted = (trafilatura.extract(resp.text) or "").strip()
    if not extracted:
        # trafilatura found no article body — fall back to a tag strip so the
        # step still yields *something* usable downstream.
        from bs4 import BeautifulSoup

        extracted = BeautifulSoup(resp.text, "html.parser").get_text(
            " ", strip=True
        )
    cap = max(500, min(50000, data.max_chars or 8000))
    extracted = extracted[:cap]
    text = f"Fetched {url}:\n\n{extracted}" if extracted else f"Fetched {url} (no readable text)."
    record = {
        "node_id": node.id,
        "type": NodeType.FETCH_PAGE,
        "label": "Fetch page",
        "status": "success",
        "output": text,
    }
    structured = {"url": url, "text": extracted}
    return text, [{"title": url, "url": url, "snippet": ""}], structured, record


# ---------------------------------------------------------------------
# Credentials vault (A1) — {{secret.NAME}} resolution + redaction.
# Secrets resolve ONLY inside the HTTP-request node (never in AI
# prompts — a key must never reach a model provider), and every value
# is swapped back to its token before anything is recorded.
# ---------------------------------------------------------------------


class _Vault(dict):
    """name → decrypted value, plus ``hosts``: name → allowed host patterns."""

    def __init__(self) -> None:
        super().__init__()
        self.hosts: dict[str, list[str]] = {}


async def _load_secrets(db, user_id: uuid.UUID) -> _Vault:
    """The owner's decrypted vault, name → value. Rows that fail to
    decrypt (rotated SECRET_KEY) are skipped rather than killing the run."""
    from app.auth.utils import decrypt_secret
    from app.secrets.models import UserSecret

    rows = (
        (
            await db.execute(
                select(UserSecret).where(UserSecret.user_id == user_id)
            )
        )
        .scalars()
        .all()
    )
    out = _Vault()
    for r in rows:
        try:
            out[r.name] = decrypt_secret(r.value_encrypted)
            out.hosts[r.name] = list(r.allowed_hosts or [])
        except Exception:  # noqa: BLE001 — undecryptable → treat as absent
            logger.warning("secret %s failed to decrypt; skipping", r.name)
    return out


def _redact_secrets(text: str, secrets: dict[str, str]) -> str:
    """Swap any vault *value* appearing in ``text`` back to its token, so
    node runs / reports / logs never persist a plaintext credential."""
    for name, value in secrets.items():
        if value and value in text:
            text = text.replace(value, f"{{{{secret.{name}}}}}")
    return text


_HTTP_METHODS = {"GET", "POST", "PUT", "PATCH", "DELETE"}
_HTTP_MAX_RESPONSE_BYTES = 2 * 1024 * 1024  # cap the wire read
_HTTP_MAX_TEXT = 60_000  # cap what flows downstream / into records


def _render(template: str, ctx: dict[str, str], **kw) -> str:
    """:func:`app.tasks.templating.render`, with its errors as run errors."""
    from app.tasks.templating import UnknownSecretError, render

    _note_unresolved(template, ctx)
    try:
        return render(template, ctx, **kw)
    except UnknownSecretError as e:
        raise TaskRunError(
            f"Unknown credential {{{{secret.{e.name}}}}} — add it under "
            "Automations ▸ Credentials."
        ) from e


async def _run_http_node(
    node: FlowNode,
    ctx: dict[str, str],
    *,
    secrets: dict[str, str],
    user: User | None = None,
) -> tuple[str, object, dict]:
    """Execute an ``http.request`` node → (text, structured, record).

    The universal API adapter: templated method/URL/headers/body with
    ``{{secret.NAME}}`` credentials, SSRF-guarded (private targets are an
    explicit per-node opt-in; the cloud metadata range never is). A JSON
    response body becomes the structured output so ``{{json.*}}`` works
    downstream; non-2xx raises by default so the per-node error policy
    ("if this step errors") drives the failure path.
    """
    import json as _json

    import httpx

    from app.net.safe_fetch import (
        ResponseTooLargeError,
        UnsafeURLError,
        safe_fetch,
    )

    data = HttpRequestData.model_validate(node.data)
    method = (data.method or "GET").upper()
    if method not in _HTTP_METHODS:
        raise TaskRunError(f"Unsupported HTTP method {method!r}.")

    from urllib.parse import urlparse

    from app.net.internal_hosts import INTERNAL_HOSTS, may_reach_private_network
    from app.secrets.hosts import host_allowed

    # Reaching your own network is a permission, not a checkbox: the step's
    # opt-in only counts for an admin or a user an admin allowed (R-008).
    if data.allow_private_network and user is not None and not may_reach_private_network(user):
        raise TaskRunError(
            "This step is set to reach your own network, which needs an admin "
            "to allow it for your account (Admin ▸ Users)."
        )

    # Credentials come only from the author's template, never from values
    # pasted in at run time (R-005); JSON bodies get JSON-escaped values
    # (R-012).
    used: list[str] = []
    url = _render(data.url, ctx, secrets=secrets, on_secret=used.append).strip()
    if not url:
        raise TaskRunError("The HTTP step has no URL.")

    headers: dict[str, str] = {}
    for h in data.headers:
        name = (h.name or "").strip()
        if not name:
            continue
        headers[name] = _render(h.value or "", ctx, secrets=secrets, on_secret=used.append)

    json_body = None
    content_body: str | None = None
    if method != "GET" and (data.body or "").strip():
        raw_body = _render(data.body, ctx, secrets=secrets, json_aware=True, on_secret=used.append)
        try:
            json_body = _json.loads(raw_body)
        except (ValueError, TypeError):
            content_body = raw_body
            headers.setdefault("Content-Type", "text/plain; charset=utf-8")

    host = (urlparse(url).hostname or "").lower()
    hosts = getattr(secrets, "hosts", {})
    for name in dict.fromkeys(used):
        if not host_allowed(host, hosts.get(name, [])):
            raise TaskRunError(
                f"Credential {name} may only be sent to {', '.join(hosts[name])}, "
                f"not {host or 'this URL'}. Change the step's URL or the "
                "credential's allowed hosts."
            )

    timeout = max(1, min(120, data.timeout_s or 30))
    label = f"HTTP {method}"
    try:
        resp = await safe_fetch(
            method,
            url,
            headers=headers or None,
            json=json_body,
            content=content_body,
            timeout_seconds=float(timeout),
            max_bytes=_HTTP_MAX_RESPONSE_BYTES,
            allow_private=data.allow_private_network,
            deny_hosts=INTERNAL_HOSTS,
        )
    except UnsafeURLError as e:
        hint = (
            " Enable “allow private network” on this step if you meant to "
            "reach something on your own network."
            if not data.allow_private_network
            else ""
        )
        raise TaskRunError(
            f"Refused unsafe URL for {label}: {e}.{hint}"
        ) from e
    except ResponseTooLargeError as e:
        raise TaskRunError(f"{label} response exceeded the size cap.") from e
    except httpx.HTTPError as e:
        raise TaskRunError(
            f"{label} to {_redact_secrets(url, secrets)} failed: "
            f"{type(e).__name__}."
        ) from e

    body_text = _redact_secrets(resp.text[:_HTTP_MAX_TEXT], secrets)
    if data.fail_on_error_status and resp.status_code >= 400:
        raise TaskRunError(
            f"{label} to {_redact_secrets(url, secrets)} returned "
            f"{resp.status_code}: {body_text[:300]}"
        )

    structured = _try_json(body_text)
    # Redacted request summary for the inspector — never the raw values.
    req_lines = [f"{method} {_redact_secrets(url, secrets)}"]
    for name, value in headers.items():
        req_lines.append(f"{name}: {_redact_secrets(value, secrets)}")
    if json_body is not None or content_body is not None:
        shown = (
            _json.dumps(json_body, ensure_ascii=False)
            if json_body is not None
            else (content_body or "")
        )
        req_lines.append("")
        req_lines.append(_redact_secrets(shown[:2000], secrets))

    record = {
        "node_id": node.id,
        "type": NodeType.HTTP_REQUEST,
        # Status + size ride on the label so the raw output stays clean —
        # the inspector's JSON data pane only kicks in when the output
        # parses as JSON, and a "200 · N bytes" prefix would defeat it.
        "label": f"{label} · {resp.status_code} · {len(resp.content)}B",
        "status": "success",
        "input": "\n".join(req_lines),
        "output": body_text,
    }
    return body_text, structured, record


async def _run_mcp_node(
    node: FlowNode,
    ctx: dict[str, str],
    *,
    db,
    user: User,
    workspace_id,
) -> tuple[str, object, dict]:
    """Execute an ``mcp.action`` node → (text, structured, record).

    Deterministic: resolve the chosen connector (re-checking the owner can
    still reach it, exactly like the AI-node path), interpolate + parse the
    arguments to JSON, and call the tool. The result is the node output;
    JSON results feed ``{{json.*}}`` downstream."""
    import json as _json

    from app.mcp.service import McpError, call_connector_tool

    data = McpActionData.model_validate(node.data)
    if not data.connector_id or not data.tool_name:
        raise TaskRunError("The MCP step has no connector or tool selected.")

    try:
        connector_id = uuid.UUID(data.connector_id)
    except ValueError as exc:
        raise TaskRunError("The MCP step's connector id is invalid.") from exc

    # Gate: the same decision chat makes — reachable for this owner and
    # workspace, in the catalog, on the allow-list, and not destructive
    # (an unattended run has no human to confirm it). It previously
    # checked only reachability and ran any tool name in the graph JSON.
    from app.mcp.service import authorize_connector_tool

    try:
        await authorize_connector_tool(
            db,
            user_id=user.id,
            workspace_id=workspace_id,
            connector_id=connector_id,
            real_tool=data.tool_name,
        )
    except McpError as exc:
        raise TaskRunError(f"This automation can't run {data.tool_name!r}: {exc}") from exc

    raw_args = _render(data.arguments or "{}", ctx, json_aware=True).strip() or "{}"
    try:
        arguments = _json.loads(raw_args)
        if not isinstance(arguments, dict):
            raise ValueError("arguments must be a JSON object")
    except (ValueError, TypeError) as exc:
        raise TaskRunError(
            f"The MCP step's arguments aren't valid JSON: {exc}"
        ) from exc

    try:
        result = await call_connector_tool(
            db,
            connector_id=connector_id,
            real_tool=data.tool_name,
            arguments=arguments,
        )
    except McpError as exc:
        raise TaskRunError(f"MCP tool {data.tool_name!r} failed: {exc}") from exc

    text = result if isinstance(result, str) else _json_dumps(result)
    structured = _try_json(text)
    record = {
        "node_id": node.id,
        "type": NodeType.MCP_ACTION,
        "label": f"MCP · {data.tool_name}",
        "status": "success",
        "input": _json.dumps(arguments, ensure_ascii=False)[:2000],
        "output": text,
    }
    return text, structured, record


def _first_line_title(text: str) -> str:
    """The card title: first non-empty line of the AI output, markup-stripped."""
    for raw in text.splitlines():
        line = raw.strip().lstrip("#").strip()
        if line:
            return line[:200]
    return "Automation result"


# Palette matching the board's label picker (WorkspaceBoardCardDetail).
_LABEL_COLORS = [
    "#ef4444", "#f59e0b", "#eab308", "#22c55e", "#14b8a6",
    "#3b82f6", "#8b5cf6", "#ec4899", "#64748b",
]


def _parse_card_spec(text: str) -> dict | None:
    """Parse the AI's JSON card spec (tolerating ```code fences```). Returns
    ``None`` when the output isn't a JSON object, so the caller can fall back to
    treating the whole text as title + description."""
    t = text.strip()
    if t.startswith("```"):
        t = re.sub(r"^```[a-zA-Z]*\s*", "", t)
        t = re.sub(r"\s*```$", "", t.strip())
    try:
        obj = json.loads(t)
    except (json.JSONDecodeError, ValueError):
        return None
    return obj if isinstance(obj, dict) else None


def _parse_due(val) -> datetime | None:
    """Parse an AI-supplied due date (``YYYY-MM-DD`` or full ISO) to an aware
    UTC datetime. Returns ``None`` on anything unparseable."""
    if not isinstance(val, str) or not val.strip():
        return None
    try:
        dt = datetime.fromisoformat(val.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt.replace(tzinfo=_tz.utc) if dt.tzinfo is None else dt


def _resolve_labels(board: WorkspaceItem, names: list[str]) -> list[str]:
    """Map label names to the board's label ids, creating any that don't exist
    (mutating ``board.config.labels``). Returns the resolved label ids."""
    cfg = dict(board.config) if isinstance(board.config, dict) else {}
    labels = list(cfg.get("labels") or [])
    by_name = {
        str(l.get("name", "")).strip().lower(): l
        for l in labels
        if isinstance(l, dict)
    }
    ids: list[str] = []
    changed = False
    for raw in names:
        name = str(raw).strip()[:50]
        if not name:
            continue
        existing = by_name.get(name.lower())
        if existing and existing.get("id"):
            ids.append(str(existing["id"]))
            continue
        new = {
            "id": "l_" + uuid.uuid4().hex[:7],
            "name": name,
            "color": _LABEL_COLORS[len(labels) % len(_LABEL_COLORS)],
        }
        labels.append(new)
        by_name[name.lower()] = new
        ids.append(new["id"])
        changed = True
    if changed:
        cfg["labels"] = labels
        board.config = cfg
        flag_modified(board, "config")
    return ids


async def _file_board_card(
    db, *, task: Task, data: BoardCardOutputData, text: str
) -> str:
    """Workspace-output: create a card on the target board from the AI result.

    The AI step emits a JSON card spec (title/description/priority/due_date/
    labels/links/checklist); we map it onto a full ``WorkspaceTask``. Falls back
    to title = first line / description = body if the output isn't JSON. Returns
    a one-line note for the run report."""
    if task.workspace_id is None:
        raise TaskRunError(
            "This automation isn't in a workspace, so it can't file a board card."
        )
    if not data.board_item_id:
        raise TaskRunError("The board-card step has no board selected.")
    board_id = uuid.UUID(data.board_item_id)
    board = await db.get(WorkspaceItem, board_id)
    if (
        board is None
        or board.kind != "board"
        or board.workspace_id != task.workspace_id
    ):
        raise TaskRunError(
            "The board this automation writes to no longer exists in its "
            "workspace."
        )

    spec = _parse_card_spec(text) or {}
    if spec.get("title"):
        title = str(spec["title"]).strip()[:200] or _first_line_title(text)
        description = (str(spec.get("description") or "").strip()) or None
    else:
        title = _first_line_title(text)
        description = text

    priority = (
        spec["priority"]
        if spec.get("priority") in ("low", "medium", "high")
        else (data.priority or "medium")
    )
    due_at = _parse_due(spec.get("due_date"))

    subtasks = None
    cl = spec.get("checklist")
    if isinstance(cl, list):
        subtasks = [
            {"id": "s_" + uuid.uuid4().hex[:7], "text": str(s).strip()[:500], "done": False}
            for s in cl
            if str(s).strip()
        ][:50] or None

    links = None
    lk = spec.get("links")
    if isinstance(lk, list):
        built = []
        for l in lk:
            if not isinstance(l, dict):
                continue
            url = str(l.get("url") or "").strip()
            if not url:
                continue
            built.append(
                {
                    "item_id": "url_" + uuid.uuid4().hex[:7],
                    "kind": "url",
                    "ref_id": None,
                    "title": (str(l.get("title") or url).strip())[:200],
                    "url": url[:2000],
                }
            )
        links = built or None

    label_ids = None
    lb = spec.get("labels")
    if isinstance(lb, list) and lb:
        label_ids = _resolve_labels(board, [str(x) for x in lb]) or None

    # Update-in-place (5.4): recurring automations shouldn't litter the
    # board with near-duplicates — with ``update_existing`` on, a live card
    # with the same title on this board is refreshed (and moved to the
    # configured column) instead of duplicated.
    existing = None
    if getattr(data, "update_existing", False):
        existing = (
            (
                await db.execute(
                    select(WorkspaceTask).where(
                        WorkspaceTask.board_item_id == board_id,
                        WorkspaceTask.status != "done",
                        func.lower(WorkspaceTask.title) == title.lower(),
                    )
                )
            )
            .scalars()
            .first()
        )
    if existing is not None:
        existing.description = description
        existing.priority = priority
        if data.column:
            existing.status = data.column
        if due_at is not None:
            existing.due_at = due_at
        if subtasks is not None:
            existing.subtasks = subtasks
        if label_ids is not None:
            existing.labels = label_ids
        if links is not None:
            existing.links = links
        card = existing
        verb = "Updated"
    else:
        max_pos = await db.scalar(
            select(func.max(WorkspaceTask.position)).where(
                WorkspaceTask.workspace_id == task.workspace_id
            )
        )
        card = WorkspaceTask(
            workspace_id=task.workspace_id,
            board_item_id=board_id,
            title=title,
            description=description,
            status=data.column or "todo",
            priority=priority,
            subtasks=subtasks,
            labels=label_ids,
            links=links,
            due_at=due_at,
            position=float(max_pos or 0.0) + 1.0,
            created_by=task.user_id,
        )
        db.add(card)
        verb = "Filed"
    await db.commit()
    # Keep the board's RAG text fresh (best-effort; owns its own session).
    try:
        from app.workspaces.knowledge import index_board_for_workspace

        await index_board_for_workspace(task.workspace_id, board_id)
    except Exception:  # noqa: BLE001 — reindex must never fail the run
        logger.warning("board reindex after card creation failed", exc_info=True)

    extras = []
    if due_at:
        extras.append("due " + due_at.date().isoformat())
    if label_ids:
        extras.append(f"{len(label_ids)} label(s)")
    if subtasks:
        extras.append(f"{len(subtasks)}-item checklist")
    if links:
        extras.append(f"{len(links)} link(s)")
    suffix = f" ({', '.join(extras)})" if extras else ""
    return f'{verb} "{title}" on "{board.title or "board"}"{suffix}.'


_LIST_MARKER_RE = re.compile(r"^\s*(?:[-*•]|\d+[.)])\s+")


def _split_items(upstream: str, mode: str, cap: int) -> list[str]:
    """Break the upstream text into loop items. ``json`` parses a JSON array
    (objects re-serialised); anything else — or a failed parse — splits on
    non-empty lines with leading bullet/number markers stripped."""
    if mode == "json":
        try:
            data = json.loads(upstream.strip())
        except (json.JSONDecodeError, ValueError):
            data = None
        if isinstance(data, list):
            items = [
                x if isinstance(x, str) else json.dumps(x, ensure_ascii=False)
                for x in data
            ]
            return [i for i in items if str(i).strip()][:cap]
        # not a JSON list → fall through to line splitting
    lines: list[str] = []
    for raw in upstream.splitlines():
        line = _LIST_MARKER_RE.sub("", raw.strip())
        if line:
            lines.append(line)
    return lines[:cap]


async def _run_loop_node(
    node: FlowNode,
    ctx: dict[str, str],
    *,
    db,
    user: User,
    task: Task,
    tz: str,
    now_local: str,
    upstream_struct=None,
) -> tuple[str, list[dict], dict, dict, list[str]]:
    """Map an AI body over each upstream item → (text, sources, usage, record,
    results). If the upstream produced a JSON array (search hits, an extracted
    list), iterate that directly; otherwise split the upstream text. Items run
    sequentially (they share the request's DB session)."""
    data = LoopData.model_validate(node.data)
    upstream = ctx.get("upstream_output", "")
    cap = max(1, min(50, data.max_items or 10))
    # Prefer a real structured array from upstream (e.g. search results); else
    # split the text by lines / JSON.
    if isinstance(upstream_struct, list) and upstream_struct:
        items = [
            x if isinstance(x, str) else _json_dumps(x) for x in upstream_struct
        ][:cap]
    else:
        items = _split_items(upstream, data.split_mode, cap)

    usage = _empty_usage()
    if not items:
        record = {
            "node_id": node.id,
            "type": NodeType.LOOP,
            "label": "Loop (0 items)",
            "status": "success",
            "output": "",
        }
        return "", [], usage, record, []

    provider, model_id = await _resolve_provider(
        uuid.UUID(data.provider_id) if data.provider_id else None,
        data.model_id,
        db,
    )
    schemas, dispatch, names = await _resolve_connectors_by_ids(
        db,
        user_id=task.user_id,
        workspace_id=task.workspace_id,
        connector_ids=[uuid.UUID(c) for c in data.connector_ids],
    )
    system = _build_system_prompt(
        timezone=tz,
        use_web_search=data.use_web_search,
        now_local_iso=now_local,
        connector_names=names,
        output_kind="step",
    )

    results: list[str] = []
    sources: list[dict] = []
    for idx, item in enumerate(items, 1):
        item_ctx = dict(ctx)
        item_ctx["item"] = item
        item_ctx["item_index"] = str(idx)
        # If the item is a JSON object, expose its fields as {{item.field}}.
        item_struct = _try_json(item)
        if item_struct is not None:
            _flatten_json(item_struct, "item", item_ctx)
        prompt = _interpolate(data.prompt.strip() or "{{item}}", item_ctx)
        text, item_sources, item_usage = await _generate(
            provider=provider,
            model_id=model_id,
            system=system,
            prompt=prompt,
            user=user,
            use_web_search=data.use_web_search,
            reasoning_effort=data.reasoning_effort,
            mcp_schemas=schemas,
            mcp_dispatch=dispatch,
            db=db,
        )
        results.append(text)
        sources.extend(item_sources)
        if item_usage.get("prompt_tokens"):
            usage["prompt_tokens"] += item_usage["prompt_tokens"]
        if item_usage.get("completion_tokens"):
            usage["completion_tokens"] += item_usage["completion_tokens"]
        if item_usage.get("cost_usd") is not None:
            usage["cost_usd"] = (usage["cost_usd"] or 0.0) + item_usage["cost_usd"]

    if data.join_with == "numbered":
        aggregated = "\n\n".join(f"{i}. {r}" for i, r in enumerate(results, 1))
    else:
        aggregated = "\n\n".join(results)

    record = {
        "node_id": node.id,
        "type": NodeType.LOOP,
        "label": f"Loop ({len(items)} items)",
        "status": "success",
        "output": aggregated,
        "prompt_tokens": usage.get("prompt_tokens") or None,
        "completion_tokens": usage.get("completion_tokens") or None,
    }
    return aggregated, sources, usage, record, results


async def _run_memory_node(
    node: FlowNode,
    ctx: dict[str, str],
    *,
    db,
    task: Task,
    now_local: str,
    dry_run: bool = False,
) -> tuple[str, dict]:
    """A Memory node → (text, record). Captures the upstream output; when the
    node is set to *remember*, also persists it across runs (keeping the last
    ``max_runs`` values) and emits the current value plus the recent history."""
    from sqlalchemy import select as _select

    from app.tasks.models import AutomationNodeMemory

    data = MemoryData.model_validate(node.data)
    current = ctx.get("upstream_output", "")
    name = (data.name or "Memory").strip() or "Memory"

    if not data.remember:
        # Within-run sticky note: relay the captured value (labelled so that a
        # downstream node merging several memories can tell them apart).
        text = f"[{name}]\n{current}" if current else f"[{name}] (empty)"
        record = {
            "node_id": node.id,
            "type": NodeType.MEMORY,
            "label": f"Memory: {name}",
            "status": "success",
            "output": current,
        }
        return text, record

    cap = max(1, min(50, data.max_runs or 5))
    row = (
        await db.execute(
            _select(AutomationNodeMemory).where(
                AutomationNodeMemory.task_id == task.id,
                AutomationNodeMemory.node_id == node.id,
            )
        )
    ).scalar_one_or_none()
    prev = list(row.entries) if row and row.entries else []

    parts = [f"[{name}] current run:\n{current or '(empty)'}"]
    recent = list(reversed(prev))[: cap - 1] if cap > 1 else []
    if recent:
        parts.append(f"[{name}] previous {len(recent)} run(s), newest first:")
        for e in recent:
            parts.append(f"(run {e.get('at', '?')})\n{e.get('value', '')}")
    text = "\n\n".join(parts)

    # Computed for test runs too (the label reports it); only a real run
    # persists it. A test run used to crash here (R-013).
    new_entries = (prev + [{"value": current, "at": now_local}])[-cap:]
    if not dry_run:
        if row is not None:
            row.entries = new_entries
            flag_modified(row, "entries")
        else:
            db.add(
                AutomationNodeMemory(
                    task_id=task.id, node_id=node.id, entries=new_entries
                )
            )
        await db.commit()  # persist now, even if a later step fails

    record = {
        "node_id": node.id,
        "type": NodeType.MEMORY,
        "label": f"Memory: {name} ({len(new_entries)} kept)",
        "status": "success",
        "output": text,
    }
    return text, record


_SUMMARY_LENGTH = {
    "short": "1-2 sentences",
    "medium": "a short paragraph",
    "detailed": "a few concise paragraphs",
}


async def _run_summarise_node(
    node: FlowNode, ctx: dict[str, str], *, db, user: User, tz: str, now_local: str
) -> tuple[str, list[dict], dict, dict]:
    """Preset AI step: summarise the upstream text → (text, sources, usage, record)."""
    data = SummariseData.model_validate(node.data)
    provider, model_id = await _resolve_provider(
        uuid.UUID(data.provider_id) if data.provider_id else None,
        data.model_id,
        db,
    )
    length = _SUMMARY_LENGTH.get(data.length, "a short paragraph")
    system = (
        "You are a summariser running inside an automation, with no human "
        "watching. Produce ONLY a clear, faithful summary of the text below — "
        f"about {length}. No preamble ('Here is'), no sign-off, no meta "
        f"commentary. The current date/time is {now_local} ({tz})."
    )
    prompt = ctx.get("upstream_output", "") or "(no input text)"
    text, sources, usage = await _generate(
        provider=provider,
        model_id=model_id,
        system=system,
        prompt=prompt,
        user=user,
        use_web_search=False,
        reasoning_effort=data.reasoning_effort,
        mcp_schemas=[],
        mcp_dispatch={},
        db=db,
    )
    record = {
        "node_id": node.id,
        "type": NodeType.SUMMARISE,
        "label": "Summarise",
        "status": "success",
        "output": text,
        "prompt_tokens": usage.get("prompt_tokens") or None,
        "completion_tokens": usage.get("completion_tokens") or None,
    }
    return text, sources, usage, record


async def _run_extract_node(
    node: FlowNode, ctx: dict[str, str], *, db, user: User, tz: str, now_local: str
) -> tuple[str, list[dict], dict, dict]:
    """Preset AI step: extract structured JSON from the upstream text."""
    data = ExtractData.model_validate(node.data)
    provider, model_id = await _resolve_provider(
        uuid.UUID(data.provider_id) if data.provider_id else None,
        data.model_id,
        db,
    )
    spec = data.spec.strip() or "the key fields present in the text"
    system = (
        "You extract structured data from text inside an automation. Return "
        "ONLY a single valid JSON object — no markdown, no code fences, no prose "
        "around it — with fields matching this spec:\n"
        f"{spec}\n"
        "Use null for anything the text doesn't provide; never invent values. "
        f"The current date/time is {now_local} ({tz})."
    )
    prompt = ctx.get("upstream_output", "") or "(no input text)"
    text, sources, usage = await _generate(
        provider=provider,
        model_id=model_id,
        system=system,
        prompt=prompt,
        user=user,
        use_web_search=False,
        reasoning_effort=data.reasoning_effort,
        mcp_schemas=[],
        mcp_dispatch={},
        db=db,
    )
    record = {
        "node_id": node.id,
        "type": NodeType.EXTRACT,
        "label": "Extract",
        "status": "success",
        "output": text,
        "prompt_tokens": usage.get("prompt_tokens") or None,
        "completion_tokens": usage.get("completion_tokens") or None,
    }
    return text, sources, usage, record


async def _post_chat_message(
    db, *, task: Task, data: ChatMessageOutputData, text: str
) -> str:
    """Workspace-output: post the result as an assistant message in a workspace
    chat. Appends to the chat's active thread so it shows up immediately."""
    if task.workspace_id is None:
        raise TaskRunError(
            "This automation isn't in a workspace, so it can't post to a chat."
        )
    if not data.chat_item_id:
        raise TaskRunError("The send-message step has no chat selected.")
    picked = uuid.UUID(data.chat_item_id)
    # The picker's id is either a notebook chat *page* (a ``kind='chat'``
    # WorkspaceItem whose ``ref_id`` is the conversation) or a top-level
    # workspace chat, which is synthesised straight from a Conversation and has
    # no item row — so its id IS the conversation id. Resolve both.
    item = await db.get(WorkspaceItem, picked)
    conv: Conversation | None
    title: str | None
    if item is not None and item.kind == "chat":
        if item.workspace_id != task.workspace_id:
            raise TaskRunError(
                "The chat this automation posts to is in a different workspace."
            )
        conv = await db.get(Conversation, item.ref_id)
        title = item.title
    else:
        conv = await db.get(Conversation, picked)
        title = conv.title if conv is not None else None
    if conv is None or conv.workspace_id != task.workspace_id:
        raise TaskRunError(
            "The chat this automation posts to no longer exists in its workspace."
        )
    msg = Message(
        conversation_id=conv.id,
        parent_id=conv.active_leaf_message_id,
        role="assistant",
        content=text or "(empty automation result)",
    )
    db.add(msg)
    await db.flush()  # assign msg.id before pointing the thread leaf at it
    conv.active_leaf_message_id = msg.id
    await db.commit()
    return f'Posted to "{title or "chat"}".'


async def _resolve_workspace_and_folder(
    db, *, task: Task, folder_item_id: str | None
) -> tuple[Workspace, User, uuid.UUID | None]:
    """Shared setup for note/sheet outputs: the workspace, its owner (whose
    Drive backs notes), and the validated target-folder item id (or None)."""
    if task.workspace_id is None:
        raise TaskRunError(
            "This automation isn't in a workspace, so it can't create items."
        )
    ws = await db.get(Workspace, task.workspace_id)
    if ws is None:
        raise TaskRunError("This automation's workspace no longer exists.")
    owner = await db.get(User, ws.user_id)
    if owner is None:
        raise TaskRunError("The workspace owner is missing.")
    parent_id: uuid.UUID | None = None
    if folder_item_id:
        folder = await db.get(WorkspaceItem, uuid.UUID(folder_item_id))
        # Notebooks are the only grouping now (folders were removed), so the
        # picker that offered only folders was always empty (R-155).
        if folder is None or folder.kind not in ("folder", "container") or folder.workspace_id != ws.id:
            raise TaskRunError(
                "The folder this automation files into no longer exists in its "
                "workspace."
            )
        parent_id = folder.id
    return ws, owner, parent_id


async def _write_note(db, *, task: Task, data: NoteOutputData, text: str) -> str:
    """Workspace-output: create a new note from the Markdown result."""
    from app.files.document_build import markdown_to_doc_update
    from app.files.document_render import (
        extract_text_from_html,
        render_html_from_update,
    )
    from app.files.documents_router import create_blank_document
    from app.files.models import DocumentState
    from app.files.storage import absolute_path
    from app.workspaces.items_router import _next_position, _resolve_subfolder_id

    ws, owner, parent_id = await _resolve_workspace_and_folder(
        db, task=task, folder_item_id=data.folder_item_id
    )
    title = (data.title.strip() and _first_line_title(data.title.strip())) or (
        _first_line_title(text)
    )

    notes_folder_id = await _resolve_subfolder_id(db, ws, owner, "Notes")
    doc = await create_blank_document(
        db, owner_id=owner.id, folder_id=notes_folder_id, name=title
    )
    # Seed the Y.Doc so the note opens already populated, and mirror it onto the
    # HTML blob + content_text (preview / download / RAG) like a normal save.
    update = markdown_to_doc_update(text)
    ds = await db.get(DocumentState, doc.id)
    if ds is not None:
        ds.yjs_update = update
        ds.version = (ds.version or 0) + 1
    html = render_html_from_update(update)
    doc.content_text = extract_text_from_html(html) or None
    try:
        with open(absolute_path(doc.storage_path), "w", encoding="utf-8") as f:
            f.write(html)
        doc.size_bytes = len(html.encode("utf-8"))
    except OSError:
        logger.warning("note blob write failed", exc_info=True)

    pos = await _next_position(db, ws.id, parent_id)
    item = WorkspaceItem(
        workspace_id=ws.id,
        parent_id=parent_id,
        kind="note",
        ref_id=doc.id,
        title=title,
        position=pos,
        indexing_status="queued",
    )
    db.add(item)
    await db.commit()

    try:
        from app.workspaces.knowledge import index_note_for_workspace

        await index_note_for_workspace(ws.id, item.id)
    except Exception:  # noqa: BLE001 — indexing must never fail the run
        logger.warning("note index after creation failed", exc_info=True)
    return f'Created note "{title}".'


def _rows_from_text(text: str) -> list[list[str]]:
    """Best-effort parse of the upstream text into a grid of rows — a JSON array
    (of objects → header + values, of arrays, or of scalars), a Markdown table,
    or CSV/TSV lines."""
    t = text.strip()
    try:
        parsed = json.loads(t)
    except (json.JSONDecodeError, ValueError):
        parsed = None
    if isinstance(parsed, list) and parsed:
        if isinstance(parsed[0], dict):
            headers: list[str] = []
            for row in parsed:
                for k in row.keys():
                    if k not in headers:
                        headers.append(str(k))
            out = [headers]
            for row in parsed:
                out.append([_cell(row.get(h, "")) for h in headers])
            return out
        if isinstance(parsed[0], list):
            return [[_cell(c) for c in row] for row in parsed]
        return [[_cell(x)] for x in parsed]

    lines = [ln for ln in t.splitlines() if ln.strip()]
    # Markdown table (first couple of lines contain pipes).
    if len(lines) >= 2 and all("|" in ln for ln in lines[:2]):
        rows: list[list[str]] = []
        for ln in lines:
            if set(ln.strip()) <= set("|-: "):
                continue  # separator row
            rows.append([c.strip() for c in ln.strip().strip("|").split("|")])
        if rows:
            return rows
    # CSV / TSV.
    rows = []
    for ln in lines:
        sep = "\t" if "\t" in ln else ","
        rows.append([c.strip() for c in ln.split(sep)])
    return rows or [[t]]


def _cell(v) -> str:
    if isinstance(v, (dict, list)):
        return json.dumps(v, ensure_ascii=False)
    return str(v)


async def _write_sheet(db, *, task: Task, data: SheetOutputData, text: str) -> str:
    """Workspace-output: create a new spreadsheet from the result."""
    from app.workspaces.items_router import _next_position

    ws, _owner, parent_id = await _resolve_workspace_and_folder(
        db, task=task, folder_item_id=data.folder_item_id
    )
    title = (data.title.strip() and _first_line_title(data.title.strip())) or (
        _first_line_title(text)
    )
    rows = _rows_from_text(text)[:1000]  # cap runaway output
    celldata = [
        {"r": r, "c": c, "v": {"v": val, "m": val}}
        for r, row in enumerate(rows)
        for c, val in enumerate(row)
    ]
    ncols = max((len(r) for r in rows), default=1)
    workbook = [
        {
            "name": "Sheet1",
            "index": uuid.uuid4().hex,
            "order": 0,
            "status": 1,
            "row": max(len(rows) + 4, 24),
            "column": max(ncols + 2, 12),
            "celldata": celldata,
        }
    ]
    sheet = Spreadsheet(
        workspace_id=ws.id,
        title=title,
        data=workbook,
        content_text="\n".join("\t".join(r) for r in rows) or None,
    )
    from app.files.generated_kinds import GeneratedKind
    from app.files.office import add_with_shell

    await add_with_shell(db, sheet, kind=GeneratedKind.SHEET.value)  # assigns sheet.id
    pos = await _next_position(db, ws.id, parent_id)
    item = WorkspaceItem(
        workspace_id=ws.id,
        parent_id=parent_id,
        kind="sheet",
        ref_id=sheet.id,
        title=title,
        position=pos,
    )
    db.add(item)
    await db.commit()

    try:
        from app.workspaces.knowledge import index_sheet_for_workspace

        await index_sheet_for_workspace(ws.id, item.id)
    except Exception:  # noqa: BLE001 — indexing must never fail the run
        logger.warning("sheet index after creation failed", exc_info=True)
    return f'Created sheet "{title}" ({len(rows)} rows).'


async def _run_deep_research_node(
    node: FlowNode,
    ctx: dict[str, str],
    *,
    db,
    user: User,
    tz: str,
    now_local: str,
) -> tuple[str, list[dict], dict, dict]:
    """Compound step: search → fetch the top-N pages (concurrently) → synthesise
    a single cited report. Returns ``(text, sources, usage, record)``."""
    import asyncio

    import httpx
    import trafilatura

    from app.net.safe_fetch import UnsafeURLError, safe_fetch
    from app.search.providers import SearchError
    from app.search.service import (
        pick_search_provider,
        run_search_with_failover,
    )

    data = DeepResearchData.model_validate(node.data)
    query = (
        _interpolate(data.query, ctx).strip()
        if data.query.strip()
        else ctx.get("upstream_output", "").strip()
    )
    query = query[:400]
    if not query:
        raise TaskRunError(
            "The deep-research step has no query and no upstream text to research."
        )
    n = max(1, min(10, data.max_pages or 5))
    provider = await pick_search_provider(db, user)
    if provider is None:
        raise TaskRunError(
            "No web-search provider is configured — add one in Search settings."
        )
    try:
        results, _used = await run_search_with_failover(
            db, user, query, count=n, primary=provider
        )
    except SearchError as e:
        raise TaskRunError(f"Deep research search failed: {e}") from e
    if not results:
        raise TaskRunError(f'Deep research found no sources for "{query}".')

    async def _grab(r) -> tuple[object, str]:
        try:
            resp = await safe_fetch("GET", r.url)
            resp.raise_for_status()
            body = (trafilatura.extract(resp.text) or "").strip()
            return r, body[:2500]
        except (httpx.HTTPError, UnsafeURLError, ValueError, OSError):
            return r, ""  # unreachable page → fall back to its snippet

    grabbed = await asyncio.gather(*[_grab(r) for r in results])

    evidence_parts: list[str] = []
    sources: list[dict] = []
    for i, (r, body) in enumerate(grabbed, 1):
        sources.append({"title": r.title, "url": r.url, "snippet": r.snippet})
        text_for = body or (r.snippet or "").strip() or "(no readable text)"
        evidence_parts.append(f"[{i}] {r.title} — {r.url}\n{text_for}")
    evidence = "\n\n".join(evidence_parts)

    synth_provider, model_id = await _resolve_provider(
        uuid.UUID(data.provider_id) if data.provider_id else None,
        data.model_id,
        db,
    )
    system = _build_system_prompt(
        timezone=tz,
        use_web_search=False,
        now_local_iso=now_local,
        connector_names=None,
        output_kind="report",
    )
    prompt = (
        f"Research question: {query}\n\n"
        "Using ONLY the numbered sources below, write a thorough, well-organised "
        "report that answers the question. Cite sources inline as [1], [2], … "
        "matching their numbers. Note any disagreements or gaps between sources. "
        "Do not invent facts beyond what the sources support.\n\n"
        f"Sources:\n{evidence}"
    )
    text, synth_sources, usage = await _generate(
        provider=synth_provider,
        model_id=model_id,
        system=system,
        prompt=prompt,
        user=user,
        use_web_search=False,
        reasoning_effort=data.reasoning_effort,
        mcp_schemas=[],
        mcp_dispatch={},
        db=db,
    )
    record = {
        "node_id": node.id,
        "type": NodeType.DEEP_RESEARCH,
        "label": f"Deep research ({len(results)} sources)",
        "status": "success",
        "output": text,
        "prompt_tokens": usage.get("prompt_tokens") or None,
        "completion_tokens": usage.get("completion_tokens") or None,
    }
    return text, sources, usage, record


def _eval_condition(data: ConditionData, text: str, ctx: dict[str, str]) -> bool:
    """Evaluate a Condition node against the upstream text → True/False."""
    op = data.operator
    if op == "is_empty":
        return not text.strip()
    if op == "is_not_empty":
        return bool(text.strip())
    value = _interpolate(data.value, ctx)
    if op == "matches":
        try:
            flags = 0 if data.case_sensitive else re.IGNORECASE
            return re.search(value, text, flags) is not None
        except re.error:
            return False
    hay = text if data.case_sensitive else text.lower()
    needle = value if data.case_sensitive else value.lower()
    if op == "contains":
        return needle in hay
    if op == "not_contains":
        return needle not in hay
    if op == "equals":
        return hay.strip() == needle.strip()
    if op == "not_equals":
        return hay.strip() != needle.strip()
    return False


async def _run_router_node(
    node: FlowNode,
    *,
    db,
    user: User,
    upstream: str,
) -> tuple[str, dict, dict]:
    """Classify the upstream text into one of the router's categories.
    Returns ``(selected_handle_id, usage, record)``. Falls back to the first
    category when the model's answer matches none."""
    data = RouterData.model_validate(node.data)
    cats = data.categories
    if not cats:
        raise TaskRunError("A Router step has no categories to route to.")
    provider, model_id = await _resolve_provider(
        uuid.UUID(data.provider_id) if data.provider_id else None,
        data.model_id,
        db,
    )
    listing = "\n".join(
        f'- id "{c.id}": {c.name or c.id}'
        + (f" — {c.description}" if c.description else "")
        for c in cats
    )
    system = (
        "You are a routing classifier inside an automation. Read the input and "
        "choose the single category it best fits. Reply with ONLY that "
        "category's id — no quotes, no punctuation, no explanation."
    )
    prompt = (
        f"Categories:\n{listing}\n\nInput:\n{upstream or '(empty)'}\n\n"
        "The best category id is:"
    )
    text, _sources, usage = await _generate(
        provider=provider,
        model_id=model_id,
        system=system,
        prompt=prompt,
        user=user,
        use_web_search=False,
        reasoning_effort=data.reasoning_effort,
        mcp_schemas=[],
        mcp_dispatch={},
        db=db,
    )
    answer = text.strip().lower()
    picked = None
    for c in cats:
        cid = c.id.lower()
        if answer == cid or cid in answer or (c.name and c.name.lower() in answer):
            picked = c.id
            break
    if picked is None:
        picked = cats[0].id  # fall back to the first branch
    name = next((c.name for c in cats if c.id == picked), picked)
    record = {
        "node_id": node.id,
        "type": NodeType.ROUTER,
        "label": f"Route → {name or picked}",
        "status": "success",
        "output": picked,
        "prompt_tokens": usage.get("prompt_tokens") or None,
        "completion_tokens": usage.get("completion_tokens") or None,
    }
    return picked, usage, record


def _flow_timezone(graph: FlowGraph, task: Task) -> str:
    """The schedule trigger's timezone, falling back to the task's."""
    for n in graph.nodes:
        if n.type == NodeType.TRIGGER_SCHEDULE:
            try:
                return ScheduleTriggerData.model_validate(n.data).timezone
            except Exception:  # noqa: BLE001 - malformed data → task default
                break
    return task.timezone


# Control / flow nodes that pass their upstream through unchanged: an AI step
# feeding one of these still ultimately produces content for whatever lies on
# the far side (e.g. AI → Condition → Board card should shape a card). So when
# building successor kinds we look *through* these to the eventual sink types.
_PASSTHROUGH_TYPES = frozenset(
    {
        NodeType.CONDITION,
        NodeType.ROUTER,
        NodeType.MERGE,
        NodeType.DELAY,
    }
)


# Readable names for a node kind, used in run diagnostics ("waiting on a web
# search that didn't run"). Kept deliberately generic — the point is to orient
# the user, not to reproduce their custom label.
_NODE_KIND_NAMES = {
    NodeType.TRIGGER_SCHEDULE: "the schedule trigger",
    NodeType.TRIGGER_MANUAL: "the manual trigger",
    NodeType.TRIGGER_WEBHOOK: "the webhook trigger",
    NodeType.TRIGGER_EVENT: "the event trigger",
    NodeType.AI_PROMPT: "an AI step",
    NodeType.SUMMARISE: "a summarise step",
    NodeType.EXTRACT: "an extract step",
    NodeType.SEARCH_WEB: "a web search",
    NodeType.FETCH_PAGE: "a fetch-page step",
    NodeType.WORKSPACE_READ: "a workspace step",
    NodeType.HTTP_REQUEST: "an HTTP request",
    NodeType.MCP_ACTION: "a tool action",
    NodeType.DEEP_RESEARCH: "a deep-research step",
    NodeType.LOOP: "a loop",
    NodeType.MEMORY: "a memory step",
    NodeType.MERGE: "a merge",
    NodeType.DELAY: "a delay",
    NodeType.CONDITION: "a condition",
    NodeType.ROUTER: "a router",
}


def _friendly_node_name(node: FlowNode | None) -> str:
    """A short human name for a node kind, for run diagnostics."""
    if node is None:
        return ""
    return _NODE_KIND_NAMES.get(node.type, "a step")


# Per-node retry (A3). Transient API/model failures are the norm for network
# and LLM steps; re-running a whole flow to retry one step is the wrong answer.
# A node's ``retries`` (0..5) is read generically off ``node.data`` — the typed
# *Data models ignore the extra field, the freeform dict preserves it.
_MAX_NODE_RETRIES = 5


def _node_retries(node: FlowNode) -> int:
    """How many times to retry this node on error (0..5), from ``node.data``."""
    try:
        n = int((node.data or {}).get("retries") or 0)
    except (TypeError, ValueError):
        return 0
    return max(0, min(_MAX_NODE_RETRIES, n))


def _retry_backoff(attempt: int) -> float:
    """Exponential backoff between retries: 2s, 4s, 8s, 16s, capped at 30s."""
    return float(min(30, 2 ** max(1, attempt)))


# Rough per-node wall-clock budgets (seconds) used to size a flow's overall run
# timeout (A3). These are generous ceilings, not estimates of typical time — the
# point is that a big flow (a 50-item loop over a slow model, or deep research
# across several pages) shouldn't die at a fixed worker timeout while a tiny flow
# doesn't reserve hours it never needs.
_NODE_TIMEOUT_BUDGET = {
    NodeType.AI_PROMPT: 120,
    NodeType.SUMMARISE: 90,
    NodeType.EXTRACT: 90,
    NodeType.SEARCH_WEB: 45,
    NodeType.FETCH_PAGE: 45,
    NodeType.WORKSPACE_READ: 30,
    NodeType.HTTP_REQUEST: 45,
    NodeType.MCP_ACTION: 60,
    NodeType.DEEP_RESEARCH: 420,  # search + fetch top-N + cited synthesis
    NodeType.MEMORY: 5,
    NodeType.MERGE: 2,
    NodeType.CONDITION: 2,
    NodeType.ROUTER: 30,  # a router runs a classifier model
}
# Floor and ceiling for the computed run timeout. The ceiling stays below the
# worker's Arq job_timeout so the size-aware limit — with its clear message — is
# what trips first, not the blunt worker kill.
_RUN_TIMEOUT_FLOOR = 300
_RUN_TIMEOUT_CEILING = 3000


def _changes_things(node: FlowNode) -> bool:
    """Steps whose effect lands outside this run: anything but a GET, and
    any MCP tool."""
    if node.type == NodeType.MCP_ACTION:
        return True
    if node.type == NodeType.HTTP_REQUEST:
        return str((node.data or {}).get("method") or "GET").upper() != "GET"
    return False


def estimate_flow_timeout(graph: FlowGraph) -> int:
    """A size-aware wall-clock budget (seconds) for running ``graph``.

    Sums a generous per-node budget, charging loop bodies for their per-item cap
    and a delay for its full configured wait, then clamps to
    ``[_RUN_TIMEOUT_FLOOR, _RUN_TIMEOUT_CEILING]``. Not every node runs on every
    path (branches skip), so this is an upper bound — exactly what a timeout
    wants to be."""
    total = 60  # fixed overhead: session setup, graph load, final commit
    for n in graph.nodes:
        if n.type == NodeType.LOOP:
            try:
                d = LoopData.model_validate(n.data)
                items = max(1, min(int(d.max_items or 1), 50))
            except Exception:  # noqa: BLE001 — malformed → assume the cap
                items = 50
            total += 90 * items  # an AI body per item, capped
        elif n.type == NodeType.DELAY:
            try:
                total += min(int(DelayData.model_validate(n.data).seconds), 600)
            except Exception:  # noqa: BLE001
                total += 600
            total += _NODE_TIMEOUT_BUDGET.get(NodeType.DELAY, 2)
        else:
            total += _NODE_TIMEOUT_BUDGET.get(n.type, 30)
    return max(_RUN_TIMEOUT_FLOOR, min(total, _RUN_TIMEOUT_CEILING))


def _successor_types(graph: FlowGraph) -> dict[str, set[str]]:
    """node_id → the set of node types it eventually feeds into. Pass-through
    control nodes (Condition/Router/Merge/Delay) are traversed *through*, so a
    node's kinds reflect the real sinks on the far side, not the plumbing."""
    by_id = {n.id: n for n in graph.nodes}
    adj: dict[str, list[str]] = {}
    for e in graph.edges:
        if e.target in by_id:
            adj.setdefault(e.source, []).append(e.target)

    out: dict[str, set[str]] = {}
    for src, targets in adj.items():
        seen: set[str] = set()
        stack = list(targets)
        kinds: set[str] = set()
        while stack:
            tid = stack.pop()
            if tid in seen:
                continue
            seen.add(tid)
            tgt = by_id.get(tid)
            if tgt is None:
                continue
            kinds.add(tgt.type)
            # See past plumbing to the actual downstream sink.
            if tgt.type in _PASSTHROUGH_TYPES:
                stack.extend(adj.get(tid, ()))
        out[src] = kinds
    return out


async def run_graph_flow(
    *,
    task: Task,
    graph: FlowGraph,
    user: User,
    run_started_at: datetime,
    trigger_payload: str | None = None,
    trigger_meta: dict | None = None,
    db,
    stop_at: str | None = None,
    pinned: dict[str, str] | None = None,
    dry_run: bool = False,
    time_budget: float | None = None,
    execute_actions: bool = True,
) -> tuple[str, list[dict], dict, list[dict]]:
    """Execute a flow graph as a DAG → ``(report, sources, usage, node_runs)``.

    Nodes run in topological order. Each node's input is the merge of its
    predecessors' outputs (a single predecessor — the linear case — passes
    straight through, so Simple tasks and linear chains behave identically).
    A node's output is available downstream as ``{{node_<id>.output}}`` and, for
    the immediate next node, ``{{upstream_output}}``.

    Fan-out (a node feeding several downstream nodes) and multiple output sinks
    are supported. **Control nodes (Condition / Router) drive active-path
    execution**: a node runs only if at least one incoming edge is *active*, and
    an edge leaving a control node is active only via the handle that node
    selected. Everything downstream of an unselected branch is skipped. The run
    report is the text feeding an active ``output.report`` node if present, else
    the last processing node's output; each active action sink appends a note.
    """
    partial = stop_at is not None
    # A home automation (app/home/automations.py) ends at what it switched.
    home_id = getattr(task, "home_id", None)
    if not is_executable_graph(graph, require_output=not partial, needs_output=home_id is None):
        raise TaskRunError(
            "This flow can't run yet — it needs one trigger, no loops, and "
            "connected steps."
        )

    order = topological_order(graph)
    by_id = {n.id: n for n in graph.nodes}
    succ_types = _successor_types(graph)
    control_ids = {n.id for n in graph.nodes if n.type in CONTROL_TYPES}
    in_edges: dict[str, list] = {}
    for e in graph.edges:
        in_edges.setdefault(e.target, []).append(e)

    # "Run to here": only execute the target node and its ancestors.
    run_set = ancestors_of(graph, stop_at) if partial and stop_at in by_id else None
    pinned = pinned or {}

    tz = _flow_timezone(graph, task)
    # In the schedule's timezone, as the comment on the context promised —
    # it was UTC, so an 8 am Sydney run was dated yesterday at 21:00 (R-148).
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

    try:
        zone = ZoneInfo(tz) if tz else _tz.utc
    except (ZoneInfoNotFoundError, ValueError):
        zone = _tz.utc
    now_local = run_started_at.astimezone(zone).isoformat(timespec="minutes")

    outputs: dict[str, str] = {}  # node_id → text output (for {{node_x.output}})
    structured: dict[str, object] = {}  # node_id → parsed JSON (for {{...json.path}})
    inputs_by_node: dict[str, str] = {}  # node_id → merged input (for the inspector)
    active: set[str] = set()  # nodes that actually ran (on the taken path)
    selected: dict[str, set[str]] = {}  # control node_id → handles it fired
    sources: list[dict] = []
    usage = {"prompt_tokens": 0, "completion_tokens": 0, "cost_usd": None}
    node_runs: list[dict] = []
    ai_count = sum(1 for n in graph.nodes if n.type == NodeType.AI_PROMPT)
    ai_seen = 0
    ai_counted: set[str] = set()  # nodes already numbered (retry-safe)
    # Credentials vault (A1) — loaded lazily on the first HTTP node so
    # flows without one never touch the table.
    secrets_cache: dict[str, str] | None = None
    last_processing_output = ""  # fallback run report when there's no report node
    report_from_output: str | None = None  # an output.report node's input, if any
    action_notes: list[str] = []

    def _edge_active(e) -> bool:
        if e.source not in active:
            return False
        if e.source in control_ids:
            return (e.source_handle or "") in selected.get(e.source, set())
        return True

    def _accum_usage(u: dict) -> None:
        if u.get("prompt_tokens"):
            usage["prompt_tokens"] += u["prompt_tokens"]
        if u.get("completion_tokens"):
            usage["completion_tokens"] += u["completion_tokens"]
        if u.get("cost_usd") is not None:
            usage["cost_usd"] = (usage["cost_usd"] or 0.0) + u["cost_usd"]

    # Cooperative run deadline (A3): checked between nodes so a big flow's
    # cumulative time is bounded without cancelling a node mid-DB-query. Node
    # executors carry their own internal caps (hop limits, size caps), and the
    # worker job_timeout is the ultimate backstop for a single hung node.
    deadline = time.monotonic() + time_budget if time_budget else None

    for nid in order:
        node = by_id[nid]

        # "Run to here": ignore nodes that aren't the target or its ancestors.
        if run_set is not None and nid not in run_set:
            continue

        if deadline is not None and time.monotonic() > deadline:
            raise TaskRunError(
                f"Run stopped: it exceeded its {int(time_budget // 60)}-minute "
                "time budget. Split long loops or deep-research steps into "
                "separate automations, or lower a loop's item cap."
            )

        if node.type in TRIGGER_TYPES:
            active.add(nid)
            outputs[nid] = trigger_payload or ""
            structured[nid] = _try_json(trigger_payload or "")
            continue

        # Pinned (dev-time): use the frozen value instead of executing, so you
        # can iterate downstream without re-calling the model / MCP / search.
        if nid in pinned:
            active.add(nid)
            outputs[nid] = pinned[nid]
            structured[nid] = _try_json(pinned[nid])
            last_processing_output = pinned[nid]
            node_runs.append(
                {
                    "node_id": nid,
                    "type": node.type,
                    "label": "Pinned",
                    "status": "pinned",
                    "input": "\n\n".join(
                        outputs[e.source]
                        for e in in_edges.get(nid, [])
                        if outputs.get(e.source)
                    ),
                    "output": pinned[nid],
                }
            )
            continue

        # A node runs only if an incoming edge is active. All-inactive → skip
        # (and it stays inactive, so its own downstream skips too).
        node_in_edges = in_edges.get(nid, [])
        active_srcs = [e.source for e in node_in_edges if _edge_active(e)]
        skip_reason = ""
        # A Merge in "wait for all" mode requires *every* incoming branch to be
        # active — if any branch was skipped, the merge doesn't fire. This is a
        # classic footgun: everything downstream shows "Skipped" with no hint
        # why. When it happens we name the missing branch and say how to fix it.
        if node.type == NodeType.MERGE:
            try:
                _wait_all = MergeData.model_validate(node.data).mode == "all"
            except Exception:  # noqa: BLE001 — malformed → default to wait-all
                _wait_all = True
            if _wait_all and (
                not node_in_edges or len(active_srcs) != len(node_in_edges)
            ):
                missing = [
                    _friendly_node_name(by_id.get(e.source))
                    for e in node_in_edges
                    if not _edge_active(e)
                ]
                names = ", ".join(m for m in missing if m) or "an upstream branch"
                skip_reason = (
                    f"Waiting on {names}, which didn't run on this path. A "
                    "'wait for all' merge only fires when every incoming branch "
                    "is active — set this merge to 'any' if that branch is "
                    "expected to be skipped sometimes."
                )
                active_srcs = []  # force skip until all branches arrive
        if not active_srcs:
            outputs[nid] = ""
            node_runs.append(
                {
                    "node_id": nid,
                    "type": node.type,
                    "label": "Skipped (waiting on a branch)"
                    if skip_reason
                    else "Skipped",
                    "status": "skipped",
                    "output": skip_reason,
                }
            )
            continue
        active.add(nid)
        upstream = "\n\n".join(outputs[s] for s in active_srcs if outputs.get(s))
        inputs_by_node[nid] = upstream
        # Field access to the immediate upstream's JSON (single predecessor).
        upstream_struct = (
            structured.get(active_srcs[0]) if len(active_srcs) == 1 else None
        )
        ctx = _step_context(
            upstream=upstream,
            trigger_payload=trigger_payload or "",
            now_local=now_local,
            outputs=outputs,
            structured=structured,
            upstream_struct=upstream_struct,
        )
        # A webhook's (allow-listed) headers and query string (R-195).
        for part in ("headers", "query"):
            for k, v in ((trigger_meta or {}).get(part) or {}).items():
                ctx[f"trigger.{part}.{k}"] = str(v)

        # Test runs don't perform output side effects (no note/card/message
        # created) — they just report what *would* happen.
        if dry_run and node.type in OUTPUT_TYPES:
            outputs[nid] = upstream
            if node.type == NodeType.OUTPUT_REPORT:
                report_from_output = upstream
            node_runs.append(
                {
                    "node_id": nid,
                    "type": node.type,
                    "label": "Output (dry run)",
                    "status": "success",
                    "output": "(test run — nothing was created)",
                }
            )
            continue

        # Test runs don't perform actions elsewhere either — a POST/DELETE
        # or an MCP tool really happened on every "Run to here" (R-013) —
        # unless the person testing ticked "run actions for real".
        if dry_run and not execute_actions and _changes_things(node):
            outputs[nid] = upstream
            node_runs.append(
                {
                    "node_id": nid,
                    "type": node.type,
                    "label": f"{_friendly_node_name(node)} (skipped in test)",
                    "status": "success",
                    "output": (
                        "(test run — this step changes things elsewhere, so it "
                        "wasn't run. Tick “Run actions for real” to include it.)"
                    ),
                }
            )
            continue

        _retry_max = _node_retries(node)
        _retry_n = 0
        _runs_before = len(node_runs)
        _unres_token = _UNRESOLVED.set(set())
        while True:
            try:
                if node.type == NodeType.CONDITION:
                    data = ConditionData.model_validate(node.data)
                    # Test a specific value (e.g. {{json.status}}) or the whole upstream.
                    left = _interpolate(data.source, ctx) if data.source.strip() else upstream
                    result = _eval_condition(data, left, ctx)
                    selected[nid] = {"true" if result else "false"}
                    outputs[nid] = upstream  # pass the text through on the taken branch
                    node_runs.append(
                        {
                            "node_id": nid,
                            "type": NodeType.CONDITION,
                            "label": "Condition",
                            "status": "success",
                            "output": f"{data.operator} → {'true' if result else 'false'}",
                        }
                    )

                elif node.type == NodeType.ROUTER:
                    picked, router_usage, record = await _run_router_node(
                        node, db=db, user=user, upstream=upstream
                    )
                    _accum_usage(router_usage)
                    selected[nid] = {picked}
                    outputs[nid] = upstream
                    node_runs.append(record)

                elif node.type in (NodeType.HOME_STATE, NodeType.TIME_WINDOW) or node.type in HOME_ACTION_TYPES:
                    # A home automation's own steps and checks (app/home/flow_nodes.py).
                    from app.home import flow_nodes as _home

                    if home_id is None:
                        raise TaskRunError("Home steps only work in a home's own automations.")
                    try:
                        if node.type in HOME_ACTION_TYPES:
                            said = await _home.act(node, home_id=home_id, db=db, opens=task.home_opens or ())
                            outputs[nid] = said
                            last_processing_output = said
                        else:
                            result, said = await _home.check(node, home_id=home_id, db=db, now=run_started_at, tz_name=tz)
                            selected[nid] = {"true" if result else "false"}
                            outputs[nid] = upstream
                    except _home.StepFailed as _e:
                        raise TaskRunError(str(_e)) from _e
                    node_runs.append(
                        {
                            "node_id": nid,
                            "type": node.type,
                            "label": _node_label(node),
                            "status": "success",
                            "output": said,
                        }
                    )

                elif node.type == NodeType.MERGE:
                    data = MergeData.model_validate(node.data)
                    sep = {"blank": "\n\n", "newline": "\n", "space": " "}.get(
                        data.separator, "\n\n"
                    )
                    merged = sep.join(outputs[s] for s in active_srcs if outputs.get(s))
                    outputs[nid] = merged
                    last_processing_output = merged
                    node_runs.append(
                        {
                            "node_id": nid,
                            "type": NodeType.MERGE,
                            "label": f"Merge ({len(active_srcs)} branch"
                            + ("es" if len(active_srcs) != 1 else "")
                            + ")",
                            "status": "success",
                            "output": merged,
                        }
                    )

                elif node.type == NodeType.DELAY:
                    # A home automation may wait longer ("lights off after 20
                    # minutes"), and holds no database connection meanwhile.
                    _cap = _HOME_DELAY_CAP_SECONDS if home_id is not None else _DELAY_CAP_SECONDS
                    secs = max(0, min(_cap, DelayData.model_validate(node.data).seconds or 0))
                    # A test run doesn't wait — it would only eat its time limit.
                    if secs and not dry_run:
                        if home_id is not None:
                            await db.commit()
                        await asyncio.sleep(secs)
                    outputs[nid] = upstream  # pass the text through unchanged
                    node_runs.append(
                        {
                            "node_id": nid,
                            "type": NodeType.DELAY,
                            "label": f"Delay {secs}s",
                            "status": "success",
                            "output": f"Paused {secs}s.",
                        }
                    )

                elif node.type == NodeType.SEARCH_WEB:
                    text, node_sources, record = await _run_search_node(
                        node, ctx, db=db, user=user
                    )
                    sources.extend(node_sources)
                    node_runs.append(record)
                    outputs[nid] = text
                    # Structured: the hits, so downstream can loop / read fields.
                    structured[nid] = node_sources
                    last_processing_output = text

                elif node.type == NodeType.WORKSPACE_READ:
                    text, ws_struct, record = await _run_workspace_read_node(
                        node, ctx, db=db, task=task, user=user
                    )
                    node_runs.append(record)
                    outputs[nid] = text
                    structured[nid] = ws_struct
                    last_processing_output = text

                elif node.type == NodeType.FETCH_PAGE:
                    text, node_sources, fetch_struct, record = await _run_fetch_node(
                        node, ctx
                    )
                    sources.extend(node_sources)
                    node_runs.append(record)
                    outputs[nid] = text
                    structured[nid] = fetch_struct  # {url, text}
                    last_processing_output = text

                elif node.type == NodeType.HTTP_REQUEST:
                    if secrets_cache is None:
                        secrets_cache = await _load_secrets(db, task.user_id)
                    text, http_struct, record = await _run_http_node(
                        node, ctx, secrets=secrets_cache, user=user
                    )
                    node_runs.append(record)
                    outputs[nid] = text
                    structured[nid] = http_struct  # parsed JSON body (or None)
                    last_processing_output = text

                elif node.type == NodeType.MCP_ACTION:
                    text, mcp_struct, record = await _run_mcp_node(
                        node, ctx, db=db, user=user, workspace_id=task.workspace_id
                    )
                    node_runs.append(record)
                    outputs[nid] = text
                    structured[nid] = mcp_struct
                    last_processing_output = text

                elif node.type == NodeType.SUMMARISE:
                    text, node_sources, s_usage, record = await _run_summarise_node(
                        node, ctx, db=db, user=user, tz=tz, now_local=now_local
                    )
                    sources.extend(node_sources)
                    _accum_usage(s_usage)
                    node_runs.append(record)
                    outputs[nid] = text
                    last_processing_output = text

                elif node.type == NodeType.EXTRACT:
                    text, node_sources, e_usage, record = await _run_extract_node(
                        node, ctx, db=db, user=user, tz=tz, now_local=now_local
                    )
                    sources.extend(node_sources)
                    _accum_usage(e_usage)
                    node_runs.append(record)
                    outputs[nid] = text
                    last_processing_output = text

                elif node.type == NodeType.DEEP_RESEARCH:
                    text, node_sources, dr_usage, record = await _run_deep_research_node(
                        node, ctx, db=db, user=user, tz=tz, now_local=now_local
                    )
                    sources.extend(node_sources)
                    _accum_usage(dr_usage)
                    node_runs.append(record)
                    outputs[nid] = text
                    structured[nid] = {"report": text, "sources": node_sources}
                    last_processing_output = text

                elif node.type == NodeType.LOOP:
                    text, node_sources, loop_usage, record, loop_results = (
                        await _run_loop_node(
                            node,
                            ctx,
                            db=db,
                            user=user,
                            task=task,
                            tz=tz,
                            now_local=now_local,
                            upstream_struct=upstream_struct,
                        )
                    )
                    sources.extend(node_sources)
                    _accum_usage(loop_usage)
                    node_runs.append(record)
                    outputs[nid] = text
                    # Structured: the per-item results, so a later step can act on them.
                    structured[nid] = loop_results
                    last_processing_output = text

                elif node.type == NodeType.MEMORY:
                    text, record = await _run_memory_node(
                        node, ctx, db=db, task=task, now_local=now_local, dry_run=dry_run
                    )
                    node_runs.append(record)
                    outputs[nid] = text
                    last_processing_output = text

                elif node.type == NodeType.AI_PROMPT:
                    if nid not in ai_counted:
                        ai_counted.add(nid)
                        ai_seen += 1
                    data = AIPromptData.model_validate(node.data)
                    provider, model_id = await _resolve_provider(
                        uuid.UUID(data.provider_id) if data.provider_id else None,
                        data.model_id,
                        db,
                    )
                    schemas, dispatch, names = await _resolve_connectors_by_ids(
                        db,
                        user_id=task.user_id,
                        workspace_id=task.workspace_id,
                        connector_ids=[uuid.UUID(c) for c in data.connector_ids],
                    )
                    # Shape this step's output for what it feeds: a board card wants JSON,
                    # a report/note wants prose, anything else is an intermediate step.
                    downs = succ_types.get(nid, set())
                    if NodeType.OUTPUT_BOARD_CARD in downs:
                        output_kind = "board_card"
                    elif downs & OUTPUT_TYPES:
                        output_kind = "report"
                    else:
                        output_kind = "step"
                    system = _build_system_prompt(
                        timezone=tz,
                        use_web_search=data.use_web_search,
                        now_local_iso=now_local,
                        connector_names=names,
                        output_kind=output_kind,
                    )
                    # Blank prompt → default to consuming the upstream text, so an AI
                    # step dropped after a search/fetch "just works" without config.
                    prompt = _interpolate(data.prompt.strip() or "{{upstream_output}}", ctx)
                    text, node_sources, node_usage = await _generate(
                        provider=provider,
                        model_id=model_id,
                        system=system,
                        prompt=prompt,
                        user=user,
                        use_web_search=data.use_web_search,
                        reasoning_effort=data.reasoning_effort,
                        mcp_schemas=schemas,
                        mcp_dispatch=dispatch,
                        db=db,
                    )
                    sources.extend(node_sources)
                    _accum_usage(node_usage)
                    node_runs.append(
                        {
                            "node_id": nid,
                            "type": NodeType.AI_PROMPT,
                            "label": f"AI step {ai_seen}" if ai_count > 1 else "AI step",
                            "status": "success",
                            "output": text,
                            "prompt_tokens": node_usage.get("prompt_tokens") or None,
                            "completion_tokens": node_usage.get("completion_tokens") or None,
                        }
                    )
                    outputs[nid] = text
                    last_processing_output = text

                elif node.type == NodeType.OUTPUT_BOARD_CARD:
                    note = await _file_board_card(
                        db,
                        task=task,
                        data=BoardCardOutputData.model_validate(node.data),
                        text=upstream,
                    )
                    action_notes.append(note)
                    outputs[nid] = upstream
                    node_runs.append(
                        {
                            "node_id": nid,
                            "type": node.type,
                            "label": "Create card",
                            "status": "success",
                            "output": note,
                        }
                    )

                elif node.type == NodeType.OUTPUT_CHAT_MESSAGE:
                    note = await _post_chat_message(
                        db,
                        task=task,
                        data=ChatMessageOutputData.model_validate(node.data),
                        text=upstream,
                    )
                    action_notes.append(note)
                    outputs[nid] = upstream
                    node_runs.append(
                        {
                            "node_id": nid,
                            "type": node.type,
                            "label": "Send message",
                            "status": "success",
                            "output": note,
                        }
                    )

                elif node.type == NodeType.OUTPUT_NOTE:
                    note = await _write_note(
                        db,
                        task=task,
                        data=NoteOutputData.model_validate(node.data),
                        text=upstream,
                    )
                    action_notes.append(note)
                    outputs[nid] = upstream
                    node_runs.append(
                        {
                            "node_id": nid,
                            "type": node.type,
                            "label": "Create note",
                            "status": "success",
                            "output": note,
                        }
                    )

                elif node.type == NodeType.OUTPUT_SHEET:
                    note = await _write_sheet(
                        db,
                        task=task,
                        data=SheetOutputData.model_validate(node.data),
                        text=upstream,
                    )
                    action_notes.append(note)
                    outputs[nid] = upstream
                    node_runs.append(
                        {
                            "node_id": nid,
                            "type": node.type,
                            "label": "Create sheet",
                            "status": "success",
                            "output": note,
                        }
                    )

                else:  # NodeType.OUTPUT_REPORT
                    report_from_output = upstream
                    outputs[nid] = upstream
                    node_runs.append(
                        {
                            "node_id": nid,
                            "type": node.type,
                            "label": "Report",
                            "status": "success",
                            "output": "Saved as the run report.",
                        }
                    )
            except Exception as _exc:  # noqa: BLE001 — retry / on_error
                _retry_n += 1
                if _retry_n <= _retry_max:
                    await asyncio.sleep(_retry_backoff(_retry_n))
                    structured.pop(nid, None)  # drop any partial state
                    continue  # retry this node
                # One lamp that won't answer doesn't stop the rest of a home
                # automation: its steps carry on unless told otherwise.
                _carry_on = (node.data or {}).get("on_error") == "continue" or (
                    home_id is not None and node.type in HOME_ACTION_TYPES and (node.data or {}).get("on_error") != "stop"
                )
                if not _carry_on:
                    # Fail fast — but keep what ran: the steps before this
                    # one (some may have filed cards or posted messages), the
                    # tokens spent, and which step broke. A failed run used
                    # to keep nothing at all (R-146).
                    label = _node_label(node)
                    msg = (
                        str(_exc)
                        if isinstance(_exc, (TaskRunError, _ProviderError))
                        else f"Unexpected error: {type(_exc).__name__}: {str(_exc)[:300]}"
                    )
                    node_runs.append(
                        {
                            "node_id": nid,
                            "type": node.type,
                            "label": label,
                            "status": "error",
                            "input": upstream,
                            "output": msg[:1000],
                        }
                    )
                    for r in node_runs:
                        if "input" not in r:
                            r["input"] = inputs_by_node.get(r["node_id"], "")
                    _UNRESOLVED.reset(_unres_token)
                    raise FlowFailed(
                        f"{label} failed: {msg}",
                        node_runs=node_runs,
                        usage=usage,
                        node_id=nid,
                    ) from _exc
                outputs[nid] = ""
                structured[nid] = None
                _tail = (
                    f" after {_retry_max} "
                    f"retr{'y' if _retry_max == 1 else 'ies'}"
                    if _retry_max
                    else ""
                )
                node_runs.append(
                    {
                        "node_id": nid,
                        "type": node.type,
                        "label": "Error (continued)",
                        "status": "error",
                        "input": upstream,
                        "output": str(_exc)[:500] if home_id is not None else f"Failed{_tail}: {str(_exc)[:500]}",
                    }
                )
            break

        _unres = _UNRESOLVED.get() or set()
        _UNRESOLVED.reset(_unres_token)
        if _unres:
            for r in node_runs[_runs_before:]:
                if r.get("node_id") == nid:
                    r["unresolved"] = sorted(_unres)[:20]

        # Expose this node's JSON (if it emitted any) for downstream field refs.
        # Nodes with explicit structure (search/fetch/deep/loop) set it above.
        if nid not in structured:
            structured[nid] = _try_json(outputs.get(nid, ""))

    # The run's report: the text feeding a report node if there is one, else the
    # last processing node's output. Action sinks append their one-line notes.
    report = (
        report_from_output
        if report_from_output is not None
        else last_processing_output
    )
    for note in action_notes:
        report = f"{report}\n\n---\n\n*{note}*"

    # Attach each executed node's input to its record (for the inspector's
    # "what this step received" panel). Pinned/skip records set their own.
    for r in node_runs:
        if "input" not in r:
            r["input"] = inputs_by_node.get(r["node_id"], "")

    # De-dup sources by URL across the whole graph, preserving order.
    seen: set[str] = set()
    deduped: list[dict] = []
    for s in sources:
        url = s.get("url")
        if url and url in seen:
            continue
        if url:
            seen.add(url)
        deduped.append(s)

    return report, deduped, usage, node_runs


from app.models_config.provider import ProviderError as _ProviderError  # noqa: E402

class FlowFailed(TaskRunError):
    """A step failed and stopped the flow. Carries what had run so far."""

    def __init__(self, message: str, *, node_runs: list[dict], usage: dict, node_id: str):
        super().__init__(message)
        self.node_runs = node_runs
        self.usage = usage
        self.node_id = node_id


_NODE_LABELS = {
    "ai.prompt": "AI step",
    "ai.summarise": "Summarise",
    "ai.extract": "Extract",
    "search.web": "Web search",
    "fetch.page": "Fetch page",
    "http.request": "HTTP request",
    "mcp.action": "Connector action",
    "research.deep": "Deep research",
    "loop.foreach": "Loop",
    "memory.store": "Memory",
    "flow.merge": "Merge",
    "flow.delay": "Delay",
    "control.condition": "Condition",
    "control.router": "Router",
    "output.report": "Report",
    "output.board_card": "Create card",
    "output.chat_message": "Post to chat",
    "output.note": "Write note",
    "output.sheet": "Add to sheet",
    "home.device": "Device",
    "home.lights": "Room lights",
    "home.music": "Music",
    "control.home_state": "Device check",
    "control.time": "Time check",
}


def _node_label(node) -> str:
    custom = str((node.data or {}).get("label") or "").strip()
    if custom:
        return custom[:80]
    t = str(getattr(node.type, "value", node.type))
    return _NODE_LABELS.get(t, t.split(".")[-1].replace("_", " ").capitalize())


__all__ = ["run_graph_flow", "_interpolate", "FlowFailed"]
