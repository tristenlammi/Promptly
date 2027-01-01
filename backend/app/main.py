"""Promptly — FastAPI application entrypoint."""
from __future__ import annotations

import asyncio
import gc
import logging
import traceback
from contextlib import asynccontextmanager

import httpx
from fastapi import Depends, FastAPI, Request
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.config import InsecureProductionConfig, get_settings
from app.cors_dynamic import DynamicCORSMiddleware
from app.database import engine
from app.logging_setup import (
    RequestContextMiddleware,
    configure_logging,
    get_request_id,
    get_user_id,
    route_label,
)
from app.observability.capture import (
    CapturedError,
    capture_error,
    install_error_capture,
)
from app.chat.stream_runner import flush_in_flight
from app.chat.temporary_sweeper import start_sweeper
from app.files.chat_upload_sweeper import start_chat_upload_sweeper
from app.chat.semantic_index import start_semantic_indexer
from app.tasks.scheduler import start_scheduler
from app.tasks.stale_run_reaper import start_stale_run_reaper
from app.redis_client import close_redis, redis

# Configure the JSON logger + in-memory ring buffer *before* any other
# import emits a log line, so structured output is consistent from the
# very first message.
configure_logging()
logger = logging.getLogger("promptly")

settings = get_settings()

# ----------------------------------------------------------------
# Boot-time safety checks (fail-fast).
#
# Run at module import time so a misconfigured deployment can't even
# start uvicorn. The list is deliberately small now that DOMAIN /
# CORS / cookies are wizard-driven — only things that genuinely have
# to be set before the first HTTP request can be served (i.e. a
# strong SECRET_KEY) belong here. Everything else surfaces in the
# setup wizard as a warning the operator can act on with a click.
# ----------------------------------------------------------------
_config_errors = settings.validate_boot_safety()
if _config_errors:
    msg = "Refusing to start with insecure configuration:\n  - " + "\n  - ".join(
        _config_errors
    )
    logger.critical(msg)
    raise InsecureProductionConfig(msg)


@asynccontextmanager
async def lifespan(_: FastAPI):
    logger.info(
        "Promptly backend starting up (debug=%s, domain=%s)",
        settings.DEBUG,
        settings.DOMAIN,
    )
    # Phase Z1 — start the temporary-chat sweeper. Hard-deletes any
    # conversation past its ``expires_at`` so the DB doesn't accumulate
    # ephemeral / 1-hour rows forever. The listing endpoint already
    # lazy-filters expired rows so the sweeper interval is purely a
    # housekeeping concern.
    sweeper_task = start_sweeper()
    # Phase 1 (v2) — start the scheduled-tasks runner. Polls for due
    # automations every minute and dispatches headless runs.
    scheduler_task = start_scheduler()
    # A home automation runs in this process (it's where a home's box is
    # connected), so one that was mid-run when the server stopped is over.
    from app.home.automations import close_interrupted

    await close_interrupted()
    # A booking lives in this process too: one that was open says that it was cut short.
    from app.booking.service import close_interrupted as close_bookings

    await close_bookings()
    # The settings of the bridges to other chat apps, before they start.
    from app.bridges.setup import write_config as write_bridge_config

    write_bridge_config()
    # What people write to other chat apps, in order (app/bridges/outbound.py).
    from app.bridges.outbound import start as start_bridge_lines

    bridge_lines = start_bridge_lines()
    # The Home Assistant each home is connected to (app/home/connection.py).
    from app.home import connection as home_connection

    await home_connection.start_all()
    # Study answers that were being marked when the server stopped.
    from app.background import spawn as _spawn
    from app.study.service import resume_marking

    _spawn(resume_marking(), name="study-resume-marking")
    # Phase 7 (v2) — start the semantic conversation indexer. Continuously
    # embeds messages lacking an up-to-date vector so the search palette
    # can blend keyword + meaning-based recall. No-op when embeddings
    # aren't configured.
    indexer_task = start_semantic_indexer()
    # WP-5.1 — Ask your Drive: indexes opted-in people's files in the
    # background (no-op until someone turns it on and an embedder exists).
    from app.files.drive_index import start_drive_indexer

    drive_indexer_task = start_drive_indexer()
    # Item Store: reminders an item asked for, and each kind's periodic job.
    from app.items.loops import start_item_loops

    item_loops_task = start_item_loops()
    # Calendar reminders (app/calendars/loops.py).
    from app.calendars.loops import start_calendar_loops

    calendar_loops_task = start_calendar_loops()
    # The one morning summary push (app/today/push.py).
    from app.today.push import start_today_loops

    today_loops_task = start_today_loops()
    # Held pushes: quiet hours ending and the daily summary (app/notifications/loops.py).
    from app.notifications.loops import start_notification_loops

    notification_loops_task = start_notification_loops()
    # Passwords: expired Sends and requests, Trash past 30 days (app/passwords/service.py).
    from app.passwords.service import start_password_loops

    password_loops_task = start_password_loops()
    # Hourly retry of anything queued or failed for the embedder (R-321).
    from app.custom_models.backfill import start_embedding_reconciler

    reconcile_task = start_embedding_reconciler()
    # D4 — backstop sweeper that trashes Chat Uploads files no live
    # message still references (the delete-conversation hook covers the
    # common case in real time; this catches edits / stragglers).
    chat_upload_sweeper_task = start_chat_upload_sweeper()
    # Fail automation runs whose worker died mid-flight. Without this a
    # single orphaned row permanently blocks its schedule (see the
    # module docstring) with no error surfaced anywhere.
    stale_run_reaper_task = start_stale_run_reaper()
    # Measures how late the event loop wakes — blocking work shows up in
    # Admin ▸ Console instead of as a mystery freeze.
    from app.observability.metrics import start_loop_lag_sampler

    loop_lag_task = start_loop_lag_sampler()
    # Porch: today's birthday pushes, once a day per person (app/porch/push.py).
    from app.porch.push import start_porch_loops

    porch_loops_task = start_porch_loops()
    # Voice Phase 2 — the Wyoming listener, so Home Assistant satellites
    # can run this instance's commands. Off unless explicitly enabled;
    # start_wyoming() logs its own reason when it declines. Imported here
    # rather than at module scope so the optional dependency behind it
    # can't affect boot for the majority who never turn it on.
    from app.wyoming_bridge.startup import start_wyoming, stop_wyoming

    await start_wyoming()
    # Indexing a restart interrupted goes back in the queue (R-178).
    try:
        from app.custom_models.backfill import recover_interrupted_indexing

        await recover_interrupted_indexing()
    except Exception:  # noqa: BLE001
        logger.exception("Couldn't recover interrupted indexing")
    # Say loudly if stored secrets no longer decrypt (SECRET_KEY changed),
    # and move any under SECRET_KEY_PREVIOUS onto the current key (R-138).
    # Never blocks boot.
    try:
        from app.auth.key_check import check_stored_secrets

        await check_stored_secrets()
    except Exception:  # noqa: BLE001 — a fresh database, a missing table…
        logger.exception("Stored-secret check didn't run")
    try:
        # What starting up made (over a million objects: the code, its tables, the
        # food list) stays for good. Python's full clean-up walked through all of
        # it now and then, and every request waited half a second.
        gc.collect()
        gc.freeze()
        yield
    finally:
        logger.info("Promptly backend shutting down")
        # Save whatever in-flight replies have generated so far, before
        # anything else is torn down — this needs a live event loop and a
        # working DB pool. Every restart used to silently destroy them.
        try:
            await flush_in_flight()
        except Exception:  # noqa: BLE001 — never block shutdown
            logger.exception("Error while flushing in-flight streams")
        await stop_wyoming()
        await home_connection.stop_all()
        for bg in (
            sweeper_task,
            scheduler_task,
            indexer_task,
            drive_indexer_task,
            item_loops_task,
            calendar_loops_task,
            today_loops_task,
            notification_loops_task,
            password_loops_task,
            reconcile_task,
            chat_upload_sweeper_task,
            stale_run_reaper_task,
            loop_lag_task,
            porch_loops_task,
            *bridge_lines,
        ):
            bg.cancel()
            try:
                await bg
            except (asyncio.CancelledError, Exception):
                pass
        # Usage the loops above were still writing down in the background is not lost.
        try:
            from app.billing.ledger import drain as drain_usage

            await asyncio.wait_for(drain_usage(), timeout=10)
        except (asyncio.TimeoutError, Exception):  # noqa: BLE001 — never block shutdown
            logger.exception("Usage still being written down at shutdown was not all saved")
        await close_redis()


# Docs are gated on DEBUG. In production they 404 because the full
# OpenAPI surface is reconnaissance gold — anyone past auth can already
# discover endpoints by using the app, so we don't owe outsiders a map.
_docs_url = "/api/docs" if settings.DEBUG else None
_redoc_url = "/api/redoc" if settings.DEBUG else None
_openapi_url = "/api/openapi.json" if settings.DEBUG else None

from app.rate_limit import blanket_rate_limit

app = FastAPI(
    title="Promptly API",
    description="Backend API for the Promptly self-hosted AI chat interface.",
    version="0.1.0",
    lifespan=lifespan,
    docs_url=_docs_url,
    redoc_url=_redoc_url,
    openapi_url=_openapi_url,
    # App-wide coarse per-IP rate limit (safety net). Per-route limiters
    # (login/refresh/MFA) still stack on top. Health + internal traffic are
    # exempt inside the dependency.
    dependencies=[Depends(blanket_rate_limit)],
)


# Once the app object exists, install the logging-handler ingestion path
# so any ``logger.error`` / ``logger.exception`` call from anywhere
# (including background tasks not bound to a Request) lands in the
# error_events table.
install_error_capture()


def _request_user_id(request: Request) -> str | None:
    """Whose request failed. The user id is bound in the route's own context,
    which this handler (outside the middleware stack) doesn't see; the user
    id is also left on ``request.state`` by ``get_current_user``."""
    uid = getattr(request.state, "user_id", None)
    return str(uid) if uid else None


@app.exception_handler(Exception)
async def _capture_unhandled_error(request: Request, exc: Exception) -> JSONResponse:
    """Persist 500-class errors before the framework hides them.

    FastAPI's default handler swallows the traceback into a 500 with no
    body and only logs to the access stream — fine for the user
    (don't leak internals) but useless for the operator. We persist
    one ``error_events`` row with the full stack and request context
    here, then return the same minimal body the user would have got.
    """
    stack = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
    capture_error(
        CapturedError(
            level="ERROR",
            logger_name="promptly.unhandled",
            message=f"{type(exc).__name__}: {exc}",
            exception_class=type(exc).__name__,
            stack=stack,
            # The route template, never the raw path (admin privacy AP1).
            route=route_label(request),
            method=request.method,
            status_code=500,
            request_id=get_request_id(),
            user_id=get_user_id() or _request_user_id(request),
            extra=None,
        )
    )
    # Mirror what the framework would have returned by default —
    # generic 500 with no leaked internals.
    logger.exception("Unhandled exception in request handler")
    return JSONResponse(
        {"detail": "Internal Server Error"},
        status_code=500,
        headers={"X-Request-ID": get_request_id() or ""},
    )

# Optional Host-header allowlist. Off unless the operator sets
# ``TRUSTED_HOSTS`` (the reverse proxy is the primary Host guard). When on,
# we always also permit loopback + the internal ``backend`` service name so
# docker healthchecks and inter-container calls (collab→backend snapshot)
# aren't rejected.
_trusted_hosts = settings.trusted_hosts_list
if _trusted_hosts:
    from starlette.middleware.trustedhost import TrustedHostMiddleware

    app.add_middleware(
        TrustedHostMiddleware,
        allowed_hosts=[*_trusted_hosts, "localhost", "127.0.0.1", "backend"],
    )

# Request-context middleware first so the request id and route are
# bound in contextvars before CORS / auth start logging.
app.add_middleware(RequestContextMiddleware)

app.add_middleware(
    DynamicCORSMiddleware,
    # Origins resolve dynamically per request from a combination of
    # always-allowed localhost defaults, the legacy ``ALLOWED_ORIGINS``
    # env var, and the DB-stored ``app_settings.public_origins`` set
    # by the first-run wizard / Settings, This Promptly, Address and email. See
    # ``app.cors_dynamic`` for the resolution order. No wildcards
    # anywhere — wildcard + credentials is browser-rejected and would
    # mask real config bugs.
    allow_credentials=True,
    # Explicit method list rather than "*". Anything new we add must be
    # mentioned here, which is a useful forcing function when reviewing
    # state-changing endpoints.
    allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "X-Requested-With"],
    expose_headers=["Content-Disposition"],
)

# Outermost: requests from the containers that run untrusted input (the
# Office converter) never reach any route (security review M1).
from app.isolated_peers import IsolatedPeerMiddleware  # noqa: E402

app.add_middleware(IsolatedPeerMiddleware)


async def _check_postgres() -> dict:
    """Round-trip a trivial ``SELECT 1`` against the configured database.

    Sub-second timeout keeps a wedged Postgres from holding the health
    response open for the full asyncpg default. Returns ``{ok: bool,
    error: str | None}`` so the response body can show *which* dependency
    is unhealthy without the operator having to read the logs.
    """
    try:
        async with asyncio.timeout(1.5):
            async with engine.connect() as conn:
                await conn.execute(text("SELECT 1"))
        return {"ok": True, "error": None}
    except Exception as exc:  # noqa: BLE001 — health probe must never raise
        return {"ok": False, "error": str(exc)[:200]}


async def _check_redis() -> dict:
    """``PING`` Redis with a 1-second cap."""
    try:
        async with asyncio.timeout(1.0):
            pong = await redis.ping()
        return {"ok": bool(pong), "error": None}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc)[:200]}


async def _check_searxng() -> dict:
    """HEAD against the SearXNG root URL.

    SearXNG doesn't expose a dedicated ``/healthz`` so we settle for
    "responds to a request at all". A 405 (HEAD not supported by the
    Flask app) is still proof of life and we accept it. Marked
    ``ok=True`` with a note for the rare provider that returns 4xx on
    HEAD; only network errors / timeouts mark unhealthy.
    """
    url = settings.SEARXNG_URL.rstrip("/") + "/"
    try:
        async with asyncio.timeout(2.0):
            async with httpx.AsyncClient(follow_redirects=False) as client:
                resp = await client.head(url)
        return {
            "ok": True,
            "error": None,
            "status": resp.status_code,
        }
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc)[:200]}


@app.get("/api/health", tags=["health"])
async def health() -> JSONResponse:
    """Deep health probe.

    Pings every infrastructure dependency in parallel with a sub-second
    cap each so the worst case latency is bounded. Returns ``200`` only
    when everything is green; anything red flips to ``503`` so an uptime
    monitor or container orchestrator can react. The body always lists
    per-component status so the operator can see at a glance which
    dependency is broken without tailing logs.
    """
    checks = [_check_postgres(), _check_redis()]
    # Search is optional (install.sh --no-search / --minimal skips the
    # SearXNG container entirely) — only gate health on it when the
    # deployment actually ships it.
    if settings.SEARXNG_ENABLED:
        checks.append(_check_searxng())
    results = await asyncio.gather(*checks)
    components = {"postgres": results[0], "redis": results[1]}
    if settings.SEARXNG_ENABLED:
        components["searxng"] = results[2]
    overall_ok = all(c["ok"] for c in components.values())
    # This endpoint is PUBLIC (unauthenticated — docker/orchestrators probe
    # it). Expose only the up/down boolean per component; the raw ``error``
    # strings are withheld because they can carry internal detail (DSN
    # fragments, hostnames). Operators get the full errors from the logs /
    # admin observability surface, not from an anonymous probe.
    public_components = {name: {"ok": bool(c["ok"])} for name, c in components.items()}
    body = {
        "status": "ok" if overall_ok else "degraded",
        "service": "promptly-backend",
        "components": public_components,
    }
    return JSONResponse(body, status_code=200 if overall_ok else 503)


@app.get("/api/health/live", tags=["health"])
async def health_live() -> JSONResponse:
    """Liveness for the container healthcheck: the process is up and can
    reach its database. Unlike ``/api/health`` it doesn't fail on optional
    dependencies — a SearXNG hiccup used to mark the backend unhealthy, so
    anything waiting on a healthy backend (the worker, update scripts)
    stalled for no reason (R-245)."""
    pg = await _check_postgres()
    ok = bool(pg["ok"])
    return JSONResponse(
        {"status": "ok" if ok else "down", "service": "promptly-backend"},
        status_code=200 if ok else 503,
    )


# ---- Router registration ----
from app.admin.router import router as admin_router  # noqa: E402
from app.app_settings.router import router as app_settings_router  # noqa: E402
from app.app_settings.public_router import (  # noqa: E402
    router as workspace_defaults_router,
)
from app.auth.router import router as auth_router  # noqa: E402
from app.workspaces.shares import invite_router as workspace_invite_router  # noqa: E402
from app.workspaces.shares import router as workspace_shares_router  # noqa: E402
from app.workspaces.router import router as workspaces_router  # noqa: E402
from app.workspaces.items_router import router as workspace_items_router  # noqa: E402
from app.workspaces.drive_router import router as workspace_drive_router  # noqa: E402
from app.workspaces.canvas_router import router as workspace_canvas_router  # noqa: E402
from app.workspaces.ask_router import router as workspace_ask_router  # noqa: E402
from app.workspaces.ask_router import global_search_router as workspace_global_search_router  # noqa: E402
from app.workspaces.overview_router import router as workspace_overview_router  # noqa: E402
from app.workspaces.tasks_router import router as workspace_tasks_router  # noqa: E402
from app.workspaces.comments_router import router as workspace_comments_router  # noqa: E402
from app.workspaces.discussions_router import (  # noqa: E402
    router as workspace_discussions_router,
)
from app.workspaces.meetings_router import router as workspace_meetings_router  # noqa: E402
from app.workspaces.export_router import router as workspace_export_router  # noqa: E402
from app.secrets.router import router as secrets_router  # noqa: E402
from app.mcp.router import router as mcp_admin_router  # noqa: E402
from app.mcp.workspace_router import router as mcp_workspace_router  # noqa: E402
from app.groups.router import router as groups_admin_router  # noqa: E402
from app.chat.router import router as chat_router  # noqa: E402
from app.chat.folders_router import router as chat_folders_router  # noqa: E402
from app.chat.proposals_router import router as proposals_router  # noqa: E402
from app.chat.approvals_router import router as approvals_router  # noqa: E402
from app.chat.ask_router import router as ask_router  # noqa: E402
from app.chat.connectors_router import router as chat_connectors_router  # noqa: E402
from app.tasks.hooks_router import router as hooks_router  # noqa: E402
from app.custom_models.router import router as custom_models_router  # noqa: E402
from app.files.doc_comments_router import router as doc_comments_router  # noqa: E402
from app.files.documents_router import router as documents_router  # noqa: E402
from app.files.documents_router import internal_router as documents_internal_router  # noqa: E402
from app.files.office_router import router as office_router  # noqa: E402
from app.files.editor_ai import router as editor_ai_router  # noqa: E402
from app.files.versions_router import router as versions_router  # noqa: E402
from app.files.pdf_editor_router import router as pdf_editor_router  # noqa: E402
from app.files.pdf_router import router as pdf_router  # noqa: E402
from app.files.shell_router import router as files_shell_router  # noqa: E402
from app.files.links_router import router as links_router  # noqa: E402
from app.files.router import router as files_router  # noqa: E402
from app.files.share_router import router as file_share_router  # noqa: E402
from app.local_models.router import router as local_models_router  # noqa: E402
from app.billing.prices_router import router as billing_prices_router  # noqa: E402
from app.billing.router import router as billing_router  # noqa: E402
from app.research.router import router as research_router  # noqa: E402
from app.mfa.router import router as mfa_router  # noqa: E402
from app.feedback.router import admin_router as feedback_admin_router  # noqa: E402
from app.feedback.router import router as feedback_router  # noqa: E402
from app.models_config.router import router as models_router  # noqa: E402
from app.notifications.router import router as notifications_router  # noqa: E402
from app.search.router import router as search_router  # noqa: E402
from app.commands.router import router as commands_router  # noqa: E402
from app.memory.router import router as memory_router  # noqa: E402
from app.tasks.router import router as tasks_router  # noqa: E402
from app.voice.router import router as voice_router  # noqa: E402

app.include_router(auth_router, prefix="/api/auth", tags=["auth"])
app.include_router(mfa_router, prefix="/api/auth/mfa", tags=["mfa"])
app.include_router(admin_router, prefix="/api/admin", tags=["admin"])
from app.admin.setup_router import router as admin_setup_router  # noqa: E402

app.include_router(admin_setup_router, prefix="/api/admin/setup", tags=["admin"])
from app.backups.router import router as backups_router  # noqa: E402

app.include_router(backups_router, prefix="/api/admin", tags=["admin"])
from app.files.storage_admin_router import router as storage_admin_router  # noqa: E402

app.include_router(storage_admin_router, prefix="/api/admin", tags=["admin"])
app.include_router(
    app_settings_router, prefix="/api/admin/app-settings", tags=["admin"]
)
# Non-admin read of the workspace-wide model defaults — every
# authenticated user needs to see this so the chat picker can
# initialise to the admin's default for users who haven't picked
# a personal preference yet.
app.include_router(
    workspace_defaults_router,
    prefix="/api/workspace-defaults",
    tags=["workspace-defaults"],
)
# Personal chat folders (0148) — registered before the main chat router so
# ``/api/chat/folders`` resolves to the folder CRUD, not a conversation path.
app.include_router(
    chat_folders_router, prefix="/api/chat/folders", tags=["chat-folders"]
)
app.include_router(chat_router, prefix="/api/chat", tags=["chat"])
app.include_router(approvals_router, prefix="/api/chat", tags=["chat"])
app.include_router(ask_router, prefix="/api/chat", tags=["chat"])
app.include_router(chat_connectors_router, prefix="/api/chat", tags=["chat"])
# Workspace write-back proposals (Batch 4.1) — conversation-scoped, so
# they live under the chat prefix.
app.include_router(
    proposals_router, prefix="/api/chat", tags=["workspace-proposals"]
)
# Inbound automation webhooks (0136) — the per-task random secret in the
# path is the credential; see hooks_router for the safety model.
app.include_router(hooks_router, prefix="/api/hooks", tags=["hooks"])
# In-app feedback: kept on this server for its admins (Settings, This Promptly, Feedback).
app.include_router(feedback_router, prefix="/api/feedback", tags=["feedback"])
app.include_router(feedback_admin_router, prefix="/api/admin/feedback", tags=["feedback"])
app.include_router(
    workspaces_router, prefix="/api/workspaces", tags=["workspaces"]
)
# Navigator tree (folders / notes / move / delete) — same prefix; the
# /tree and /items paths don't collide with the core workspaces CRUD.
app.include_router(
    workspace_items_router, prefix="/api/workspaces", tags=["workspaces"]
)
# Workspace Drive (Phases 6-7) — /drive paths under the same prefix.
app.include_router(
    workspace_drive_router, prefix="/api/workspaces", tags=["workspaces"]
)
# Canvas collab tokens + text sync (creation goes through the items router).
app.include_router(
    workspace_canvas_router, prefix="/api/canvas", tags=["workspaces"]
)
# Ask-this-workspace grounded Q&A (POST /api/workspaces/{wid}/ask).
app.include_router(
    workspace_ask_router, prefix="/api/workspaces", tags=["workspaces"]
)
# Workspace overview home (counts + tasks rollup + recent).
app.include_router(
    workspace_overview_router, prefix="/api/workspaces", tags=["workspaces"]
)
# Workspace task list (first-class, project-level to-dos).
app.include_router(
    workspace_tasks_router, prefix="/api/workspaces", tags=["workspaces"]
)
# Workspace item comments (collaboration discussion threads).
app.include_router(
    workspace_comments_router, prefix="/api/workspaces", tags=["workspaces"]
)
app.include_router(
    workspace_discussions_router,
    prefix="/api/workspaces",
    tags=["workspaces", "discussions"],
)
# Meeting notes from a recording (chunked transcription → summarised note).
app.include_router(
    workspace_meetings_router, prefix="/api/workspaces", tags=["workspaces"]
)
# Workspace export bundle (zip) + Markdown-zip import.
app.include_router(
    workspace_export_router, prefix="/api/workspaces", tags=["workspaces"]
)
# Cross-workspace search (9.2) — own prefix so it can't be captured by
# the /{workspace_id} routes.
app.include_router(
    workspace_global_search_router,
    prefix="/api/workspace-search",
    tags=["workspaces"],
)
# Credentials vault (A1) — named encrypted values for automations.
app.include_router(secrets_router, prefix="/api/secrets", tags=["secrets"])
# MCP connectors (admin-managed external tool servers — Phase 10).
app.include_router(
    mcp_admin_router, prefix="/api/admin/mcp", tags=["mcp"]
)
# Workspace owners attach workspace-scoped connectors to their workspace.
app.include_router(
    mcp_workspace_router, prefix="/api/workspaces", tags=["mcp"]
)
# User groups (admin-managed teams; scope connectors by identity).
app.include_router(
    groups_admin_router, prefix="/api/admin/groups", tags=["groups"]
)
# Workspace share management endpoints — separate router so it can
# be version-bumped independently of the core workspaces CRUD.
app.include_router(
    workspace_shares_router,
    prefix="/api/workspaces",
    tags=["workspaces"],
)
# Invitee-perspective endpoints (``/api/workspace-share-invites``)
# live on ``/api`` so they sit next to the conversation
# equivalents.
app.include_router(
    workspace_invite_router, prefix="/api", tags=["workspaces"]
)
app.include_router(models_router, prefix="/api/models", tags=["models"])
# Link unfurl for the note editor's rich link previews (SSRF-safe).
app.include_router(links_router, prefix="/api/links", tags=["links"])
# Custom Models — admin-curated assistants (personality + knowledge
# library). Lives under the admin prefix so non-admins can't list
# them; the picker integration on ``/api/models/available`` exposes
# the user-safe surface.
app.include_router(
    custom_models_router,
    prefix="/api/admin/custom-models",
    tags=["custom-models"],
)
# Local Models — thin admin-only wrapper over the bundled Ollama
# container (list / pull / delete / hardware probe). The pulled
# models surface through ``/api/models/available`` via the
# auto-registered Ollama ``ModelProvider`` row, so no chat-path
# wiring is needed here.
app.include_router(
    local_models_router,
    prefix="/api/admin/local-models",
    tags=["local-models"],
)
from app.tasks.policy import require_automations  # noqa: E402

app.include_router(
    tasks_router, prefix="/api/tasks", tags=["tasks"], dependencies=[Depends(require_automations)]
)
app.include_router(memory_router, prefix="/api/memory", tags=["memory"])
app.include_router(
    commands_router, prefix="/api/commands", tags=["commands"]
)
# Voice — speech-to-text dictation (Phase 1). POST /api/voice/transcribe.
app.include_router(voice_router, prefix="/api/voice", tags=["voice"])
app.include_router(billing_router, prefix="/api/usage", tags=["usage"])
# Model prices behind estimated costs (admin).
app.include_router(billing_prices_router, prefix="/api/admin/usage", tags=["admin"])
app.include_router(research_router, prefix="/api", tags=["research"])
app.include_router(search_router, prefix="/api/search", tags=["search"])
app.include_router(files_router, prefix="/api/files", tags=["files"])
# Drive Documents API (create doc, mint collab JWT, accept snapshot
# from Hocuspocus, upload inline assets). Kept at /api/documents
# because /api/files is the generic CRUD surface and document rows
# live alongside ordinary files there — the dedicated prefix makes
# the collab-aware endpoints easy to find + easy to lock down in
# nginx / rate limits independently.
app.include_router(documents_router, prefix="/api/documents", tags=["documents"])
app.include_router(doc_comments_router, prefix="/api/documents", tags=["documents"])
# Collab → backend only; nginx answers 404 for /api/internal/ (WP-3.2).
app.include_router(documents_internal_router, prefix="/api/internal/documents", tags=["internal"])
# One collab-token endpoint for documents, sheets and whiteboards (WP-3.2).
app.include_router(editor_ai_router, prefix="/api/files", tags=["files"])
app.include_router(versions_router, prefix="/api/files", tags=["files"])
app.include_router(pdf_router, prefix="/api/files", tags=["files"])
app.include_router(pdf_editor_router, prefix="/api/files", tags=["files"])
from app.files.media_router import router as media_router  # noqa: E402
from app.files.media_serve_router import router as media_serve_router  # noqa: E402
from app.files.media_serve_router import urls_router as media_urls_router  # noqa: E402

app.include_router(media_router, prefix="/api/files", tags=["files"])
app.include_router(media_urls_router, prefix="/api/files", tags=["files"])
# /m/<token> at the edge → /api/m/<token> here (WP-7.5).
app.include_router(media_serve_router, prefix="/api/m", tags=["files"])
# Settings → Devices: app passwords (WP-8.3).
from app.auth.app_passwords_router import router as app_passwords_router  # noqa: E402

app.include_router(app_passwords_router, prefix="/api/auth", tags=["auth"])
# Your own email address, and getting back in without your password.
from app.auth.own_email import router as own_email_router  # noqa: E402
from app.back_in.router import router as back_in_router  # noqa: E402

app.include_router(own_email_router, prefix="/api/auth", tags=["auth"])
app.include_router(back_in_router, prefix="/api/auth/back-in", tags=["auth"])
from app.auth.pairing_router import router as pairing_router  # noqa: E402

# PromptlySync: pairing a phone by QR, and its "already have these?" check.
app.include_router(pairing_router, prefix="/api/devices", tags=["devices"])
from app.observability.phone import router as phone_crash_router  # noqa: E402

app.include_router(phone_crash_router, prefix="/api/devices", tags=["devices"])
# WebDAV for sync clients and mounts (WP-8.4) — at /dav/, outside /api/.
from app.files.dav import router as dav_router  # noqa: E402

app.include_router(dav_router, prefix="/dav")
# The Item Store: small apps whose whole state is one file (app/items).
from app.items.ai import router as items_ai_router  # noqa: E402
from app.items.router import mount_kind_routers, router as items_router  # noqa: E402

mount_kind_routers(items_router)
app.include_router(items_router, prefix="/api/items", tags=["items"])
app.include_router(items_ai_router, prefix="/api/items", tags=["items"])
# Rooms: spaces of text rooms + direct messages between people (app/rooms).
from app.rooms.router import router as rooms_router  # noqa: E402

app.include_router(rooms_router, prefix="/api/rooms", tags=["rooms"])
# Settings, This Promptly, Rooms: the server-wide Rooms settings (GIF search, link previews…).
from app.rooms.admin_router import router as rooms_admin_router  # noqa: E402

app.include_router(rooms_admin_router, prefix="/api/admin/rooms", tags=["admin"])
# Today: the day across Promptly + the morning summary push (app/today).
from app.today.router import router as today_router  # noqa: E402

app.include_router(today_router, prefix="/api/today", tags=["today"])
# Tags: one shared set per person across every app (app/tags).
from app.tags.router import router as tags_router  # noqa: E402

app.include_router(tags_router, prefix="/api/tags", tags=["tags"])
# Recently opened things across apps (Today's "Recent" strip) + Places.
from app.places.router import router as places_router  # noqa: E402
from app.today.recents import router as recents_router  # noqa: E402

app.include_router(recents_router, prefix="/api/today/recents", tags=["today"])

# Suggestions on Today: one thing noticed, one button (app/suggestions).
from app.suggestions.router import router as suggestions_router  # noqa: E402

app.include_router(suggestions_router, prefix="/api/suggestions", tags=["today"])
app.include_router(places_router, prefix="/api/places", tags=["places"])
# Across apps: "Send to…" cards in Rooms, trip album / spending, groceries → Tasks.
from app.crossapp.router import router as crossapp_router  # noqa: E402

app.include_router(crossapp_router, prefix="/api/crossapp", tags=["crossapp"])
# "Mentioned in" and "Linked": connections between things across apps (app/links).
from app.links.router import router as entity_links_router  # noqa: E402

app.include_router(entity_links_router, prefix="/api/connections", tags=["links"])
# One trash across apps: Drive, workspaces, calendar, tasks, contacts, albums.
from app.trash.router import router as trash_router  # noqa: E402

app.include_router(trash_router, prefix="/api/trash", tags=["trash"])
# P Maps: search, routes, saved places (app/maps).
from app.maps.router import router as maps_router  # noqa: E402

app.include_router(maps_router, prefix="/api/maps", tags=["maps"])
from app.maps.timeline import router as maps_timeline_router  # noqa: E402

app.include_router(maps_timeline_router, prefix="/api/maps", tags=["maps"])
# Choosing which countries' maps this server keeps (app/maps/regions_router.py).
from app.maps.regions_router import router as maps_regions_router  # noqa: E402

app.include_router(maps_regions_router, prefix="/api/maps", tags=["maps"])
# The phone app hands the P Maps page its own GPS (app/maps/phone_location.py).
from app.maps.phone_location import router as maps_phone_location_router  # noqa: E402

app.include_router(maps_phone_location_router, prefix="/api/maps", tags=["maps"])
# Promptly Home: managed smart devices (app/home). Each home's box dials in
# to /api/home/box/ws.
from app.home.admin_router import router as home_admin_router  # noqa: E402
from app.home.router import router as home_router  # noqa: E402
from app.home.layout import router as home_layout_router  # noqa: E402

app.include_router(home_router, prefix="/api/home", tags=["home"])
app.include_router(home_layout_router, prefix="/api/home", tags=["home"])
from app.home.auto_router import router as home_auto_router  # noqa: E402
from app.home.pin_router import router as home_pin_router  # noqa: E402

app.include_router(home_auto_router, prefix="/api/home", tags=["home"])
app.include_router(home_pin_router, prefix="/api/home", tags=["home"])
app.include_router(home_admin_router, prefix="/api/admin/home", tags=["home"])
# Models on your computer: a person's own subscriptions, from their own PC.
# The Promptly desktop app dials in to /api/computer-models/ws.
from app.computer_models.router import router as computer_models_router  # noqa: E402
from app.booking.router import router as booking_router  # noqa: E402

app.include_router(computer_models_router, prefix="/api/computer-models", tags=["computer-models"])
app.include_router(booking_router, prefix="/api/booking", tags=["booking"])
# Mail: the mailboxes people connect (app/mail).
from app.mail.router import router as mail_router  # noqa: E402

app.include_router(mail_router, prefix="/api/mail", tags=["mail"])

# Passwords: end-to-end encrypted vaults (app/passwords). All opaque here.
from app.passwords.extras import router as passwords_extras_router  # noqa: E402
from app.passwords.router import admin_router as passwords_admin_router  # noqa: E402
from app.passwords.router import router as passwords_router  # noqa: E402
from app.passwords.connections import router as passwords_connections_router  # noqa: E402
from app.passwords.accounts import router as passwords_accounts_router  # noqa: E402
from app.passwords.share import router as passwords_share_router  # noqa: E402
from app.passwords.aliases import router as passwords_aliases_router  # noqa: E402
from app.mail.aliases import router as mail_aliases_router  # noqa: E402
from app.passwords.reminders import router as passwords_reminders_router  # noqa: E402
from app.passwords.breaches import admin_router as passwords_breach_admin_router  # noqa: E402
from app.passwords.breaches import router as passwords_breaches_router  # noqa: E402
from app.passwords.browsersync import router as passwords_browsersync_router  # noqa: E402

app.include_router(passwords_extras_router, prefix="/api/passwords", tags=["passwords"])
app.include_router(passwords_share_router, prefix="/api/passwords", tags=["passwords"])
app.include_router(passwords_connections_router, prefix="/api/passwords", tags=["passwords"])
app.include_router(passwords_accounts_router, prefix="/api/passwords", tags=["passwords"])
# Stray passwords in your own Mail, Files and Photos (app/passwords/stray_scan.py).
from app.passwords.stray_scan import router as passwords_stray_router  # noqa: E402

app.include_router(passwords_stray_router, prefix="/api/passwords", tags=["passwords"])
# Aliases on your own domain: the vault side, and what Mail shows (app/mail/aliases.py).
app.include_router(passwords_aliases_router, prefix="/api/passwords", tags=["passwords"])
app.include_router(mail_aliases_router, prefix="/api/mail", tags=["mail"])
app.include_router(passwords_reminders_router, prefix="/api/passwords", tags=["passwords"])
app.include_router(passwords_breaches_router, prefix="/api/passwords", tags=["passwords"])
app.include_router(passwords_breach_admin_router, prefix="/api/passwords", tags=["passwords"])
app.include_router(passwords_browsersync_router, prefix="/api/passwords", tags=["passwords"])
# Its live "pull now" channel: a WebSocket, outside the router above, whose
# dependencies would hold a DB connection for as long as the socket is open.
from app.passwords.backin import router as passwords_backin_router  # noqa: E402
from app.passwords.join import admin_router as passwords_join_admin_router  # noqa: E402
from app.passwords.join import router as passwords_join_router  # noqa: E402
from app.passwords.live import router as passwords_live_router  # noqa: E402

app.include_router(passwords_live_router, prefix="/api/passwords", tags=["passwords"])
# Tabs between a person's own devices (app/browser_sync).
from app.browser_sync.router import router as browser_sync_router  # noqa: E402

app.include_router(browser_sync_router, prefix="/api/browser-sync", tags=["browser-sync"])

app.include_router(passwords_backin_router, prefix="/api/passwords", tags=["passwords"])
app.include_router(passwords_join_router, prefix="/api/passwords", tags=["passwords"])
app.include_router(passwords_join_admin_router, prefix="/api/passwords", tags=["passwords"])
app.include_router(passwords_admin_router, prefix="/api/passwords", tags=["passwords"])
app.include_router(passwords_router, prefix="/api/passwords", tags=["passwords"])

# The phone's assistant (app/assistant).
from app.assistant.router import router as assistant_router  # noqa: E402

app.include_router(assistant_router, prefix="/api/assistant", tags=["assistant"])
# Calendar: events shared per event or via group calendars (app/calendars).
from app.calendars.router import public_router as calendar_feed_router  # noqa: E402
from app.calendars.router import router as calendar_router  # noqa: E402

app.include_router(calendar_router, prefix="/api/calendar", tags=["calendar"])
app.include_router(calendar_feed_router, prefix="/api/calendar", tags=["calendar"])
# …photos from an event, room "starting soon" posts, guests invited by email.
from app.calendars.reach_router import public_router as calendar_answer_router  # noqa: E402
from app.calendars.reach_router import router as calendar_reach_router  # noqa: E402

app.include_router(calendar_reach_router, prefix="/api/calendar", tags=["calendar"])
app.include_router(calendar_answer_router, prefix="/api/calendar", tags=["calendar"])
# One person, everywhere: the person page and the people picker (app/people).
from app.people.router import router as person_hub_router  # noqa: E402

# House, the people everybody at home shares, and when you were last in touch.
from app.people.house import router as house_router  # noqa: E402
from app.people.touch_router import router as touch_router  # noqa: E402

app.include_router(house_router, prefix="/api/people/house", tags=["people"])
app.include_router(touch_router, prefix="/api/people", tags=["people"])
app.include_router(person_hub_router, prefix="/api/people", tags=["people"])
# Photos (Part E): the library over Files (WP-9.1).
# The family library (PH-5).
from app.photos.family_router import router as photo_family_router  # noqa: E402

app.include_router(photo_family_router, prefix="/api/photos/family", tags=["photos"])
# Memories (PH-5) — before the library's own routes.
from app.photos.memories_router import router as photo_memories_router  # noqa: E402

app.include_router(photo_memories_router, prefix="/api/photos/memories", tags=["photos"])
from app.photos.router import router as photos_router  # noqa: E402

app.include_router(photos_router, prefix="/api/photos", tags=["photos"])
from app.photos.albums_router import router as albums_router  # noqa: E402

app.include_router(albums_router, prefix="/api/photos/albums", tags=["photos"])
# Public album links (WP-9.5): made by the owner, opened by anyone at /s/<token>.
from app.photos.album_links import owner_router as album_links_router  # noqa: E402
from app.photos.album_links import public_router as album_public_router  # noqa: E402

app.include_router(album_links_router, prefix="/api/photos/albums", tags=["photos"])
# People and pets (PH-3).
from app.photos.people_router import router as people_router  # noqa: E402

app.include_router(people_router, prefix="/api/photos", tags=["photos"])
app.include_router(album_public_router, prefix="/api/s", tags=["file-shares"])
# Moving in: Takeout and other imports (WP-10.1).
from app.imports.router import router as imports_router  # noqa: E402

app.include_router(imports_router, prefix="/api/imports", tags=["imports"])
# Export my library (WP-10.4).
from app.files.exports_router import router as exports_router  # noqa: E402

app.include_router(exports_router, prefix="/api/files/exports", tags=["files"])
# tusd's upload hooks (WP-8.2) — internal: nginx refuses /api/internal/.
from app.files.tus_hooks import router as tus_hooks_router  # noqa: E402

app.include_router(tus_hooks_router, prefix="/api/internal", tags=["internal"])
# Other chat apps in Rooms: the Matrix calls their bridges make to us. Internal
# too, and each needs its own bridge's token.
from app.bridges.homeserver import MatrixError, matrix_error  # noqa: E402
from app.bridges.homeserver import router as bridges_matrix_router  # noqa: E402

app.include_router(bridges_matrix_router, prefix="/api/internal/bridges", tags=["internal"])
app.add_exception_handler(MatrixError, matrix_error)
app.include_router(office_router, prefix="/api/files", tags=["files"])
# The Files shell: workspace drives, details pane, storage meter (WP-3.5).
app.include_router(files_shell_router, prefix="/api/files", tags=["files"])
# Public share-link API. Mounted under ``/api/s/*`` so nginx still
# proxies it to the backend (``/s/*`` alone would collide with the
# SPA route for the share landing page). Each endpoint is
# token-gated + optionally password-gated — *no* auth dependency
# is applied here because anonymous visitors are the whole point.
# Sits outside ``/api/files`` so revocation + auth rules stay
# deliberately separate from the owner-side CRUD.
app.include_router(file_share_router, prefix="/api/s", tags=["file-shares"])
app.include_router(
    notifications_router,
    prefix="/api/notifications",
    tags=["notifications"],
)
# Forms (WP-F1.1): the owner side of a form, a Files document type.
from app.forms.router import router as forms_router  # noqa: E402

app.include_router(forms_router, prefix="/api/forms", tags=["forms"])
# Study (0483): an AI teacher; every route is the signed-in person's own.
from app.study.router import router as study_router  # noqa: E402

app.include_router(study_router, prefix="/api/study", tags=["study"])
# Forms (WP-F1.3): the answer side (no sign-in dependency: people without
# an account answer link forms) and Settings, This Promptly, Forms.
from app.forms.admin_router import router as forms_admin_router  # noqa: E402
from app.forms.public_router import router as forms_answer_router  # noqa: E402

app.include_router(forms_answer_router, prefix="/api/f", tags=["forms"])
app.include_router(forms_admin_router, prefix="/api/admin/forms", tags=["forms"])

# ---- Calls (voice channels; app/calls, built on app/rtc) ----
# LiveKit webhooks, Test calls and Settings, This Promptly, Calls (WP-V1).
from app.calls.router import router as calls_router  # noqa: E402

app.include_router(calls_router, prefix="/api/calls", tags=["calls"])
# Voice channels in Rooms (WP-V2): join/leave/state/moderation under /api/rooms;
# importing app.calls.voice registers its LiveKit webhook handlers ("v_").
from app.calls.voice_router import router as calls_voice_router  # noqa: E402

app.include_router(calls_voice_router, prefix="/api/rooms", tags=["calls"])
# Calls phase 2: voice and video calls in DMs (ringing, history) under
# /api/calls, after phase 1's routes; importing app.calls.dm registers its
# LiveKit webhook handlers ("c_").
from app.calls.dm_router import router as calls_dm_router  # noqa: E402

app.include_router(calls_dm_router, prefix="/api/calls", tags=["calls"])
# Talking to Promptly (WP-T2): the spoken-conversation socket, /api/talk/ws.
from app.talk.router import router as talk_router  # noqa: E402

app.include_router(talk_router, prefix="/api/talk", tags=["talk"])
# Admin -> Talk (WP-T6): switch, groups, live slots, speech models, timings.
from app.talk.admin import router as talk_admin_router  # noqa: E402

app.include_router(talk_admin_router, prefix="/api/admin/talk", tags=["talk"])
# --- Notes (app/notes; docs/notes-plan.md) ---
from app.notes.router import router as notes_router  # noqa: E402

app.include_router(notes_router, prefix="/api/notes", tags=["notes"])
# --- Notes widgets (app/widgets; the phone's home-screen widgets) ---
from app.widgets.router import router as widgets_router  # noqa: E402

app.include_router(widgets_router, prefix="/api/widgets", tags=["widgets"])

# Porch: posts shared through groups, between the people on this Promptly (app/porch).
from app.porch.router import router as porch_router  # noqa: E402

app.include_router(porch_router, prefix="/api/porch", tags=["porch"])
# Settings, This Promptly, Porch: the switch, who can use it, limits, Everyone's name, reports (WP-P1.7).
from app.porch.admin_router import router as porch_admin_router  # noqa: E402

app.include_router(porch_admin_router, prefix="/api/admin/porch", tags=["porch"])

# --- Sidebar count badges (app/badges): Tasks, Mail, Rooms, Porch ---
from app.badges.router import router as badges_router  # noqa: E402

app.include_router(badges_router, prefix="/api/badges", tags=["badges"])
# --- The bell (app/bell): the one list of what's new ---
from app.bell.router import router as bell_router  # noqa: E402

app.include_router(bell_router, prefix="/api/bell", tags=["bell"])

# --- Kept from a page in Promptly for Windows' browser (app/clips) ---
from app.clips.router import router as clips_router  # noqa: E402

app.include_router(clips_router, prefix="/api/clips", tags=["clips"])

# --- Inviting someone, joining, and getting their phone ready (app/invites) ---
from app.invites.admin_router import router as invites_admin_router  # noqa: E402
from app.invites.router import router as join_router  # noqa: E402

app.include_router(invites_admin_router, prefix="/api/admin/invites", tags=["invites"])
app.include_router(join_router, prefix="/api/join", tags=["invites"])

# --- Everything about a trip, event or person on one page (app/together) ---
from app.together.router import router as together_router  # noqa: E402

app.include_router(together_router, prefix="/api/together", tags=["together"])

# --- The Clock: your timers and alarms on all of your devices (app/clock) ---
from app.clock.router import router as clock_router  # noqa: E402

app.include_router(clock_router, prefix="/api/clock", tags=["clock"])
