"""Chat API — conversations CRUD, send message, SSE streaming."""
from __future__ import annotations

import asyncio
import httpx
import json
import logging
import re
import time
import uuid
from collections.abc import AsyncGenerator, Sequence
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.responses import StreamingResponse
from sqlalchemy import Integer, cast, func, select, text, tuple_, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.files.disk_guard import require_disk_room
from app.app_settings.models import SINGLETON_APP_SETTINGS_ID, AppSettings
from app.app_settings.defaults import load_effective_defaults
from app.auth.audit import (
    EVENT_BUDGET_EXCEEDED,
    EVENT_TOOL_FAILED,
    EVENT_TOOL_INVOKED,
    ext_of,
    record_event,
    safe_dict,
    tool_is_audited,
)
from app.auth.deps import get_current_user
from app.auth.models import User
from app.billing.usage import check_budget, maybe_alert_admins
from app.chat.models import (
    ChatFolder,
    CompareGroup,
    Conversation,
    ConversationExcludedWorkspaceFile,
    Message,
    Workspace,
    WorkspaceFile,
)
from app.workspaces.schemas import (
    ConversationWorkspaceFile,
    ToggleWorkspaceFileRequest,
)
from app.workspaces.shares import (
    get_accessible_workspace,
    require_workspace_write,
)
from app.chat.schemas import (
    BranchConversationRequest,
    CompactionResponse,
    ConversationCreate,
    ConversationDetail,
    ConversationSearchHit,
    ConversationSummary,
    ConversationUpdate,
    ArtifactEditRequest,
    ArtifactEditResponse,
    EditMessageRequest,
    EnhancePromptRequest,
    EnhancePromptResponse,
    MentionCandidate,
    MentionCandidatesResponse,
    MentionConnectorCandidate,
    MentionFileCandidate,
    MessageResponse,
    PatchAssistantMessageRequest,
    RegenerateMessageRequest,
    SendMessageRequest,
    SendMessageResponse,
    SummariseToWorkspaceResponse,
)
from app.chat.compaction import CompactionError, compact_conversation
from app.chat.mentions import (
    build_file_mention_block,
    extract_connector_mentions,
    build_reference_system_block,
    extract_file_mentions,
    extract_mentions,
    resolve_mentions,
)
from app.chat.summariser import (
    SummariseError,
    summarise_conversation_to_markdown,
)
from app.chat.shares import (
    get_accessible_conversation,
    list_accessible_conversation_ids,
    load_participants,
)
from app.chat.service import (
    StreamContext,
    consume_stream,
    enqueue_stream,
    peek_stream,
)
from app.chat.stream_runner import (
    StreamSession,
    find_active_for_conversation,
    get_or_create_session,
    get_session,
    stop_session,
)
from app.chat.personal_context import build_personal_context_prompt
from app.chat.tools.base import note_sources, reads_outside_content, start_step

# Tools whose ``sources`` are pages this turn found: opening one later in the
# turn doesn't wait for a yes (``guard_outbound``).
_SOURCE_TOOLS = frozenset({"web_search", "deep_research", "fetch_url"})
from app.chat.semantic_search import (
    embed_query,
    get_embedding_config,
    semantic_search_messages,
)
from app.memory.constants import RETRIEVAL_K as MEMORY_RETRIEVAL_K
from app.memory.service import (
    build_memory_system_prompt,
    capture_memories,
    chat_may_write_memory,
    take_unannounced,
    resolve_memory_mode as _resolve_memory_mode,
    wants_saving_now,
)
from app.chat.titler import fallback_title, generate_conversation_title
from app.chat.versioning import (
    active_path,
    descend_to_leaf,
    lineage_to,
    version_meta,
)
from app.chat.tools import (
    SILENT_TOOL_NAMES,
    ToolContext,
    ToolError,
    build_tools_system_prompt,
    get_tool,
    tools_in,
)
from app.chat.tools.base import HoldForApproval, Tool, TurnState
from app.chat.tools.validation import ToolArgsInvalid, validate_tool_args
from app.background import spawn as spawn_background
from app.looking import Look, clean as clean_looking_at, look as look_at
from app.database import SessionLocal, get_db
from app.files.generated import GeneratedFileError, persist_generated_file
from app.files.models import UserFile
from app.files.prompt import (
    build_attachment_preamble,
    build_image_parts,
    looks_image,
)
from app.files.router import attachment_snapshot, resolve_attachments
from app.models_config.access import is_model_allowed
from app.models_config.models import ModelProvider
from app.models_config.provider import (
    ChatMessage,
    ContentPart,
    FinishEvent,
    ImagePart,
    ProviderError,
    ReasoningDelta,
    TextDelta,
    TextPart,
    ToolCallDelta,
    UsageEvent,
    model_router,
)
from app.rate_limit import enforce_user_message_rate
from app.models_config.provider import _model_tool_support
from app.computer_models import service as computer_service
from app.chat import ask_panel
from app.chat.context_usage import build_context_usage, history_chars
from app.chat.base_prompt import PROMPTLY_BASE_PROMPT, VOICE_SYSTEM_PROMPT
from app.search.service import (
    canonicalise_url,
    distill_query,
    merge_system_prompt,
)

logger = logging.getLogger("promptly.chat")

NO_MODEL = "There's no AI model to answer with yet. An admin can add one in Settings, under Models."
# How long a send waits for its attachments to index before inlining them
# instead (R-320) — well under the client's 30 s request timeout.
_ATTACHMENT_INDEX_WAIT_SECONDS = 15.0

router = APIRouter()


# ====================================================================
# Conversations CRUD
# ====================================================================
async def _get_owned_conversation(
    conversation_id: uuid.UUID, user: User, db: AsyncSession
) -> Conversation:
    conv = await db.get(Conversation, conversation_id)
    if conv is None or conv.user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found"
        )
    return conv


# --------------------------------------------------------------------
# Full-text search across the user's conversations
# --------------------------------------------------------------------
def partial_word_query(raw: str) -> str | None:
    """A ``to_tsquery`` that also matches the word still being typed: "budg" finds
    "budget". Only plain words go in, so nothing typed can break the query. None when
    there's nothing to match, or when quotes or a minus mean an exact search."""
    if any(c in raw for c in '"-'):
        return None
    words = re.findall(r"\w+", raw, flags=re.UNICODE)[:12]
    return " & ".join([*words[:-1], f"{words[-1]}:*"]) if words else None


def _like(term: str) -> str:
    return "%" + term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


async def _title_hits(db: AsyncSession, *, term: str, conv_ids: list, user_id, date_sql: str, date_params: dict, limit: int) -> list[ConversationSearchHit]:
    """Chats whose name has this in it, opening at their latest message."""
    like = _like(term)
    rows = (await db.execute(text(f"""
        SELECT DISTINCT ON (m.conversation_id)
            m.conversation_id, m.id AS message_id, c.title AS conversation_title, m.role, m.content, m.created_at,
            CASE WHEN c.user_id = :user_id THEN 'owner' ELSE 'collaborator' END AS access
        FROM messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE m.conversation_id = ANY(:conv_ids) AND c.archived_at IS NULL AND c.title ILIKE :like ESCAPE '\\' {date_sql}
        ORDER BY m.conversation_id, m.created_at DESC
    """), {"conv_ids": conv_ids, "user_id": user_id, "like": like, **date_params})).mappings().all()
    rows = sorted(rows, key=lambda r: r["created_at"], reverse=True)[:limit]
    return [
        ConversationSearchHit(
            conversation_id=r["conversation_id"], message_id=r["message_id"], conversation_title=r["conversation_title"], role=r["role"],
            snippet=_synth_snippet(r["content"] or ""), rank=1.0, created_at=r["created_at"], access=r["access"], match="keyword",
        )
        for r in rows
    ]


def _to_websearch_query(raw: str) -> str:
    """Sanitise the user-typed query for ``websearch_to_tsquery``.

    Postgres' ``websearch_to_tsquery`` already handles user-friendly
    syntax (quoted phrases, ``OR``, ``-not``) so we mostly just trim
    and bound the input. We keep the original string and let Postgres
    parse it; the function never raises on garbage so there's no need
    to escape further.
    """
    return (raw or "").strip()[:200]


@router.get("/conversations/search", response_model=list[ConversationSearchHit])
async def search_conversations(
    q: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=20, ge=1, le=50),
    workspace_id: uuid.UUID | None = Query(default=None),
    start: datetime | None = Query(default=None),
    end: datetime | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[ConversationSearchHit]:
    """Full-text search across the caller's conversation history.

    Matches against the ``content_tsv`` GIN index added in 0017 so a
    multi-thousand-message archive resolves in single-digit ms.
    Returns at most ``limit`` rows, ordered by ts_rank desc, with
    ``ts_headline`` snippets the frontend renders verbatim (the
    ``<mark>…</mark>`` wrapping is sanitised by the markdown
    renderer's allowlist).

    Searches the caller's own conversations plus any chat inside a
    workspace shared with them. When ``workspace_id`` is given, results are
    scoped to chats inside that workspace (intersected with the caller's
    accessible set, so it never widens access — an inaccessible workspace
    just yields no results).

    The optional ``start`` / ``end`` instants bound matches by
    ``created_at`` (``start`` inclusive, ``end`` exclusive). They can be
    supplied *with* a text query (filter the search) or *without* one
    (browse mode — list the chats active in that window, newest first).
    The frontend resolves the user's local day boundaries to UTC before
    sending, so the range means what the user picked in their timezone.
    """
    cleaned = _to_websearch_query(q) if q else ""
    has_date_filter = start is not None or end is not None
    # Need something to search on: a text query, a date range, or both.
    if not cleaned and not has_date_filter:
        return []

    # Search across owned chats *and* workspace-shared chats.
    # Pre-resolving the id list keeps the FTS query simple and lets
    # Postgres reuse the GIN index without a wider join.
    accessible_ids = await list_accessible_conversation_ids(user, db)
    if not accessible_ids:
        return []

    if workspace_id is not None:
        ws_conv_ids = set(
            (
                await db.execute(
                    select(Conversation.id).where(
                        Conversation.workspace_id == workspace_id
                    )
                )
            )
            .scalars()
            .all()
        )
        accessible_ids = [cid for cid in accessible_ids if cid in ws_conv_ids]
        if not accessible_ids:
            return []

    # Optional ``created_at`` range, ANDed into every retriever below.
    # ``start`` is inclusive, ``end`` exclusive — the frontend already
    # resolved local day boundaries to UTC instants, so we just bind them.
    date_sql = ""
    date_params: dict[str, datetime] = {}
    if start is not None:
        date_sql += " AND m.created_at >= :start"
        date_params["start"] = start
    if end is not None:
        date_sql += " AND m.created_at < :end"
        date_params["end"] = end

    # Date-only browse: no text query, just "which chats did I touch in
    # this window". Returns one representative hit per conversation (its
    # latest message in range), newest-first.
    if not cleaned:
        return await _browse_conversations_by_date(
            db,
            conv_ids=accessible_ids,
            user_id=user.id,
            date_sql=date_sql,
            date_params=date_params,
            limit=limit,
        )

    # Pull a wider slate from each retriever than the caller asked for so
    # the fusion below has material to re-rank before we trim to ``limit``.
    fetch = min(50, max(limit * 2, 30))

    # The whole words, or the last one still being typed.
    partial = partial_word_query(cleaned)
    query_sql = "(websearch_to_tsquery('english', :q) || to_tsquery('simple', :partial))" if partial else "websearch_to_tsquery('english', :q)"
    partial_params = {"partial": partial} if partial else {}
    # The index holds word stems ("quarterly" is "quarter"), so part of a longer word
    # can miss it. Looking at the text itself only covers this person's own chats.
    typed_sql = ""
    if partial and len(cleaned) >= 3:
        typed_sql = " OR m.content ILIKE :typed ESCAPE '\\'"
        partial_params["typed"] = _like(cleaned)

    fts_sql = text(
        f"""
        SELECT
            m.conversation_id            AS conversation_id,
            m.id                         AS message_id,
            c.title                      AS conversation_title,
            m.role                       AS role,
            ts_headline(
                'english',
                m.content,
                {query_sql},
                'StartSel=[[HL]], StopSel=[[/HL]], MaxWords=18, MinWords=6,'
                ' ShortWord=3, MaxFragments=2, FragmentDelimiter=" … "'
            )                            AS snippet,
            ts_rank(m.content_tsv, {query_sql}) AS rank,
            m.created_at                 AS created_at,
            CASE
                WHEN c.user_id = :user_id THEN 'owner'
                ELSE 'collaborator'
            END                          AS access
        FROM messages m
        JOIN conversations c ON c.id = m.conversation_id
        WHERE m.conversation_id = ANY(:conv_ids)
          AND c.archived_at IS NULL
          AND (m.content_tsv @@ {query_sql}{typed_sql})
          {date_sql}
        ORDER BY rank DESC, m.created_at DESC
        LIMIT :limit
        """
    )
    fts_rows = (
        await db.execute(
            fts_sql,
            {
                "q": cleaned,
                "conv_ids": accessible_ids,
                "limit": fetch,
                "user_id": user.id,
                **date_params,
                **partial_params,
            },
        )
    ).mappings().all()

    # Semantic recall — best-effort. Returns nothing when embeddings
    # aren't configured or the embed call fails, so the palette silently
    # falls back to pure keyword search.
    sem_rows: list[dict] = []
    cfg = await get_embedding_config(db)
    if cfg is not None:
        qvec = await embed_query(cfg, cleaned)
        if qvec is not None:
            sem_rows = await semantic_search_messages(
                db,
                qvec=qvec,
                cfg=cfg,
                conv_ids=accessible_ids,
                user_id=user.id,
                limit=fetch,
                start=start,
                end=end,
            )

    # A chat's own name is the strongest match of all, so those come first.
    named = await _title_hits(db, term=cleaned, conv_ids=accessible_ids, user_id=user.id, date_sql=date_sql, date_params=date_params, limit=limit)
    found = _fuse_search_hits(fts_rows, sem_rows, limit=limit)
    chats = {h.conversation_id for h in named}
    return (named + [h for h in found if h.conversation_id not in chats or h.match != "semantic"])[:limit]


# ---------------------------------------------------------------------
# Per-chat workspace-file opt-out (Phase 4)
# ---------------------------------------------------------------------


@router.get(
    "/conversations/{conversation_id}/workspace-files",
    response_model=list[ConversationWorkspaceFile],
)
async def list_conversation_workspace_files(
    conversation_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[ConversationWorkspaceFile]:
    """List the workspace's pinned files with each one's per-chat
    excluded flag. Empty when the chat isn't in a workspace."""
    conv, _role = await get_accessible_conversation(conversation_id, user, db)
    if conv.workspace_id is None:
        return []
    pins = (
        await db.execute(
            select(WorkspaceFile, UserFile)
            .join(UserFile, UserFile.id == WorkspaceFile.file_id)
            .where(WorkspaceFile.workspace_id == conv.workspace_id)
            .order_by(WorkspaceFile.pinned_at.asc())
        )
    ).all()
    excluded = set(
        (
            await db.execute(
                select(ConversationExcludedWorkspaceFile.file_id).where(
                    ConversationExcludedWorkspaceFile.conversation_id == conv.id
                )
            )
        )
        .scalars()
        .all()
    )
    return [
        ConversationWorkspaceFile(
            file_id=uf.id,
            filename=uf.filename,
            mime_type=uf.mime_type,
            excluded=uf.id in excluded,
        )
        for _pin, uf in pins
    ]


@router.put(
    "/conversations/{conversation_id}/workspace-files/{file_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
async def toggle_conversation_workspace_file(
    conversation_id: uuid.UUID,
    file_id: uuid.UUID,
    payload: ToggleWorkspaceFileRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> Response:
    """Include / exclude one of the workspace's pinned files for *this*
    chat. Only the chat's owner can change its context."""
    conv, _role = await get_accessible_conversation(conversation_id, user, db)
    if conv.user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the chat's owner can change which files it sees.",
        )
    if conv.workspace_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This chat isn't in a workspace.",
        )
    existing = await db.get(
        ConversationExcludedWorkspaceFile, (conv.id, file_id)
    )
    if payload.excluded and existing is None:
        db.add(
            ConversationExcludedWorkspaceFile(
                conversation_id=conv.id, file_id=file_id
            )
        )
        await db.commit()
    elif not payload.excluded and existing is not None:
        await db.delete(existing)
        await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# Reciprocal-rank-fusion constant. The standard k=60 from the RRF paper —
# damps the contribution of deep results so the head of each list
# dominates without one retriever's raw scores swamping the other.
_RRF_K = 60


def _synth_snippet(content: str, max_chars: int = 200) -> str:
    """Plain (un-highlighted) excerpt for a semantic-only hit, which has
    no ``ts_headline`` markers of its own."""
    text_ = " ".join((content or "").split())
    if len(text_) <= max_chars:
        return text_
    return text_[:max_chars].rstrip() + " …"


async def _browse_conversations_by_date(
    db: AsyncSession,
    *,
    conv_ids: list[uuid.UUID],
    user_id: uuid.UUID,
    date_sql: str,
    date_params: dict[str, datetime],
    limit: int,
) -> list[ConversationSearchHit]:
    """List conversations with activity in a date range (no text query).

    One row per conversation — its most recent message inside the window —
    ordered newest-first. Powers the palette's "browse by date" mode where
    the user just wants to see which chats they touched in a period. The
    ``DISTINCT ON`` collapses each conversation to its latest in-range
    message; the outer query then orders those representatives globally and
    trims to ``limit``.
    """
    sql = text(
        f"""
        SELECT sub.* FROM (
            SELECT DISTINCT ON (m.conversation_id)
                m.conversation_id            AS conversation_id,
                m.id                         AS message_id,
                c.title                      AS conversation_title,
                m.role                       AS role,
                m.content                    AS content,
                m.created_at                 AS created_at,
                CASE
                    WHEN c.user_id = :user_id THEN 'owner'
                    ELSE 'collaborator'
                END                          AS access
            FROM messages m
            JOIN conversations c ON c.id = m.conversation_id
            WHERE m.conversation_id = ANY(:conv_ids)
              AND c.archived_at IS NULL
              {date_sql}
            ORDER BY m.conversation_id, m.created_at DESC
        ) sub
        ORDER BY sub.created_at DESC
        LIMIT :limit
        """
    )
    rows = (
        await db.execute(
            sql,
            {
                "conv_ids": conv_ids,
                "user_id": user_id,
                "limit": limit,
                **date_params,
            },
        )
    ).mappings().all()
    return [
        ConversationSearchHit(
            conversation_id=r["conversation_id"],
            message_id=r["message_id"],
            conversation_title=r["conversation_title"],
            role=r["role"],
            snippet=_synth_snippet(str(r["content"] or "")),
            rank=0.0,
            created_at=r["created_at"],
            access=r["access"],
            match="keyword",
        )
        for r in rows
    ]


def _fuse_search_hits(
    fts_rows: list,
    sem_rows: list[dict],
    *,
    limit: int,
) -> list[ConversationSearchHit]:
    """Blend keyword + semantic results with reciprocal rank fusion.

    A message that surfaces in both lists is boosted (its fused score is
    the sum of both contributions) and tagged ``hybrid``; otherwise it's
    ``keyword`` or ``semantic``. Keyword hits keep their highlighted
    ``ts_headline`` snippet; semantic-only hits get a plain excerpt.
    """
    fused: dict = {}

    def _slot(mid, row, *, source: str):
        entry = fused.get(mid)
        if entry is None:
            entry = {"row": row, "score": 0.0, "sources": set()}
            fused[mid] = entry
        entry["sources"].add(source)
        # Prefer the keyword row as the canonical source for snippet/rank
        # since it carries highlight markers.
        if source == "keyword":
            entry["row"] = row
        return entry

    for pos, r in enumerate(fts_rows):
        entry = _slot(r["message_id"], r, source="keyword")
        entry["score"] += 1.0 / (_RRF_K + pos + 1)

    for pos, r in enumerate(sem_rows):
        entry = _slot(r["message_id"], r, source="semantic")
        entry["score"] += 1.0 / (_RRF_K + pos + 1)
        entry.setdefault("sem_row", r)

    ranked = sorted(fused.values(), key=lambda e: e["score"], reverse=True)

    hits: list[ConversationSearchHit] = []
    for entry in ranked[:limit]:
        sources = entry["sources"]
        if {"keyword", "semantic"} <= sources:
            match = "hybrid"
        elif "semantic" in sources:
            match = "semantic"
        else:
            match = "keyword"

        row = entry["row"]
        if "keyword" in sources:
            snippet = str(row.get("snippet") or "")
        else:
            snippet = _synth_snippet(str(row.get("content") or ""))

        hits.append(
            ConversationSearchHit(
                conversation_id=row["conversation_id"],
                message_id=row["message_id"],
                conversation_title=row["conversation_title"],
                role=row["role"],
                snippet=snippet,
                rank=float(entry["score"]),
                created_at=row["created_at"],
                access=row["access"],
                match=match,
            )
        )
    return hits


@router.get(
    "/conversations/mention-candidates",
    response_model=MentionCandidatesResponse,
)
async def list_mention_candidates(
    q: str = Query(default="", max_length=200),
    workspace_id: uuid.UUID | None = Query(default=None),
    exclude_id: uuid.UUID | None = Query(default=None),
    limit: int = Query(default=12, ge=1, le=30),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> MentionCandidatesResponse:
    """Autocomplete source for ``@`` mentions in the composer.

    Returns two lists (both ordered by most-recently-updated first):

    * ``workspace_candidates`` — sibling chats in the same workspace
      as the conversation the user is composing from. Surfaced
      first in the popover because references within a workspace
      are the common case.
    * ``recent_candidates`` — the caller's most recently active
      chats, workspace-agnostic.

    When ``q`` is non-empty, titles are filtered by a case-
    insensitive substring match (fuzzy enough without touching the
    FTS index). ``exclude_id`` is the conversation the user is
    composing from; we drop it from the results so ``@``-mentioning
    yourself is never an option.

    Scoped to owner-role conversations only for now — referencing
    a chat you don't own gets complicated (the referenced chat's
    owner can't see the reference, which is confusing) so we keep
    this tight in v1.
    """
    q_norm = q.strip().lower()

    # Base query: owned, non-compare-column, optionally filtered
    # by title substring. Compare columns that haven't been crowned
    # get filtered out the same way the sidebar does — they're
    # drafts, not meaningful references.
    base_select = (
        select(Conversation)
        .where(Conversation.user_id == user.id)
        # Archived chats aren't valid @-mention targets — they've been
        # put away, so keep them out of the autocomplete.
        .where(Conversation.archived_at.is_(None))
        .where(
            # Exclude uncrowned compare columns. A crowned compare
            # column becomes a normal chat (its ``compare_group_id``
            # stays set, but ``CompareGroup.crowned_conversation_id``
            # points at it); filtering by ``compare_group_id IS NULL``
            # alone would drop the winners too. The simplest stable
            # check: only exclude rows whose group exists *and*
            # hasn't crowned them. We do this as a correlated
            # ``NOT IN`` to keep the SQL readable.
            (Conversation.compare_group_id.is_(None))
            | (
                Conversation.id.in_(
                    select(CompareGroup.crowned_conversation_id).where(
                        CompareGroup.crowned_conversation_id.isnot(None)
                    )
                )
            )
        )
        .order_by(Conversation.updated_at.desc())
    )
    if exclude_id is not None:
        base_select = base_select.where(Conversation.id != exclude_id)
    if q_norm:
        base_select = base_select.where(
            func.lower(Conversation.title).like(f"%{q_norm}%")
        )

    workspace_rows: list[Conversation] = []
    workspace_file_candidates: list[MentionFileCandidate] = []
    if workspace_id is not None:
        # Verify the workspace belongs to the caller before including
        # its chats — a malicious client shouldn't be able to enumerate
        # titles in someone else's workspace by guessing the id.
        ws = await db.get(Workspace, workspace_id)
        if ws is not None and ws.user_id == user.id:
            ws_result = await db.execute(
                base_select.where(Conversation.workspace_id == workspace_id).limit(limit)
            )
            workspace_rows = list(ws_result.scalars().all())

            # Workspace files: every UserFile under the workspace's Drive
            # folder subtree (notes, uploads, canvas text files). Notes are
            # ``document`` rows; canvases ride their backing ``canvas_text``
            # file — all UserFiles, so they reference via the same
            # ``file:`` mention mechanism. Hidden inline doc assets are
            # excluded.
            if ws.root_folder_id is not None:
                # Prefer the navigator name over the backing filename: a
                # canvas's backing file is always "Untitled canvas.md" and a
                # note's file carries an extension. Notes carry their title on
                # ``workspace_items`` (ref_id → file); canvases carry it on
                # ``workspace_canvas`` (text_file_id → file). Match the query
                # against those titles too, so searching by the name the user
                # sees actually finds the canvas/note.
                file_rows = (
                    await db.execute(
                        text(
                            """
                            WITH RECURSIVE subtree AS (
                                SELECT id FROM file_folders WHERE id = :root
                                UNION ALL
                                SELECT f.id FROM file_folders f
                                JOIN subtree s ON f.parent_id = s.id
                            )
                            SELECT f.id, f.filename, f.source_kind,
                                   COALESCE(wi.title, wci.title, wc.title)
                                       AS display_title
                            FROM files f
                            LEFT JOIN workspace_items wi
                              ON wi.ref_id = f.id
                             AND wi.workspace_id = :wsid
                            LEFT JOIN workspace_canvas wc
                              ON wc.text_file_id = f.id
                             AND wc.workspace_id = :wsid
                            LEFT JOIN workspace_items wci
                              ON wci.ref_id = wc.id
                             AND wci.workspace_id = :wsid
                             AND wci.kind = 'canvas'
                            WHERE f.folder_id IN (SELECT id FROM subtree)
                              AND f.trashed_at IS NULL
                              AND (f.source_kind IS NULL
                                   OR f.source_kind <> 'document_asset')
                              AND (:q = ''
                                   OR lower(f.filename) LIKE :qlike
                                   OR lower(coalesce(wi.title, '')) LIKE :qlike
                                   OR lower(coalesce(wci.title, '')) LIKE :qlike
                                   OR lower(coalesce(wc.title, '')) LIKE :qlike)
                            ORDER BY f.updated_at DESC
                            LIMIT :lim
                            """
                        ),
                        {
                            "root": str(ws.root_folder_id),
                            "wsid": str(workspace_id),
                            "q": q_norm,
                            "qlike": f"%{q_norm}%",
                            "lim": limit,
                        },
                    )
                ).all()
                for fid, fname, skind, item_title in file_rows:
                    kind = (
                        "note"
                        if skind == "document"
                        else "canvas"
                        if skind == "canvas_text"
                        else "file"
                    )
                    workspace_file_candidates.append(
                        MentionFileCandidate(
                            id=fid,
                            filename=item_title or fname or "Untitled",
                            kind=kind,
                        )
                    )

    # Recents: the same base but *excluding* anything already in
    # workspace_rows so the two lists don't duplicate the same chat.
    already_ids = {c.id for c in workspace_rows}
    recent_select = base_select.limit(limit + len(already_ids))
    recent_result = await db.execute(recent_select)
    recent_rows: list[Conversation] = [
        c for c in recent_result.scalars().all() if c.id not in already_ids
    ][:limit]

    # Resolve workspace titles in a single batch so the popover can
    # render "In workspace: Acme SRE" next to each candidate.
    workspace_ids = {
        c.workspace_id
        for c in (*workspace_rows, *recent_rows)
        if c.workspace_id is not None
    }
    workspace_title_map: dict[uuid.UUID, str] = {}
    if workspace_ids:
        ws_title_result = await db.execute(
            select(Workspace.id, Workspace.title).where(
                Workspace.id.in_(workspace_ids)
            )
        )
        workspace_title_map = {wid: title for wid, title in ws_title_result.all()}

    def to_candidate(c: Conversation) -> MentionCandidate:
        return MentionCandidate(
            id=c.id,
            title=(c.title or "Untitled chat").strip() or "Untitled chat",
            workspace_id=c.workspace_id,
            workspace_title=(
                workspace_title_map.get(c.workspace_id) if c.workspace_id else None
            ),
            updated_at=c.updated_at,
        )

    # Connectors the caller can invoke this turn (global + their grants +
    # the workspace's restricted ones). Filtered by the query substring.
    connector_candidates: list[MentionConnectorCandidate] = []
    try:
        from app.mcp.service import connectors_for_turn

        conns = await connectors_for_turn(
            db, user_id=user.id, workspace_id=workspace_id
        )
        for c in conns:
            if q_norm and q_norm not in c.name.lower() and q_norm not in c.slug:
                continue
            connector_candidates.append(
                MentionConnectorCandidate(
                    id=c.id,
                    name=c.name,
                    slug=c.slug,
                    kind=c.kind,
                    tool_count=len(c.tool_catalog or []),
                )
            )
            if len(connector_candidates) >= limit:
                break
    except Exception:  # noqa: BLE001 — autocomplete must never 500
        logger.exception("connector mention candidates failed")

    return MentionCandidatesResponse(
        workspace_context_id=workspace_id,
        workspace_candidates=[to_candidate(c) for c in workspace_rows],
        recent_candidates=[to_candidate(c) for c in recent_rows],
        workspace_file_candidates=workspace_file_candidates,
        connector_candidates=connector_candidates,
    )


@router.get("/conversations", response_model=list[ConversationSummary])
async def list_conversations(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    archived: bool = Query(default=False),
    # Paging and filters for the sidebar and Archive (R-047/R-098):
    #   scope=personal   only chats outside workspaces (the sidebar's list)
    #   folder=none|<id> only unfiled chats, or one folder's chats
    #   cursor           keyset continuation built from the previous page's
    #                    last row: "pinned|updated_at|id" (active) or
    #                    "archived_at|id" (archive). Stable while chats move.
    #   q                title contains (case-insensitive)
    scope: Literal["all", "personal"] = Query(default="all"),
    folder: str | None = Query(default=None, max_length=64),
    cursor: str | None = Query(default=None, max_length=200),
    q: str | None = Query(default=None, max_length=200),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> list[ConversationSummary]:
    """List conversations the caller owns.

    Per-chat sharing was removed, so the sidebar list is owned-only.
    (Chats inside a shared *project* are surfaced under the project
    view, not the global list.)

    ``archived`` flips the listing between the two surfaces: the default
    (``False``) returns the active sidebar list (``archived_at IS NULL``)
    ordered pinned-then-recent; ``True`` returns the Archive page's list
    (``archived_at IS NOT NULL``) ordered by most-recently-archived.
    """
    # Phase Z1 — temporary chat filtering:
    #   * Ephemeral chats are never listed; they're meant to be
    #     unfindable once the user navigates away.
    #   * Any expired chat (ephemeral or one_hour) is filtered out
    #     even if the sweeper hasn't reaped it yet, so the user never
    #     sees a stale row in the sidebar.
    # Compare mode (0029): non-crowned compare columns are hidden
    # from the main sidebar — they're only accessible via the
    # Compare view / archive. Once the user crowns a column it
    # becomes a first-class conversation and surfaces normally.
    now = datetime.now(timezone.utc)

    # Subquery of conversation ids that are part of an un-crowned
    # compare group (either still active or where the crown landed
    # on a *different* column). The main list excludes these.
    non_crowned_compare = (
        select(Conversation.id)
        .join(
            CompareGroup,
            Conversation.compare_group_id == CompareGroup.id,
        )
        .where(
            (CompareGroup.crowned_conversation_id.is_(None))
            | (CompareGroup.crowned_conversation_id != Conversation.id)
        )
        .subquery()
    )

    # Conversations the user has explicitly hidden from *their own*
    # sidebar ("remove from my history"). Parse the opaque id strings to
    # UUIDs, skipping any that don't parse so a malformed entry can't 500
    # the whole list.
    hidden_ids: list[uuid.UUID] = []
    for raw in (user.settings or {}).get("hidden_conversations", []) or []:
        try:
            hidden_ids.append(uuid.UUID(str(raw)))
        except (ValueError, TypeError, AttributeError):
            continue

    query = (
        select(Conversation)
        .where(Conversation.user_id == user.id)
        .where(
            (Conversation.temporary_mode.is_(None))
            | (Conversation.temporary_mode == "one_hour")
        )
        .where(
            (Conversation.expires_at.is_(None))
            | (Conversation.expires_at > now)
        )
        .where(Conversation.id.not_in(select(non_crowned_compare)))
        # The Ask panel's conversations live in the panel.
        .where(Conversation.ask_state.is_(None))
    )
    # Archive split: the active list hides archived chats; the archive
    # list shows only them, newest-archived first.
    if archived:
        query = query.where(Conversation.archived_at.is_not(None))
    else:
        query = query.where(Conversation.archived_at.is_(None))
    if hidden_ids:
        query = query.where(Conversation.id.not_in(hidden_ids))
    if scope == "personal":
        query = query.where(Conversation.workspace_id.is_(None))
    if folder == "none":
        query = query.where(Conversation.folder_id.is_(None))
    elif folder:
        folder_id = _uuid_or_none(folder)
        if folder_id is None:
            raise HTTPException(status_code=400, detail="Bad folder id")
        query = query.where(Conversation.folder_id == folder_id)
    if q and q.strip():
        needle = q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        query = query.where(Conversation.title.ilike(f"%{needle}%", escape="\\"))

    # ``id`` breaks ties, so rows sharing a timestamp page deterministically.
    pinned_rank = cast(Conversation.pinned, Integer)
    if archived:
        order = (Conversation.archived_at.desc(), Conversation.id.desc())
    else:
        order = (pinned_rank.desc(), Conversation.updated_at.desc(), Conversation.id.desc())
    if cursor:
        try:
            parts = cursor.split("|")
            if archived:
                at, cid = datetime.fromisoformat(parts[0]), uuid.UUID(parts[1])
                query = query.where(tuple_(Conversation.archived_at, Conversation.id) < (at, cid))
            else:
                cp, cu, cid = int(parts[0]), datetime.fromisoformat(parts[1]), uuid.UUID(parts[2])
                query = query.where(
                    tuple_(pinned_rank, Conversation.updated_at, Conversation.id) < (cp, cu, cid)
                )
        except (ValueError, IndexError):
            raise HTTPException(status_code=400, detail="Bad cursor")
        offset = 0
    result = await db.execute(
        query
        .order_by(*order)
        .limit(limit)
        .offset(offset)
    )
    out: list[ConversationSummary] = []
    for c in result.scalars().all():
        summary = ConversationSummary.model_validate(c)
        summary.role = "owner"
        out.append(summary)
    return out


@router.post(
    "/conversations",
    response_model=ConversationSummary,
    status_code=status.HTTP_201_CREATED,
)
async def create_conversation(
    payload: ConversationCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> ConversationSummary:
    # Phase Z1 — temporary chats. Compute ``expires_at`` from the
    # requested mode so the sweeper has a wall-clock deadline; the
    # client never sets the timestamp itself.
    expires_at: datetime | None = None
    if payload.temporary_mode == "one_hour":
        expires_at = datetime.now(timezone.utc) + timedelta(hours=1)
    elif payload.temporary_mode == "ephemeral":
        # 24h backstop — the frontend deletes proactively on
        # navigate-away, but if a tab crashes (or the user goes offline
        # mid-stream) the sweeper still cleans up eventually.
        expires_at = datetime.now(timezone.utc) + timedelta(hours=24)

    # Phase P1 — validate the requested workspace (if any). Ownership
    # is enforced here (not just on the workspaces endpoints) so a user
    # can't drop a chat into someone else's workspace via the create
    # payload; temporary + workspace is rejected because the sweeper
    # would otherwise need to think about cascading behaviour.
    workspace_id: uuid.UUID | None = None
    if payload.workspace_id is not None:
        if payload.temporary_mode is not None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Temporary chats can't belong to a workspace.",
            )
        # Owner or editor may start chats in the workspace; viewers can't.
        workspace, _wrole = await get_accessible_workspace(
            payload.workspace_id, user, db
        )
        require_workspace_write(_wrole)
        workspace_id = workspace.id
        # If the conversation didn't pick a model explicitly, inherit
        # the workspace's defaults — matches ChatGPT's behaviour where
        # opening a workspace-new-chat uses the workspace-level model.
        if payload.model_id is None and workspace.default_model_id:
            payload = payload.model_copy(
                update={"model_id": workspace.default_model_id}
            )
        if payload.provider_id is None and workspace.default_provider_id:
            payload = payload.model_copy(
                update={"provider_id": workspace.default_provider_id}
            )

    # Chat folders (0148) — validate the requested folder (personal-scope
    # only, so it's mutually exclusive with a workspace) and inherit its
    # default model when the payload didn't pick one. The folder's system
    # prompt is applied LIVE in the stream, so nothing is copied here.
    folder_id: uuid.UUID | None = None
    if payload.folder_id is not None and workspace_id is None:
        folder = await db.get(ChatFolder, payload.folder_id)
        if folder is None or folder.user_id != user.id:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Folder not found",
            )
        folder_id = folder.id
        if payload.model_id is None and folder.default_model_id:
            payload = payload.model_copy(
                update={"model_id": folder.default_model_id}
            )
        if payload.provider_id is None and folder.default_provider_id:
            payload = payload.model_copy(
                update={"provider_id": folder.default_provider_id}
            )

    # Workspace-wide default chat model — final defensive fallback for
    # callers (e.g. older clients, scripted API access) that POST a
    # create-conversation payload without an explicit model pair.
    # Precedence is:
    #
    #   1. payload.model_id / payload.provider_id  (already set above)
    #   2. workspace defaults                      (handled in the
    #                                               ``workspace_id`` block)
    #   3. app_settings.default_chat_*_id          (THIS block)
    #
    # The personal default lives client-side on ``users.settings`` and
    # is folded into the payload by the frontend before the POST, so
    # by the time it reaches here a non-NULL payload pair has *already*
    # honoured the personal default. This admin fallback only fires
    # when both the personal default and the workspace defaults were
    # empty — i.e. a fresh user starting a top-level chat with no
    # preferences set anywhere.
    if payload.model_id is None or payload.provider_id is None:
        # Per-org default chat model (org-scoped BYOK provider): resolve via
        # the creating user's org, falling back to the global default only for
        # no-org (self-host) callers — see app_settings.defaults precedence.
        eff = await load_effective_defaults(db)
        if eff.default_chat_configured:
            if payload.model_id is None:
                payload = payload.model_copy(
                    update={"model_id": eff.default_chat_model_id}
                )
            if payload.provider_id is None:
                payload = payload.model_copy(
                    update={"provider_id": eff.default_chat_provider_id}
                )

    conv = Conversation(
        user_id=user.id,
        title=payload.title,
        model_id=payload.model_id,
        provider_id=payload.provider_id,
        web_search_mode=payload.web_search_mode,
        # ``None`` here (the schema default) maps to a NULL column,
        # which the chat router treats as "use provider default" —
        # the right behaviour for every non-DeepSeek chat.
        reasoning_effort=payload.reasoning_effort,
        temporary_mode=payload.temporary_mode,
        expires_at=expires_at,
        workspace_id=workspace_id,
        folder_id=folder_id,
    )
    db.add(conv)
    await db.commit()
    await db.refresh(conv)
    return ConversationSummary.model_validate(conv)


async def _build_active_message_payloads(
    conv: Conversation, db: AsyncSession
) -> list[MessageResponse]:
    """Serialize a conversation's *active* thread (Phase 2.6).

    Loads every row once, resolves the active path from
    ``active_leaf_message_id`` (falling back to created_at order for
    legacy conversations), and attaches per-message version metadata so
    the client can render the ``‹ 2/3 ›`` pager. Only messages on the
    active path are returned — inactive sibling subtrees stay in the DB
    but off the wire.
    """
    rows = (
        (
            await db.execute(
                select(Message)
                .where(Message.conversation_id == conv.id)
                .order_by(Message.created_at.asc())
            )
        )
        .scalars()
        .all()
    )
    path = active_path(rows, conv.active_leaf_message_id)
    meta = version_meta(rows, path)
    payloads: list[MessageResponse] = []
    for m in path:
        resp = MessageResponse.model_validate(m)
        vm = meta.get(m.id)
        if vm is not None:
            resp.version_index = vm.index
            resp.version_count = vm.count
            resp.sibling_ids = vm.sibling_ids
        payloads.append(resp)
    return payloads


@router.get("/conversations/{conversation_id}", response_model=ConversationDetail)
async def get_conversation(
    conversation_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> ConversationDetail:
    conv, role = await get_accessible_conversation(conversation_id, user, db)
    messages = await _build_active_message_payloads(conv, db)
    participants = await load_participants(conv, db)
    return ConversationDetail.model_validate(
        {
            **conv.__dict__,
            "messages": messages,
            "role": role,
            "owner": {
                "user_id": participants.owner.user_id,
                "username": participants.owner.username,
                "email": participants.owner.email,
            },
            "collaborators": [
                {
                    "user_id": c.user_id,
                    "username": c.username,
                    "email": c.email,
                }
                for c in participants.collaborators
            ],
        }
    )


@router.post(
    "/conversations/{conversation_id}/messages/{message_id}/activate",
    response_model=ConversationDetail,
)
async def activate_message_version(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> ConversationDetail:
    """Switch the visible thread to a sibling version (Phase 2.6).

    ``message_id`` is the sibling the user picked from the ``‹ 2/3 ›``
    pager. We re-point ``active_leaf_message_id`` at the deepest
    most-recent descendant of that sibling so its whole continuation
    comes back into view, then return the freshly-resolved active path.
    """
    conv, role = await get_accessible_conversation(conversation_id, user, db)

    target = await db.get(Message, message_id)
    if target is None or target.conversation_id != conv.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Message not found"
        )

    rows = (
        (
            await db.execute(
                select(Message)
                .where(Message.conversation_id == conv.id)
                .order_by(Message.created_at.asc())
            )
        )
        .scalars()
        .all()
    )
    conv.active_leaf_message_id = descend_to_leaf(rows, message_id)
    await db.commit()
    await db.refresh(conv)

    messages = await _build_active_message_payloads(conv, db)
    participants = await load_participants(conv, db)
    return ConversationDetail.model_validate(
        {
            **conv.__dict__,
            "messages": messages,
            "role": role,
            "owner": {
                "user_id": participants.owner.user_id,
                "username": participants.owner.username,
                "email": participants.owner.email,
            },
            "collaborators": [
                {
                    "user_id": c.user_id,
                    "username": c.username,
                    "email": c.email,
                }
                for c in participants.collaborators
            ],
        }
    )


@router.patch("/conversations/{conversation_id}", response_model=ConversationSummary)
async def update_conversation(
    conversation_id: uuid.UUID,
    payload: ConversationUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> ConversationSummary:
    # Settings (title, pin, model defaults, web-search mode) belong to
    # the conversation owner. A collaborator changing them out from
    # under everyone else would be a footgun; their own toggles live
    # on the user-preference layer instead.
    conv = await _get_owned_conversation(conversation_id, user, db)

    if payload.title is not None:
        conv.title = payload.title
        # User renamed the chat themselves — the server must never overwrite
        # this with an auto-generated title, even on the first stream.
        conv.title_manually_set = True
    if payload.pinned is not None:
        conv.pinned = payload.pinned
    if payload.starred is not None:
        conv.starred = payload.starred
    # Workspace-chat visibility (creator-only, enforced by the owned-conv
    # guard above). "workspace" lets members read it; sharing a non-workspace
    # chat is meaningless.
    if "visibility" in payload.model_fields_set and payload.visibility is not None:
        if payload.visibility not in ("private", "workspace"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="visibility must be 'private' or 'workspace'.",
            )
        if payload.visibility == "workspace" and conv.workspace_id is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Only a workspace chat can be shared with a workspace.",
            )
        conv.visibility = payload.visibility
    if payload.web_search_mode is not None:
        conv.web_search_mode = payload.web_search_mode
    if payload.reasoning_effort is not None:
        conv.reasoning_effort = payload.reasoning_effort
    if payload.model_id is not None:
        conv.model_id = payload.model_id
    if payload.provider_id is not None:
        conv.provider_id = payload.provider_id
    # Phase 1 — per-conversation instructions. Honour only when the
    # client explicitly sent the field; an empty / whitespace string
    # clears the steer (stored as NULL), any other value is trimmed
    # and saved.
    if "system_prompt" in payload.model_fields_set:
        cleaned = (payload.system_prompt or "").strip()
        conv.system_prompt = cleaned or None
    if "memory_capture_paused" in payload.model_fields_set and payload.memory_capture_paused is not None:
        # Turning it back on covers what's said from now on, not what was said meanwhile.
        if conv.memory_capture_paused and not payload.memory_capture_paused:
            conv.memory_private_until = datetime.now(timezone.utc)
        conv.memory_capture_paused = payload.memory_capture_paused
    # "Keep this chat" — promote a temporary chat to a permanent one.
    # Only clearing is allowed; we never let a PATCH turn a normal chat
    # temporary (that's a creation-time decision). Dropping the mode also
    # clears the sweeper deadline so the chat can't be auto-deleted.
    if "temporary_mode" in payload.model_fields_set:
        if payload.temporary_mode is not None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="A chat can only be made permanent, not temporary.",
            )
        # Kept from now on: what was said while temporary stays out of memory.
        if conv.temporary_mode is not None:
            conv.memory_private_until = datetime.now(timezone.utc)
        conv.temporary_mode = None
        conv.expires_at = None
    # Phase P1 — workspace reassignment. Only honour the field when the
    # client explicitly sent it (``model_fields_set`` check) so this
    # PATCH stays idempotent for the common "just toggle pinned"
    # case. Temporary chats can't be workspaced — same reasoning as
    # in :func:`create_conversation`.
    if "workspace_id" in payload.model_fields_set:
        if payload.workspace_id is None:
            conv.workspace_id = None
        else:
            if conv.temporary_mode is not None:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Temporary chats can't belong to a workspace.",
                )
            # Owner or editor may move a chat into the workspace.
            workspace, _wrole = await get_accessible_workspace(
                payload.workspace_id, user, db
            )
            require_workspace_write(_wrole)
            conv.workspace_id = workspace.id
            # A workspace chat is never also in a personal folder — moving
            # into a workspace lifts it out of its folder.
            conv.folder_id = None

    # Chat folders (0148) — move this personal chat into / out of a folder.
    # Only honoured when the client explicitly sent the field. An explicit
    # null removes it from its folder; a UUID moves it (owner-validated).
    # Folders are personal, so a foldered chat can't also be in a workspace.
    if "folder_id" in payload.model_fields_set:
        if payload.folder_id is None:
            conv.folder_id = None
        else:
            if conv.workspace_id is not None:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="A workspace chat can't be put in a personal folder.",
                )
            folder = await db.get(ChatFolder, payload.folder_id)
            if folder is None or folder.user_id != user.id:
                raise HTTPException(
                    status_code=status.HTTP_404_NOT_FOUND,
                    detail="Folder not found",
                )
            conv.folder_id = folder.id

    await db.commit()
    await db.refresh(conv)
    return ConversationSummary.model_validate(conv)


# --------------------------------------------------------------------
# Branching — fork a conversation from a chosen message
# --------------------------------------------------------------------
@router.post(
    "/conversations/{conversation_id}/branch",
    response_model=ConversationSummary,
    status_code=status.HTTP_201_CREATED,
)
async def branch_conversation(
    conversation_id: uuid.UUID,
    payload: BranchConversationRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> ConversationSummary:
    """Fork an existing conversation from ``message_id``.

    Creates a brand-new conversation owned by the caller and copies
    every message in the source chat that was created at or before
    the fork point. Useful for "explore a different angle" flows
    without losing the original thread, and for collaborators who
    want to take a shared chat private.

    The new chat carries the source's model/provider defaults so
    the next ``send_message`` call uses the familiar setup, and
    records ``parent_conversation_id`` + ``parent_message_id`` so
    the UI can show a "branched from" chip back to the original.

    ACL: caller must be able to *read* the source (owner or
    accepted collaborator). The branch is always owned by the
    caller — nobody can plant a branch in another user's account.
    """
    src, _role = await get_accessible_conversation(conversation_id, user, db)

    fork_msg = await db.get(Message, payload.message_id)
    if fork_msg is None or fork_msg.conversation_id != src.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Fork-point message not found in this conversation.",
        )

    history_q = await db.execute(
        select(Message)
        .where(
            Message.conversation_id == src.id,
            Message.created_at <= fork_msg.created_at,
        )
        .order_by(Message.created_at.asc())
    )
    history = history_q.scalars().all()
    # Defensive — should be impossible since ``fork_msg`` itself
    # would be in the slice — but bail loudly rather than make an
    # empty branch.
    if not history:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Conversation has no messages to branch from.",
        )

    now = datetime.now(timezone.utc)
    base_title = (src.title or "").strip() or fallback_title(history[-1].content)
    # Subchats (``ephemeral``) read as "Subchat: …" and are born temporary;
    # ordinary branches read as "Branch: …" and persist. A subchat is a
    # top-level chat (no ``workspace_id``) because temporary chats can't
    # live in a workspace — the copied history is the context that matters.
    prefix = "Subchat" if payload.ephemeral else "Branch"
    branch_title = f"{prefix}: {base_title}"[:255]

    branch = Conversation(
        user_id=user.id,
        title=branch_title,
        title_manually_set=True,  # don't let the auto-titler stomp it
        model_id=src.model_id,
        provider_id=src.provider_id,
        web_search_mode=src.web_search_mode,
        parent_conversation_id=src.id,
        parent_message_id=fork_msg.id,
        branched_at=now,
        # Ephemeral branch = Subchat: hidden from the sidebar, swept after
        # 24h unless kept. The 24h backstop matches create_conversation's
        # ephemeral path; the frontend also deletes proactively on close.
        temporary_mode="ephemeral" if payload.ephemeral else None,
        expires_at=(now + timedelta(hours=24)) if payload.ephemeral else None,
        # What's copied here is someone's earlier words, maybe private ones or another
        # member's. Only what's said in the branch from now on counts.
        memory_capture_paused=src.memory_capture_paused,
        memory_captured_through=now,
        memory_private_until=now,
    )
    db.add(branch)
    await db.flush()  # need branch.id for the message rows

    # Copy each message verbatim. We deliberately preserve metrics
    # (token counts, ttft, cost) so the branch's history matches
    # what the user actually saw when they forked. New turns posted
    # after the fork are billed normally to whoever sends them.
    #
    # Phase 2.6 — rebuild the lineage in the copy: each row's parent is
    # the previously-copied row, and the last copied row becomes the
    # branch's active leaf. ``history`` is already created_at-ordered.
    prev_copy_id: uuid.UUID | None = None
    for src_msg in history:
        copy = Message(
            conversation_id=branch.id,
            role=src_msg.role,
            content=src_msg.content,
            sources=src_msg.sources,
            whiteboard_actions=src_msg.whiteboard_actions,
            attachments=src_msg.attachments,
            parent_id=prev_copy_id,
            prompt_tokens=src_msg.prompt_tokens,
            completion_tokens=src_msg.completion_tokens,
            ttft_ms=src_msg.ttft_ms,
            total_ms=src_msg.total_ms,
            cost_usd_micros=src_msg.cost_usd_micros,
            # Preserve original authorship so the "from Jane" chip
            # in shared chats stays accurate after a private fork.
            author_user_id=src_msg.author_user_id,
            created_at=src_msg.created_at,
        )
        db.add(copy)
        await db.flush()
        prev_copy_id = copy.id

    branch.active_leaf_message_id = prev_copy_id
    await db.commit()
    await db.refresh(branch)

    summary = ConversationSummary.model_validate(branch)
    summary.role = "owner"
    return summary


@router.post(
    "/conversations/{conversation_id}/archive",
    response_model=ConversationSummary,
)
async def archive_conversation(
    conversation_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> ConversationSummary:
    """Soft-archive a chat: hide it from the sidebar + global search and
    move it to the Archive page. Idempotent — re-archiving keeps the
    original timestamp. Owner-only (per ``_get_owned_conversation``)."""
    conv = await _get_owned_conversation(conversation_id, user, db)
    if conv.archived_at is None:
        conv.archived_at = datetime.now(timezone.utc)
        await db.commit()
        await db.refresh(conv)
    summary = ConversationSummary.model_validate(conv)
    summary.role = "owner"
    return summary


@router.post(
    "/conversations/{conversation_id}/unarchive",
    response_model=ConversationSummary,
)
async def unarchive_conversation(
    conversation_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> ConversationSummary:
    """Restore an archived chat back to the active sidebar list.
    Idempotent — a no-op on a chat that isn't archived."""
    conv = await _get_owned_conversation(conversation_id, user, db)
    if conv.archived_at is not None:
        conv.archived_at = None
        await db.commit()
        await db.refresh(conv)
    summary = ConversationSummary.model_validate(conv)
    summary.role = "owner"
    return summary


@router.delete(
    "/conversations/{conversation_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
)
async def delete_conversation(
    conversation_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> Response:
    conv = await db.get(Conversation, conversation_id)
    if conv is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found"
        )
    # Deletable by the chat's creator, or — for a workspace chat — by the
    # workspace owner, who administers the shared space and must be able to
    # prune any chat in it (a collaborator's chat carries their user_id, so
    # the plain creator check alone locks the owner out of their own
    # workspace). A collaborator still can't delete someone else's chat.
    allowed = conv.user_id == user.id
    if not allowed and conv.workspace_id is not None:
        ws = await db.get(Workspace, conv.workspace_id)
        allowed = ws is not None and ws.user_id == user.id
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found"
        )
    owner_id = conv.user_id
    from app.links.service import purge_sources

    await purge_sources(
        db,
        "chat_msg",
        (await db.execute(select(Message.id).where(Message.conversation_id == conv.id))).scalars().all(),
    )
    await db.delete(conv)
    await db.commit()

    # D4 — the conversation's messages are gone (ON DELETE CASCADE), so
    # any Chat Uploads file they were the last to reference is now an
    # orphan. Trash those so deleting chats actually reclaims storage.
    # Best-effort: a prune hiccup must never fail the delete the user
    # already got a 204 mindset for.
    if owner_id is not None:
        try:
            from app.files.chat_upload_prune import prune_orphaned_chat_uploads

            await prune_orphaned_chat_uploads(db, owner_id)
        except Exception:  # noqa: BLE001 — cleanup must never break delete
            logger.exception(
                "chat-uploads prune after conversation delete failed"
            )

    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ====================================================================
# Send message (enqueue stream)
# ====================================================================
async def _enforce_send_quotas(
    request: Request,
    user: User,
    db: AsyncSession,
    *,
    rate=None,
) -> None:
    """Block a chat-send when the user is rate-limited or over budget.

    Order matters: rate limit first (cheap, IP/key-based) so a runaway
    script eats Redis ops instead of database queries; then the
    budget check (one indexed range scan) for the real-money cap.

    On a budget block we also write an audit row before raising — the
    429 itself is intentionally vague so the user can't probe the
    exact cap by binary-searching message lengths.
    """
    await (rate or enforce_user_message_rate)(request, user)

    snapshot = await check_budget(db, user)
    if snapshot.verdict != "blocked":
        return

    try:
        await record_event(
            db,
            request=request,
            event_type=EVENT_BUDGET_EXCEEDED,
            user_id=user.id,
            identifier=user.username,
            detail=safe_dict(
                {
                    "window": snapshot.blocking_window,
                    "used": (
                        snapshot.daily_used
                        if snapshot.blocking_window == "daily"
                        else snapshot.monthly_used
                    ),
                    "cap": (
                        snapshot.daily_cap
                        if snapshot.blocking_window == "daily"
                        else snapshot.monthly_cap
                    ),
                }
            ),
        )
        await db.commit()
    except Exception:  # noqa: BLE001 — audit must never break the response
        logger.exception("Failed to record budget_exceeded audit event")

    if snapshot.blocking_window == "daily":
        msg = (
            "You've hit your daily token limit. Your budget resets at "
            "midnight UTC, or ask an admin to raise your daily cap."
        )
    else:
        msg = (
            "You've hit your monthly token limit. The budget resets at "
            "the start of next month, or ask an admin to raise your cap."
        )
    raise HTTPException(
        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        detail=msg,
    )


def _require_chat_owner(role: str) -> None:
    """Single-owner chats: only the creator may mutate the conversation.

    Workspace collaborators reach a chat through their workspace share
    (``get_accessible_conversation`` hands back ``role="collaborator"``)
    and can *read* the whole thread, but sending / editing / regenerating
    / continuing is reserved for the owner. Keeping chats single-author
    sidesteps the authorship-and-permission tangle of multi-party turns;
    a collaborator who wants to participate starts their own chat in the
    shared workspace. The frontend hides the composer for non-owners, so
    this is the defence-in-depth backstop, not the primary UX.
    """
    if role != "owner":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This chat is read-only — only its creator can send messages.",
        )


@router.post(
    "/conversations/{conversation_id}/messages",
    response_model=SendMessageResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def send_message(
    conversation_id: uuid.UUID,
    payload: SendMessageRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> SendMessageResponse:
    await _enforce_send_quotas(request, user, db)
    # Single-owner chats: a workspace collaborator can read this thread
    # but only its creator sends into it. The usage ledger keys on the
    # sender, so the owner always pays for their own chat.
    conv, role = await get_accessible_conversation(conversation_id, user, db)
    _require_chat_owner(role)

    # Resolve effective model + provider (request overrides conversation default).
    provider_id = payload.provider_id or conv.provider_id
    model_id = payload.model_id or conv.model_id
    if provider_id is None or not model_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=NO_MODEL,
        )

    provider = await db.get(ModelProvider, provider_id)
    if provider is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown provider"
        )
    # A person's own computer is theirs alone, and only for chat messages.
    computer_service.check_send(provider, user)
    # Single-tenant self-host: the shared provider pool is usable by any user;
    # only a disabled provider is refused.
    if not provider.enabled:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Provider is disabled"
        )

    # Custom Models — synthetic ``custom:<uuid>`` ids wrap a real base
    # model. Resolve here so we can enforce the per-user allowlist
    # against the *underlying* base model id (the synthetic id will
    # never be in ``user.allowed_models``). The conversation still
    # stores the synthetic id verbatim so reloading the chat snaps the
    # picker back to the custom model the user originally chose.
    from app.custom_models.resolver import is_custom_model_id, resolve_custom_model

    effective_model_id = model_id
    if is_custom_model_id(model_id):
        resolved = await resolve_custom_model(model_id, db)
        if resolved is None:
            from app.custom_models.resolver import unavailable_reason

            # 409 + plain words: the built-in Promptly model before an admin
            # has chosen the model behind it lands here.
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=await unavailable_reason(model_id, db, admin=user.role == "admin"),
            )
        effective_model_id = resolved.base_model_id

    # Enforce per-user model allowlist for non-admins. None = unrestricted.
    if not await is_model_allowed(
        user, db, model_id=model_id, base_model_id=effective_model_id
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You don't have access to that model. Ask an admin to grant it.",
        )

    # Resolve attachments up-front so an unknown ID fails the request loudly
    # instead of silently dropping context on the floor.
    attached_files = await resolve_attachments(db, payload.attachment_ids, user)
    attachment_snapshots = (
        [attachment_snapshot(f) for f in attached_files] if attached_files else None
    )

    if conv.ask_state and not ask_panel.claim(conv.id):
        raise HTTPException(status_code=status.HTTP_425_TOO_EARLY, detail="Still answering your last question.")

    # Persist the user message immediately so the client can optimistically
    # render it before the stream opens.
    #
    # Phase 2.6 — link it into the lineage: its parent is whatever leaf
    # was active, and it becomes the new active leaf. The assistant reply
    # streamed in response will then hang off this user message.
    prev_leaf_id = conv.active_leaf_message_id
    user_msg = Message(
        conversation_id=conv.id,
        role="user",
        content=payload.content,
        attachments=attachment_snapshots,
        parent_id=prev_leaf_id,
        # Phase 4b — record who actually sent the turn so the UI can
        # render "from Jane" chips on shared chats.
        author_user_id=user.id,
        looking_at=clean_looking_at(payload.looking_at) if conv.ask_state else None,
    )
    db.add(user_msg)
    await db.flush()
    conv.active_leaf_message_id = user_msg.id
    from app.links.service import sync_text

    await sync_text(db, "chat_msg", user_msg.id, payload.content, user_id=user.id)

    # Set a *provisional* title so the sidebar has something meaningful the
    # moment the POST returns. An AI-generated title will replace it at the
    # end of the stream (see `_stream_generator`). If the user has already
    # renamed the chat we leave their title alone.
    if not conv.title and not conv.title_manually_set:
        conv.title = fallback_title(payload.content)

    # Remember the last-used model on the conversation so subsequent sends
    # work without re-specifying.
    conv.model_id = model_id
    conv.provider_id = provider_id
    if payload.web_search_mode is not None:
        conv.web_search_mode = payload.web_search_mode
    # Same override-then-persist semantics as ``web_search_mode``.
    # ``None`` keeps whatever the conversation already had so the
    # dropdown only writes back when the user actually picks a value.
    if payload.reasoning_effort is not None:
        conv.reasoning_effort = payload.reasoning_effort
    conv.updated_at = datetime.now(timezone.utc)
    # Phase Z1 — slide the 1-hour TTL forward on every send. Ephemeral
    # chats keep their original 24h backstop (the frontend deletes
    # them on navigate-away long before the backstop matters).
    if conv.temporary_mode == "one_hour":
        conv.expires_at = datetime.now(timezone.utc) + timedelta(hours=1)

    await db.commit()
    await db.refresh(user_msg)

    # Phase 9 — if the user opted to index large attachments for this chat,
    # chunk + embed them now (synchronously, before the stream opens) so the
    # very first reply can retrieve from them instead of inlining + truncating.
    # Best-effort: any failure (or no embedder configured) falls back to the
    # normal inline-preamble path.
    if payload.index_attachments and attached_files:
        try:
            from app.background import spawn
            from app.chat.attachment_rag import (
                conversation_indexed_file_ids,
                index_turn_attachments,
            )

            # In its own task with its own session, as interactive work,
            # and waited on for a bounded time: a big file on a slow
            # embedder used to hold the send request past the client's 30 s
            # timeout. If it isn't done in time this turn inlines the file
            # and indexing finishes for the next turns (R-320).
            task = spawn(
                index_turn_attachments(
                    conv.id, [f.id for f in attached_files], interactive=True
                ),
                name=f"index-attachments-{conv.id}",
            )
            n_indexed = 0
            if task is not None:
                done, _ = await asyncio.wait({task}, timeout=_ATTACHMENT_INDEX_WAIT_SECONDS)
                if task in done and not task.cancelled() and task.exception() is None:
                    n_indexed = task.result()
            if n_indexed and user_msg.attachments:
                # Flag them on the turn: it retrieves these instead of
                # inlining them (they were too big), which a regenerate
                # needs to know too.
                indexed_now = await conversation_indexed_file_ids(db, conv.id)
                user_msg.attachments = [
                    {**a, "rag": True}
                    if isinstance(a, dict) and _uuid_or_none(a.get("id")) in indexed_now
                    else a
                    for a in user_msg.attachments
                ]
        except Exception:  # noqa: BLE001
            logger.exception(
                "attachment indexing failed for conversation %s", conv.id
            )

    # Collaborator activity on a shared chat → ping the owner so
    # they don't miss the new turn while they're elsewhere in the
    # app. Owner sends nothing to themselves. Kept best-effort; a
    # push failure never blocks the stream kicking off.
    if conv.user_id != user.id:
        try:
            from app.notifications import notify_user

            preview = (payload.content or "").strip().replace("\n", " ")
            if len(preview) > 120:
                preview = preview[:117] + "..."
            await notify_user(
                user_id=conv.user_id,
                category="shared_message",
                title=f"New message from {user.username}",
                body=preview or "(empty message)",
                url=f"/chat/{conv.id}",
                tag=f"promptly-shared-{conv.id}",
                actor_user_id=user.id,
            )
        except Exception:  # pragma: no cover — push is never critical
            logging.getLogger("promptly.chat.push").warning(
                "push-dispatch-failed", exc_info=True
            )

    effective_mode = (
        payload.web_search_mode
        if payload.web_search_mode is not None
        else (conv.web_search_mode or "off")
    )
    effective_reasoning = (
        payload.reasoning_effort
        if payload.reasoning_effort is not None
        else conv.reasoning_effort
    )
    stream_id = uuid.uuid4()
    ctx: StreamContext = {
        "conversation_id": str(conv.id),
        "user_message_id": str(user_msg.id),
        "provider_id": str(provider_id),
        "model_id": model_id,
        "web_search_mode": effective_mode,
        "temperature": payload.temperature,
        "max_tokens": payload.max_tokens,
        "tools_enabled": bool(payload.tools_enabled),
        # Voice mode (Phase 2): a spoken turn. Only ``SendMessageRequest``
        # carries this; edit/regenerate payloads default to False via
        # getattr. Drives the brevity system-prompt + token backstop.
        "voice": bool(getattr(payload, "voice", False)),
        "reasoning_effort": effective_reasoning,
        # A new message may be answered by rule (chat/instant.py). An edit or
        # a "try again" never is: that would do it a second time.
        "instant": bool(payload.tools_enabled),
    }
    # The reply is generated from its own DB session, so this turn must be
    # on disk before generation starts.
    await db.commit()
    await enqueue_stream(stream_id, ctx)
    await _start_generation(stream_id, conv.id, user, request)
    if conv.ask_state:
        ask_panel.sent(conv.id)

    return SendMessageResponse(
        stream_id=stream_id,
        user_message=MessageResponse.model_validate(user_msg),
    )


@router.post(
    "/conversations/{conversation_id}/messages/{message_id}/edit",
    response_model=SendMessageResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def edit_and_resend_message(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    payload: EditMessageRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> SendMessageResponse:
    """Rewrite a user message and regenerate the assistant reply.

    Constraints (returned as 4xx, not silently swallowed):

    * ``message_id`` must belong to ``conversation_id``.
    * The message must be a *user* message — editing assistant replies is
      a different feature (regeneration without text change).
    Side effects on success (Phase 2.6 — versioned, non-destructive):

    * A new user message is inserted as a *sibling* of the original
      (same lineage parent), carrying over the original's attachments.
      Nothing is overwritten or deleted — the original turn and every
      reply downstream of it are preserved off the active path and
      reachable via the version pager.
    * The edited turn becomes the active leaf; a fresh stream is enqueued
      against it. The response body matches ``send_message``'s shape, but
      ``user_message`` is the *new* (edited) message, so the frontend
      swaps the old turn out and streams the new reply.
    """
    # Quota gates apply to every regenerate too — otherwise the
    # easiest way around a budget cap is to spam the "edit" button.
    await _enforce_send_quotas(request, user, db)
    # Single-owner chats: only the creator may edit/resend. (The author
    # check further down stays as defence-in-depth for legacy rows.)
    conv, role = await get_accessible_conversation(conversation_id, user, db)
    _require_chat_owner(role)

    target = await db.get(Message, message_id)
    if target is None or target.conversation_id != conv.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Message not found"
        )
    if target.role != "user":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only user messages can be edited.",
        )
    # Author check — only the user who originally sent the message
    # may rewrite it. ``author_user_id`` is backfilled to the
    # conversation owner for legacy rows so single-user chats work
    # exactly as they did before sharing existed.
    author = target.author_user_id or conv.user_id
    if author != user.id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only edit messages you sent.",
        )

    # Phase 2.6 — no "most recent user message" constraint anymore.
    # Editing creates a *sibling* user turn (it does not rewrite or
    # delete anything), so editing an older turn is safe: the previous
    # version and its whole continuation are preserved off the active
    # path and reachable via the version pager.

    # Resolve the effective model + provider for the regeneration.
    # Mirrors send_message: caller may override per-request, otherwise
    # falls back to the conversation default. Same ACL rules apply.
    provider_id = payload.provider_id or conv.provider_id
    model_id = payload.model_id or conv.model_id
    if provider_id is None or not model_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=NO_MODEL,
        )

    provider = await db.get(ModelProvider, provider_id)
    if provider is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown provider"
        )
    # A person's own computer is theirs alone, and only for chat messages.
    computer_service.check_send(provider, user)
    owner_ok = provider.user_id is None or provider.user_id == user.id
    if not owner_ok:
        owner = await db.get(User, provider.user_id)
        owner_ok = (
            owner is not None and owner.role == "admin" and user.role != "admin"
        )
        if not owner_ok:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown provider"
            )
    if not provider.enabled:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Provider is disabled"
        )

    # Mirror ``send_message``: resolve synthetic ``custom:<uuid>`` ids
    # to their base model id before the allowlist check so non-admins
    # can still regenerate against a custom model they were originally
    # allowed to pick.
    from app.custom_models.resolver import is_custom_model_id, resolve_custom_model

    effective_model_id_for_check = model_id
    if is_custom_model_id(model_id):
        resolved = await resolve_custom_model(model_id, db)
        if resolved is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unknown or disabled custom model",
            )
        effective_model_id_for_check = resolved.base_model_id

    if not await is_model_allowed(
        user, db, model_id=model_id, base_model_id=effective_model_id_for_check
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You don't have access to that model. Ask an admin to grant it.",
        )

    # Phase 2.6 — create the edited message as a *sibling* of the
    # original (same lineage parent), carrying over the attachments. The
    # new turn becomes the active leaf; the regenerated assistant reply
    # will hang off it. The original user turn and everything downstream
    # of it stay in the DB, off the active path.
    edited = Message(
        conversation_id=conv.id,
        role="user",
        content=payload.content,
        attachments=target.attachments,
        parent_id=target.parent_id,
        author_user_id=user.id,
        looking_at=target.looking_at,
    )
    db.add(edited)
    await db.flush()
    conv.active_leaf_message_id = edited.id
    from app.links.service import sync_text

    await sync_text(db, "chat_msg", edited.id, payload.content, user_id=user.id)

    # Update conv defaults so the next plain ``send_message`` works
    # without re-specifying — same behavior as send_message.
    conv.model_id = model_id
    conv.provider_id = provider_id
    if payload.web_search_mode is not None:
        conv.web_search_mode = payload.web_search_mode
    if payload.reasoning_effort is not None:
        conv.reasoning_effort = payload.reasoning_effort
    conv.updated_at = datetime.now(timezone.utc)

    await db.commit()
    await db.refresh(edited)

    effective_mode = (
        payload.web_search_mode
        if payload.web_search_mode is not None
        else (conv.web_search_mode or "off")
    )
    effective_reasoning = (
        payload.reasoning_effort
        if payload.reasoning_effort is not None
        else conv.reasoning_effort
    )
    stream_id = uuid.uuid4()
    ctx: StreamContext = {
        "conversation_id": str(conv.id),
        "user_message_id": str(edited.id),
        "provider_id": str(provider_id),
        "model_id": model_id,
        "web_search_mode": effective_mode,
        "temperature": payload.temperature,
        "max_tokens": payload.max_tokens,
        "tools_enabled": bool(payload.tools_enabled),
        # Voice mode (Phase 2): a spoken turn. Only ``SendMessageRequest``
        # carries this; edit/regenerate payloads default to False via
        # getattr. Drives the brevity system-prompt + token backstop.
        "voice": bool(getattr(payload, "voice", False)),
        "reasoning_effort": effective_reasoning,
    }
    # The reply is generated from its own DB session, so this turn must be
    # on disk before generation starts.
    await db.commit()
    await enqueue_stream(stream_id, ctx)
    await _start_generation(stream_id, conv.id, user, request)

    return SendMessageResponse(
        stream_id=stream_id,
        user_message=MessageResponse.model_validate(edited),
    )


@router.patch(
    "/conversations/{conversation_id}/messages/{message_id}",
    response_model=MessageResponse,
)
async def patch_assistant_message(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    payload: PatchAssistantMessageRequest,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> MessageResponse:
    """In-place rewrite of an assistant reply.

    Different from :func:`edit_and_resend_message` (which targets
    user messages and re-streams a fresh reply). This endpoint is
    purely cosmetic — the owner is hand-correcting words the model
    already wrote (typos, scrub stray placeholders, tighten prose)
    without paying tokens for a regeneration.

    Constraints (returned as 4xx, never silent):

    * ``message_id`` must belong to ``conversation_id``.
    * The target message must have ``role == "assistant"``. User
      messages have their own dedicated edit-and-resend flow which
      is the right tool for "I meant to ask something different".
      System messages are managed by the server (compaction
      summaries, project prompts, etc.) and aren't user-editable.
    * Only the conversation **owner** may patch assistant content.
      Letting collaborators rewrite the AI's words on a chat they
      don't own would silently mutate the owner's record. They can
      still edit their own user messages via the existing endpoint.

    Side effects on success:

    * ``messages.content`` is overwritten in place.
    * ``messages.edited_at`` is stamped to NOW so the UI can show
      an "edited" badge.
    * ``messages.sources`` / ``attachments`` / token metrics /
      cost / ``whiteboard_actions`` are intentionally untouched —
      we trust the owner to make the new prose match the metadata
      that's already there. (If they edit out a quoted citation
      the source list will look orphaned, which is fine.)
    """
    # No quota debit and no need for the heavier streaming
    # ``get_accessible_conversation`` walk — owner-only is the
    # entire ACL.
    conv = await db.get(Conversation, conversation_id)
    if conv is None or conv.user_id != user.id:
        # 404 instead of 403 to avoid leaking the existence of a
        # conversation the caller can't see.
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found"
        )

    target = await db.get(Message, message_id)
    if target is None or target.conversation_id != conv.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Message not found"
        )
    if target.role != "assistant":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Only assistant messages can be patched in place. Use "
                "/edit on user messages."
            ),
        )

    new_content = payload.content.strip()
    if not new_content:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Content can't be empty.",
        )
    # No-op fast-path so a stray re-save with identical text doesn't
    # bump the edited_at stamp.
    if new_content == (target.content or ""):
        return MessageResponse.model_validate(target)

    target.content = new_content
    target.edited_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(target)
    return MessageResponse.model_validate(target)


@router.delete(
    "/conversations/{conversation_id}/messages/{message_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
)
async def delete_message(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> Response:
    """Delete a single message.

    Owner-only, and deletes exactly the targeted row — unlike the
    edit/regenerate flows which also drop everything after their
    target. We intentionally keep this surgical: removing one message
    (e.g. a bad assistant reply, or a question the user no longer wants
    in the transcript) shouldn't cascade and wipe later turns. The
    caller is trusted to delete what they mean to; an orphaned
    user/assistant pair is a valid (if lopsided) transcript.
    """
    conv = await db.get(Conversation, conversation_id)
    if conv is None or conv.user_id != user.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found"
        )

    target = await db.get(Message, message_id)
    if target is None or target.conversation_id != conv.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Message not found"
        )

    # Phase 2.6 — re-link the lineage before deleting so children aren't
    # orphaned (the FK is ``SET NULL``, which would sever the active-path
    # walk). Splice them onto the deleted row's parent, and slide the
    # active leaf back if it pointed at this row.
    await db.execute(
        update(Message)
        .where(Message.parent_id == target.id)
        .values(parent_id=target.parent_id)
    )
    if conv.active_leaf_message_id == target.id:
        conv.active_leaf_message_id = target.parent_id

    from app.links.service import purge_sources

    await purge_sources(db, "chat_msg", [target.id])
    await db.delete(target)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/conversations/{conversation_id}/messages/{message_id}/regenerate",
    response_model=SendMessageResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def regenerate_assistant_message(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    payload: RegenerateMessageRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> SendMessageResponse:
    """Re-stream an assistant reply without rewriting the user message.

    Constraints (returned as 4xx):

    * ``message_id`` must be an *assistant* message in this conversation.
    * Its lineage parent must be a user message; regenerating an
      assistant message with no prompt would just re-emit the system
      preamble.

    Side effects on success (Phase 2.6 — versioned, non-destructive):

    * Nothing is deleted. The fresh answer streams in as a *sibling* of
      the target (both share the user prompt as their ``parent_id``), so
      the previous answer — and any conversation that branched off it —
      is preserved off the active path and reachable via the version
      pager.
    * The active leaf is moved back to the prompt for the in-flight
      regeneration, then to the new assistant reply once it completes.
    * A fresh stream is enqueued against the prompt. Callers may override
      ``provider_id`` / ``model_id`` to power the "try a different model"
      button; omitting them regenerates with the conversation's defaults.

    The response shape matches ``send_message`` and ``edit_and_resend``
    so the frontend streaming hook stays unchanged — we just hand back
    the *preceding user message* in ``user_message`` because that's what
    the stream is being driven from.
    """
    # Same quota treatment as edit — otherwise "regenerate" becomes a
    # budget escape hatch.
    await _enforce_send_quotas(request, user, db)
    conv, role = await get_accessible_conversation(conversation_id, user, db)
    _require_chat_owner(role)

    target = await db.get(Message, message_id)
    if target is None or target.conversation_id != conv.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Message not found"
        )
    if target.role != "assistant":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only assistant messages can be regenerated.",
        )

    # Phase 2.6 — the prompt is simply this reply's lineage parent. We no
    # longer require it to be the most-recent assistant: regenerating
    # produces a *sibling* answer rather than destroying anything, so an
    # older turn can be regenerated safely (its previous continuation is
    # preserved off the active path).
    prompt = await db.get(Message, target.parent_id) if target.parent_id else None
    if prompt is None or prompt.role != "user":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No user prompt precedes this assistant message.",
        )

    # Resolve model/provider — identical rules to edit_and_resend_message.
    # The common case is "no body at all, reuse defaults", so the happy
    # path doesn't even touch the provider lookup branch.
    provider_id = payload.provider_id or conv.provider_id
    model_id = payload.model_id or conv.model_id
    if provider_id is None or not model_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=NO_MODEL,
        )

    provider = await db.get(ModelProvider, provider_id)
    if provider is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown provider"
        )
    # A person's own computer is theirs alone, and only for chat messages.
    computer_service.check_send(provider, user)
    owner_ok = provider.user_id is None or provider.user_id == user.id
    if not owner_ok:
        owner = await db.get(User, provider.user_id)
        owner_ok = (
            owner is not None and owner.role == "admin" and user.role != "admin"
        )
        if not owner_ok:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown provider"
            )
    if not provider.enabled:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Provider is disabled"
        )

    # Resolve ``custom:<uuid>`` to the underlying base model id for
    # the allowlist check. See :func:`send_message` for the full
    # rationale — in short: the synthetic id will never be in
    # ``user.allowed_models`` but the base one is.
    from app.custom_models.resolver import is_custom_model_id, resolve_custom_model

    effective_model_id_for_check = model_id
    if is_custom_model_id(model_id):
        resolved = await resolve_custom_model(model_id, db)
        if resolved is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unknown or disabled custom model",
            )
        effective_model_id_for_check = resolved.base_model_id

    if not await is_model_allowed(
        user, db, model_id=model_id, base_model_id=effective_model_id_for_check
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You don't have access to that model. Ask an admin to grant it.",
        )

    # Phase 2.6 — no deletes. The new answer streams in as a *sibling* of
    # ``target`` (both hang off ``prompt``). We re-point the active leaf
    # back to the prompt so the in-flight regeneration renders in place;
    # the streamed assistant becomes the new leaf when it finishes.
    conv.active_leaf_message_id = prompt.id

    # Persist any model override onto the conversation so the next plain
    # send picks up the choice, mirroring send_message/edit semantics.
    conv.model_id = model_id
    conv.provider_id = provider_id
    if payload.web_search_mode is not None:
        conv.web_search_mode = payload.web_search_mode
    if payload.reasoning_effort is not None:
        conv.reasoning_effort = payload.reasoning_effort
    conv.updated_at = datetime.now(timezone.utc)

    await db.commit()
    await db.refresh(prompt)

    effective_mode = (
        payload.web_search_mode
        if payload.web_search_mode is not None
        else (conv.web_search_mode or "off")
    )
    effective_reasoning = (
        payload.reasoning_effort
        if payload.reasoning_effort is not None
        else conv.reasoning_effort
    )
    stream_id = uuid.uuid4()
    ctx: StreamContext = {
        "conversation_id": str(conv.id),
        "user_message_id": str(prompt.id),
        "provider_id": str(provider_id),
        "model_id": model_id,
        "web_search_mode": effective_mode,
        "temperature": payload.temperature,
        "max_tokens": payload.max_tokens,
        "tools_enabled": bool(payload.tools_enabled),
        # Voice mode (Phase 2): a spoken turn. Only ``SendMessageRequest``
        # carries this; edit/regenerate payloads default to False via
        # getattr. Drives the brevity system-prompt + token backstop.
        "voice": bool(getattr(payload, "voice", False)),
        "reasoning_effort": effective_reasoning,
        "restore_leaf_id": str(target.id),
    }
    # The reply is generated from its own DB session, so this turn must be
    # on disk before generation starts.
    await db.commit()
    await enqueue_stream(stream_id, ctx)
    await _start_generation(stream_id, conv.id, user, request)

    return SendMessageResponse(
        stream_id=stream_id,
        user_message=MessageResponse.model_validate(prompt),
    )


@router.post(
    "/conversations/{conversation_id}/messages/{message_id}/continue",
    response_model=SendMessageResponse,
    status_code=status.HTTP_202_ACCEPTED,
)
async def continue_assistant_message(
    conversation_id: uuid.UUID,
    message_id: uuid.UUID,
    payload: RegenerateMessageRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> SendMessageResponse:
    """Resume a *truncated* assistant reply, appending to the same bubble.

    Unlike regenerate (which produces a fresh sibling answer), continue
    keeps the existing reply and streams more text onto the end of it.
    The generator splices the partial answer into the prompt as context
    and writes the continuation back onto this message row.

    Constraints (returned as 4xx):

    * ``message_id`` must be an *assistant* message in this conversation.
    * It must be the conversation's current active leaf — we only ever
      continue the reply the user is actually looking at, never an older
      off-path version.
    * Its lineage parent must be a user message.
    """
    await _enforce_send_quotas(request, user, db)
    conv, role = await get_accessible_conversation(conversation_id, user, db)
    _require_chat_owner(role)

    target = await db.get(Message, message_id)
    if target is None or target.conversation_id != conv.id:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Message not found"
        )
    if target.role != "assistant":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only assistant messages can be continued.",
        )
    if conv.active_leaf_message_id != target.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only the latest reply on the active path can be continued.",
        )

    prompt = await db.get(Message, target.parent_id) if target.parent_id else None
    if prompt is None or prompt.role != "user":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No user prompt precedes this assistant message.",
        )

    # Reuse the conversation's configured model/provider; allow the same
    # optional overrides regenerate supports (kept for symmetry, rarely
    # used for a continuation).
    provider_id = payload.provider_id or conv.provider_id
    model_id = payload.model_id or conv.model_id
    if provider_id is None or not model_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=NO_MODEL,
        )

    provider = await db.get(ModelProvider, provider_id)
    if provider is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown provider"
        )
    # A person's own computer is theirs alone, and only for chat messages.
    computer_service.check_send(provider, user)
    owner_ok = provider.user_id is None or provider.user_id == user.id
    if not owner_ok:
        owner = await db.get(User, provider.user_id)
        owner_ok = (
            owner is not None and owner.role == "admin" and user.role != "admin"
        )
        if not owner_ok:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown provider"
            )
    if not provider.enabled:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Provider is disabled"
        )

    # ``custom:<uuid>`` → base model id for the allowlist check (see
    # send_message / regenerate for the full rationale).
    from app.custom_models.resolver import is_custom_model_id, resolve_custom_model

    effective_model_id_for_check = model_id
    if is_custom_model_id(model_id):
        resolved = await resolve_custom_model(model_id, db)
        if resolved is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unknown or disabled custom model",
            )
        effective_model_id_for_check = resolved.base_model_id

    if not await is_model_allowed(
        user, db, model_id=model_id, base_model_id=effective_model_id_for_check
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You don't have access to that model. Ask an admin to grant it.",
        )

    # The active leaf stays on ``target`` — we're extending it in place.
    conv.model_id = model_id
    conv.provider_id = provider_id
    if payload.web_search_mode is not None:
        conv.web_search_mode = payload.web_search_mode
    if payload.reasoning_effort is not None:
        conv.reasoning_effort = payload.reasoning_effort
    conv.updated_at = datetime.now(timezone.utc)
    await db.commit()
    await db.refresh(prompt)

    effective_mode = (
        payload.web_search_mode
        if payload.web_search_mode is not None
        else (conv.web_search_mode or "off")
    )
    effective_reasoning = (
        payload.reasoning_effort
        if payload.reasoning_effort is not None
        else conv.reasoning_effort
    )
    stream_id = uuid.uuid4()
    ctx: StreamContext = {
        "conversation_id": str(conv.id),
        "user_message_id": str(prompt.id),
        "provider_id": str(provider_id),
        "model_id": model_id,
        "web_search_mode": effective_mode,
        "temperature": payload.temperature,
        "max_tokens": payload.max_tokens,
        "tools_enabled": bool(payload.tools_enabled),
        # Voice mode (Phase 2): a spoken turn. Only ``SendMessageRequest``
        # carries this; edit/regenerate payloads default to False via
        # getattr. Drives the brevity system-prompt + token backstop.
        "voice": bool(getattr(payload, "voice", False)),
        "reasoning_effort": effective_reasoning,
        "continue_from_message_id": str(target.id),
    }
    # The reply is generated from its own DB session, so this turn must be
    # on disk before generation starts.
    await db.commit()
    await enqueue_stream(stream_id, ctx)
    await _start_generation(stream_id, conv.id, user, request)

    return SendMessageResponse(
        stream_id=stream_id,
        user_message=MessageResponse.model_validate(prompt),
    )


@router.post("/enhance-prompt", response_model=EnhancePromptResponse)
async def enhance_prompt_endpoint(
    payload: EnhancePromptRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> EnhancePromptResponse:
    """Rewrite a rough composer draft into a sharper prompt (Phase 3.2).

    Stateless — no conversation, nothing persisted. Uses the caller's
    selected model (or any model they're allowed to use). Quota-checked
    like a send so it can't be abused as a free generation backdoor.
    """
    from app.chat.enhance import enhance_prompt
    from app.custom_models.resolver import is_custom_model_id, resolve_custom_model

    await _enforce_send_quotas(request, user, db)

    provider_id = payload.provider_id
    model_id = payload.model_id
    if provider_id is None or not model_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Pick a model before enhancing a prompt.",
        )

    provider = await db.get(ModelProvider, provider_id)
    if provider is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown provider"
        )
    # A person's own computer is theirs alone, and only for chat messages.
    computer_service.check_send(provider, user, chat=False)
    owner_ok = provider.user_id is None or provider.user_id == user.id
    if not owner_ok:
        owner = await db.get(User, provider.user_id)
        owner_ok = (
            owner is not None and owner.role == "admin" and user.role != "admin"
        )
        if not owner_ok:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown provider"
            )
    if not provider.enabled:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Provider is disabled"
        )

    effective_model_id = model_id
    if is_custom_model_id(model_id):
        resolved = await resolve_custom_model(model_id, db)
        if resolved is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unknown or disabled custom model",
            )
        provider = resolved.base_provider
        effective_model_id = resolved.base_model_id

    if not await is_model_allowed(
        user, db, model_id=model_id, base_model_id=effective_model_id
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You don't have access to that model. Ask an admin to grant it.",
        )

    try:
        improved = await enhance_prompt(
            text=payload.text,
            provider=provider,
            model_id=effective_model_id,
            mode=payload.mode,
        )
    except ProviderError as e:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Prompt enhancement failed: {e}",
        ) from e

    return EnhancePromptResponse(enhanced=improved)


@router.post("/edit-artifact", response_model=ArtifactEditResponse)
async def edit_artifact_endpoint(
    payload: ArtifactEditRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> ArtifactEditResponse:
    """Apply a natural-language change to a code artifact (Phase 5).

    Stateless — no conversation, nothing persisted. The side panel sends
    the current artifact source + a one-line change request and gets the
    full updated source back, which it swaps into the draft in place.
    Quota-checked and model-gated exactly like ``enhance-prompt``.
    """
    from app.chat.artifact_edit import edit_artifact
    from app.custom_models.resolver import is_custom_model_id, resolve_custom_model

    await _enforce_send_quotas(request, user, db)

    provider_id = payload.provider_id
    model_id = payload.model_id
    if provider_id is None or not model_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Pick a model before editing an artifact.",
        )

    provider = await db.get(ModelProvider, provider_id)
    if provider is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown provider"
        )
    # A person's own computer is theirs alone, and only for chat messages.
    computer_service.check_send(provider, user, chat=False)
    owner_ok = provider.user_id is None or provider.user_id == user.id
    if not owner_ok:
        owner = await db.get(User, provider.user_id)
        owner_ok = (
            owner is not None and owner.role == "admin" and user.role != "admin"
        )
        if not owner_ok:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown provider"
            )
    if not provider.enabled:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail="Provider is disabled"
        )

    effective_model_id = model_id
    if is_custom_model_id(model_id):
        resolved = await resolve_custom_model(model_id, db)
        if resolved is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unknown or disabled custom model",
            )
        provider = resolved.base_provider
        effective_model_id = resolved.base_model_id

    if not await is_model_allowed(
        user, db, model_id=model_id, base_model_id=effective_model_id
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You don't have access to that model. Ask an admin to grant it.",
        )

    try:
        updated = await edit_artifact(
            source=payload.source,
            language=payload.language,
            instruction=payload.instruction,
            provider=provider,
            model_id=effective_model_id,
        )
    except ProviderError as e:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Artifact edit failed: {e}",
        ) from e

    return ArtifactEditResponse(updated=updated)


async def _conversation_llm(
    conv: Conversation, db: AsyncSession
) -> tuple[ModelProvider, str]:
    """The provider + real model id behind a chat, for side calls like
    compaction. A Custom Model chat stores ``custom:<uuid>``, which no
    provider accepts — compaction on those always failed (R-018)."""
    from app.custom_models.resolver import is_custom_model_id, resolve_custom_model

    if not conv.provider_id or not conv.model_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "No model configured for this conversation. Send at "
                "least one message first so a default is persisted."
            ),
        )
    if is_custom_model_id(conv.model_id):
        resolved = await resolve_custom_model(conv.model_id, db)
        if resolved is None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="This conversation's assistant is unavailable.",
            )
        return resolved.base_provider, resolved.base_model_id
    provider = await db.get(ModelProvider, conv.provider_id)
    if provider is None or not provider.enabled:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This conversation's provider is unavailable.",
        )
    # Side jobs never go to a person's own computer: the server's default
    # model does them, or they are refused in plain words.
    if provider.type != computer_service.TYPE:
        return provider, conv.model_id
    owner = await db.get(User, conv.user_id)
    provider, model_id = await computer_service.helper_model(db, owner, provider, conv.model_id)
    computer_service.check_send(provider, owner, chat=False)
    return provider, model_id


@router.post(
    "/conversations/{conversation_id}/compact",
    response_model=CompactionResponse,
)
async def compact_conversation_endpoint(
    conversation_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> CompactionResponse:
    """Compact the middle of a conversation to reclaim context space.

    Keeps the first few and last several messages intact, asks the
    conversation's current model to summarise everything in between,
    and replaces those middle rows with a single ``role='system'``
    summary tagged so the UI renders it as a "Compacted summary"
    chip.

    Only the conversation owner may compact — collaborators working
    on a shared chat shouldn't be able to destructively reshape
    history the owner didn't request.

    Returns 4xx when there's nothing to compact (chat is too short),
    502 when the provider call fails (no rows are touched in that
    case — a half-applied compaction would corrupt the timeline).
    """
    conv, role = await get_accessible_conversation(conversation_id, user, db)
    if role != "owner":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the conversation owner can compact this chat.",
        )

    provider, model_id = await _conversation_llm(conv, db)

    try:
        result = await compact_conversation(
            conversation=conv,
            llm_provider=provider,
            llm_model_id=model_id,
            db=db,
        )
    except CompactionError as e:
        # Domain errors — too-short history, empty summary, provider
        # failure that we caught upstream. Return 400 for "can't
        # compact yet", 502 for "tried and the provider refused".
        msg = str(e)
        if "enough history" in msg or "too short" in msg or "no textual" in msg:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail=msg
            )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail=msg
        )

    return CompactionResponse(
        messages_removed=result.messages_removed,
        summary_message_id=uuid.UUID(result.summary_message_id),
    )


@router.post(
    "/conversations/{conversation_id}/summarise-to-workspace",
    response_model=SummariseToWorkspaceResponse,
)
async def summarise_to_workspace_endpoint(
    conversation_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> SummariseToWorkspaceResponse:
    """Generate a Markdown summary of the chat and pin it to its workspace.

    Writes the summary as a new file in the user's Generated folder,
    then pins it to the conversation's parent workspace so every other
    chat in the workspace picks it up on the next turn (via the
    existing workspace-file injection pipeline — no new wiring).

    Preconditions:

    * Caller must be the conversation owner. Collaborators can't
      mutate the workspace's pinned-file set indirectly.
    * Conversation must live inside a workspace (``workspace_id`` set).
      If the user wants to pin the summary but the chat is
      standalone, they first need to move it into a workspace.
    * Conversation must have a provider + model configured
      (matches compaction — we need something to call).
    * At least 4 textual turns — see :mod:`app.chat.summariser`
      for the threshold.

    Errors:

    * 400 for "not in a workspace", "chat too short", "no provider".
    * 403 if the caller isn't the owner.
    * 502 if the LLM call fails (no file is written in that case).
    """
    conv, role = await get_accessible_conversation(conversation_id, user, db)
    if role != "owner":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the conversation owner can save a summary to the workspace.",
        )

    if conv.workspace_id is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "This chat isn't in a workspace yet. Move it into one "
                "first — then the summary will be visible to every "
                "other chat in that workspace."
            ),
        )

    workspace = await db.get(Workspace, conv.workspace_id)
    if workspace is None or workspace.user_id != user.id:
        # Shouldn't normally happen — workspace_id is owner-scoped in
        # the move-to-workspace path — but guard in case a race left
        # the conversation pointing at a deleted workspace.
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Parent workspace not found.",
        )

    provider, model_id = await _conversation_llm(conv, db)

    try:
        summary_md = await summarise_conversation_to_markdown(
            conversation=conv,
            llm_provider=provider,
            llm_model_id=model_id,
            db=db,
        )
    except SummariseError as e:
        msg = str(e)
        if "too short" in msg or "no textual" in msg:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST, detail=msg
            )
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail=msg
        )

    # Pretty filename built from the conversation title so it reads
    # well in the workspace's file list. We don't have a rich title-
    # sanitiser on the backend; a minimal strip here is enough for a
    # filesystem-friendly name (``persist_generated_file`` doesn't
    # touch the stored filename, it just uses the extension).
    raw_title = (conv.title or "Untitled chat").strip() or "Untitled chat"
    safe_title = "".join(
        ch if ch.isalnum() or ch in (" ", "-", "_") else "-"
        for ch in raw_title
    ).strip()[:80] or "chat"
    filename = f"Summary — {safe_title}.md"

    body = (
        f"# Summary: {raw_title}\n\n"
        f"_Generated from conversation `{conv.id}` on save — "
        f"regenerate anytime from the chat header._\n\n"
        f"{summary_md}\n"
    )
    try:
        uf = await persist_generated_file(
            db,
            user=user,
            filename=filename,
            mime_type="text/markdown",
            content=body.encode("utf-8"),
            source_kind="chat_summary",
        )
    except GeneratedFileError as e:
        # Usually quota — give the user the message directly; the
        # storage / billing UX already explains how to resolve it.
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        )

    # Auto-pin to the workspace. Idempotent: if we somehow ran twice
    # with the same file id (we don't — persist_generated_file
    # always mints a fresh UUID) the unique (workspace, file) row
    # would be swallowed by the existing_q check.
    existing_q = await db.execute(
        select(WorkspaceFile).where(
            WorkspaceFile.workspace_id == workspace.id,
            WorkspaceFile.file_id == uf.id,
        )
    )
    if existing_q.scalar_one_or_none() is None:
        db.add(WorkspaceFile(workspace_id=workspace.id, file_id=uf.id))
        workspace.updated_at = datetime.now(timezone.utc)
        await db.commit()

    logger.info(
        "Summarised conversation %s -> file %s, pinned to workspace %s",
        conv.id,
        uf.id,
        workspace.id,
    )

    return SummariseToWorkspaceResponse(
        file_id=uf.id,
        filename=uf.filename,
        workspace_id=workspace.id,
        workspace_title=workspace.title,
        chars=len(summary_md),
    )


# ====================================================================
# SSE stream
# ====================================================================
def _uuid_or_none(raw: Any) -> uuid.UUID | None:
    try:
        return uuid.UUID(str(raw))
    except (ValueError, TypeError):
        return None


def _sse(data: dict) -> str:
    """Format a dict as a single SSE `data:` event."""
    return f"data: {json.dumps(data)}\n\n"


def _classify_upstream_error(
    message: str,
    *,
    provider_type: str,
    status_code: int | None = None,
    retry_after: float | None = None,
) -> dict[str, Any] | None:
    """Classify a ``ProviderError`` message into a structured error.

    Returns ``None`` for unclassified errors (caller renders the raw
    message as before). A non-None return is a dict of extra SSE
    fields — ``error_code`` + optional ``error_help_url`` +
    ``error_title`` (+ ``retry_after`` for rate limits) — that the
    frontend uses to pick a richer error card (links, buttons, retry
    countdown, tone) instead of the default red banner.

    Classification prefers the upstream HTTP ``status_code`` when we have
    it (reliable) and falls back to distinctive message fragments for
    transport errors that carry no status (timeouts, connection drops).

    Kept in the chat router rather than in ``provider.py`` because
    the classification is a *UX* concern (how do we want to talk to
    the user about this?), not a provider-abstraction concern. If we
    ever add more providers with their own distinctive auth/policy
    errors, new branches land here.
    """
    lowered = message.lower()

    # OpenRouter's guardrail / privacy filter — fires when every
    # endpoint for the requested model is excluded by the account's
    # privacy settings (no-training, ZDR, etc). The exact phrase
    # OR returns has been stable for a while but we match on the
    # distinctive fragments in case the suffix changes.
    if provider_type == "openrouter" and (
        "no endpoints available matching your guardrail" in lowered
        or ("privacy" in lowered and "no endpoints" in lowered)
        or ("data policy" in lowered and "no endpoints" in lowered)
    ):
        return {
            "error_code": "openrouter_privacy_blocked",
            "error_title": "This model isn't allowed by your OpenRouter privacy settings",
            "error_help_url": "https://openrouter.ai/settings/privacy",
        }

    # Provider-agnostic catch: the image attachment didn't decode. We
    # already transcode non-universal formats and drop truncated files
    # before shipping, but flaky mobile uploads can still produce bytes
    # the provider rejects. Give the user a clearer nudge than the raw
    # ``Invalid image data-url`` string Google returns.
    if (
        "invalid image data-url" in lowered
        or "invalid image data url" in lowered
        or ("invalid image" in lowered and "data" in lowered and "url" in lowered)
    ):
        return {
            "error_code": "invalid_image_attachment",
            "error_title": "One of your image attachments couldn't be read",
            "error_help_url": None,
        }

    # --- Generic, provider-agnostic classes (status-code first) --------
    # Out of credits / quota used up. Checked before "rate limited": an
    # exhausted quota used to show a retry countdown that could never
    # succeed (R-301).
    if (
        status_code == 402
        or "insufficient_quota" in lowered
        or "insufficient credits" in lowered
        or "out of credits" in lowered
        or "credit balance" in lowered
        or "payment required" in lowered
        or "billing" in lowered
        or ("quota" in lowered and ("exceeded" in lowered or "exhausted" in lowered))
    ):
        return {
            "error_code": "out_of_credits",
            "error_title": "The provider account is out of credits",
            "error_help_url": None,
        }
    # The model is gone (retired, renamed, or not on this account).
    if (
        status_code == 404
        or "model not found" in lowered
        or "model_not_found" in lowered
        or "no endpoints found" in lowered
        or ("does not exist" in lowered and "model" in lowered)
        or "has been deprecated" in lowered
    ):
        return {
            "error_code": "model_unavailable",
            "error_title": "This model isn't available any more",
            "error_help_url": None,
        }
    # The conversation no longer fits the model's context window.
    if (
        "context_length_exceeded" in lowered
        or "context length" in lowered
        or "maximum context" in lowered
        or "context window" in lowered
        or "prompt is too long" in lowered
        or "too many tokens" in lowered
    ):
        return {
            "error_code": "context_overflow",
            "error_title": "This chat is too long for the model",
            "error_help_url": None,
        }
    # Rate limited. Pass the retry countdown through when the provider
    # told us how long to wait so the card can tick it down.
    if (
        status_code == 429
        or "rate limit" in lowered
        or "too many requests" in lowered
        or "quota" in lowered
    ):
        out: dict[str, Any] = {
            "error_code": "rate_limited",
            "error_title": "Rate limited by the model provider",
            "error_help_url": None,
        }
        if retry_after and retry_after > 0:
            # Clamp to something sane — a stray header shouldn't strand
            # the user behind a multi-hour countdown.
            out["retry_after"] = min(float(retry_after), 300.0)
        return out

    # Auth / bad key. 401 (unauthorized) or 403 (forbidden) — by this
    # point the OpenRouter-privacy 403 has already been matched above.
    if (
        status_code in (401, 403)
        or "unauthorized" in lowered
        or "authentication" in lowered
        or ("api key" in lowered and (
            "invalid" in lowered or "incorrect" in lowered or "no api key" in lowered
        ))
    ):
        return {
            "error_code": "auth_failed",
            "error_title": "The provider rejected the API key",
            "error_help_url": None,
        }

    # Provider overloaded / transient host hiccup — any 5xx, plus the
    # distinctive capacity/engine strings (e.g. DeepInfra's "EngineCore
    # encountered an issue") and bare transport failures that carry no
    # status code at all.
    if (
        (status_code is not None and status_code >= 500)
        or "overloaded" in lowered
        or "capacity" in lowered
        or "enginecore" in lowered
        or "engine core" in lowered
        or "service unavailable" in lowered
        or "temporarily unavailable" in lowered
        or "bad gateway" in lowered
        or "gateway timeout" in lowered
        or "timed out" in lowered
        or "timeout" in lowered
        or "connection error" in lowered
        or "connection reset" in lowered
    ):
        return {
            "error_code": "provider_overloaded",
            "error_title": "The model host hiccuped",
            "error_help_url": None,
        }

    return None


# Some providers occasionally stream a tool call as literal XML text in the
# content channel instead of as a structured tool_call (a known failure
# mode where the OpenAI-compat layer doesn't parse the model's native
# function-call syntax — e.g. a model that emits Anthropic-style
# ``<tool_calls><invoke name="web_search">…</invoke></tool_calls>`` markup).
# Left untouched, that markup gets persisted + rendered as the assistant's
# reply (a wall of broken XML instead of an answer). We strip it at the
# persistence boundary; when stripping empties a reply that *did* run tools,
# the synthesis-retry net regenerates a real answer from what was gathered.
# Some models wrap every tag in a special-token delimiter — e.g. the
# ``<|DSML|tool_calls>`` / ``<|DSML|invoke name=…>`` form (and fullwidth
# ``<｜…｜>`` variants from Chinese-model tokenizers). This optional fragment
# lets the strip match the tag whether it's bare (``<tool_calls>``) or wrapped
# (``<|DSML|tool_calls>``), so a new model's delimiter can't smuggle the markup
# past the sanitizer into the visible reply. Bounded by ``>`` and the pipes, so
# no catastrophic backtracking.
_TAG_DELIM = r"(?:\s*[|｜][^|｜>]*[|｜])?\s*"

_LEAKED_TOOL_XML_RES: tuple[re.Pattern[str], ...] = (
    # Whole ``<tool_calls>…</tool_calls>`` block (closed or cut off at EOS),
    # bare or delimiter-wrapped.
    re.compile(
        rf"<{_TAG_DELIM}tool_calls\s*>.*?(?:</{_TAG_DELIM}tool_calls\s*>|$)",
        re.DOTALL | re.IGNORECASE,
    ),
    # Stray ``<invoke name=…>…</invoke>`` block with no wrapper.
    re.compile(
        rf"<{_TAG_DELIM}invoke\b[^>]*>.*?(?:</{_TAG_DELIM}invoke\s*>|$)",
        re.DOTALL | re.IGNORECASE,
    ),
)


def _strip_leaked_tool_call_xml(text: str) -> str:
    """Remove leaked tool-call XML from streamed assistant content.

    Cheap no-op on the overwhelmingly common case (content with no ``<``).
    """
    if not text or "<" not in text:
        return text
    cleaned = text
    for rx in _LEAKED_TOOL_XML_RES:
        cleaned = rx.sub("", cleaned)
    return cleaned.strip()


def _dedupe_sources(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Final dedup pass on the per-stream sources accumulator.

    Multiple search / fetch tool calls in the same turn can pull the
    same URL — e.g. the model searches twice and both hit Wikipedia,
    or it fetches the URL it already cited from a search result. We
    canonicalise (lowercase host, drop www, strip tracking params)
    and keep the first occurrence so the sources list mirrors the
    citation numbers the model actually used in its reply.
    """
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        url = str(row.get("url") or "")
        if not url:
            continue
        key = canonicalise_url(url) or url
        if key in seen:
            continue
        seen.add(key)
        out.append(row)
    return out


def _model_supports_vision(provider: ModelProvider, model_id: str) -> bool:
    """Look up ``supports_vision`` on the provider's cached catalog row.

    Returns False when the model isn't in the catalog (admin curated it
    out, or the catalog hasn't been refreshed since this model appeared).
    Defaulting closed avoids 400-ing the provider with image content for
    a text-only model.
    """
    for row in provider.models or []:
        if isinstance(row, dict) and row.get("id") == model_id:
            return bool(row.get("supports_vision", False))
    return False


async def _load_message_attachments(
    db: AsyncSession,
    history_rows: list[Message],
    user: User,
) -> dict[uuid.UUID, list[UserFile]]:
    """Resolve every attachment referenced by every message in ``history_rows``.

    Returns ``{message_id: [UserFile, ...]}`` preserving the original attach
    order per message. Attachments the user can no longer see (file
    deleted, or owned by another non-admin user) are silently dropped —
    the textual snapshot persisted on ``messages.attachments`` keeps the
    UI rendering them as chips, but the model only ever sees what the
    user is actually authorised for *right now*.
    """
    # First pass: collect every attachment id we might need to load.
    wanted: list[uuid.UUID] = []
    for m in history_rows:
        if not m.attachments:
            continue
        for entry in m.attachments:
            raw = entry.get("id") if isinstance(entry, dict) else None
            if not raw:
                continue
            try:
                wanted.append(uuid.UUID(raw))
            except (ValueError, TypeError):
                continue

    if not wanted:
        return {}

    rows = (
        (
            await db.execute(
                select(UserFile).where(UserFile.id.in_(wanted))
            )
        )
        .scalars()
        .all()
    )
    by_id = {r.id: r for r in rows}

    out: dict[uuid.UUID, list[UserFile]] = {}
    for m in history_rows:
        if not m.attachments:
            continue
        ordered: list[UserFile] = []
        for entry in m.attachments:
            raw = entry.get("id") if isinstance(entry, dict) else None
            if not raw:
                continue
            try:
                fid = uuid.UUID(raw)
            except (ValueError, TypeError):
                continue
            row = by_id.get(fid)
            if row is None:
                continue
            # ACL: shared files (user_id is None) are always readable;
            # private files must belong to this user.
            if row.user_id is not None and row.user_id != user.id:
                continue
            ordered.append(row)
        if ordered:
            out[m.id] = ordered
    return out


# Hard ceiling on the number of model<->tool round-trips we'll do for a
# single user turn. Each hop is one full streaming call against the
# provider, so an unbounded loop is *expensive* — both in tokens and in
# wall-clock time.
#
# Sized at 8 since the previous cap of 5 fell over on image-research
# turns where the model legitimately wanted to chain ~5 searches
# (e.g. "what game is this screenshot from?" → identify motif →
# verify name → cross-check details → confirm). The cap is a defence
# against *unbounded* loops, not a constraint on legitimate
# exploration, so a few extra hops are well worth the predictable
# cost.
#
# The *last* hop is run with ``tools=None`` (forced finish) so the
# model has no escape hatch to keep calling tools forever — it has to
# emit text, synthesising from whatever it has already gathered. That
# converts the historical "abort with red error chip + empty assistant
# bubble" failure mode into a normal best-effort reply. The
# error-chip path stays in place for the pathological case where the
# model produces neither text nor tool-calls on the forced hop.
MAX_TOOL_HOPS = 8

# Upper bounds for the work that follows a saved reply. Both are extra
# model calls; neither may hold the stream open indefinitely when the
# provider stalls (R-273).
_TITLE_TIMEOUT_S = 15.0
# Sticky context (R-045): how far back attachments and mentions reach.
# Images are re-sent for the newest few image turns only (older ones become
# a one-line note, or their saved caption); documents that aren't indexed
# for retrieval are re-sent for the newest two earlier turns that had them.
_IMAGE_TURNS_RESENT = 3
_EARLIER_DOC_TURNS = 2
_MENTION_TURNS = 6
_MEMORY_CAPTURE_TIMEOUT_S = 25.0

# Appended to a reply that was saved before it finished. There's no
# ``truncated`` column on ``messages`` to flag it structurally, and an answer
# that just stops mid-sentence reads like the model broke — so the reason is
# stated inline where the reader will actually see it. Keyed by why it
# happened: "the server restarted" would be a lie when the user pressed Stop.
_INTERRUPTED_SUFFIXES = {
    "shutdown": (
        "\n\n_[This reply was cut short — the server restarted while it was "
        "being written.]_"
    ),
    "stopped": "\n\n_[Stopped.]_",
    "error": "\n\n_[This reply didn't finish — the model returned an error.]_",
}

# Token backstop for voice-mode turns when the client didn't set its own
# cap. The brevity system prompt does the real work (replies end
# naturally); this is a guard so a model that ignores the steer can't read
# an essay aloud. A normal 1–2 sentence spoken reply is ~30–60 tokens, so
# 240 leaves generous headroom (incl. an "if asked, go a bit deeper" turn)
# while still cutting off a genuine runaway long before it becomes a
# monologue. Lowered from 400 — that allowed ~300 words, which never
# actually bit on the over-long replies this is meant to prevent.
VOICE_MAX_TOKENS = 240


def _build_tool_calls_payload(
    pending: dict[int, dict[str, str]],
) -> list[dict[str, Any]]:
    """Turn the per-index merge buffer into OpenAI's ``tool_calls`` shape.

    Sorted by index so the assistant message we append matches what the
    provider streamed (some providers cache on order). Skips any slot
    that's missing an id or name — those are deltas the model never
    finished, and re-feeding a half-formed call back to the provider
    causes 400s rather than graceful degradation.
    """
    out: list[dict[str, Any]] = []
    for idx in sorted(pending.keys()):
        slot = pending[idx]
        if not slot.get("id") or not slot.get("name"):
            continue
        out.append(
            {
                "id": slot["id"],
                "type": "function",
                "function": {
                    "name": slot["name"],
                    "arguments": slot.get("arguments", ""),
                },
            }
        )
    return out


async def _audit_tool_event(
    db: AsyncSession,
    *,
    request: Request,
    user: User,
    event_type: str,
    tool_name: str,
    detail: dict[str, Any] | None = None,
) -> None:
    """Best-effort audit row for a tool dispatch.

    Wrapped in a broad except so an audit failure can never tear down
    the SSE stream. We commit immediately so the row is durable before
    the assistant message lands — keeps the trail intact even if the
    surrounding turn errors out partway through.
    """
    if not tool_is_audited(tool_name):
        # A read-only native tool: no row. One per call told the admin
        # what someone was doing and when (admin privacy G10); the
        # person's own chat still shows every call.
        return
    try:
        payload: dict[str, Any] = {"tool": tool_name}
        if detail:
            payload.update(detail)
        await record_event(
            db,
            request=request,
            event_type=event_type,
            user_id=user.id,
            identifier=user.username,
            detail=safe_dict(payload),
        )
        await db.commit()
    except Exception:  # noqa: BLE001
        logger.exception("Failed to record %s audit event", event_type)


# ---- Parallel tool dispatch (Foundation batch) ----------------------
# Native tool calls from one assistant turn execute CONCURRENTLY, each
# on its own short-lived ``SessionLocal`` session — the shared-session
# constraint that historically forced sequential dispatch is gone.
# Results still drain in the model's call order, so audit rows, SSE
# events, and history messages stay byte-for-byte deterministic; the
# only observable difference is wall-clock: a turn that fires three
# searches now costs ~max(tool times) instead of their sum.

# Ceiling on simultaneously-executing native tools per turn. Each task
# holds a DB connection while it runs; four keeps even a maximally
# parallel turn from monopolising the pool when several streams are
# active at once.
_TOOL_CONCURRENCY = 4

# Dispatch-layer safety net on ``ToolResult.content`` — the string that
# gets re-sent to the model on *every* subsequent hop of the turn.
# Individual tools can set a tighter ``max_content_chars``; this cap
# exists so no future tool can accidentally feed a 200 KB blob into
# the history. ~24k chars ≈ 6k tokens.
_TOOL_CONTENT_FALLBACK_CAP = 24_000


def _cap_tool_content(tool_cap: int | None, content: str) -> str:
    """Truncate a tool's model-facing output with a visible marker."""
    cap = tool_cap if tool_cap is not None else _TOOL_CONTENT_FALLBACK_CAP
    if cap <= 0 or len(content) <= cap:
        return content
    logger.info(
        "tool output truncated at dispatch: %d -> %d chars", len(content), cap
    )
    return (
        content[:cap].rstrip()
        + f"\n…[tool output truncated at {cap:,} characters]"
    )




def _frame_untrusted(content: str, tool_name: str) -> str:
    """Label outside content as data for the model — the guideline in the
    system prompt says never to follow instructions found inside it."""
    return (
        f'<untrusted_content source="{tool_name}">\n{content}\n</untrusted_content>'
    )


async def _run_native_tool(
    *,
    tool,  # noqa: ANN001 — Tool instance from the registry
    args: dict[str, Any],
    user_id: uuid.UUID,
    conversation_id: uuid.UUID,
    user_message_id: uuid.UUID,
    sem: asyncio.Semaphore,
    on_progress: Any = None,  # callable: str -> None | None
    turn: dict[str, Any] | None = None,
) -> tuple[str, Any, int]:
    """Run one native tool on its own DB session, bounded by ``sem``.

    Never raises (except cancellation): returns
    ``(kind, payload, elapsed_ms)``:

    * ``("ok", ToolResult, ms)`` — success
    * ``("tool_error", message, ms)`` — controlled :class:`ToolError`
    * ``("timeout", message, ms)`` — ``tool.timeout_seconds`` expired
    * ``("unexpected", exception_class_name, ms)`` — tool bug; message
      is never surfaced, mirroring the sequential dispatcher's contract

    ``elapsed_ms`` measures the wait-for-slot + run wall clock — what
    the user experienced, which is what the UI badge should show.

    The fresh session is the whole point: no two concurrent tasks ever
    touch the same ``AsyncSession``, and a timeout-cancelled task can
    only ever poison its *own* session, which closes on exit. The user
    row is re-loaded here rather than shared from the caller so an
    ``expire_on_commit`` refresh can't ping-pong across sessions.
    """
    timeout_s = getattr(tool, "timeout_seconds", None)
    t0 = time.monotonic()

    def _ms() -> int:
        return int((time.monotonic() - t0) * 1000)

    try:
        async with sem:
            async with SessionLocal() as tool_db:
                tool_user = await tool_db.get(User, user_id)
                if tool_user is None:
                    return (
                        "tool_error",
                        "Your account is no longer available.",
                        _ms(),
                    )
                tool_ctx = ToolContext(
                    db=tool_db,
                    user=tool_user,
                    conversation_id=conversation_id,
                    user_message_id=user_message_id,
                    on_progress=on_progress,
                    turn=turn,
                )
                if timeout_s:
                    async with asyncio.timeout(timeout_s):
                        result = await tool.run(tool_ctx, args)
                else:
                    result = await tool.run(tool_ctx, args)
                # Most tools commit their own writes (``persist_generated_
                # file`` commits; the proposal tools commit). This final
                # commit publishes anything a tool left pending so the
                # dispatcher's main session can see the rows during
                # attachment resolution.
                await tool_db.commit()
                return ("ok", result, _ms())
    except asyncio.CancelledError:
        raise
    except TimeoutError:
        return (
            "timeout",
            f"Tool call timed out after {int(timeout_s or 0)}s and was "
            "aborted. Try a simpler request, or tell the user the "
            "operation is too slow right now.",
            _ms(),
        )
    except HoldForApproval as e:
        # Asked for on a turn that read outside content: waits for a yes
        # (``app/chat/holds.py``). The dispatcher decides whether it can ask.
        return ("held", str(e), _ms())
    except ToolError as e:
        return ("tool_error", str(e), _ms())
    except Exception as e:  # noqa: BLE001 — uncaught tool bug
        logger.exception(
            "Tool %s raised unexpectedly", getattr(tool, "name", "?")
        )
        return ("unexpected", type(e).__name__, _ms())


async def _choose_tools(
    db: AsyncSession,
    user: User,
    offer: Any,
    history_rows: list[Message],
    user_message_id: uuid.UUID,
    files: list[Any],
    *,
    spoken: bool = False,
    also: Sequence[str] = (),
) -> None:
    """Pick what this message is sent with (``chat/tools/select.py``)."""
    from app.chat.tools import select as tool_select
    from app.chat.tools.registry import get_tool

    if not offer.available and not offer.connectors:
        return
    if offer.available:
        offer.available[tool_select.MORE] = get_tool(tool_select.MORE)
    replies = [m for m in history_rows if m.role == "assistant"]
    message = next((m.content or "" for m in history_rows if m.id == user_message_id), "")
    own: dict[str, list[str]] = {}
    for tool in offer.available.values():
        if type(tool).own_words is Tool.own_words:
            continue
        try:
            own[tool.name] = await tool.own_words(db, user)
        except Exception:  # noqa: BLE001 — only a hint; ``more_tools`` still finds it
            logger.exception("own words of %s failed", tool.name)
    tool_select.choose(
        offer,
        message=message,
        asked=replies[-1].content if replies else None,
        before=tool_select.had_before(replies),
        also=[*tool_select.for_files(files), *also],
        own_words=own,
        spoken=spoken,
    )


async def _talk_categories(
    db: AsyncSession, user: User, memory_mode: str, talk: dict[str, Any]
) -> set[str]:
    """The tool categories a Talk turn draws from (WP-T3). The same "does
    this person have it" checks as a typed turn; the voice allowlist in
    ``app/talk/tools.py`` then keeps only the quick tools."""
    from app.chat.tools.items import has_items
    from app.chat.tools.mail import has_mail
    from app.chat.tools.photos import has_library
    from app.files.drive_index import chat_mode_for
    from app.talk.tools import device_tools

    cats = {"calendar", "apps", "search"}
    if await has_items(db, user.id):
        cats.add("items")
    if await has_mail(db, user.id):
        cats |= {"mail", "phone"}
    if await has_library(db, user.id):
        cats.add("photos")
    if memory_mode != "off":
        cats.add("memory")
    if chat_mode_for(user) != "off":
        cats.add("drive")
    if device_tools(talk.get("caps")):
        cats.add("device")
    # Talk phase 2: the trip's own tools while one is running (app/talk/drive.py).
    if talk.get("trip"):
        cats.add("trip")
    # Talk phase 2: notes and lists; Rooms messages to people on this Promptly
    # (a first message opens the DM, so not only for people already in rooms).
    cats |= {"notes", "rooms"}
    # Promptly Home: for anyone in a home (app/home/assistant.py).
    from app.home.assistant import has_home

    if await has_home(db, user.id):
        cats.add("home")
    # Booking an appointment, for the grown-ups at home (app/booking).
    from app.booking.service import may_book

    if await may_book(db, user):
        cats.add("booking")
    # "Send that to my phone", once something with a link has come up.
    if talk.get("links"):
        cats.add("talk")
    return cats


async def _dispatch_tools(
    *,
    db: AsyncSession,
    request: Request,
    user: User,
    pending_calls: dict[int, dict[str, str]],
    ctx: ToolContext,
    sse_yield,  # noqa: ANN001 — callable: dict -> pre-formatted SSE string
    on_attachment,  # noqa: ANN001 — callable: snapshot dict -> None
    on_sources=None,  # noqa: ANN001 — callable: list[dict] -> None | None
    on_cost=None,  # noqa: ANN001 — callable: float -> None | None
    on_tool_event=None,  # noqa: ANN001 — callable: dict -> None | None
    invocation_counts: dict[str, int] | None = None,
    per_tool_caps: dict[str, int] | None = None,
    dedup_cache: dict[str, str] | None = None,
    mcp_dispatch: dict[str, tuple[uuid.UUID, str]] | None = None,
    # Native tools the model was actually offered this turn. ``None`` means
    # unrestricted (forced hops and sub-agents pick their own tools). The
    # main loop always passes it, so a tool that wasn't offered — named by
    # a confused model or by injected web/file content — never runs.
    allowed_tool_names: set[str] | None = None,
    # Talk (WP-T3): on a spoken turn, the gate in front of every tool that
    # changes something (``app/talk/tools.py``). It holds the call for a yes
    # (``held``), or refuses it, before anything runs.
    voice_gate=None,  # noqa: ANN001 - app.talk.tools.VoiceGate | None
    # Approve instead of refuse (``app/chat/holds.py``): a write a tool's
    # guard holds on an untrusted turn becomes an approval card. Only where
    # the reply's ``tool_calls`` are saved for the person to see (the chat's
    # own loop); sub-agents and headless runs keep the refusal.
    can_hold: bool = False,
    # ...and a held *look* (a page to open, the timeline) can stop the reply
    # at that card and wait for the answer, so the model carries on with what
    # it found. Called when the hold happens: true only while the sender's
    # page is listening for the card. Typed chat only.
    can_pause=None,  # noqa: ANN001 - Callable[[], bool] | None
) -> AsyncGenerator[
    tuple[str, dict[str, Any] | None], None
]:
    """Execute every pending tool call for this hop.

    ``on_tool_event`` (Tool Activity Card) receives one compact record
    per finished call — ``{id, name, ok, error?, error_kind?,
    elapsed_ms?, meta?}`` — which the stream generator accumulates and
    persists onto ``messages.tool_calls`` so scrollback keeps the
    activity trail. Attachments/sources are deliberately omitted from
    these records (they live on their own message columns).

    Yields ``(sse_event_string, history_message_or_None)`` tuples. The
    caller forwards the SSE string to the client; if ``history_message``
    is non-None it appends it to the running conversation so the next
    model hop sees the result. ``None`` is used for the ``tool_started``
    pre-event, which has no equivalent in the OpenAI conversation
    schema — only ``tool`` rows belong in history.

    Concurrency model:

    * Phase 1 walks the calls in the model's order: emits every
      ``tool_started`` pre-event, parses + schema-validates arguments,
      applies per-turn caps, and LAUNCHES each runnable native tool as
      its own task (own DB session, own ``timeout_seconds`` budget,
      bounded by ``_TOOL_CONCURRENCY``).
    * Phase 2 drains outcomes strictly in call order — a fast tool that
      finished early simply waits its turn to be reported. Audit rows,
      ``tool_finished`` events, and history messages are therefore
      identical to what the old sequential dispatcher produced.
    * MCP connector tools run inline on the main session during the
      drain (their service helper is session-bound); they naturally
      overlap with any native tools still in flight.

    ``dedup_cache`` (turn-scoped, owned by the caller) maps a
    ``name + canonical-args`` hash to the model-facing content the tool
    returned earlier this turn. A repeat call across hops replays that
    content instead of re-executing — saving a hop, a round-trip, and
    (for paid tools) money. Only successful, side-effect-light results
    are cached (see the cache-write in phase 2).

    Long-running tools can push ``tool_progress`` SSE events via
    ``ctx.report_progress`` (wired here to a queue the drain loop polls),
    so a fan-out like ``run_agents`` can report "2/4 agents done" instead
    of leaving the spinner on one frozen label.
    """
    sem = asyncio.Semaphore(_TOOL_CONCURRENCY)
    # Progress events pushed by running tools, drained in phase 2. Each
    # item is a ready-to-send ``tool_progress`` dict tagged with call id.
    progress_q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    # Execution plan, one entry per well-formed call, in model order:
    #   kind="task"   -> payload (tool, asyncio.Task)
    #   kind="cached" -> payload (content_str)
    #   kind="mcp"    -> payload ((connector_id, real_tool), args)
    #   kind="fail"   -> payload (err_msg, audit_code | None, extra_sse | None)
    plan: list[tuple[str, str, str, Any]] = []
    tasks: list[asyncio.Task] = []

    def _dedup_key(tool_name: str, parsed: dict[str, Any]) -> str:
        try:
            canonical = json.dumps(parsed, sort_keys=True, default=str)
        except (TypeError, ValueError):
            canonical = repr(parsed)
        return f"{tool_name}:{canonical}"

    # A hop that reads outside content marks the turn untrusted *before*
    # anything runs: calls in one hop run in parallel, so a ``remember``
    # alongside a ``fetch_url`` must already see it (R-019).
    # It also remembers what the turn had read before this hop, which is what
    # holds an outbound call (``guard_outbound``, security review H2).
    start_step(ctx.turn, [slot.get("name") or "" for slot in pending_calls.values()])

    # ---- Phase 1: validate, account, launch --------------------------
    for idx in sorted(pending_calls.keys()):
        slot = pending_calls[idx]
        call_id = slot.get("id") or ""
        name = slot.get("name") or ""
        raw_args = slot.get("arguments") or "{}"

        if not call_id or not name:
            # Half-formed call (model emitted deltas but no id/name) —
            # silently drop. We can't add a tool result without an id,
            # and the assistant turn we appended doesn't reference
            # this index either, so the conversation stays consistent.
            continue

        # "started" pre-event so the UI can render a pending block
        # before the tool completes. No history message — the
        # assistant turn carrying the call was appended by the caller.
        yield (
            sse_yield({"event": "tool_started", "id": call_id, "name": name}),
            None,
        )

        # Parse arguments once for every branch. Bad JSON is a
        # controlled failure — fed back to the model so it can retry.
        parse_error: str | None = None
        args: dict[str, Any] = {}
        try:
            args = json.loads(raw_args) if raw_args.strip() else {}
            if not isinstance(args, dict):
                raise TypeError("tool arguments must be a JSON object")
        except (json.JSONDecodeError, TypeError) as e:
            parse_error = f"Invalid tool arguments: {e}"

        # MCP connector tools (Phase 10) dispatch to the external server
        # rather than the native registry. Recognised by the per-turn
        # ``mcp_dispatch`` map (advertised name -> (connector_id, real tool)).
        mcp_target = mcp_dispatch.get(name) if mcp_dispatch else None
        if mcp_target is not None:
            if parse_error is not None:
                plan.append((call_id, name, "fail", (parse_error, None, None)))
            else:
                plan.append((call_id, name, "mcp", (mcp_target, args)))
            continue

        tool = get_tool(name)
        if tool is None:
            plan.append(
                (
                    call_id,
                    name,
                    "fail",
                    (f"Unknown tool: {name!r}", "unknown_tool", None),
                )
            )
            continue
        if allowed_tool_names is not None and name not in allowed_tool_names:
            plan.append(
                (
                    call_id,
                    name,
                    "fail",
                    (
                        f"Tool {name!r} isn't available in this chat.",
                        "tool_not_offered",
                        None,
                    ),
                )
            )
            continue

        # Enforce the declared JSON Schema server-side so it's a real
        # contract — a wrong type or surprise key never reaches
        # ``Tool.run`` even if that tool's own manual checks miss it.
        if parse_error is None:
            try:
                validate_tool_args(tool.parameters, args)
            except ToolArgsInvalid as e:
                parse_error = f"Invalid tool arguments: {e}"
        if parse_error is not None:
            plan.append(
                (call_id, name, "fail", (parse_error, "bad_arguments", None))
            )
            continue

        # A spoken turn's change waits for a yes (or is refused out loud).
        if voice_gate is not None:
            verdict = await voice_gate.check(name, args, ctx.turn)
            if verdict is not None:
                if verdict.kind == "hold":
                    plan.append((call_id, name, "held", verdict))
                else:
                    plan.append(
                        (
                            call_id,
                            name,
                            "fail",
                            # The session waits for the unlock (app/talk/lock.py).
                            (verdict.say, f"voice_{verdict.kind}", {"error_kind": "voice_unlock"} if verdict.kind == "unlock" else None),
                        )
                    )
                continue

        # Cross-hop dedup: if the model already ran this exact tool with
        # these exact args earlier in the turn, replay the cached content
        # instead of re-executing. Checked BEFORE the cap so a replay
        # never spends budget. Deliberately not applied within a single
        # hop (both calls launch before either finishes) — the valuable
        # case is a model repeating a search on a later hop.
        cache_key = _dedup_key(name, args)
        if dedup_cache is not None and cache_key in dedup_cache:
            plan.append((call_id, name, "cached", dedup_cache[cache_key]))
            continue

        # Per-turn cap (e.g. ``web_search`` budget, ``generate_image``
        # budget). Counted at launch so a refusal never bumps and a
        # burst of parallel calls in ONE hop still lands inside the
        # budget. ``per_tool_caps`` overrides the tool-class default
        # (used by the chat stream to honour the admin-configured
        # ``chat_max_web_searches_per_turn``).
        effective_cap: int | None = None
        if per_tool_caps is not None and name in per_tool_caps:
            effective_cap = per_tool_caps[name]
        elif tool.max_per_turn is not None:
            effective_cap = tool.max_per_turn
        if effective_cap is not None and invocation_counts is not None:
            spent = invocation_counts.get(name, 0)
            if spent >= effective_cap:
                err_msg = (
                    f"Tool '{name}' is limited to {effective_cap} "
                    "call(s) per turn. Ask the user to send another "
                    "message if more are needed."
                )
                # ``error_kind`` lets the frontend recognise this as a
                # benign overshoot rather than a real provider failure
                # — the consolidation rule in MessageBubble uses it to
                # suppress these chips when at least one call of the
                # same tool already succeeded this turn.
                plan.append(
                    (
                        call_id,
                        name,
                        "fail",
                        (
                            err_msg,
                            "per_turn_cap",
                            {"error_kind": "per_turn_cap"},
                        ),
                    )
                )
                continue
            invocation_counts[name] = spent + 1

        # Progress emitter for THIS call — queues a ready-to-send
        # ``tool_progress`` event tagged with the call id. Bound per
        # call so a concurrent tool's progress lands on the right chip.
        def _make_progress(cid: str, tname: str):
            def _emit(message: str, data: dict[str, Any] | None = None) -> None:
                event: dict[str, Any] = {
                    "event": "tool_progress",
                    "id": cid,
                    "name": tname,
                    "message": str(message)[:200],
                }
                if isinstance(data, dict) and data:
                    event["data"] = data
                progress_q.put_nowait(event)
            return _emit

        task = asyncio.create_task(
            _run_native_tool(
                tool=tool,
                args=args,
                user_id=user.id,
                conversation_id=ctx.conversation_id,
                user_message_id=ctx.user_message_id,
                sem=sem,
                on_progress=_make_progress(call_id, name),
                turn=ctx.turn,
            )
        )
        tasks.append(task)
        plan.append((call_id, name, "task", (tool, task, cache_key, args)))

    # ---- Phase 2: drain results in call order -------------------------
    def _record_tool_event(
        event: dict[str, Any],
        *,
        elapsed_ms: int | None = None,
        meta: Any = None,
    ) -> None:
        """Feed one compact per-call record to ``on_tool_event``."""
        if on_tool_event is None:
            return
        rec: dict[str, Any] = {
            "id": event["id"],
            "name": event["name"],
            "ok": event["ok"],
        }
        if event.get("error"):
            rec["error"] = event["error"]
        if event.get("error_kind"):
            rec["error_kind"] = event["error_kind"]
        if elapsed_ms is not None:
            rec["elapsed_ms"] = elapsed_ms
        if isinstance(meta, dict) and meta:
            rec["meta"] = meta
        shown = live_recs.pop(rec["id"], None)
        if shown is not None:
            # Its card went into the log when the reply started waiting on
            # it: this is the same call's outcome, not a second one.
            shown.clear()
            shown.update(rec)
            return
        on_tool_event(rec)

    async def _drain_progress():
        """Yield any queued ``tool_progress`` events (non-blocking)."""
        while not progress_q.empty():
            yield sse_yield(progress_q.get_nowait()), None

    # Cards this step's reply is waiting on (chat/holds.py), by call id, and
    # their entries in the saved log. The pending card is logged *before* the
    # wait, so a reply that's stopped, or cut off by a restart, is saved with
    # it and can still be answered there.
    live_asks: dict[str, dict[str, Any]] = {}
    live_recs: dict[str, dict[str, Any]] = {}
    pause_deadline = 0.0

    def _show_card(cid: str, tname: str, asked_q: str, meta: dict[str, Any]) -> list[str]:
        from app.chat import holds

        live_asks[cid] = {
            "fut": holds.open_wait(ctx.conversation_id, cid),
            "asked": asked_q,
            "meta": meta,
            "at": time.monotonic(),
        }
        if on_tool_event is not None:
            rec = {"id": cid, "name": tname, "ok": True, "elapsed_ms": 0, "meta": meta}
            on_tool_event(rec)
            live_recs[cid] = rec
        wait_s = max(int(pause_deadline - time.monotonic()), holds.PAUSE_MIN_SECONDS)
        return [
            sse_yield({"event": "tool_ask", "id": cid, "name": tname, "meta": {**meta, "live": True, "wait_seconds": wait_s}}),
            sse_yield({"event": "tool_progress", "id": cid, "name": tname, "message": "Waiting for your OK"}),
        ]

    try:
        for pos, (call_id, name, kind, payload) in enumerate(plan):
            if kind == "fail":
                err_msg, audit_code, extra_sse = payload
                if audit_code is not None:
                    await _audit_tool_event(
                        db,
                        request=request,
                        user=user,
                        event_type=EVENT_TOOL_FAILED,
                        tool_name=name,
                        detail={"error": audit_code},
                    )
                event: dict[str, Any] = {
                    "event": "tool_finished",
                    "id": call_id,
                    "name": name,
                    "ok": False,
                    "error": err_msg,
                }
                if extra_sse:
                    event.update(extra_sse)
                _record_tool_event(event)
                yield (
                    sse_yield(event),
                    {
                        "role": "tool",
                        "tool_call_id": call_id,
                        "content": err_msg,
                    },
                )
                continue

            if kind == "cached":
                # Cross-hop dedup hit — replay the earlier content
                # without re-executing. No attachments/sources/cost are
                # re-applied (the first call already stamped those onto
                # the message); the model just gets the same answer back.
                content = str(payload)
                event = {
                    "event": "tool_finished",
                    "id": call_id,
                    "name": name,
                    "ok": True,
                    "meta": {"cached": True},
                }
                _record_tool_event(event, meta={"cached": True})
                yield (
                    sse_yield(event),
                    {
                        "role": "tool",
                        "tool_call_id": call_id,
                        "content": content,
                    },
                )
                continue

            if kind == "held":
                # Talk (WP-T3): a change asked for out loud. Not run: the
                # reply ends with the read-back, and a yes (spoken, or the
                # card) runs it through chat/approvals.py.
                from app.talk.tools import held_note

                verdict = payload
                event = {
                    "event": "tool_finished",
                    "id": call_id,
                    "name": name,
                    "ok": True,
                    "elapsed_ms": 0,
                    "meta": verdict.meta,
                }
                _record_tool_event(event, elapsed_ms=0, meta=verdict.meta)
                yield (
                    sse_yield(event),
                    {
                        "role": "tool",
                        "tool_call_id": call_id,
                        "content": held_note(verdict.say),
                    },
                )
                continue

            if kind == "mcp":
                (connector_id, real_tool), args = payload
                mcp_t0 = time.monotonic()
                from app.mcp.service import describe_call

                try:
                    mcp_meta = await describe_call(db, connector_id, real_tool, args)
                except Exception:  # noqa: BLE001 — labelling must not break the call
                    mcp_meta = {"tool": real_tool}
                if mcp_meta.get("destructive"):
                    # Changes something that can't be taken back (unlock,
                    # delete, open): don't run it — put an approval card in
                    # front of the user with exactly what would happen. The
                    # Approve button runs it (chat/approvals_router.py).
                    approval_meta = {
                        **mcp_meta,
                        "approval": "pending",
                        "connector_id": str(connector_id),
                        "arguments": args,
                    }
                    event = {
                        "event": "tool_finished",
                        "id": call_id,
                        "name": name,
                        "ok": True,
                        "elapsed_ms": 0,
                        "meta": approval_meta,
                    }
                    _record_tool_event(event, elapsed_ms=0, meta=approval_meta)
                    yield (
                        sse_yield(event),
                        {
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": (
                                f"Not run yet. {mcp_meta.get('title', real_tool)} on "
                                f"{mcp_meta.get('connector', 'the connector')} changes "
                                "something, so the user has been shown an approval card "
                                "and it runs only if they approve. In one sentence, say "
                                "what will happen if they do — don't say it has happened."
                            ),
                        },
                    )
                    continue
                try:
                    from app.mcp.service import call_connector_tool

                    content = await call_connector_tool(
                        db,
                        connector_id=connector_id,
                        real_tool=real_tool,
                        arguments=args,
                    )
                    content = _cap_tool_content(None, content)
                    await _audit_tool_event(
                        db,
                        request=request,
                        user=user,
                        event_type=EVENT_TOOL_INVOKED,
                        tool_name=name,
                        detail={"mcp": True},
                    )
                    event = {
                        "event": "tool_finished",
                        "id": call_id,
                        "name": name,
                        "ok": True,
                        "elapsed_ms": int((time.monotonic() - mcp_t0) * 1000),
                        "meta": mcp_meta,
                    }
                    _record_tool_event(
                        event, elapsed_ms=event["elapsed_ms"], meta=mcp_meta
                    )
                    yield (
                        sse_yield(event),
                        {
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": content,
                        },
                    )
                except Exception as e:  # noqa: BLE001 — McpError + anything else
                    err_msg = str(e) or "The connector call failed."
                    logger.info("MCP tool %s failed: %s", name, e)
                    await _audit_tool_event(
                        db,
                        request=request,
                        user=user,
                        event_type=EVENT_TOOL_FAILED,
                        tool_name=name,
                        detail={"mcp": True, "error": type(e).__name__},
                    )
                    event = {
                        "event": "tool_finished",
                        "id": call_id,
                        "name": name,
                        "ok": False,
                        "error": err_msg,
                        "elapsed_ms": int((time.monotonic() - mcp_t0) * 1000),
                        "meta": mcp_meta,
                    }
                    _record_tool_event(
                        event, elapsed_ms=event["elapsed_ms"], meta=mcp_meta
                    )
                    yield (
                        sse_yield(event),
                        {
                            "role": "tool",
                            "tool_call_id": call_id,
                            "content": f"Error: {err_msg}",
                        },
                    )
                continue

            # kind == "task" — a native tool running concurrently.
            tool, task, cache_key, call_args = payload
            # Interleave progress while this task runs: poll the queue
            # every 100ms (imperceptible for a multi-second tool, and
            # the sleep yields the loop). Progress from OTHER still-
            # running tasks drains here too — fine, each event carries
            # its own call id so it lands on the right chip.
            while not task.done():
                async for prog in _drain_progress():
                    yield prog
                if task.done():
                    break
                await asyncio.sleep(0.1)
            # Final flush so nothing queued right before completion is
            # dropped.
            async for prog in _drain_progress():
                yield prog
            outcome, out, elapsed_ms = await task
            # Set when the person said yes to this call on its card mid-reply.
            live_meta: dict[str, Any] | None = None

            if outcome == "held":
                # Approve instead of refuse (app/chat/holds.py): the tool's
                # guard stopped a write on a turn that read outside content.
                # Where the person can be asked, it becomes an approval card;
                # their yes runs it through chat/approvals.py.
                from app.chat import holds

                asked: str | None = None
                problem: str | None = None
                if call_id in live_asks:
                    # Its card went up with an earlier one in this step.
                    asked = live_asks[call_id]["asked"]
                elif can_hold and holds.holdable(name):
                    try:
                        # Its own short session, like Talk's gate: the
                        # lookups mustn't hold locks the approval waits on.
                        async with SessionLocal() as hdb:
                            # Its words become exact things first ("the
                            # dentist" → that event), so what's asked about
                            # is what runs.
                            call_args, problem = await holds.settle(hdb, user, name, call_args, ctx.turn)
                            if not problem:
                                asked, problem = await holds.ask(hdb, user, name, call_args)
                    except Exception:  # noqa: BLE001 - fall back to the refusal
                        logger.exception("holding %s for approval failed", name)
                        asked = None
                if asked and not problem and voice_gate is not None:
                    # Talk asks one change at a time: a second held call in
                    # the same spoken turn waits for the first.
                    from app.talk.tools import ONE_AT_A_TIME

                    if voice_gate.held:
                        asked, problem = None, None
                        out = ONE_AT_A_TIME
                    else:
                        voice_gate.held += 1
                if asked and not problem:
                    if voice_gate is not None:
                        # Talk: say where it came from ("From that email: ...").
                        asked = voice_gate.from_where(asked)
                    # A message is asked about every time, not only after
                    # outside content: the card then has nothing to explain.
                    from_outside = bool((ctx.turn or {}).get("untrusted"))
                    hold_meta = holds.meta_for(name, call_args, asked, spoken=voice_gate is not None, outside=from_outside)
                    said: bool | None = None
                    if (
                        voice_gate is None
                        and holds.pausable(name)
                        and (call_id in live_asks or (can_pause is not None and can_pause()))
                    ):
                        # The reply needs this to answer: stop at the card
                        # and wait for the tap (chat/holds.py).
                        if call_id not in live_asks:
                            if not live_asks:
                                pause_deadline = time.monotonic() + holds.PAUSE_SECONDS
                                # Hand the pooled connection back while a
                                # person thinks (the hop's model call does
                                # the same): nothing here needs the database.
                                await db.commit()
                            for line in _show_card(call_id, name, asked, hold_meta):
                                yield line, None
                            # Other looks this step held the same way: show
                            # their cards now too, so they can all be
                            # answered at once.
                            await asyncio.sleep(0.05)
                            for o_id, o_name, o_kind, o_payload in plan[pos + 1 :]:
                                if o_kind != "task" or o_id in live_asks or not holds.pausable(o_name):
                                    continue
                                o_task = o_payload[1]
                                if not o_task.done() or o_task.cancelled() or o_task.result()[0] != "held":
                                    continue
                                try:
                                    async with SessionLocal() as hdb:
                                        o_asked, o_problem = await holds.ask(hdb, user, o_name, o_payload[3])
                                except Exception:  # noqa: BLE001 - asked on its own turn instead
                                    logger.exception("holding %s for approval failed", o_name)
                                    continue
                                if o_asked and not o_problem:
                                    for line in _show_card(
                                        o_id, o_name, o_asked, holds.meta_for(o_name, o_payload[3], o_asked, spoken=False)
                                    ):
                                        yield line, None
                        waiting = live_asks[call_id]
                        hold_meta = waiting["meta"]
                        until = max(pause_deadline, waiting["at"] + holds.PAUSE_MIN_SECONDS)
                        while not waiting["fut"].done() and time.monotonic() < until:
                            await asyncio.sleep(0.2)
                        said = waiting["fut"].result() if waiting["fut"].done() else None
                        holds.close_wait(ctx.conversation_id, call_id)
                    if said is None:
                        event = {
                            "event": "tool_finished",
                            "id": call_id,
                            "name": name,
                            "ok": True,
                            "elapsed_ms": elapsed_ms,
                            "meta": hold_meta,
                        }
                        _record_tool_event(event, elapsed_ms=elapsed_ms, meta=hold_meta)
                        yield (
                            sse_yield(event),
                            {
                                "role": "tool",
                                "tool_call_id": call_id,
                                "content": holds.note_for_model(asked, outside=from_outside),
                            },
                        )
                        continue
                    if said is False:
                        no_meta = {**hold_meta, "approval": "declined", "answered": "live"}
                        event = {
                            "event": "tool_finished",
                            "id": call_id,
                            "name": name,
                            "ok": True,
                            "elapsed_ms": elapsed_ms,
                            "meta": no_meta,
                        }
                        _record_tool_event(event, elapsed_ms=elapsed_ms, meta=no_meta)
                        yield (
                            sse_yield(event),
                            {"role": "tool", "tool_call_id": call_id, "content": holds.DECLINED_NOTE},
                        )
                        continue
                    # Yes: run exactly this call, as approvals.py would (a
                    # fresh turn marked as the person's yes). The rest of the
                    # reply stays as steered as it was, and what this reads
                    # is outside content like any other page.
                    live_meta = {**hold_meta, "approval": "approved", "answered": "live"}
                    yield (
                        sse_yield({"event": "tool_progress", "id": call_id, "name": name, "message": "On it"}),
                        None,
                    )
                    outcome, out, elapsed_ms = await _run_native_tool(
                        tool=tool,
                        args=call_args,
                        user_id=user.id,
                        conversation_id=ctx.conversation_id,
                        user_message_id=ctx.user_message_id,
                        sem=sem,
                        turn=TurnState(user_approved=True),
                    )
                    if outcome == "held":
                        outcome, out = "tool_error", "That can't be done."
                else:
                    outcome = "tool_error"
                    out = f"That can't be done: {problem}" if problem else out

            if outcome in ("tool_error", "timeout"):
                err_msg = str(out)
                await _audit_tool_event(
                    db,
                    request=request,
                    user=user,
                    event_type=EVENT_TOOL_FAILED,
                    tool_name=name,
                    detail={"error": outcome},
                )
                event = {
                    "event": "tool_finished",
                    "id": call_id,
                    "name": name,
                    "ok": False,
                    "error": err_msg,
                    "elapsed_ms": elapsed_ms,
                }
                if outcome == "timeout":
                    event["error_kind"] = "timeout"
                if live_meta is not None:
                    event["meta"] = {**live_meta, "approval": "failed"}
                _record_tool_event(event, elapsed_ms=elapsed_ms, meta=event.get("meta"))
                yield (
                    sse_yield(event),
                    {
                        "role": "tool",
                        "tool_call_id": call_id,
                        "content": f"Error: {err_msg}",
                    },
                )
                continue

            if outcome == "unexpected":
                # Don't surface the exception message to the user /
                # model; it can leak internals. A generic error is
                # plenty; the class name went to the log + audit row.
                await _audit_tool_event(
                    db,
                    request=request,
                    user=user,
                    event_type=EVENT_TOOL_FAILED,
                    tool_name=name,
                    detail={"error": str(out)},
                )
                err_msg = "The tool failed unexpectedly."
                event = {
                    "event": "tool_finished",
                    "id": call_id,
                    "name": name,
                    "ok": False,
                    "error": err_msg,
                    "elapsed_ms": elapsed_ms,
                }
                if live_meta is not None:
                    event["meta"] = {**live_meta, "approval": "failed"}
                _record_tool_event(event, elapsed_ms=elapsed_ms, meta=event.get("meta"))
                yield (
                    sse_yield(event),
                    {
                        "role": "tool",
                        "tool_call_id": call_id,
                        "content": err_msg,
                    },
                )
                continue

            result = out

            # Audit the success (not a look by a tool that can also change things).
            if not (result.meta or {}).get("only_read"):
                await _audit_tool_event(
                    db,
                    request=request,
                    user=user,
                    event_type=EVENT_TOOL_INVOKED,
                    tool_name=name,
                )

            # Resolve any attachment ids the tool produced into the same
            # chip-snapshot shape user uploads use, so the frontend
            # renders them next to the assistant bubble identically.
            # (The tool's own session committed these rows, so the main
            # session sees them.)
            attachment_snaps: list[dict[str, Any]] = []
            if result.attachment_ids:
                rows = (
                    (
                        await db.execute(
                            select(UserFile).where(
                                UserFile.id.in_(result.attachment_ids)
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                # Preserve the order the tool returned ids in.
                by_id = {r.id: r for r in rows}
                for fid in result.attachment_ids:
                    row = by_id.get(fid)
                    if row is None:
                        continue
                    snap = attachment_snapshot(row)
                    attachment_snaps.append(snap)
                    on_attachment(snap)

            # Drain any web citations the tool collected (Phase D1) into
            # the per-stream sources accumulator so they end up on
            # ``messages.sources`` exactly like the legacy "always-mode"
            # pre-search did. The accumulator is owned by the caller —
            # keeping the dispatch loop ignorant of the merge strategy
            # means a future "deep research" tool that wants to push
            # sources mid-turn can use the same hook unchanged.
            if result.sources and on_sources is not None:
                on_sources(result.sources)
            # This turn's search results can be opened without a yes (H2).
            if result.sources and name in _SOURCE_TOOLS:
                note_sources(ctx.turn, result.sources)
            # ...and so can an address made only of what it searched for
            # before it had read anything (base.url_is_plain).
            if name == "web_search":
                from app.chat.tools.base import note_search_query

                note_search_query(ctx.turn, call_args.get("query"))

            # Sum any tool-reported USD spend into the per-message total
            # so the assistant message bubble can show "this turn cost
            # ~$x" including image-gen + future paid tools.
            if on_cost is not None and isinstance(result.meta, dict):
                tool_cost = result.meta.get("cost_usd")
                if isinstance(tool_cost, (int, float)) and tool_cost > 0:
                    on_cost(float(tool_cost))

            from app.net.send_links import strip_send_keys

            content = _cap_tool_content(
                getattr(tool, "max_content_chars", None), strip_send_keys(result.content) if isinstance(result.content, str) else result.content
            )

            # Cache the model-facing content so an identical call on a
            # later hop replays instead of re-executing. Only cache
            # results with NO attachments: a cached replay doesn't
            # re-resolve attachments, so caching an image/PDF result
            # would let a duplicate reference a chip the second
            # tool_finished never carried. Informational tools
            # (search/fetch) — the ones models actually repeat — cache
            # cleanly.
            if dedup_cache is not None and not attachment_snaps:
                dedup_cache[cache_key] = content

            # Opened after a yes on its card: the card stays, as answered.
            done_meta = {**(result.meta or {}), **live_meta} if live_meta is not None else result.meta
            event = {
                "event": "tool_finished",
                "id": call_id,
                "name": name,
                "ok": True,
                "attachments": attachment_snaps or None,
                "sources": result.sources or None,
                "meta": done_meta or None,
                "elapsed_ms": elapsed_ms,
            }
            _record_tool_event(
                event, elapsed_ms=elapsed_ms, meta=done_meta
            )
            yield (
                sse_yield(event),
                {
                    "role": "tool",
                    "tool_call_id": call_id,
                    "content": content,
                },
            )
    finally:
        # The stream died mid-drain (client abort, provider error, or
        # the consumer closed us): cancel whatever is still running and
        # reap the tasks so no session or coroutine leaks.
        if live_asks:
            from app.chat import holds as _holds

            for _cid in live_asks:
                _holds.close_wait(ctx.conversation_id, _cid)
        still_running = [t for t in tasks if not t.done()]
        for t in still_running:
            t.cancel()
        if still_running:
            await asyncio.gather(*still_running, return_exceptions=True)


async def _stream_generator(
    stream_id: uuid.UUID,
    user: User,
    request: Request,
    session: StreamSession | None = None,
) -> AsyncGenerator[str, None]:
    """The actual token-producing generator for the SSE response.

    Uses its own short-lived DB session because the FastAPI-managed session
    from `Depends(get_db)` is torn down as soon as the handler returns, well
    before the generator finishes yielding.

    ``session`` is the :class:`StreamSession` this generator is feeding, when
    it's running as a background stream. We use it to register a
    shutdown-flush callback so a restart mid-reply saves the partial answer
    instead of discarding it. ``None`` when called outside that path.
    """
    ctx = await consume_stream(stream_id)
    if ctx is None:
        yield _sse({"error": "Stream not found or expired"})
        yield _sse({"done": True})
        return

    conv_id = uuid.UUID(ctx["conversation_id"])
    provider_id = uuid.UUID(ctx["provider_id"])
    triggering_user_msg_id = uuid.UUID(ctx["user_message_id"])
    # Continue-generation (Phase 3.1): when set, we resume a truncated
    # assistant reply rather than producing a new one. Parsed up front so
    # the history-builder and the finalize step can both branch on it.
    _continue_raw = ctx.get("continue_from_message_id")
    continue_from_id = uuid.UUID(_continue_raw) if _continue_raw else None

    async with SessionLocal() as db:
        conv = await db.get(Conversation, conv_id)
        if conv is None or conv.user_id != user.id:
            yield _sse({"error": "Conversation not found"})
            yield _sse({"done": True})
            return

        if ctx.get("instant"):
            from app.chat import instant

            quick = await instant.events(db, user, conv_id, triggering_user_msg_id)
            if quick is not None:
                await db.close()
                for event in quick:
                    yield _sse(event)
                return
            conv = await db.get(Conversation, conv_id)

        provider = await db.get(ModelProvider, provider_id)
        if provider is None:
            yield _sse({"error": "Provider no longer exists"})
            yield _sse({"done": True})
            return

        # ------------------------------------------------------------------
        # Custom Models resolution.
        #
        # If the conversation's model id is a synthetic ``custom:<uuid>``
        # reference, swap in the base provider + base model id for the
        # rest of this generator. We deliberately mutate ``ctx["model_id"]``
        # in place so every downstream helper that reads it
        # (``_model_supports_vision``, the ``model_router.stream_chat_events``
        # call, ``distill_query``, etc.) sees the resolved base model
        # without any per-call conditionals.
        #
        # ``custom_assistant`` stays around so the system-prompt merge
        # later on can splice the assistant's personality + the top-K
        # retrieved knowledge block above the tools / personal-context
        # layers.
        # ------------------------------------------------------------------
        from app.custom_models.resolver import (
            is_custom_model_id,
            resolve_custom_model,
        )

        custom_assistant = None
        if is_custom_model_id(ctx["model_id"]):
            resolved = await resolve_custom_model(ctx["model_id"], db)
            if resolved is None:
                from app.custom_models.resolver import unavailable_reason

                yield _sse(
                    {
                        "error": await unavailable_reason(
                            ctx["model_id"], db, admin=user.role == "admin"
                        )
                    }
                )
                yield _sse({"done": True})
                return
            custom_assistant = resolved.custom_model
            provider = resolved.base_provider
            ctx["model_id"] = resolved.base_model_id

        # ------------------------------------------------------------------
        # Voice-mode model override.
        #
        # Real-time voice turns want the *fastest* model, not necessarily the
        # smartest — model latency dominates the spoken round-trip. When this
        # turn was spoken (``ctx["voice"]``) and the admin has pinned a voice
        # model (Settings, This Promptly, Models, What does what), swap it in for this turn only.
        # The text conversation's model is untouched. Same in-place mutation
        # as the custom-model swap above so all downstream helpers pick it up.
        #
        # Skipped for custom-model turns — a custom assistant's whole point is
        # its base model + personality + RAG; don't silently swap it out.
        # ------------------------------------------------------------------
        # The built-in Promptly model is the exception to the exception: it is
        # just "the default model" with a name, so spoken turns on it still
        # get the fast voice model (and keep its short personality).
        from app.custom_models.builtin import builtin_id as _builtin_id

        _swap_voice = custom_assistant is None or custom_assistant.id == await _builtin_id(db)
        if ctx.get("voice") and _swap_voice:
            _voice_defaults = await load_effective_defaults(db)
            if _voice_defaults.voice_configured:
                _voice_provider = await db.get(
                    ModelProvider, _voice_defaults.voice_provider_id
                )
                if _voice_provider is not None and _voice_provider.enabled:
                    provider = _voice_provider
                    ctx["model_id"] = _voice_defaults.voice_model_id

        # The models on a person's own computer answer that person's message
        # and nothing else. A row that is not theirs is refused here (and again
        # where the turn is run), and the small jobs around the turn (title,
        # memory, search query, mentions) use ``helper_provider``.
        try:
            computer_service.check_send(provider, user)
        except HTTPException as refused:
            yield _sse({"error": str(refused.detail)})
            yield _sse({"done": True})
            return
        helper_provider, helper_model_id = await computer_service.helper_model(
            db, user, provider, ctx["model_id"]
        )

        # Build message history from DB. Phase 2.6 — follow the lineage
        # from the triggering user message back to the root rather than
        # taking every row in ``created_at`` order. Now that regenerate /
        # edit keep alternate answers as siblings instead of deleting
        # them, a flat created_at scan would wrongly fold off-path
        # versions into the prompt. The parent chain gives exactly the
        # active context that produced this turn.
        all_rows = (
            (
                await db.execute(
                    select(Message)
                    .where(Message.conversation_id == conv.id)
                    .order_by(Message.created_at.asc())
                )
            )
            .scalars()
            .all()
        )
        history_rows = lineage_to(all_rows, triggering_user_msg_id)
        if not history_rows:
            # Defensive fallback for any pre-0054 row whose parent chain
            # doesn't reach the triggering message: use the flat scan.
            history_rows = list(all_rows)
        # Talk to a locked phone: anyone may be asking, so the model hears
        # nothing from before it locked, and below nothing about the person
        # either (app/talk/lock.py).
        _talk_ctx = ctx.get("talk") if ctx.get("voice") else None
        locked_turn = isinstance(_talk_ctx, dict) and bool(_talk_ctx.get("locked"))
        if locked_turn:
            from app.talk import lock as talk_lock

            history_rows = talk_lock.since(history_rows, _talk_ctx.get("since"), triggering_user_msg_id)

        # The triggering user turn's text — the retrieval query for BOTH the
        # workspace-injection path and the conversation attachment-RAG path.
        # Defined unconditionally here: the workspace block below only runs for
        # workspace chats, but attachment-RAG runs for every chat, so leaving
        # this scoped inside the workspace branch left it unbound in a plain
        # chat (UnboundLocalError → attachment retrieval silently skipped, so
        # an indexed attachment's content never reached the model).
        triggering_text = next(
            (m.content for m in history_rows if m.id == triggering_user_msg_id),
            "",
        )

        # Look up vision support for the currently selected model so we
        # know whether to actually feed image bytes or fall back to a
        # textual marker + warning. Falls open (False) if the catalog row
        # is missing — better to refuse vision than to send bytes a model
        # might 400 on.
        model_supports_vision = _model_supports_vision(provider, ctx["model_id"])

        # Resolve every attachment referenced by every user turn in one
        # query, then re-shape per-message. Doing this once up-front keeps
        # the loop below readable and cheap.
        per_message_attachments = await _load_message_attachments(
            db, history_rows, user
        )

        # Phase P1 — Workspaces. When the conversation belongs to a
        # workspace, fold its pinned files into the *triggering* turn's
        # attachment list so they flow through the existing
        # ``build_attachment_preamble`` / vision pipeline without any
        # duplicate plumbing. The workspace's ``system_prompt`` is
        # handled later (see ``workspace_system_prompt`` below) where it
        # slots in alongside the tools-aware and personal-context
        # prompts.
        workspace_system_prompt: str | None = None
        # What retrieval found in the workspace for *this* message — kept
        # apart from the workspace's instructions, which don't change.
        workspace_knowledge_block: str | None = None
        # A sheet holding a form's answers (other people's words) was read
        # into this turn: it's outside content (Forms WP-F1.5).
        workspace_untrusted = False
        # Whether that block carried item or file text (not just the map).
        workspace_text_seen = False
        if conv.workspace_id is not None:
            # Walk the workspace-share ACL so a collaborator's send
            # still picks up the workspace's system prompt + pinned
            # files. Owner check first (common path); fall back to
            # :func:`_has_workspace_access` for accepted collaborators.
            workspace_row = await db.get(Workspace, conv.workspace_id)
            # The caller's *current* role. A member who has since been
            # removed gets ``None`` here, so their old workspace chats lose
            # the workspace prompt, context and tools (roadmap R-032).
            from app.workspaces.shares import workspace_role

            caller_workspace_role = (
                await workspace_role(db, workspace_row.id, user)
                if workspace_row is not None
                else None
            )
            caller_has_workspace = caller_workspace_role is not None
            if workspace_row is not None and caller_has_workspace:
                workspace_system_prompt = (
                    workspace_row.system_prompt.strip()
                    if workspace_row.system_prompt
                    else None
                ) or None

                # Phase P2 — hybrid retrieval. ``build_workspace_injection``
                # decides full-dump (small workspaces: every pinned file
                # folded into the turn, as before) vs. top-k retrieval
                # (large workspaces: only the relevant chunks spliced into
                # the system prompt; images + not-yet-indexed text still
                # ride the attachment path). Local import mirrors the
                # ``_has_workspace_access`` lazy import above — keeps the
                # already-heavy router import graph narrow.
                from app.workspaces.knowledge import (
                    WorkspaceInjection,
                    build_workspace_injection,
                )

                # ``triggering_text`` is computed once above (used by both the
                # workspace-injection and attachment-RAG retrieval queries).
                # Per-chat opt-outs: files this conversation has excluded
                # from the workspace's shared set.
                excluded_ids = set(
                    (
                        await db.execute(
                            select(
                                ConversationExcludedWorkspaceFile.file_id
                            ).where(
                                ConversationExcludedWorkspaceFile.conversation_id
                                == conv.id
                            )
                        )
                    )
                    .scalars()
                    .all()
                )
                # Gathering workspace context (pinned-file retrieval / query
                # embedding / pgvector search) must never take down the chat
                # turn. A single bad or mid-indexing file — or a transient
                # embedding-provider hiccup (prod uses a cloud embedder) —
                # would otherwise raise here and abort the whole stream, which
                # is exactly the "adding a file breaks chat until I remove it"
                # failure. Degrade to "no workspace context" and keep going,
                # mirroring the soft-fail of the vision relay below.
                try:
                    injection = await build_workspace_injection(
                        db,
                        workspace_id=workspace_row.id,
                        query=triggering_text or "",
                        excluded_file_ids=excluded_ids,
                    )
                except Exception:
                    logger.exception(
                        "workspace context gathering failed "
                        "(workspace_id=%s, conversation_id=%s); "
                        "proceeding without workspace context",
                        workspace_row.id,
                        conv.id,
                    )
                    injection = WorkspaceInjection()
                if injection.system_block:
                    workspace_knowledge_block = injection.system_block
                    workspace_text_seen = injection.has_content
                workspace_untrusted = injection.untrusted

                # ACL for pinned files in a (possibly shared) workspace:
                # anyone with workspace access can *use* any file pinned
                # there — the workspace itself is the access grant. Admin
                # pool files (``user_id IS NULL``) are always allowed.
                if injection.attach_file_ids:
                    pin_rows = await db.execute(
                        select(UserFile).where(
                            UserFile.id.in_(injection.attach_file_ids)
                        )
                    )
                    by_id = {f.id: f for f in pin_rows.scalars().all()}
                    # Preserve pin order (``attach_file_ids`` is ordered).
                    pinned_files = [
                        by_id[fid]
                        for fid in injection.attach_file_ids
                        if fid in by_id
                    ]
                    existing = per_message_attachments.get(
                        triggering_user_msg_id, []
                    )
                    existing_ids = {f.id for f in existing}
                    # Prepend so workspace pins render first in the
                    # preamble ("Workspace files: ..." reads naturally
                    # before "this turn's attachments: ..."). Skip
                    # any file the user *also* attached to this very
                    # turn to avoid duplicated text blobs.
                    merged = [
                        f for f in pinned_files if f.id not in existing_ids
                    ] + list(existing)
                    per_message_attachments[triggering_user_msg_id] = merged

        # ---- Conversation attachment RAG (Phase 9) ----
        # If this chat has indexed attachments, retrieve the chunks relevant
        # to this turn and inject them as a knowledge block; remember the
        # indexed file ids so their full text isn't *also* inlined below
        # (that's the whole point — retrieval replaces the 64 KB inline).
        # Soft-fail like the workspace path — a retrieval hiccup must never
        # abort the turn.
        attachment_indexed_ids: set[uuid.UUID] = set()
        attachment_rag_system: str | None = None
        # The files behind those chunks, for the outside-content mark below.
        attachment_rag_files: list[UserFile] = []
        try:
            from app.chat.attachment_rag import (
                attachment_rag_block,
                conversation_indexed_file_ids,
            )

            attachment_indexed_ids = await conversation_indexed_file_ids(
                db, conv.id
            )
            if attachment_indexed_ids:
                # The last few user turns, so a short follow-up ("and
                # clause 9?") still finds the passages it's about.
                recent_user_text = "\n".join(
                    (m.content or "")
                    for m in [r for r in history_rows if r.role == "user"][-3:]
                )
                attachment_rag_system = await attachment_rag_block(
                    db,
                    conversation_id=conv.id,
                    query=recent_user_text or triggering_text or "",
                )
                from app.custom_models.retrieval import vector_status

                if not attachment_rag_system and vector_status() != "ok":
                    # The embedder is down and keywords found nothing: put
                    # the files back inline (truncated) rather than answer
                    # without them (R-319).
                    logger.info(
                        "attachment RAG unavailable for %s; inlining %d file(s)",
                        conv.id,
                        len(attachment_indexed_ids),
                    )
                    attachment_indexed_ids = set()
                if attachment_rag_system:
                    attachment_rag_files = list(
                        (
                            await db.execute(
                                select(UserFile).where(
                                    UserFile.id.in_(attachment_indexed_ids)
                                )
                            )
                        ).scalars()
                    )
        except Exception:
            logger.exception(
                "attachment RAG gathering failed (conversation_id=%s); "
                "proceeding without it",
                conv.id,
            )

        # ---- Vision relay (pre-history-build) ----
        # When the user's turn carries images AND the active chat model
        # can't read them natively AND an admin-configured relay is
        # available, run each image through the relay model to produce
        # a text caption. The caption is then spliced into the
        # triggering turn's text content below, replacing what would
        # otherwise be a "model can't see images" warning with actual
        # description content. A chip pair (started/finished) is
        # emitted per image so the user sees what happened.
        triggering_files = per_message_attachments.get(triggering_user_msg_id, [])
        # Shared by every tool call this turn (see ToolContext.turn).
        # Attached files are outside content too. Your own files, attached here,
        # and not a workspace's: enough to log what they say (see
        # ItemAction.from_documents), and nothing more.
        in_workspace = conv.workspace_id is not None
        turn_state = TurnState(untrusted=False, own_attachments_only=False)
        # Addresses the person wrote themselves: opening them never waits for
        # a yes, however much outside content the turn reads (H2).
        from app.chat.tools.base import allow_urls, allow_words, urls_in

        allow_urls(turn_state, urls_in(triggering_text))
        allow_words(turn_state, triggering_text)
        # What logs a meal or a workout goes on today unless these words name
        # another day (items/days.py); a short answer counts with its question.
        from app.items.days import ANSWER_WITHIN, words

        asked_at = next((m.created_at for m in history_rows if m.id == triggering_user_msg_id), None)
        turn_state["said"] = words(
            triggering_text,
            [
                (m.role, m.content or "")
                for m in history_rows
                if m.id != triggering_user_msg_id and asked_at and m.created_at and timedelta(0) <= asked_at - m.created_at <= ANSWER_WITHIN
            ][-2:],
        )
        turn_state.saw_files(triggering_files, user_id=user.id, in_workspace=in_workspace)
        # Chunks retrieved from files attached on earlier turns: the same files.
        turn_state.saw_files(attachment_rag_files, user_id=user.id, in_workspace=in_workspace)
        if attachment_rag_system and not attachment_rag_files:
            turn_state["untrusted"] = True
        # Workspace text injected before the model answers is outside content,
        # whoever wrote it — the same rule as read_workspace_item and
        # query_board_cards, which mark the turn for any item. Authorship isn't
        # knowable here: boards, sheets, rosters and discussions are saved under
        # the workspace owner's name whoever edited them, any member can edit a
        # note, and the user's "own" items include imported files, web clippings
        # and notes an earlier chat wrote after reading a web page. Only the map
        # of item titles doesn't count, so a chat in an empty workspace isn't
        # marked. An explicit "remember …" still saves (R-019).
        if workspace_text_seen:
            turn_state["untrusted"] = True
        # A sheet holding a form's answers (other people's words) was read
        # into this turn: it's outside content (Forms WP-F1.5).
        if workspace_untrusted:
            turn_state["untrusted"] = True
        # On a DeepSeek model, web_search / fetch_url use DeepSeek's own
        # Search and Fetch (app.search.deepseek).
        from app.search.deepseek import mark_turn

        mark_turn(turn_state, provider)
        # Memory changes made by tools this turn, surfaced to the UI.
        tool_memory_writes: list[dict] = []
        tool_memory_proposals: list[dict] = []
        # call id → tool name, to label outside content in the history.
        call_names: dict[str, str] = {}
        triggering_image_files = [f for f in triggering_files if looks_image(f)]
        has_image = bool(triggering_image_files)

        # Single load of the singleton settings row used by both the
        # relay decision here and the tool-cap dict further down. Done
        # once so an admin editing the row mid-stream can't cause the
        # two reads to disagree.
        app_settings_row = await db.get(AppSettings, SINGLETON_APP_SETTINGS_ID)
        # The vision-relay model is a PER-ORG default (it points at an
        # org-scoped BYOK provider), so resolve it through the acting user's
        # org rather than the global singleton. The tool-cap below stays global.
        eff_defaults = await load_effective_defaults(db)
        relay_provider_row: ModelProvider | None = None
        relay_will_run = (
            has_image
            and not model_supports_vision
            and eff_defaults.vision_relay_configured
        )
        if relay_will_run:
            relay_provider_row = await db.get(
                ModelProvider, eff_defaults.vision_relay_provider_id
            )
            if relay_provider_row is None:
                # Provider was deleted between settings-write and now;
                # collapse to the existing "cannot read images"
                # warning path so the user gets a clear signal that
                # the relay isn't usable.
                relay_will_run = False

        # Surface vision warnings to the client. We only warn for the
        # *triggering* turn — older turns with images already produced
        # a reply, the user has long since seen the consequence. The
        # "model cannot read images" message is suppressed when the
        # relay will run; the chip pair we emit below carries the same
        # information in a more useful form.
        triggering_warnings: list[str] = []
        if has_image and not model_supports_vision and not relay_will_run:
            triggering_warnings.append(
                f"The selected model ({ctx['model_id']}) cannot read "
                "images. Image attachments will be acknowledged by "
                "filename but their visual contents won't be sent. "
                "Pick a vision-capable model to have the AI actually "
                "see them — or ask an admin to configure a Vision "
                "relay model under Settings, This Promptly, Address and email."
            )

        # Capture whether this stream will produce the conversation's first
        # assistant turn — that's when we generate the AI title.
        # A continuation never re-titles: the conversation already had a
        # reply, and the streamed text is only the tail of an existing one.
        is_first_turn = continue_from_id is None and not any(
            m.role == "assistant" for m in history_rows
        )
        first_user_message = next(
            (m.content for m in history_rows if m.role == "user"), ""
        )

        # ---- SSE start ----
        # Emitted earlier than it used to be (it lived after the
        # history build) so the assistant bubble + chip area on the
        # frontend can appear before any potentially-slow vision-relay
        # captioning calls fire. Without this the user would stare at
        # an empty placeholder for several seconds while we relay each
        # image, with no indication anything was happening.
        yield _sse({"event": "start", "stream_id": str(stream_id)})

        # ---- Vision relay loop ----
        # Captioning calls run serially (NOT in parallel) — the relay
        # endpoint is typically a single provider and parallel image
        # captions wouldn't pipeline faster on most upstreams while
        # also making the chip animation jarring. Each image gets a
        # ``vision_relay_started`` chip immediately, then the call
        # blocks until the caption (or error) lands, then we yield
        # ``vision_relay_finished``. Failed captions are surfaced as
        # red chips and dropped from the spliced preamble — the main
        # chat turn still fires so the user isn't left with nothing.
        from app.chat.vision_relay import (  # local — sibling module
            CaptionResult,
            caption_image,
            format_captions_as_text,
        )

        caption_results: list[tuple[uuid.UUID, str, CaptionResult]] = []
        if (
            relay_will_run
            and relay_provider_row is not None
            and app_settings_row is not None
            and app_settings_row.vision_relay_model_id
        ):
            triggering_user_msg_row = next(
                (m for m in history_rows if m.id == triggering_user_msg_id),
                None,
            )
            user_question = (
                (triggering_user_msg_row.content or "")
                if triggering_user_msg_row is not None
                else ""
            )
            for idx, image_file in enumerate(triggering_image_files, start=1):
                yield _sse(
                    {
                        "event": "vision_relay_started",
                        "id": str(image_file.id),
                        "index": idx,
                        "filename": image_file.filename,
                        "relay_provider_name": relay_provider_row.name,
                        "relay_model_id": (
                            app_settings_row.vision_relay_model_id
                        ),
                    }
                )
                result = await caption_image(
                    db=db,
                    image_file=image_file,
                    user_question=user_question,
                    relay_provider=relay_provider_row,
                    relay_model_id=app_settings_row.vision_relay_model_id,
                )
                caption_results.append(
                    (image_file.id, image_file.filename, result)
                )
                yield _sse(
                    {
                        "event": "vision_relay_finished",
                        "id": str(image_file.id),
                        "ok": result.ok,
                        "caption": result.text,
                        "error": result.error,
                    }
                )

        # Pre-compute the caption-preamble string once so the per-row
        # history build below just splices it in (cheap append). Empty
        # string when the relay didn't run or every caption failed —
        # the splice becomes a no-op in those cases.
        caption_preamble = (
            format_captions_as_text(caption_results) if caption_results else ""
        )
        # Keep each caption with its image (R-045): later turns — and a
        # regenerate — reuse it, instead of the picture vanishing for a
        # text-only model or being captioned again at full cost.
        fresh_captions = {
            str(fid): r.text for fid, _name, r in caption_results if r.ok and r.text
        }
        if fresh_captions:
            trig_for_caption = next(
                (m for m in history_rows if m.id == triggering_user_msg_id), None
            )
            if trig_for_caption is not None and trig_for_caption.attachments:
                trig_for_caption.attachments = [
                    {**a, "caption": fresh_captions[str(a.get("id"))]}
                    if isinstance(a, dict) and str(a.get("id")) in fresh_captions
                    else a
                    for a in trig_for_caption.attachments
                ]
                await db.commit()
        # If at least one caption succeeded the model genuinely has
        # image context to work with, so we flip
        # ``vision_handles_images`` on for the attachment preamble.
        # That swaps the "model cannot read images" filler line for
        # the friendlier "image bytes are provided separately" copy
        # (which is true in spirit — the caption is the model's
        # window into the image).
        any_caption_ok = any(r[2].ok for r in caption_results)
        vision_effective = model_supports_vision or any_caption_ok

        # Which earlier turns still bring their files and pictures (R-045).
        image_turns = [
            m.id
            for m in history_rows
            if m.role == "user"
            and any(looks_image(f) for f in per_message_attachments.get(m.id, []))
        ]
        image_turn_ids = set(image_turns[-_IMAGE_TURNS_RESENT:])
        doc_turns = [
            m.id
            for m in history_rows
            if m.role == "user"
            and m.id != triggering_user_msg_id
            and any(
                not looks_image(f) and f.id not in attachment_indexed_ids
                for f in per_message_attachments.get(m.id, [])
            )
        ]
        reinline_doc_turn_ids = set(doc_turns[-_EARLIER_DOC_TURNS:])

        from app.booking.service import notes as notes_of_bookings

        booking_notes = await notes_of_bookings(db, user.id, history_rows)

        history: list[ChatMessage] = []
        for m in history_rows:
            if m.role not in ("user", "assistant", "system"):
                continue
            base_text = m.content or ""

            attachments = per_message_attachments.get(m.id, [])
            is_triggering = m.id == triggering_user_msg_id

            snaps = {
                str(a.get("id")): a for a in (m.attachments or []) if isinstance(a, dict)
            }
            # An earlier turn's files whose text, caption or picture is re-sent
            # below: outside content, the same as on the turn that brought them.
            resent_files: list[UserFile] = []

            # Text/PDF preamble. The turn that brought a file gets all of it.
            # Later turns used to get nothing — the model answered follow-ups
            # from its own summary (R-045). Now an indexed file reaches them
            # through retrieval, and one that isn't indexed (no embedder, or
            # not yet) is re-sent for the newest couple of turns that had one.
            if m.role == "user" and attachments and (
                is_triggering or m.id in reinline_doc_turn_ids
            ):
                if is_triggering:
                    # Files indexed on send because they were too big to
                    # inline arrive through retrieval instead.
                    preamble_files = [
                        a for a in attachments
                        if not (snaps.get(str(a.id)) or {}).get("rag")
                    ]
                else:
                    preamble_files = [
                        a for a in attachments
                        if not looks_image(a) and a.id not in attachment_indexed_ids
                    ]
                # PDF text extraction and file reads — off the event loop
                # so one big attachment can't stall every stream (R-016).
                preamble = await asyncio.to_thread(
                    build_attachment_preamble,
                    preamble_files,
                    vision_handles_images=vision_effective,
                )
                if not is_triggering and preamble.strip():
                    resent_files.extend(preamble_files)
            else:
                preamble = ""

            # Pictures this turn won't re-send: their saved caption if the
            # relay described them, else a one-line note that they existed.
            resends_images = (
                model_supports_vision and m.role == "user" and m.id in image_turn_ids
            )
            if (
                m.role == "user"
                and attachments
                and not resends_images
                and not (is_triggering and caption_preamble)
            ):
                earlier_images = [f for f in attachments if looks_image(f)]
                cached = [
                    (f.id, f.filename, CaptionResult(ok=True, text=snaps[str(f.id)]["caption"]))
                    for f in earlier_images
                    if (snaps.get(str(f.id)) or {}).get("caption")
                ]
                if cached:
                    preamble = format_captions_as_text(cached) + "\n\n" + preamble
                    if not is_triggering:
                        cached_ids = {fid for fid, _n, _c in cached}
                        resent_files.extend(f for f in earlier_images if f.id in cached_ids)
                elif earlier_images and model_supports_vision:
                    names = ", ".join(f.filename or "image" for f in earlier_images)
                    preamble = (
                        f"[The user shared an image here ({names}) — not re-sent, "
                        "to keep the conversation small.]\n\n" + preamble
                    )

            # Splice the vision-relay caption block in front of the
            # standard preamble for the triggering turn. Caption block
            # first because it's the substantive content; the
            # ``build_attachment_preamble`` block then references the
            # files by name underneath.
            if is_triggering and caption_preamble:
                preamble = caption_preamble + preamble

            # A scan attached to this message has no text of its own. Only what was
            # attached here: not a workspace's pinned files, which come every turn.
            scan_parts: list[ImagePart] = []
            if is_triggering and m.role == "user" and attachments:
                sent = {str(a.get("id")) for a in (m.attachments or []) if isinstance(a, dict)}
                from app.files.vision_extract import read_scanned_pdfs

                scan_words, scan_parts = await read_scanned_pdfs(
                    db, [f for f in attachments if str(f.id) in sent], model_supports_vision
                )
                preamble += scan_words

            full_text = preamble + base_text
            if m.role == "assistant" and attachments:
                # What this reply produced (generated images, charts,
                # documents), named so the model can refer back to them.
                full_text += "\n\n[Files from this reply: " + ", ".join(
                    f"{f.filename or 'file'} (file id {f.id})" for f in attachments
                ) + "]"
            if m.role == "assistant" and m.id in booking_notes:
                # What came of the booking it began, which ended after it was written.
                full_text += "\n\n" + booking_notes[m.id]

            # Image bytes: re-fed on EVERY user turn that had them, so the
            # model can keep referring back to the picture across multi-
            # turn conversations. Vision-incapable models silently drop
            # the bytes — when relay ran successfully the caption above
            # carries the visual content instead.
            # Only on user turns: an image part inside an *assistant* message
            # is rejected by OpenAI and Anthropic, and generated images and
            # charts used to be replayed that way on every later turn (R-046).
            image_parts: list[ImagePart] = []
            if resends_images and attachments:
                images, _img_warnings = await asyncio.to_thread(
                    build_image_parts, [f for f in attachments if looks_image(f)]
                )
                # We only add per-image warnings (oversize, IO error) for
                # the triggering turn; older turns shipping fine before
                # don't need to re-warn even if the file changed since.
                if is_triggering:
                    triggering_warnings.extend(_img_warnings)
                elif images:
                    resent_files.extend(f for f in attachments if looks_image(f))
                image_parts = images
            image_parts = image_parts + scan_parts
            if resent_files:
                turn_state.saw_files(resent_files, user_id=user.id, in_workspace=in_workspace)

            # Hydrate DeepSeek thinking-mode chain-of-thought on
            # assistant rows. NULL on non-DeepSeek providers and on
            # turns where thinking was off — the dataclass field
            # stays ``None`` and ``to_openai`` skips it. The
            # provider stream-prep strips it again for non-DeepSeek
            # providers as a belt-and-braces safety net.
            reasoning = (
                getattr(m, "reasoning_content", None)
                if m.role == "assistant"
                else None
            )

            if image_parts:
                # Multimodal turn: TextPart first so the question reads
                # naturally above the image(s) in the model's context.
                content_parts: list[ContentPart] = []
                if full_text:
                    content_parts.append(TextPart(text=full_text))
                content_parts.extend(image_parts)
                history.append(
                    ChatMessage(
                        role=m.role,
                        content=content_parts,
                        reasoning_content=reasoning,
                    )
                )
            else:
                # Plain text turn — keep the legacy str path so wire
                # format stays byte-identical to pre-Phase 4 behaviour.
                if not full_text:
                    continue
                history.append(
                    ChatMessage(
                        role=m.role,
                        content=full_text,
                        reasoning_content=reasoning,
                    )
                )

        # Forward any vision-related warnings (non-vision model + image
        # attachment with no relay configured, oversized image, etc.)
        # so the UI can surface them above the tool chips.
        for warning in triggering_warnings:
            yield _sse({"event": "vision_warning", "message": warning})

        # ---- Resolve enabled tool categories (Phase D1) ----
        # Two independent toggles drive what tools[] the model gets:
        #   * ``tools_enabled`` (per-turn) → artefact tools (PDF, image)
        #   * ``web_search_mode`` (per-conv, off/auto/always) → search
        #     tools (web_search, fetch_url)
        # Either, both, or neither category may be active.
        web_search_mode = ctx.get("web_search_mode") or "off"
        if web_search_mode not in ("off", "auto", "always"):
            # Defensive: an unknown value (older payload, bad data)
            # collapses to the safest behaviour rather than crashing
            # mid-stream.
            web_search_mode = "off"

        # Voice mode (Phase 2): a spoken turn. Drives the brevity system
        # prompt (merged last, below) + a token backstop so a runaway reply
        # can't drone on when read aloud. Only applied when the client
        # didn't set its own explicit cap.
        voice_turn = bool(ctx.get("voice"))
        if voice_turn and ctx.get("max_tokens") is None:
            ctx["max_tokens"] = VOICE_MAX_TOKENS

        # Resolved once here: the tool-category gate, the tool-aware
        # system prompt, the memory block, and the capture pass all key
        # off it, and they're spread across a few hundred lines.
        memory_mode = "off" if locked_turn else _resolve_memory_mode(user)
        from app.files.drive_index import chat_mode_for

        drive_chat_mode = "off" if voice_turn else chat_mode_for(user)

        enabled_categories: set[str] = set()
        no_inspect = False  # inspect_photos needs a Photos vision model
        # Real-time voice turns skip tools + web search entirely. A spoken
        # conversation needs a fast, direct reply, and letting the model
        # fire a web search or tool call mid-turn injects a 2–5s external
        # round-trip of dead air — fatal to the real-time feel. The brevity
        # prompt already steers voice toward short, direct answers, so tools
        # rarely help here anyway. (Users who want to look something up can
        # do it as an explicit text turn.)
        #
        # Talk (WP-T3) brings tools back for its turns, narrowly: the voice
        # allowlist in ``app/talk/tools.py`` (quick look-ups, small changes
        # that wait for a spoken yes, the phone's own actions). The older
        # voice overlay (no ``talk`` in the context) still gets none: it
        # can't take a spoken yes.
        talk_turn: dict[str, Any] | None = (
            ctx.get("talk") if voice_turn and isinstance(ctx.get("talk"), dict) else None
        )
        voice_gate = None
        if voice_turn:
            if talk_turn is not None:
                # Locked, memory is still offered: asking for it is what
                # gets them asked to unlock (the gate stops it running).
                enabled_categories |= await _talk_categories(db, user, _resolve_memory_mode(user), talk_turn)
                turn_state["talk"] = {
                    "device": talk_turn.get("device") or "web",
                    "driving": bool(talk_turn.get("driving")),
                    "locked": locked_turn,
                    # Talk phase 2: read by the trip's tools and the
                    # "your own words" check, never shown to the model.
                    "trip": talk_turn.get("trip"),
                    "said": talk_turn.get("said"),
                    "tz": talk_turn.get("tz"),
                    "links": talk_turn.get("links") or [],
                    "sent": talk_turn.get("sent") or 0,
                }
        else:
            if ctx.get("tools_enabled"):
                enabled_categories.add("artefact")
                # Batch 4.1 — workspace write-back *proposals*. Only in
                # workspace chats. The tools never write; they file a
                # pending proposal the user applies from a preview card,
                # so chats stay read-only until a human approves.
                # Read tools for any *current* member; write proposals only
                # for members who can write. Based on the caller's role now,
                # not on the chat having once been in the workspace.
                # Find / open / organise the user's files (WP-5.3).
                enabled_categories.add("files")
                # Item Store files (workout log, budget…): for anyone who
                # added an item.
                from app.chat.tools.items import has_items

                if await has_items(db, user.id):
                    enabled_categories.add("items")
                # The calendar: everyone has one.
                enabled_categories.add("calendar")
                # Notes (app/notes): everyone has them.
                enabled_categories.add("notes")
                # Across the apps (my_day, find_person, search_apps): everyone.
                enabled_categories.add("apps")
                # Promptly Home: for anyone in a home.
                from app.home.assistant import has_home

                if await has_home(db, user.id):
                    enabled_categories.add("home")
                # Booking an appointment, for the grown-ups at home (app/booking).
                from app.booking.service import may_book

                if await may_book(db, user):
                    enabled_categories.add("booking")
                # Mail: for anyone who's connected a mailbox.
                from app.chat.tools.mail import has_mail

                if await has_mail(db, user.id):
                    enabled_categories.add("mail")
                # Rooms: for anyone in a space or a conversation.
                from app.chat.tools.crossapp import has_rooms

                if await has_rooms(db, user.id):
                    enabled_categories.add("rooms")
                # Ask your photos (PH-4): for anyone with a photo library.
                from app.chat.tools.photos import has_library

                if await has_library(db, user.id):
                    enabled_categories.add("photos")
                    # Looking at photos needs a Photos vision model.
                    from app.photos.captions import configured as _vision

                    if await _vision(db) is None:
                        no_inspect = True
                # Invites and getting set up: admins, and who has just joined.
                from app.chat.tools.family import offered as _family_setup

                if _family_setup(user):
                    enabled_categories.add("family")
                if conv.workspace_id is not None and caller_has_workspace:
                    enabled_categories.add("workspace")
                    if caller_workspace_role in ("owner", "admin", "editor"):
                        enabled_categories.add("workspace_write")
            # Memory writes. Gated on the Tools toggle like every other
            # category *and* on the user's own memory setting — a user
            # with memory off must not have the model quietly saving
            # facts about them. Advertised in "manual" mode too: manual
            # means "don't volunteer new facts", and a deliberate save
            # the user asked for is exactly what it's for.
            if memory_mode != "off":
                enabled_categories.add("memory")
            if web_search_mode != "off":
                enabled_categories.add("search")
                # Parallel research sub-agents ride on both toggles: they
                # need the Tools toggle (they're a heavyweight capability)
                # and only make sense when web search is on, since each
                # sub-agent's tool set is search-only.
                if ctx.get("tools_enabled"):
                    enabled_categories.add("agents")
            # Answers from the user's own files (WP-5.2) — their AI-search
            # setting, not a per-chat toggle: on when they opted their Drive
            # in and didn't switch chats off.
            if drive_chat_mode != "off":
                enabled_categories.add("drive")

        # Per-user capability gate: withhold ``generate_image`` from users
        # who don't have image-gen access so the model is never even
        # offered it (the tool also re-checks on dispatch). Admins are
        # never gated.
        excluded_tools: set[str] = set()
        if no_inspect:
            excluded_tools.add("inspect_photos")
        if user.role != "admin" and not getattr(
            user, "can_generate_images", True
        ):
            excluded_tools.add("generate_image")

        # A model with no native function-calling never gets the tools (the
        # provider layer drops them), so don't spend ~1.5k tokens telling it
        # about tools it can't call — or tempt it to fake a call (WP-1.4).
        model_can_call_tools = (
            _model_tool_support(provider, ctx["model_id"]) is not False
        )
        if not model_can_call_tools:
            enabled_categories = set()

        # The Ask panel: what's open beside it, checked now and described
        # (``app.looking``). Its tools come along, and in an open app of
        # theirs the assistant may do what the app's own page can.
        looking: Look | None = None
        looking_ref: dict[str, Any] | None = None
        if conv.ask_state:
            looking_ref = next((m.looking_at for m in history_rows if m.id == triggering_user_msg_id), None)
            looking = await look_at(db, user, looking_ref)
            if looking is not None and looking.item is not None:
                turn_state["open_item"] = str(looking.item)
                if ctx.get("tools_enabled") and model_can_call_tools:
                    enabled_categories |= {"items", "open_app"}
            if looking is not None and looking.mailbox is not None:
                turn_state["open_mailbox"] = str(looking.mailbox)
            if looking is not None and looking.private:
                # A journal: out of memory and other chats, the question now
                # and the reply when it's saved.
                conv.memory_private_until = datetime.now(timezone.utc)

        # What this turn may use; which of it the model is shown is chosen
        # below, once everything that could be offered is known (chat/tools/select.py).
        from app.chat import context_fit
        from app.chat.tools import select as tool_select

        available = {t.name: t for t in tools_in(enabled_categories) if t.name not in excluded_tools}
        if talk_turn is not None and available:
            from app.talk.tools import VoiceGate, voice_tool_names

            _voice_names = voice_tool_names(
                talk_turn.get("caps"),
                device=str(talk_turn.get("device") or "web"),
                trip=bool(talk_turn.get("trip")),
            )
            available = {n: t for n, t in available.items() if n in _voice_names}
            if available:
                voice_gate = VoiceGate(user=user, talk=talk_turn)
        # A model with a small window gets a set share of it for tools, and
        # everything else is fitted too (chat/context_fit.py).
        small_window = context_fit.window_for(provider, ctx["model_id"])
        offer = tool_select.Offer(
            available=available,
            budget=context_fit.tool_budget(small_window) if small_window else None,
        )

        # Phase 10 — external MCP connector tools, gated on the Tools toggle.
        # Resolve the connectors available this turn (global + this chat's
        # workspace), advertise their namespaced schemas, and keep a dispatch
        # map so calls route back to the right server. Soft-fail — a connector
        # problem must never abort the turn.
        mcp_dispatch: dict[str, tuple[uuid.UUID, str]] = {}
        # Spoken turns get no connector tools either (R-198): native tools
        # were already dropped for them, but MCP ones rode along whenever
        # the hidden composer toggle was on — and a reply could claim an
        # action nobody could see. Voice acts through the command fast
        # path, which runs before the model is asked.
        if ctx.get("tools_enabled") and model_can_call_tools and not voice_turn:
            try:
                from app.mcp.service import (
                    build_tools_from_connectors,
                    connectors_for_turn,
                )

                _mcp_connectors = await connectors_for_turn(
                    db,
                    user_id=user.id,
                    workspace_id=conv.workspace_id,
                )
                # Switched off for this chat (R-161). An explicit
                # @-mention still invokes one — that's a direct request.
                _off = set(conv.disabled_connector_ids or [])
                _mcp_connectors = [c for c in _mcp_connectors if str(c.id) not in _off]
                if _mcp_connectors:
                    _mcp_schemas, mcp_dispatch = build_tools_from_connectors(
                        _mcp_connectors, ask_first=True
                    )
                    offer.connect(_mcp_schemas, mcp_dispatch, _mcp_connectors)
            except Exception:
                logger.exception(
                    "MCP tool resolution failed (conversation_id=%s); "
                    "proceeding without connectors",
                    conv.id,
                )

        await _choose_tools(
            db, user, offer, history_rows, triggering_user_msg_id, triggering_files, spoken=talk_turn is not None,
            also=looking.tools if looking is not None else (),
        )
        turn_state["offer"] = offer
        tools_payload: list[dict[str, Any]] | None = offer.schemas() or None

        # Phase P1 — workspace-level instructions are the baseline
        # system prompt. Tool-aware + personal-context prompts are
        # merged on top below, each taking precedence (since
        # ``merge_system_prompt`` puts the first argument first).
        # Promptly base guidelines (lowest priority — every user/workspace/tool
        # layer stacked on top overrides these). Covers rendering capabilities
        # (KaTeX, markdown tables) and basic response quality steer.
        #
        # The prompt is built in two halves (WP-1.4). ``system_prompt`` holds
        # the standing layers — tools, guidelines, instructions — which are
        # the same on every turn of this chat. ``turn_context`` holds what's
        # looked up for this message: the date and time, memories, retrieved
        # files, @-mentions. The standing half goes first, so the start of
        # every request is byte-identical and a provider's prompt cache can
        # reuse it; the base guidelines are added in front at the end.
        system_prompt: str | None = workspace_system_prompt or None
        turn_context: list[str] = []
        if workspace_knowledge_block:
            turn_context.append(workspace_knowledge_block)
        # Phase 9 — retrieved chunks from this chat's indexed attachments.
        if attachment_rag_system:
            turn_context.append(attachment_rag_system)
        # Account-wide custom system prompt. A global persona / standing
        # instruction the user set in Chat defaults that seeds EVERY new
        # chat. It's the broadest steer, so it sits *under* both the
        # workspace prompt and the per-chat instructions — we merge it as
        # the base (second arg wins least) so anything more specific
        # overrides it. Empty / whitespace-only is treated as unset.
        account_prompt = (user.settings or {}).get("custom_system_prompt")
        account_prompt = (
            account_prompt.strip() if isinstance(account_prompt, str) else None
        )
        if account_prompt:
            system_prompt = merge_system_prompt(system_prompt or "", account_prompt)
        # Chat folder prompt (0148). When a personal chat lives in a folder,
        # the folder's system prompt applies LIVE to every chat inside — a
        # shared context / persona for the whole folder. It sits above the
        # account-wide steer but below the per-chat instructions, so the
        # order is: per-chat > folder > account > workspace > base. Loaded
        # only when the chat is actually foldered (one cheap get).
        if getattr(conv, "folder_id", None) is not None:
            folder = await db.get(ChatFolder, conv.folder_id)
            folder_prompt = (
                (folder.system_prompt or "").strip() if folder else ""
            ) or None
            if folder_prompt:
                system_prompt = merge_system_prompt(
                    folder_prompt, system_prompt or ""
                )
        # Per-conversation custom instructions (Phase 1). A free-text
        # steer ("answer concisely", "you're a Rust expert") that lives
        # on the chat itself — narrower than the project prompt, so it
        # takes precedence over it but still sits *under* the tool /
        # personal-context layers merged on below.
        conv_instructions = (conv.system_prompt or "").strip() or None
        if conv_instructions:
            system_prompt = merge_system_prompt(
                conv_instructions, system_prompt or ""
            )
        if conv.ask_state:
            system_prompt = merge_system_prompt(ask_panel.NOTE, system_prompt or "")
            turn_context.append(
                ask_panel.turn_note(
                    looking, ask_panel.earlier_refs([m for m in history_rows if m.id != triggering_user_msg_id], looking_ref)
                )
            )
        # Sources accumulator (Phase D1). Drained from any web_search /
        # fetch_url tool call this turn (whether forced via "always" or
        # initiated by the model in "auto" mode). Persisted onto
        # ``messages.sources`` after the hop loop so the inline citation
        # chips + the SourcesFooter UI keep working unchanged.
        sources_accumulator: list[dict[str, Any]] = []

        # Working history that grows across hops. Starts as the typed
        # ChatMessage list; from hop 2 onward we append raw OpenAI
        # dicts (assistant + tool messages) directly because there's
        # no first-class ChatMessage representation for those shapes.
        running_history: list[ChatMessage | dict[str, Any]] = list(history)

        # Continue-generation (Phase 3.1): splice the truncated reply's
        # existing text into the prompt as a scaffold turn so the model
        # resumes seamlessly. This turn is in-memory only (never persisted)
        # and the streamed continuation is appended onto the existing
        # assistant row in the finalize step below.
        continue_target: Message | None = None
        if continue_from_id is not None:
            continue_target = await db.get(Message, continue_from_id)
            partial = (continue_target.content or "") if continue_target else ""
            if partial.strip():
                running_history.append(
                    ChatMessage(
                        role="user",
                        content=(
                            "Your previous reply was cut off because it hit "
                            "the output-length limit. Here is everything you "
                            "have written so far:\n\n-----\n"
                            f"{partial}\n-----\n\n"
                            "Continue the reply seamlessly from exactly where "
                            "it stopped. Do not repeat any text you already "
                            "wrote, do not restate earlier points, and do not "
                            "add a preamble like 'continuing' — just produce "
                            "the next part so the whole thing reads as one "
                            "continuous response."
                        ),
                    )
                )

        # ---- Prep is done; generation starts here ----------------------
        # Everything above is read-only setup. Everything below is
        # dominated by LLM round-trips that touch no database at all — but
        # this session used to stay checked out for the entire generation,
        # parking one pooled connection per active chat as ``idle in
        # transaction``. With ``pool_size=10, max_overflow=20`` that capped
        # the instance at ~30 concurrent replies; once the pool drained,
        # even ``/api/health``'s ``SELECT 1`` blocked, the container was
        # marked unhealthy and restarted, and every in-flight stream died.
        #
        # ``commit()`` ends the transaction and hands the connection back
        # to the pool. SQLAlchemy re-acquires transparently on the next
        # use, so tool calls further down still work unchanged, and
        # ``expire_on_commit=False`` means ``conv`` / ``provider`` stay
        # attached with their loaded values intact. Prep is read-only, so
        # there is nothing to write here — this is purely about not
        # holding a connection across the slow part.
        await db.commit()

        collected_text: list[str] = []
        # DeepSeek thinking-mode chain-of-thought, accumulated across
        # hops the same way ``collected_text`` is. Persisted on the
        # final assistant message so we can replay it on follow-up
        # turns — DeepSeek 400s on tool-call multi-turn conversations
        # when the prior assistant's ``reasoning_content`` is missing
        # (see migration ``0049_msgs_reasoning``). Other providers
        # never emit it; this stays an empty list and the column
        # ends up NULL.
        collected_reasoning: list[str] = []


        assistant_attachment_snaps: list[dict[str, Any]] = []
        # Tool Activity Card — compact per-call records ({id, name, ok,
        # error?, elapsed_ms?, meta?}) accumulated across every hop and
        # persisted onto ``messages.tool_calls`` so scrollback keeps
        # the activity trail after the reply commits.
        tool_call_log: list[dict[str, Any]] = []

        # Silent tools (memory writes) produce no tool-activity UI and no
        # scrollback entry. Both filters live here, next to the log they
        # guard, because there are two dispatch sites and the first
        # attempt at this patched only one of them — leaving the card
        # rendering from the persisted ``tool_calls`` even though the live
        # SSE was suppressed. Filtering at the call sites rather than the
        # ~8 emit sites keeps the dispatcher unaware of presentation; an
        # empty string contributes nothing to the SSE body, so a
        # suppressed event simply never reaches the client.
        def _sse_visible(data: dict) -> str:
            if (
                data.get("event") in ("tool_started", "tool_finished")
                and data.get("name") in SILENT_TOOL_NAMES
                # A silent tool held for a yes (Talk) still shows its card.
                and not (data.get("meta") or {}).get("approval")
            ):
                return ""
            return _sse(data)

        def _log_voice(rec: dict) -> None:
            if voice_gate is not None:
                voice_gate.saw(rec)
            _log_visible(rec)

        def _log_visible(rec: dict) -> None:
            meta = rec.get("meta") or {}
            # Memory tools are silent (no tool card), but what they saved
            # must not be: collected here and shown as a "Saved to memory ·
            # Undo" chip at the end of the turn (R-019).
            tool_memory_writes.extend(meta.get("memory_writes") or [])
            tool_memory_proposals.extend(meta.get("memory_proposals") or [])
            if rec.get("id") and rec.get("name"):
                call_names[rec["id"]] = rec["name"]
            if rec.get("name") not in SILENT_TOOL_NAMES or meta.get("approval"):
                tool_call_log.append(rec)
        prompt_tokens: int | None = None
        completion_tokens: int | None = None
        # The last hop's own prompt size and shape — what the model had in
        # view when it wrote the reply. ``prompt_tokens`` above is the sum
        # over hops (billing); the context meter wants this (WP-1.4).
        last_hop_prompt_tokens: int | None = None
        last_hop_shape: dict[str, int] = {}
        history_left_out = False
        # Sum of provider-reported USD cost across hops + tool
        # invocations. ``None`` until at least one hop / tool actually
        # reports a cost so we can distinguish "free / unknown" from
        # "$0.00" on the message-stats UI.
        cost_usd: float | None = None
        stream_start = time.monotonic()
        first_token_at: float | None = None
        # Per-turn invocation counter. The dispatch loop reads + bumps
        # this so a tool with ``max_per_turn`` can be enforced across
        # the entire tool-calling loop (not just within a single hop).
        tool_invocation_counts: dict[str, int] = {}

        # Per-turn dedup cache: ``name+canonical-args`` -> model-facing
        # content, so an identical tool call on a later hop replays
        # instead of re-executing. Spans every hop of this turn.
        tool_dedup_cache: dict[str, str] = {}

        # Admin-tunable per-tool caps loaded once for this stream so
        # both the forced "always" web_search and the regular tool
        # loop see the same value, even if an admin edits the setting
        # mid-stream. Falls back to the tool-class default
        # (``Tool.max_per_turn``) inside ``_dispatch_tools`` when this
        # dict is missing an entry — keeps behaviour stable if the
        # singleton row is somehow unreadable. Reuses the row loaded
        # earlier for the vision-relay decision so an admin editing
        # the settings mid-stream can't cause this read to disagree
        # with that one.
        per_tool_caps: dict[str, int] = {}
        if app_settings_row is not None:
            per_tool_caps["web_search"] = (
                app_settings_row.chat_max_web_searches_per_turn
            )
        if turn_state.get("open_item"):
            # Working in an open app takes many small steps ("plan my week").
            per_tool_caps.update(use_item=24, change_item=12, read_item=12)

        def _record_tool_cost(c: float) -> None:
            # Mutates the enclosing ``cost_usd`` accumulator without
            # ``nonlocal`` boilerplate at every call site.
            nonlocal cost_usd
            cost_usd = (cost_usd or 0.0) + c

        # ---- "always" mode: synthesise a forced web_search call ----
        # Instead of the legacy system-prompt RAG injection, we now
        # synthesise a tool-call as if the model itself had decided to
        # search. That gives us a single uniform code path (and UI
        # rendering) for forced-vs-model-initiated searches: both flow
        # through ``_dispatch_tools``, both produce a ``tool_started``
        # → ``tool_finished`` SSE pair, both surface as a tool chip,
        # and both feed the result back into history as a real ``tool``
        # message rather than a system-prompt blob the model can't
        # reason about as cleanly.
        if (
            web_search_mode == "always"
            and "search" in enabled_categories
        ):
            last_user = next(
                (m.content for m in reversed(history_rows) if m.role == "user"),
                "",
            )
            forced_query = await distill_query(
                last_user,
                llm_provider=helper_provider,
                llm_model_id=helper_model_id,
            )
            if forced_query.strip():
                forced_call_id = f"forced_search_{uuid.uuid4().hex[:8]}"
                forced_args = json.dumps({"query": forced_query})
                running_history.append(
                    {
                        "role": "assistant",
                        "content": None,
                        "tool_calls": [
                            {
                                "id": forced_call_id,
                                "type": "function",
                                "function": {
                                    "name": "web_search",
                                    "arguments": forced_args,
                                },
                            }
                        ],
                    }
                )
                forced_tool_ctx = ToolContext(
                    db=db,
                    user=user,
                    conversation_id=conv.id,
                    user_message_id=triggering_user_msg_id,
                    turn=turn_state,
                )
                async for sse_event, tool_history_msg in _dispatch_tools(
                    db=db,
                    request=request,
                    user=user,
                    pending_calls={
                        0: {
                            "id": forced_call_id,
                            "name": "web_search",
                            "arguments": forced_args,
                        }
                    },
                    ctx=forced_tool_ctx,
                    sse_yield=_sse_visible,
                    on_attachment=assistant_attachment_snaps.append,
                    on_sources=sources_accumulator.extend,
                    on_cost=_record_tool_cost,
                    on_tool_event=_log_visible,
                    can_hold=True,
                    invocation_counts=tool_invocation_counts,
                    per_tool_caps=per_tool_caps,
                    dedup_cache=tool_dedup_cache,
                ):
                    yield sse_event
                    if tool_history_msg is not None:
                        _name = call_names.get(tool_history_msg.get("tool_call_id") or "", "")
                        if reads_outside_content(_name) and isinstance(
                            tool_history_msg.get("content"), str
                        ):
                            tool_history_msg = {
                                **tool_history_msg,
                                "content": _frame_untrusted(tool_history_msg["content"], _name),
                            }
                        running_history.append(tool_history_msg)

        # ---- "always" Drive mode: look in the user's files first ----
        # Same shape as forced web search above: a synthesised
        # ``search_my_files`` call, so the lookup shows as a tool card and
        # its passages reach the model as a real tool result with citations.
        # The question itself is the query — hybrid retrieval handles a
        # natural-language question, and it saves a distillation call. Only
        # when something in the files shares a word with the question: a
        # "thanks" or "hello" shouldn't drag in passages (the model can
        # still search itself — the tool stays offered).
        if drive_chat_mode == "always" and "drive" in enabled_categories:
            from app.chat.tools.search_my_files import lexical_hits, search_drive

            last_user = next(
                (m.content for m in reversed(history_rows) if m.role == "user"),
                "",
            )
            drive_query = (last_user or "").strip()[:400]
            try:
                drive_relevant = bool(drive_query) and bool(
                    lexical_hits(drive_query, await search_drive(db, user.id, drive_query))
                )
            except Exception:  # noqa: BLE001 - best-effort, the turn goes on
                logger.exception("drive pre-check failed; not forcing a file search")
                drive_relevant = False
            if drive_relevant:
                forced_call_id = f"forced_drive_{uuid.uuid4().hex[:8]}"
                forced_args = json.dumps({"query": drive_query})
                running_history.append(
                    {
                        "role": "assistant",
                        "content": None,
                        "tool_calls": [
                            {
                                "id": forced_call_id,
                                "type": "function",
                                "function": {
                                    "name": "search_my_files",
                                    "arguments": forced_args,
                                },
                            }
                        ],
                    }
                )
                async for sse_event, tool_history_msg in _dispatch_tools(
                    db=db,
                    request=request,
                    user=user,
                    pending_calls={
                        0: {
                            "id": forced_call_id,
                            "name": "search_my_files",
                            "arguments": forced_args,
                        }
                    },
                    ctx=ToolContext(
                        db=db,
                        user=user,
                        conversation_id=conv.id,
                        user_message_id=triggering_user_msg_id,
                        turn=turn_state,
                    ),
                    sse_yield=_sse_visible,
                    on_attachment=assistant_attachment_snaps.append,
                    on_sources=sources_accumulator.extend,
                    on_cost=_record_tool_cost,
                    on_tool_event=_log_visible,
                    can_hold=True,
                    invocation_counts=tool_invocation_counts,
                    per_tool_caps=per_tool_caps,
                    dedup_cache=tool_dedup_cache,
                ):
                    yield sse_event
                    if tool_history_msg is not None:
                        if isinstance(tool_history_msg.get("content"), str):
                            tool_history_msg = {
                                **tool_history_msg,
                                "content": _frame_untrusted(tool_history_msg["content"], "search_my_files"),
                            }
                        running_history.append(tool_history_msg)

        # When tools are on, *prepend* a tool-aware system prompt that
        # explicitly tells the model "yes you can do this, just call
        # the tool". Sidesteps the common refusal pattern (Gemini in
        # particular) where the model insists it can't produce binary
        # artefacts even with a valid tools[] payload in scope.
        # A function, because a turn can be given more tools halfway
        # (``more_tools``) and the guidance follows what's shown.
        def _tools_prompt() -> str | None:
            if not tools_payload:
                return None
            if talk_turn is not None:
                from app.talk.tools import prompt as _talk_tools_prompt

                return _talk_tools_prompt(
                    set(offer.names),
                    device=str(talk_turn.get("device") or "web"),
                    driving=bool(talk_turn.get("driving")),
                    locked=bool(talk_turn.get("locked")),
                )
            return build_tools_system_prompt(
                enabled_categories,
                # Two user-facing promises, one decision: "Self-managed"
                # mode and the per-chat capture pause both mean "never
                # captures on its own". The pause used to gate only the
                # post-turn extraction pass, so the tools walked
                # straight through a switch the UI said was off.
                memory_explicit_only=(
                    memory_mode == "manual"
                    or bool(conv.memory_capture_paused)
                ),
                chosen=offer.chosen(),
            ) or None

        # Ambient personal context (date, time, location). Phrased as
        # background knowledge with an explicit "do not call attention
        # to it" instruction so the model just *knows* the user is on
        # the Sunshine Coast without thanking them for sharing it
        # every turn. Always includes the current date/time (UTC when the
        # user hasn't set a timezone) so the model has a temporal anchor even
        # on a default account; locale rules only appear once the user fills
        # in location / timezone / currency.
        personal_context = build_personal_context_prompt(user)
        if personal_context:
            turn_context.append(personal_context)

        # Phase 6 — cross-chat memory. Inject the user's saved durable
        # facts as background knowledge (same "don't recite it" framing as
        # personal context) so the assistant carries personalisation across
        # conversations. Gated by the per-user ``memory_enabled`` switch
        # (absent = on); returns ``None`` when the user has no memories, so
        # there's zero token overhead for fresh accounts. ``memory_mode``
        # was resolved up with the tool-category gate.
        # Resolve the triggering user message early — both memory
        # retrieval (below) and @-mention resolution (further down) key
        # off its text. Defined here so the memory block can use it.
        trig_row = next(
            (m for m in history_rows if m.id == triggering_user_msg_id),
            None,
        )

        # Saved facts are injected in both auto and manual modes — manual
        # only changes whether we *capture* new ones (see below).
        memory_enabled = memory_mode != "off"
        # memories_used: the facts actually injected this turn; emitted via
        # a ``memory_used`` SSE event for in-chat transparency (Phase 3.2).
        memories_used = []
        if memory_enabled:
            # Retrieval query: the last few user turns, not just the trigger
            # — a short follow-up ("yes, do that") embeds to noise on its
            # own, so anchoring it to the preceding user messages keeps the
            # top-K on-topic. Tail-capped so the query embed stays cheap.
            _recent_user_texts = [
                (m.content or "").strip()
                for m in history_rows
                if m.role == "user" and (m.content or "").strip()
            ][-3:]
            _mem_query = "\n".join(_recent_user_texts)[-1500:] or None
            # Inject only the facts relevant to this turn (semantic top-K);
            # falls back to most-recent when embeddings aren't configured.
            # Returns (rendered_block | None, list[UserMemory]) (Phase 3.2).
            memory_block, memories_used = await build_memory_system_prompt(
                db,
                user.id,
                query=_mem_query,
                k=MEMORY_RETRIEVAL_K,
                # Only promise the model a `recall` tool it can actually
                # call this turn — the memory category rides on the Tools
                # toggle, so it isn't always there.
                can_recall="memory" in enabled_categories,
                workspace_id=conv.workspace_id,
                viewer=user,
            )
            if memory_block:
                turn_context.append(memory_block)

        # Phase C — @-mention resolution. Scan the triggering user
        # message for ``@[title](id)`` tokens, verify the caller has
        # read access to each referenced chat, and prepend a block
        # of their cached summaries to the system prompt so the
        # model picks up the relevant context. Failures (provider
        # error, inaccessible id, chat too short) drop individual
        # references without blocking the send — the raw tokens
        # still render as chips in the user's message.
        # Mentions keep applying after the turn they were typed in (R-045):
        # read them from the last few user turns, newest first, so "make it
        # shorter" still has the chat or file it was about.
        mention_text = "\n".join(
            (r.content or "")
            for r in reversed([r for r in history_rows if r.role == "user"][-_MENTION_TURNS:])
        )
        if mention_text.strip():
            mentions_found = extract_mentions(mention_text)
            if mentions_found:
                refs = await resolve_mentions(
                    mentions_found,
                    caller=user,
                    exclude_conversation_id=conv.id,
                    llm_provider=helper_provider,
                    llm_model_id=helper_model_id,
                    db=db,
                )
                ref_block = build_reference_system_block(refs)
                if ref_block:
                    turn_context.append(ref_block)
                    # Another chat's summary may repeat a web page, a file or
                    # someone else's words: outside content, like
                    # search_past_chats (R-019).
                    turn_state["untrusted"] = True

            # Drive-file @-mentions (Phase 2.2). Resolve each referenced
            # file the caller can read and inject its extracted text as
            # background context. Access control + text extraction are
            # delegated to the files package; unreadable / missing files
            # are dropped silently so a stale token can't block the send.
            file_mentions_found = extract_file_mentions(mention_text)
            if file_mentions_found:
                # NB: do NOT re-import UserFile here. It's already imported at
                # module scope; a local ``import UserFile`` would make the name
                # function-local for the whole generator and turn the earlier
                # workspace-pin reference (select(UserFile)) into an
                # UnboundLocalError whenever this @-mention branch is skipped.
                from app.files.router import _load_readable_file

                resolved_files: list[UserFile] = []
                for fm in file_mentions_found:
                    try:
                        uf = await _load_readable_file(db, fm.file_id, user)
                    except Exception:
                        logger.info(
                            "Dropping file mention %s — not accessible to %s",
                            fm.file_id,
                            user.id,
                        )
                        continue
                    resolved_files.append(uf)
                file_block = await asyncio.to_thread(build_file_mention_block, resolved_files)
                if file_block:
                    turn_context.append(file_block)
                    # File text, like read_file (R-019).
                    turn_state.saw_files(resolved_files, user_id=user.id, in_workspace=in_workspace)

            # Connector @-mentions (Phase 10). ``@[name](connector:id)``
            # explicitly invokes an MCP connector's tools for this turn —
            # advertising them even when the Tools toggle is off, and nudging
            # the model to use them. Only connectors the caller can actually
            # reach (global + their grants + this chat's workspace) are honoured;
            # ones already advertised by the Tools toggle aren't re-added.
            connector_mentions = extract_connector_mentions(trig_row.content)
            if connector_mentions:
                try:
                    from app.mcp.service import (
                        build_tools_from_connectors,
                        connectors_for_turn,
                    )

                    reachable = await connectors_for_turn(
                        db,
                        user_id=user.id,
                        workspace_id=conv.workspace_id,
                    )
                    wanted = {m.connector_id for m in connector_mentions}
                    already = {cid for cid, _ in mcp_dispatch.values()}
                    invoked = [c for c in reachable if c.id in wanted]
                    fresh = [c for c in invoked if c.id not in already]
                    if fresh:
                        _schemas, _disp = build_tools_from_connectors(fresh, ask_first=True)
                        if _schemas:
                            mcp_dispatch.update(_disp)
                            offer.connect(_schemas, _disp, fresh)
                    if invoked:
                        # Asked for by name: shown, however many there are.
                        _ids = {c.id for c in invoked}
                        offer.grow([n for n, (cid, _t) in mcp_dispatch.items() if cid in _ids])
                        tools_payload = offer.schemas() or None
                    if invoked:
                        note = (
                            "The user explicitly invoked these connectors via "
                            "an @-mention: "
                            + ", ".join(c.name for c in invoked)
                            + ". Use their tools to answer this message."
                        )
                        turn_context.append(note)
                except Exception:
                    logger.exception(
                        "Connector mention resolution failed (conversation_id=%s)",
                        conv.id,
                    )

        # ------------------------------------------------------------------
        # Custom Models — personality + retrieved knowledge.
        #
        # Merged last so the personality sits at the very top of the
        # system prompt (highest priority). ``merge_system_prompt`` is
        # first-arg-wins, so folding personality on top of whatever the
        # earlier merges produced preserves each layer's original
        # intent while giving the assistant's voice the last word.
        #
        # Retrieval failures (no embedding provider configured, embed
        # call timed out, no chunks yet indexed) degrade silently into
        # a personality-only chat — better than crashing the stream
        # mid-send when the user just wanted to talk to their pet LLM.
        # ------------------------------------------------------------------
        if custom_assistant is not None:
            from app.custom_models.retrieval import (
                format_retrieved_block,
                retrieve_context,
            )

            # Source of truth for the retrieval query: the last user
            # turn in the conversation history. Falls back to the
            # triggering message id when the ordered history look-up
            # doesn't land (defensive — shouldn't happen in practice
            # since the user turn was just persisted).
            query_source = next(
                (m.content for m in reversed(history_rows) if m.role == "user"),
                None,
            ) or (trig_row.content if trig_row is not None else "")
            retrieved = []
            if query_source:
                try:
                    retrieved = await retrieve_context(
                        db,
                        custom_model=custom_assistant,
                        query=query_source,
                    )
                except Exception:  # noqa: BLE001 - best-effort retrieval
                    logger.exception(
                        "custom_model retrieve_context failed; falling back to "
                        "personality-only"
                    )
                    retrieved = []

            if custom_assistant.personality:
                system_prompt = merge_system_prompt(
                    custom_assistant.personality.strip(), system_prompt or ""
                )
            knowledge_block = format_retrieved_block(retrieved)
            if knowledge_block:
                turn_context.append(knowledge_block)
                # Documents an admin uploaded to the model: file text the user
                # didn't write (R-019). The personality above is the model's
                # standing instructions, which the user chose by picking it.
                turn_state["untrusted"] = True

        # A model that can't call tools still gets "always" Drive answers:
        # the passages ride in this turn's context, with the same citations.
        if drive_chat_mode == "always" and not model_can_call_tools:
            from app.chat.tools.search_my_files import lexical_hits, render_hits, search_drive

            drive_q = next(
                (m.content for m in reversed(history_rows) if m.role == "user"),
                "",
            )
            drive_q = (drive_q or "").strip()[:400]
            if drive_q:
                try:
                    drive_hits = lexical_hits(drive_q, await search_drive(db, user.id, drive_q))
                except Exception:  # noqa: BLE001 - best-effort, like the knowledge block
                    logger.exception("drive retrieval failed; answering without files")
                    drive_hits = []
                if drive_hits:
                    drive_text, drive_sources = render_hits(drive_q, drive_hits)
                    turn_context.append(_frame_untrusted(drive_text, "search_my_files"))
                    sources_accumulator.extend(drive_sources)
                    turn_state["untrusted"] = True

        # Voice mode (Phase 2): a spoken turn. Merge the brevity steer
        # LAST so it's the highest-priority layer — format/length for
        # speech should win over any verbose persona or instruction.
        if voice_turn:
            if locked_turn:
                # Their instructions, their chat's, files, memory: none of it
                # goes to a locked phone. The date and their town stay.
                system_prompt = None
                turn_context = [personal_context] if personal_context else []
            system_prompt = merge_system_prompt(
                VOICE_SYSTEM_PROMPT, system_prompt or ""
            )
        # Talk (WP-T3): they were asked to confirm a change and said
        # something other than yes ("no, Friday"). It wasn't done; their
        # answer is the latest message.
        _talk_pending = (talk_turn or {}).get("pending")
        if isinstance(_talk_pending, dict) and _talk_pending.get("question"):
            turn_context.append(
                "You had just asked them: \""
                + str(_talk_pending.get("question"))[:300]
                + "\" (that's "
                + str(_talk_pending.get("tool") or "a change")[:40]
                + " with "
                + json.dumps(_talk_pending.get("arguments") or {}, default=str)[:600]
                + "). Their answer is their latest message, and it wasn't a yes, so nothing was done. "
                "If they're changing what they asked for, call the tool again with the change, and "
                "they'll be asked again. If they don't want it, say you'll leave it, in a few words."
            )
        # Talk phase 2 (WP-T9): the trip they're on, without coordinates.
        if talk_turn is not None and talk_turn.get("trip"):
            from app.talk.drive import context_line as _trip_line

            _trip_said = _trip_line(talk_turn.get("trip"), talk_turn.get("tz"))
            if _trip_said:
                turn_context.append(_trip_said)
        # Talk phase 2 (WP-T11): what send_to_phone can send, by number.
        if talk_turn is not None and talk_turn.get("links"):
            from app.talk.followup import context_line as _send_line

            _send_said = _send_line(talk_turn.get("links"))
            if _send_said:
                turn_context.append(_send_said)

        # Standing layers first (cacheable), this turn's context last.
        _turn_blocks = [p.strip() for p in turn_context if p and p.strip()]
        if small_window:
            _turn_blocks = context_fit.trim_blocks(_turn_blocks, small_window)
        _turn_text = "\n\n".join(_turn_blocks)
        standing_prompt = system_prompt

        def _whole_prompt() -> str | None:
            return "\n\n".join(
                part.strip()
                for part in (_tools_prompt(), PROMPTLY_BASE_PROMPT, standing_prompt, _turn_text)
                if part and part.strip()
            ) or None

        system_prompt = _whole_prompt()
        turn_context_chars = len(_turn_text)

        def _context_usage_now() -> dict[str, Any] | None:
            """The last request's size and make-up (see context_usage.py)."""
            if not last_hop_shape:
                return None
            usage = build_context_usage(
                measured_prompt_tokens=last_hop_prompt_tokens,
                instructions_chars=max(0, last_hop_shape["system"] - turn_context_chars),
                turn_chars=turn_context_chars,
                tools_chars=last_hop_shape["tools"],
                history_chars=last_hop_shape["history"],
            )
            if offer.names:
                # Read back by the next message of this line (select.had_before).
                usage["offered"] = list(offer.names)
            return usage

        # Phase 3.2 — in-chat transparency. Emit which facts were injected
        # this turn so the UI can show a "🧠 N memories in context" chip.
        # Best-effort: never blocks the stream if it fails.
        if memories_used:
            yield _sse(
                {
                    "event": "memory_used",
                    "facts": [m.content for m in memories_used],
                    "ids": [str(m.id) for m in memories_used],
                    "count": len(memories_used),
                }
            )

        # Holds the final hop's ``finish_reason`` after the loop breaks
        # so the ``done`` event can flag truncation (``"length"``).
        # Initialised here so it's always bound even on the (impossible)
        # zero-iteration path.
        # ---- Keeping unfinished work ------------------------------------
        # A reply that doesn't finish — Stop, a provider error halfway, a
        # dropped connection, a restart, a bug — keeps what it already
        # produced: the text the user watched stream in, tool calls, files
        # and sources, and the tokens it cost (R-042/R-043/R-077/R-272).
        #
        # ``inflight`` is the hop that's streaming right now. Its text only
        # reaches ``collected_text`` when the hop ends, so the old flush,
        # which read just ``collected_text``, saved nothing for the usual
        # single-hop reply that's stopped mid-sentence.
        inflight: dict[str, list[str]] = {"text": [], "reasoning": []}
        # The reply's id once *any* path has saved it, so nothing saves it
        # twice (Stop pressed in the gap between the save and ``done`` used
        # to add a duplicate tagged "Stopped" as the visible version).
        saved_reply: dict[str, uuid.UUID | None] = {"id": None}
        restore_leaf_raw = ctx.get("restore_leaf_id")

        async def _flush_partial_reply(reason: str = "shutdown") -> bool:
            if saved_reply["id"] is not None:
                return False
            text = _strip_leaked_tool_call_xml(
                "".join(collected_text) + "".join(inflight["text"])
            ).strip()
            has_work = bool(
                text or assistant_attachment_snaps or tool_call_log or sources_accumulator
            )
            async with SessionLocal() as fdb:
                conv_row = await fdb.get(Conversation, conv_id)
                if conv_row is None:
                    # Chat was deleted mid-stream — nothing to attach to.
                    return False
                if not has_work:
                    # Nothing to keep. A regenerate pointed the chat at the
                    # question while the new answer streamed; put the answer
                    # that was there back instead of leaving it looking
                    # unanswered (R-060).
                    if (
                        restore_leaf_raw
                        and conv_row.active_leaf_message_id == triggering_user_msg_id
                    ):
                        conv_row.active_leaf_message_id = uuid.UUID(restore_leaf_raw)
                        await fdb.commit()
                    return False
                if looking is not None and looking.private:
                    conv_row.memory_private_until = datetime.now(timezone.utc) + timedelta(seconds=1)
                suffix = _INTERRUPTED_SUFFIXES.get(reason, _INTERRUPTED_SUFFIXES["shutdown"])
                body = text + suffix if text else suffix.strip()
                reasoning = (
                    "".join(collected_reasoning) + "".join(inflight["reasoning"])
                ) or None
                micros = (
                    max(0, int(round(cost_usd * 1_000_000))) if cost_usd is not None else None
                )
                if continue_from_id is not None:
                    # Continue-generation extends an existing reply in
                    # place; appending a sibling here would split one
                    # answer across two bubbles.
                    target = await fdb.get(Message, continue_from_id)
                    if target is None:
                        return False
                    target.content = (target.content or "") + (
                        text + suffix if text else suffix
                    )
                    if tool_call_log:
                        target.tool_calls = list(target.tool_calls or []) + tool_call_log
                    if assistant_attachment_snaps:
                        target.attachments = (
                            list(target.attachments or []) + assistant_attachment_snaps
                        )
                    leaf_id = target.id
                else:
                    msg = Message(
                        read_outside_content=bool(turn_state.get("untrusted")),
                        conversation_id=conv_id,
                        role="assistant",
                        content=body,
                        parent_id=triggering_user_msg_id,
                        reasoning_content=reasoning,
                        sources=(
                            _dedupe_sources(sources_accumulator)
                            if sources_accumulator
                            else None
                        ),
                        tool_calls=tool_call_log or None,
                        attachments=assistant_attachment_snaps or None,
                        prompt_tokens=prompt_tokens,
                        completion_tokens=completion_tokens,
                        context_usage=_context_usage_now(),
                        cost_usd_micros=micros,
                        model_id=ctx["model_id"],
                    )
                    fdb.add(msg)
                    await fdb.flush()
                    leaf_id = msg.id
                conv_row.active_leaf_message_id = leaf_id
                conv_row.updated_at = datetime.now(timezone.utc)
                # What it cost is already in the usage ledger: the model
                # router records each call as it ends, finished or not.
                await fdb.commit()
            saved_reply["id"] = leaf_id
            logger.info(
                "Persisted partial reply (%d chars) for conversation %s "
                "(reason=%s stream=%s)",
                len(text),
                conv_id,
                reason,
                stream_id,
            )
            return True

        if session is not None:
            session.flush_partial = _flush_partial_reply

        async def _fail_turn(payload: dict[str, Any]) -> list[str]:
            """End a turn that went wrong: keep what it produced, then say
            what happened. ``done`` carries the saved reply so the client
            keeps the bubble under the error card instead of blanking it."""
            if session is not None:
                if session.flushed:
                    return [_sse(payload), _sse({"done": True})]
                session.flushed = True
            try:
                await _flush_partial_reply("error")
            except Exception:  # noqa: BLE001 — reporting the error matters more
                logger.exception("Failed to keep the partial reply for stream %s", stream_id)
            done: dict[str, Any] = {"done": True}
            if saved_reply["id"] is not None:
                async with SessionLocal() as fdb:
                    m = await fdb.get(Message, saved_reply["id"])
                    if m is not None:
                        payload["message_id"] = str(m.id)
                        done.update(
                            message_id=str(m.id),
                            created_at=m.created_at.isoformat(),
                            content=m.content,
                            sources=m.sources,
                            tool_calls=m.tool_calls,
                            attachments=m.attachments,
                            prompt_tokens=m.prompt_tokens,
                            completion_tokens=m.completion_tokens,
                            model_id=m.model_id,
                        )
            return [_sse(payload), _sse(done)]

        hop_finish: str | None = None
        try:
            for hop in range(MAX_TOOL_HOPS):
                # Accumulators for the *current* hop. Tool-call deltas
                # come back fragmented per ``index``; we merge by index.
                hop_text_parts: list[str] = []
                inflight["text"] = hop_text_parts
                # DeepSeek thinking-mode chain-of-thought for this
                # hop. Captured separately so we can attach it to
                # the assistant turn appended to ``running_history``
                # when this hop ends in a tool call (the API requires
                # ``reasoning_content`` on assistant turns of tool-
                # call multi-turn DeepSeek conversations).
                hop_reasoning_parts: list[str] = []
                inflight["reasoning"] = hop_reasoning_parts
                # Each entry: {"id": str, "name": str, "arguments": str}
                pending_calls: dict[int, dict[str, str]] = {}
                hop_finish = None

                # Forced-finish on the final hop: stack THREE signals so
                # whichever the active provider honours, the model is
                # forced to synthesise a text reply instead of calling
                # yet another tool.
                #
                #   1. ``tools=None`` — drop the tool schema entirely
                #      so the API has no functions to bind ``tool_calls``
                #      against. OpenAI / Anthropic / DeepSeek / Ollama
                #      treat this as "no tools available".
                #   2. ``tool_choice="none"`` — only meaningful when
                #      tools is non-empty per OpenAI spec, so it's set
                #      to ``None`` here too. (We keep the parameter
                #      threaded for non-final hops in case we ever
                #      need it.)
                #   3. **Synthesis instruction injected into the system
                #      prompt** — the cross-provider safety net. Some
                #      models (Gemini's OpenAI-compat layer is the
                #      usual culprit) ignore ``tool_choice="none"`` AND
                #      pattern-match the conversation history into more
                #      tool calls even with no schema. An explicit
                #      "you have no tools left, write the answer now"
                #      instruction in the system prompt is the only
                #      cross-provider thing that reliably stops them.
                #
                # Combined with the unconditional ``break`` further
                # down on ``is_final_hop``, a still-misbehaving model
                # that emits tool_calls anyway can't pull us past the
                # cap; and the post-loop empty-text check provides a
                # last-resort error chip.
                is_final_hop = hop == MAX_TOOL_HOPS - 1
                hop_tools = None if is_final_hop else tools_payload
                hop_tool_choice = None
                hop_system = system_prompt
                if is_final_hop and tools_payload:
                    forced_finish_note = (
                        "\n\n[FORCED FINISH] You have used all "
                        "available tool calls for this turn. Do not "
                        "attempt to call any more tools — none are "
                        "available. Write your final answer to the "
                        "user's question now using the information "
                        "you have already gathered. If the gathered "
                        "information is incomplete, explicitly say "
                        "what's missing and answer with what you have."
                    )
                    hop_system = (system_prompt or "") + forced_finish_note
                    # Surface a heads-up SSE event so the frontend can
                    # render a subtle "wrapping up" affordance instead
                    # of leaving the user staring at a long tool-call
                    # run with no obvious next step. Not an error —
                    # just a transition cue.
                    yield _sse(
                        {
                            "event": "tool_loop_wrapping_up",
                            "hops_used": hop,
                            "max_hops": MAX_TOOL_HOPS,
                        }
                    )

                # Release the pooled connection for the duration of this
                # hop's model call — the slowest thing in the whole
                # request, and one that needs no database. Also commits
                # whatever the previous hop's tools wrote, which is a fix
                # in its own right: tool side-effects (a generated image,
                # a PDF, a workspace write) used to sit uncommitted in
                # this transaction and vanish if the generation later
                # failed. Tools below re-acquire a connection on demand.
                await db.commit()

                hop_history = running_history
                _tools_chars = len(json.dumps(hop_tools)) if hop_tools else 0
                if small_window:
                    hop_history, _left_out = context_fit.fit_history(
                        running_history,
                        window=small_window,
                        fixed_chars=len(hop_system or "") + _tools_chars,
                        answer_tokens=ctx["max_tokens"],
                    )
                    if _left_out:
                        history_left_out = True
                        hop_system = f"{hop_system or ''}\n\n{context_fit.LEFT_OUT}"
                last_hop_shape = {
                    "system": len(hop_system or ""),
                    "tools": _tools_chars,
                    "history": history_chars(hop_history),
                }
                async for ev in model_router.stream_chat_events(
                    provider=provider,
                    model_id=ctx["model_id"],
                    messages=hop_history,
                    system=hop_system,
                    temperature=ctx["temperature"],
                    max_tokens=ctx["max_tokens"],
                    tools=hop_tools,
                    tool_choice=hop_tool_choice,
                    include_usage=True,
                    # Each hop is its own row in the usage ledger, written by
                    # the model router; the first one counts the message.
                    source="chat",
                    bill_to=user.id,
                    count_message=hop == 0,
                    # ``.get`` so stream contexts written by older
                    # backend builds (the Redis TTL is 60s, but
                    # there's a window during deploy where pre-update
                    # contexts could still be consumed) parse cleanly.
                    reasoning_effort=ctx.get("reasoning_effort"),
                    person_turn=user.id,
                ):
                    # Note: we used to bail on ``request.is_disconnected``
                    # here, which meant closing the tab dropped the reply
                    # on the floor. Generation now runs in a background
                    # task (see stream_runner.py) so the user can navigate
                    # away and the assistant message still lands in the
                    # DB. Cancellation only happens on process shutdown.
                    if isinstance(ev, TextDelta):
                        if first_token_at is None:
                            first_token_at = time.monotonic()
                        hop_text_parts.append(ev.text)
                        yield _sse({"delta": ev.text})

                    elif isinstance(ev, ReasoningDelta):
                        # Accumulate-only: no SSE forward today so the
                        # UI doesn't have to render a thinking pane
                        # for a feature shipping the same week. The
                        # chain-of-thought still gets persisted +
                        # replayed which is what fixes the DeepSeek
                        # 400. A future patch can add a streaming
                        # "thoughts" channel without changing the
                        # persistence layer.
                        hop_reasoning_parts.append(ev.text)

                    elif isinstance(ev, ToolCallDelta):
                        slot = pending_calls.setdefault(
                            ev.index, {"id": "", "name": "", "arguments": ""}
                        )
                        if ev.id:
                            slot["id"] = ev.id
                        if ev.name:
                            slot["name"] = ev.name
                        if ev.arguments:
                            slot["arguments"] += ev.arguments

                    elif isinstance(ev, UsageEvent):
                        # Usage deltas accumulate across hops — sum so
                        # the user is billed for *every* round-trip the
                        # tool loop made on their behalf.
                        if ev.prompt_tokens is not None:
                            prompt_tokens = (prompt_tokens or 0) + ev.prompt_tokens
                            last_hop_prompt_tokens = ev.prompt_tokens
                        if ev.completion_tokens is not None:
                            completion_tokens = (
                                completion_tokens or 0
                            ) + ev.completion_tokens
                        if ev.cost_usd is not None:
                            cost_usd = (cost_usd or 0.0) + ev.cost_usd

                    elif isinstance(ev, FinishEvent):
                        hop_finish = ev.reason

                # Roll the hop's text into the conversation-wide buffer.
                hop_text = "".join(hop_text_parts)
                if hop_text:
                    collected_text.append(hop_text)
                hop_reasoning = "".join(hop_reasoning_parts)
                if hop_reasoning:
                    collected_reasoning.append(hop_reasoning)
                inflight["text"] = []
                inflight["reasoning"] = []

                # We're done with the tool loop in one of three cases:
                #
                #   1. The model returned a plain text reply (no tool
                #      calls) — the normal happy path.
                #   2. ``hop_finish`` is something other than
                #      ``tool_calls`` (e.g. ``stop`` / ``length``) —
                #      we trust the upstream signal and stop.
                #   3. We're on the forced-finish hop. Even if the
                #      model emitted ``tool_calls`` despite the
                #      ``tool_choice="none"`` pin, we MUST NOT
                #      dispatch them — there are no hops left and
                #      doing so just trips the for-else cap path.
                #      Discard the misbehaving tool calls and persist
                #      whatever text accumulated; the post-loop
                #      empty-text check below covers the case where
                #      that text is empty.
                if (
                    is_final_hop
                    or hop_finish != "tool_calls"
                    or not pending_calls
                ):
                    # Diagnostic: tools were on but the model never
                    # actually called any. Useful for spotting models
                    # (Gemini-via-OpenRouter is the usual culprit) that
                    # silently drop ``tools[]`` without erroring. Logged
                    # at INFO so it shows up in normal operations
                    # tailing without polluting the audit log; no SSE
                    # event because the user already got a normal reply.
                    if hop == 0 and tools_payload and not pending_calls:
                        logger.info(
                            "Tools enabled but model declined to call any "
                            "(stream=%s model=%s tools=%d)",
                            stream_id,
                            ctx["model_id"],
                            len(tools_payload),
                        )
                    # Belt-and-braces logging for case 3: helps an
                    # operator spot the rare model that ignores
                    # ``tool_choice="none"`` so we can flag it for a
                    # provider-level allowlist later.
                    if is_final_hop and pending_calls:
                        logger.warning(
                            "Forced-finish hop returned tool_calls "
                            "despite tool_choice=none "
                            "(stream=%s model=%s pending=%d). Discarding.",
                            stream_id,
                            ctx["model_id"],
                            len(pending_calls),
                        )
                    break

                # ---- Dispatch the tools the model asked for ----
                # Append the assistant turn carrying the tool_calls so
                # the follow-up call has the right conversational shape.
                tool_calls_payload = _build_tool_calls_payload(pending_calls)
                assistant_tool_turn: dict[str, Any] = {
                    "role": "assistant",
                    # OpenAI's protocol allows null content here
                    # when the assistant produced only tool calls.
                    "content": hop_text or None,
                    "tool_calls": tool_calls_payload,
                }
                # DeepSeek thinking-mode requires ``reasoning_content``
                # on every assistant turn that participated in a tool
                # call — without it the next hop's request 400s with
                # "The reasoning_content in the thinking mode must be
                # passed back to the API." Always attach when we
                # captured any; ``provider.py`` strips it for non-
                # DeepSeek providers so this is harmless cross-
                # provider.
                if hop_reasoning:
                    assistant_tool_turn["reasoning_content"] = hop_reasoning
                running_history.append(assistant_tool_turn)

                tool_ctx = ToolContext(
                    db=db,
                    user=user,
                    conversation_id=conv.id,
                    user_message_id=triggering_user_msg_id,
                    turn=turn_state,
                )
                async for sse_event, tool_history_msg in _dispatch_tools(
                    db=db,
                    request=request,
                    user=user,
                    pending_calls=pending_calls,
                    ctx=tool_ctx,
                    sse_yield=_sse_visible,
                    on_attachment=assistant_attachment_snaps.append,
                    on_sources=sources_accumulator.extend,
                    on_cost=_record_tool_cost,
                    on_tool_event=_log_visible if voice_gate is None else _log_voice,
                    can_hold=True,
                    can_pause=(lambda: session is not None and session.can_ask) if voice_gate is None else None,
                    invocation_counts=tool_invocation_counts,
                    per_tool_caps=per_tool_caps,
                    dedup_cache=tool_dedup_cache,
                    mcp_dispatch=mcp_dispatch,
                    # Everything this person has here, shown or not: a model
                    # that names a tool it wasn't shown is right that it exists.
                    allowed_tool_names=offer.allowed(),
                    voice_gate=voice_gate,
                ):
                    # Always forward the SSE event. ``tool_history_msg``
                    # is None for "started" pre-events (which have no
                    # OpenAI counterpart); only "finished" events carry
                    # a history row to feed back to the next hop.
                    yield sse_event
                    if tool_history_msg is not None:
                        _name = call_names.get(tool_history_msg.get("tool_call_id") or "", "")
                        if reads_outside_content(_name) and isinstance(
                            tool_history_msg.get("content"), str
                        ):
                            tool_history_msg = {
                                **tool_history_msg,
                                "content": _frame_untrusted(tool_history_msg["content"], _name),
                            }
                        if talk_turn is not None and isinstance(tool_history_msg.get("content"), str):
                            # How to say it out loud (the headline; the
                            # details are on the screen), outside the frame.
                            from app.talk.tools import result_note

                            _note = result_note(
                                _name,
                                tool_history_msg["content"],
                                device=str(talk_turn.get("device") or "web"),
                                driving=bool(talk_turn.get("driving")),
                            )
                            if _note:
                                tool_history_msg = {
                                    **tool_history_msg,
                                    "content": f"{tool_history_msg['content']}\n\n[Saying it: {_note}]",
                                }
                        running_history.append(tool_history_msg)
                # Tools it asked for (``more_tools``) or used without being
                # shown them: there from the next step on.
                offer.grow([c.get("name") or "" for c in pending_calls.values()])
                if [t["function"]["name"] for t in tools_payload or []] != offer.names:
                    tools_payload = offer.schemas() or None
                    system_prompt = _whole_prompt()
                # Talk (WP-T3): a change held for a yes, refused, or done on
                # the phone ends the turn here, with the read-back (or what
                # happened) as the rest of the reply: no second model call.
                if voice_gate is not None and voice_gate.ends:
                    _line = voice_gate.line()
                    if _line:
                        _sep = " " if "".join(collected_text).strip() else ""
                        yield _sse({"delta": _sep + _line})
                        collected_text.append(_sep + _line)
                    break
            # NOTE: no ``for...else`` clause here on purpose. The
            # forced-finish hop's unconditional ``break`` above
            # guarantees we always exit via ``break``, so the
            # ``else`` branch was unreachable in practice and only
            # served to emit a misleading "couldn't finish within N
            # hops" error when what really happened was the model
            # returned text + extra tool_calls on the final hop.
            # The post-loop empty-text check below is the new home
            # for the "model did nothing useful" failure-mode chip;
            # it fires only when the bubble would otherwise be
            # genuinely empty after the model already burned through
            # at least one tool-call hop.
        except ProviderError as e:
            # Classify the error so the frontend can render an
            # actionable card (retry countdown, link to the upstream
            # settings page, "Pick another model" button, etc.) instead
            # of the raw upstream dump. Fallthrough is unclassified —
            # renders as a plain red banner exactly like before.
            classified = _classify_upstream_error(
                str(e),
                provider_type=provider.type,
                status_code=getattr(e, "status_code", None),
                retry_after=getattr(e, "retry_after", None),
            )
            # Log the classified category alongside provider/model/status
            # so error trends are visible in the logs (B3) — grep one
            # ``error_class=`` line to spot a flaky provider or a bad key.
            logger.warning(
                "Provider error on stream %s: error_class=%s provider=%s "
                "model=%s status=%s: %s",
                stream_id,
                (classified or {}).get("error_code", "unclassified"),
                provider.type,
                ctx.get("model_id"),
                getattr(e, "status_code", None),
                e,
            )
            for chunk in await _fail_turn({"error": str(e), **(classified or {})}):
                yield chunk
            return
        except asyncio.CancelledError:
            logger.info("Stream %s cancelled", stream_id)
            raise
        except httpx.HTTPError as e:
            # The provider adapter wraps these now, but a tool's own HTTP
            # call can raise one too. Either way it's a dropped connection,
            # not silence (R-255).
            message = (
                "The model timed out before finishing."
                if isinstance(e, httpx.TimeoutException)
                else "Connection error: the reply was cut off before it finished."
            )
            logger.warning("Transport error on stream %s: %r", stream_id, e)
            classified = _classify_upstream_error(message, provider_type=provider.type)
            for chunk in await _fail_turn({"error": message, **(classified or {})}):
                yield chunk
            return
        except Exception:
            # A bug, not the provider. Still keep the text and say so —
            # this used to end the stream with no reply and no error.
            logger.exception("Stream %s failed", stream_id)
            for chunk in await _fail_turn(
                {"error": "Something went wrong while writing this reply. What it wrote so far is kept."}
            ):
                yield chunk
            return
        finally:
            # An answer on the person's own computer may still be waiting
            # for a tool of this turn (Stop, an error, the last hop).
            if provider.type == "computer":
                from app.computer_models.core import let_go

                await let_go(user.id, running_history)

        stream_end = time.monotonic()
        ttft_ms = (
            int((first_token_at - stream_start) * 1000)
            if first_token_at is not None
            else None
        )
        total_ms = int((stream_end - stream_start) * 1000)

        # Persist the assistant message, including citations if we searched
        # and any attachments tools produced on this turn. Sources are
        # already deduped at the provider level, but we run a final
        # canonical-URL pass here too in case a single turn ran multiple
        # searches that happened to pull the same source.
        # Strip any leaked tool-call XML the model emitted as text instead
        # of a structured call. If this empties a reply that ran tools, the
        # synthesis-retry net just below regenerates a real answer.
        full = _strip_leaked_tool_call_xml("".join(collected_text))
        sources_payload: list[dict[str, Any]] | None = (
            _dedupe_sources(sources_accumulator) if sources_accumulator else None
        )

        # Post-loop synthesis-failure check. If the model burned tool
        # hops gathering information but never produced any visible
        # text, render an actionable error chip so the user
        # understands what happened — without this they'd just see an
        # empty bubble next to a row of tool chips, with no signal
        # that something went wrong. Only fires when sources or
        # attachments WERE collected (otherwise the empty bubble is
        # likely a benign "model said nothing" case worth keeping
        # quiet about, e.g. an immediately-cancelled turn).
        had_tool_activity = bool(sources_accumulator) or bool(
            assistant_attachment_snaps
        )
        if not full.strip() and had_tool_activity:
            # ---- Synthesis-retry pass ----
            # Truly model-agnostic safety net for the rare case where
            # the forced-finish hop still produced no text — usually
            # because the active model's OpenAI-compat layer
            # silently drops ``tool_choice="none"`` and pattern-matches
            # the long ``tool``/``tool_calls`` history into yet
            # another tool call. We give that model nothing to
            # pattern-match against: a clean prompt with the original
            # user question, a text digest of every tool result we
            # collected, no tools schema, no prior assistant
            # tool_call turns. There is literally nothing left to
            # call, so even the most stubborn model has to write
            # something.
            yield _sse({"event": "synthesis_retry"})
            logger.info(
                "Forced-finish hop produced no text; running "
                "synthesis-retry pass (stream=%s model=%s "
                "tool_results=%d)",
                stream_id,
                ctx["model_id"],
                sum(
                    1
                    for m in running_history
                    if isinstance(m, dict) and m.get("role") == "tool"
                ),
            )

            # Build a text digest from the tool messages we
            # accumulated. Each entry truncated to 2 000 chars to
            # keep the synthesis-prompt under control on chatty
            # tool outputs (web_search results in particular).
            tool_digest_parts: list[str] = []
            for msg in running_history:
                if not isinstance(msg, dict):
                    continue
                if msg.get("role") != "tool":
                    continue
                tname = msg.get("name", "tool")
                tcontent = msg.get("content", "")
                if isinstance(tcontent, list):
                    # Some providers return content as a parts array;
                    # flatten the text-typed parts only.
                    tcontent = "\n".join(
                        p.get("text", "")
                        for p in tcontent
                        if isinstance(p, dict) and p.get("type") == "text"
                    )
                if not isinstance(tcontent, str) or not tcontent:
                    continue
                truncated = tcontent[:2000] + (
                    "\n…[truncated]" if len(tcontent) > 2000 else ""
                )
                tool_digest_parts.append(f"--- {tname} ---\n{truncated}")
            tool_digest = (
                "\n\n".join(tool_digest_parts) or "(no tool output captured)"
            )

            # Reuse the user's most recent question as the only
            # message in the synthesis call. The system prompt carries
            # the research digest + the synthesis instruction. We
            # walk ``reversed(history_rows)`` to grab the latest user
            # turn — matching the existing pattern in this module
            # rather than the *first* user message in the conversation.
            synth_user_question = next(
                (
                    m.content
                    for m in reversed(history_rows)
                    if m.role == "user"
                ),
                "",
            )
            synth_system = (
                (system_prompt or "")
                + "\n\n[SYNTHESIS PASS] You previously researched the "
                + "user's question. Below is a digest of what the tool "
                + "calls returned. No tools are available now — write a "
                + "clear, concise final answer for the user using only "
                + "this research. If the research is incomplete, "
                + "acknowledge the gaps and answer with what you have.\n\n"
                + "=== RESEARCH DIGEST ===\n"
                + tool_digest
            )
            synth_messages: list[ChatMessage] = [
                ChatMessage(role="user", content=synth_user_question or "")
            ]

            retry_text_parts: list[str] = []
            try:
                # Same reasoning as the hop loop above — don't hold a
                # connection across the synthesis-retry model call.
                await db.commit()

                async for ev in model_router.stream_chat_events(
                    provider=provider,
                    model_id=ctx["model_id"],
                    messages=synth_messages,
                    system=synth_system,
                    temperature=ctx["temperature"],
                    max_tokens=ctx["max_tokens"],
                    tools=None,
                    include_usage=False,
                    source="chat_retry",
                    bill_to=user.id,
                    reasoning_effort=ctx.get("reasoning_effort"),
                    person_turn=user.id,
                ):
                    if isinstance(ev, TextDelta):
                        if first_token_at is None:
                            first_token_at = time.monotonic()
                        retry_text_parts.append(ev.text)
                        yield _sse({"delta": ev.text})
            except ProviderError as retry_err:
                # The retry itself failed upstream — fall through to
                # the final error chip below. Logged so an operator
                # can see both the original failure and the retry
                # failure side-by-side.
                logger.warning(
                    "Synthesis-retry pass failed (stream=%s model=%s): %s",
                    stream_id,
                    ctx["model_id"],
                    retry_err,
                )

            retry_text = "".join(retry_text_parts)
            if retry_text.strip():
                # Synthesis-retry succeeded; promote it to the final
                # ``full`` so the assistant message persists with the
                # synthesised answer instead of an empty string. Re-strip
                # so the earlier leaked XML (still in ``collected_text``)
                # doesn't ride along with the clean retry text.
                collected_text.append(retry_text)
                full = _strip_leaked_tool_call_xml("".join(collected_text))
            else:
                # Even the synthesis-retry produced nothing — surface
                # the actionable error chip as a last resort. The
                # bubble will still be empty but the user has a clear
                # signal something went wrong and a hint how to
                # retry.
                yield _sse(
                    {
                        "event": "tool_error",
                        "error": (
                            "The model ran tools but didn't synthesise a "
                            "reply, even on a clean retry. Try asking a "
                            "more focused question, or pick a different "
                            "model — this one is struggling with the "
                            "tool output."
                        ),
                    }
                )
        # Convert dollars to integer micros for the message column. We
        # keep ``cost_usd`` as a float locally (sums and SSE) and only
        # round at the persistence boundary.
        cost_micros: int | None = None
        if cost_usd is not None:
            cost_micros = max(0, int(round(cost_usd * 1_000_000)))

        reasoning_full = "".join(collected_reasoning) or None

        # If the shutdown hook already saved this reply, don't write it a
        # second time. Only reachable in the narrow window where generation
        # finishes while shutdown is flushing; the flush marks the session
        # before awaiting, so whichever gets there first wins.
        if session is not None and session.flushed:
            logger.info(
                "Skipping persist for stream %s — already saved by the "
                "shutdown flush",
                stream_id,
            )
            yield _sse({"done": True})
            return

        # The conversation can be deleted out from under a long stream — the
        # user deletes the chat (or its workspace notebook page) while the
        # reply is still generating. Persisting the assistant message would
        # then violate the messages→conversations FK and crash the stream,
        # leaving the client wedged on "loading" with no clean close. If the
        # row is gone, end the stream cleanly without saving (nobody is
        # viewing a deleted chat anyway).
        conv_alive = await db.scalar(
            select(func.count())
            .select_from(Conversation)
            .where(Conversation.id == conv.id)
        )
        if not conv_alive:
            logger.info(
                "conversation %s deleted mid-stream; ending without persist "
                "(stream=%s)",
                conv.id,
                stream_id,
            )
            await db.rollback()
            yield _sse({"done": True})
            return

        context_usage = _context_usage_now()
        if continue_target is not None:
            # Continue-generation (Phase 3.1): append the freshly streamed
            # text onto the existing reply rather than creating a sibling.
            # ``full`` is the continuation only — the partial was injected
            # as prompt context, never into ``collected_text``. Tokens,
            # cost, and latency accumulate so the per-message stats stay
            # honest across both passes.
            assistant = continue_target
            assistant.content = (assistant.content or "") + full
            if reasoning_full:
                assistant.reasoning_content = (
                    (assistant.reasoning_content or "") + reasoning_full
                ) or None
            if sources_payload:
                merged_sources = list(assistant.sources or [])
                seen_urls = {
                    s.get("url")
                    for s in merged_sources
                    if isinstance(s, dict)
                }
                for s in sources_payload:
                    if isinstance(s, dict) and s.get("url") not in seen_urls:
                        merged_sources.append(s)
                        seen_urls.add(s.get("url"))
                assistant.sources = merged_sources
            if assistant_attachment_snaps:
                assistant.attachments = (
                    list(assistant.attachments or []) + assistant_attachment_snaps
                )
            if tool_call_log:
                assistant.tool_calls = (
                    list(assistant.tool_calls or []) + tool_call_log
                )
            assistant.prompt_tokens = (
                (assistant.prompt_tokens or 0) + (prompt_tokens or 0)
            ) or None
            assistant.context_usage = context_usage
            assistant.completion_tokens = (
                (assistant.completion_tokens or 0) + (completion_tokens or 0)
            ) or None
            if total_ms is not None:
                assistant.total_ms = (assistant.total_ms or 0) + total_ms
            if cost_micros is not None:
                assistant.cost_usd_micros = (
                    assistant.cost_usd_micros or 0
                ) + cost_micros
            await db.flush()
            # Active leaf is unchanged (we extended the current reply).
            conv.active_leaf_message_id = assistant.id
            conv.updated_at = datetime.now(timezone.utc)
        else:
            assistant = Message(
                read_outside_content=bool(turn_state.get("untrusted")),
                conversation_id=conv.id,
                role="assistant",
                content=full,
                # Phase 2.6 — hang the reply off the user turn that prompted
                # it. On a regenerate this makes the new answer a sibling of
                # the previous one (both share this parent), enabling the
                # ‹ 2/3 › version pager.
                parent_id=triggering_user_msg_id,
                # DeepSeek thinking-mode chain-of-thought. NULL on every
                # other provider; replayed back on follow-up turns to
                # avoid the "reasoning_content must be passed back" 400
                # the API throws on multi-turn tool-call conversations.
                reasoning_content=reasoning_full,
                sources=sources_payload,
                tool_calls=tool_call_log or None,
                attachments=assistant_attachment_snaps or None,
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                context_usage=context_usage,
                ttft_ms=ttft_ms,
                total_ms=total_ms,
                cost_usd_micros=cost_micros,
                # Stamp the exact model used for *this* turn (regenerate
                # builds a fresh ctx, so each version records its own).
                model_id=ctx["model_id"],
            )
            db.add(assistant)
            await db.flush()
            # This reply is now the visible leaf of the active path.
            conv.active_leaf_message_id = assistant.id
            conv.updated_at = datetime.now(timezone.utc)

        # Usage is NOT recorded here any more. Every model call of this
        # turn (each hop, the retry pass, helper agents, image generation)
        # wrote its own row to the usage ledger as it ended, through the
        # one recording function, so the money is counted even when this
        # message never lands (the chat was deleted mid-reply).

        # Marked before the commit, not after: a Stop landing while the
        # commit is in flight saw the reply in the database but not the mark,
        # and saved it a second time as "Stopped".
        saved_reply["id"] = assistant.id
        if looking is not None and looking.private:
            conv.memory_private_until = datetime.now(timezone.utc) + timedelta(seconds=1)
        try:
            await db.commit()
        except BaseException:
            saved_reply["id"] = None
            raise
        await db.refresh(assistant)
        # Saved: a late Stop or a shutdown must not save it again.
        if session is not None:
            session.flush_partial = None

        # ``done`` goes out as soon as the reply is saved. It used to wait
        # for the budget check, memory capture and the titler — two more
        # model calls with no time limit — so a finished answer sat with a
        # Stop button and no actions for seconds, or indefinitely when the
        # provider stalled (R-063/R-078/R-273). Those run below; their
        # events follow ``done`` on the same stream, which the client keeps
        # reading after the turn ends.
        yield _sse(
            {
                "done": True,
                "message_id": str(assistant.id),
                "created_at": assistant.created_at.isoformat(),
                # The authoritative persisted reply text. The client streamed
                # the raw deltas, but the persisted copy can differ: leaked
                # tool-call markup is stripped, and a synthesis-retry can
                # replace an empty reply entirely. Without this field the
                # client's bubble kept the raw junk until the next refetch.
                "content": assistant.content,
                "sources": sources_payload,
                "tool_calls": tool_call_log or None,
                "attachments": assistant_attachment_snaps or None,
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "context_usage": context_usage,
                "ttft_ms": ttft_ms,
                "total_ms": total_ms,
                # The model that produced this reply, so the version pager
                # can show it without waiting for a reload.
                "model_id": ctx["model_id"],
                # Per-message dollar cost (provider completion + any
                # paid tools that ran on this turn). Floats are fine
                # over the wire — micros stays a server-side detail.
                "cost_usd": cost_usd,
                # The upstream stopped because it hit the output-token
                # ceiling rather than finishing naturally — the reply is
                # cut off mid-thought. Surface it so the UI can show a
                # "response was truncated" hint + a regenerate nudge.
                # ``hop_finish`` retains the final hop's finish_reason
                # after the loop breaks.
                "truncated": hop_finish == "length",
            }
        )

        # This turn's documents, indexed for the rest of the conversation in
        # the background (R-045). Images ride the vision / caption path.
        turn_docs = [
            f.id
            for f in triggering_files
            if not looks_image(f) and f.id not in attachment_indexed_ids
        ]
        if turn_docs:
            from app.chat import attachment_rag as _attachment_rag

            spawn_background(
                _attachment_rag.index_turn_attachments(conv.id, turn_docs),
                name=f"index-turn-files-{conv.id}",
            )

        # The Ask conversation never ends by itself: condense a long one (with
        # a small model, as soon as part of it no longer fitted).
        if conv.ask_state and (history_left_out or ask_panel.too_long(context_usage, provider, ctx["model_id"])):
            spawn_background(ask_panel.condense(conv.id), name=f"ask-condense-{conv.id}")

        # Post-commit: snapshot the user's new spend posture and, if
        # they just crossed 80% of monthly, fire a one-shot warning
        # email to the admins. Wrapped in a broad except so an SMTP
        # outage can't tear down the SSE stream after the assistant
        # message is already on disk.
        try:
            snapshot = await check_budget(db, user)
            if snapshot.verdict == "warn":
                if await maybe_alert_admins(db, user=user, snapshot=snapshot):
                    await db.commit()
        except Exception:  # noqa: BLE001
            logger.exception(
                "Post-stream budget check failed for user=%s", user.id
            )

        # Phase P4 — opt-in rolling workspace memory. Fire-and-forget: the
        # task owns its own session, no-ops unless the workspace has
        # auto-memory enabled, and is debounced per workspace. Gated on
        # ``workspace_id`` so non-workspace chats spawn nothing.
        if conv.workspace_id is not None:
            from app.workspaces.knowledge import maybe_refresh_workspace_memory

            spawn_background(
                maybe_refresh_workspace_memory(conv.id),
                name=f"ws-memory-refresh-{conv.id}",
            )

            # Opt-in chat-as-context (0090): keep the embedded transcript
            # fresh as the chat grows, but only for chats the user has
            # explicitly turned ON. No-op (cheap hash skip) otherwise.
            if getattr(conv, "context_enabled", False):
                from app.workspaces.knowledge import index_chat_for_workspace

                spawn_background(
                    index_chat_for_workspace(conv.workspace_id, conv.id),
                    name=f"index-chat-{conv.id}",
                )

        # Phase 6 — cross-chat memory capture. Cheap regex pre-filter so
        # ordinary turns cost nothing; when the user states something
        # durable (or says "remember…"), run a bounded headless extraction
        # and persist any genuinely new facts. Surfaced via a
        # ``memory_saved`` event just before ``done`` so the UI can show a
        # "saved to memory" affordance. Best-effort — a failure here never
        # disturbs the reply that's already on disk.
        # capture_memories now returns list[dict] with {"id", "content"}
        # so the UI can undo individual facts by id (Phase 2.2).
        # Memory writes have no tool card, but they are never invisible:
        # the ``memory_saved`` event below drives a "Saved to memory · Undo"
        # chip on the reply (R-019).
        memory_saved: list[dict] = []
        memory_removed: list[dict] = []
        if (
            # Auto-capture only in "auto" mode; "manual" injects saved
            # facts but never volunteers new ones.
            memory_mode == "auto"
            # Phase 9 — per-conversation pause skips capture while still
            # injecting previously-saved memories.
            and chat_may_write_memory(conv)
            # In a shared chat, this reply answers other people's words too.
            and conv.visibility != "workspace"
            and trig_row is not None
            and (trig_row.content or "").strip()
            and wants_saving_now(trig_row.content)
        ):
            try:
                async with asyncio.timeout(_MEMORY_CAPTURE_TIMEOUT_S):
                    captured = await capture_memories(
                        db,
                        user_id=user.id,
                        user_text=trig_row.content,
                        # On a turn that read outside content, the reply may be
                        # repeating it — capture only from the user's own words.
                        assistant_text="" if turn_state.get("untrusted") else full,
                        source_conversation_id=conv.id,
                        provider=helper_provider,
                        model_id=helper_model_id,
                        workspace_id=conv.workspace_id,
                    )
                # Removals are shown with an Undo of their own.
                memory_removed = [c for c in captured if c.get("removed")]
                memory_saved.extend(c for c in captured if not c.get("removed") and not c.get("suggested"))
            except TimeoutError:
                logger.warning("Memory capture timed out for user=%s", user.id)
            except Exception:  # noqa: BLE001
                logger.exception("Memory capture failed for user=%s", user.id)
                # Leave any tool-written facts in place — the extraction
                # pass failing says nothing about writes that already
                # committed earlier in the turn.
        # Every memory change this turn is shown with Undo — tool writes
        # included (R-019). Writes held back on an untrusted turn are offered
        # instead, for the user to save with one click.
        memory_saved = tool_memory_writes + memory_saved
        if memory_saved:
            yield _sse(
                {
                    "event": "memory_saved",
                    "facts": [m["content"] for m in memory_saved],
                    "ids": [m["id"] for m in memory_saved],
                    # What a changed fact said before, so Undo can put it back.
                    "previous": {m["id"]: m["previous"] for m in memory_saved if m.get("previous")},
                    "count": len(memory_saved),
                }
            )
        if tool_memory_proposals:
            yield _sse({"event": "memory_proposed", "facts": tool_memory_proposals})
        if memory_removed:
            yield _sse(
                {
                    "event": "memory_removed",
                    "facts": [
                        {"id": m["id"], "content": m["content"], "category": m.get("category")}
                        for m in memory_removed
                    ],
                }
            )
        # What it worked out from your earlier chats since you last heard.
        if memory_enabled:
            try:
                learned = await take_unannounced(db, user.id)
            except Exception:  # noqa: BLE001 — never worth losing the rest of the turn
                logger.exception("Couldn't check what memory learned")
                await db.rollback()
                learned = None
            if learned:
                yield _sse({"event": "memory_learned", **learned})

        # Auto-title the conversation after the first successful exchange.
        # Anything the user has already renamed is left untouched.
        #
        # A second, one-shot pass re-titles once the chat has more shape
        # (~5 messages): the opening title is generated off a single
        # exchange and is often vague, so we sharpen it from a transcript
        # digest once there's real context. ``title_refined`` guards it so
        # it never re-titles on every subsequent turn.
        total_messages = len(history_rows) + 1  # + the reply just saved
        should_refine = (
            not is_first_turn
            and not conv.title_manually_set
            and not conv.title_refined
            and total_messages >= 5
        )
        if is_first_turn and not conv.title_manually_set:
            try:
                async with asyncio.timeout(_TITLE_TIMEOUT_S):
                    new_title = await generate_conversation_title(
                        user_message=first_user_message,
                        assistant_message=full,
                        llm_provider=helper_provider,
                        llm_model_id=helper_model_id,
                    )
            except Exception:  # pragma: no cover
                logger.exception("Titler crashed; keeping provisional title")
                new_title = ""
            if new_title and new_title != conv.title:
                conv.title = new_title
                await db.commit()
                yield _sse({"event": "title_updated", "title": new_title})
        elif should_refine:
            # Build a compact transcript so the titler sees the whole
            # thread, not just the opening line. The titler truncates to
            # its own source-char cap, so this stays bounded.
            transcript = "\n".join(
                f"{m.role}: {(m.content or '').strip()}"
                for m in history_rows
                if m.role in ("user", "assistant") and (m.content or "").strip()
            )
            conv.title_refined = True
            try:
                async with asyncio.timeout(_TITLE_TIMEOUT_S):
                    new_title = await generate_conversation_title(
                        user_message=transcript or first_user_message,
                        assistant_message=full,
                        llm_provider=helper_provider,
                        llm_model_id=helper_model_id,
                        # A failed refine keeps the title it has.
                        fallback=False,
                    )
            except Exception:  # pragma: no cover
                logger.exception("Title refine crashed; keeping title")
                new_title = ""
            # Persist the ``title_refined`` flag regardless, so a failed
            # refine doesn't retry every turn.
            if new_title and new_title != conv.title:
                conv.title = new_title
                await db.commit()
                yield _sse({"event": "title_updated", "title": new_title})
            else:
                await db.commit()



async def _start_generation(
    stream_id: uuid.UUID,
    conversation_id: uuid.UUID,
    user: User,
    request: Request,
) -> None:
    """Start writing the reply now, not when the client opens the stream.

    Generation used to begin only on ``GET /stream``, and the context it
    needs expires after 60 s — so a phone that went to the background right
    after Send (the exact case the background runner exists for) never got
    an answer (R-055). ``GET /stream`` is now a plain attach / replay; it
    still starts the run itself if this didn't.
    """
    try:
        await get_or_create_session(
            stream_id=stream_id,
            user_id=user.id,
            conversation_id=conversation_id,
            runner=lambda s: _bridge_generator_to_session(stream_id, user, request, s),
        )
    except Exception:  # noqa: BLE001 — the attach path can still start it
        logger.exception("Couldn't start generation for stream %s", stream_id)


async def _bridge_generator_to_session(
    stream_id: uuid.UUID,
    user: User,
    request: Request,
    session: StreamSession,
) -> None:
    """Pump every chunk from the SSE generator into the session buffer.

    The session is what subscribers (the HTTP handler) read from, so the
    HTTP connection going away no longer aborts generation. Runs once
    per stream; ``get_or_create_session`` enforces the singleton.
    """
    async for chunk in _stream_generator(stream_id, user, request, session=session):
        session.push(chunk)


async def start_spoken_reply(
    stream_id: uuid.UUID,
    conversation_id: uuid.UUID,
    user: User,
    connection: Any,
) -> StreamSession:
    """Talk (``app/talk``) starts a reply here, the same run a typed send
    starts, and follows its session's events instead of an SSE response.
    ``connection`` stands in for the request (audit rows read its client
    address and headers). The stream context must already be enqueued."""
    return await get_or_create_session(
        stream_id=stream_id,
        user_id=user.id,
        conversation_id=conversation_id,
        runner=lambda s: _bridge_generator_to_session(stream_id, user, connection, s),
    )


async def enforce_send_quotas(connection: Any, user: User, db: AsyncSession) -> None:
    """The send-rate and budget checks a typed message gets, for Talk."""
    await _enforce_send_quotas(connection, user, db)


async def _subscribe_session_to_response(
    session: StreamSession, request: Request
) -> AsyncGenerator[str, None]:
    """Forward buffered + future events to one HTTP client.

    Cancellation here (client disconnect) is intentional — we just stop
    forwarding. The background task keeps running in the session and
    will persist the assistant message regardless. A reconnect within
    ``COMPLETED_SESSION_TTL_SECONDS`` replays the full transcript from
    index 0 because we can't depend on the client preserving cursors
    across navigations.
    """
    try:
        async for _idx, chunk in session.subscribe(from_index=0):
            yield chunk
            # Cooperative disconnect check — if the client is gone we
            # stop forwarding immediately rather than queueing chunks
            # the ASGI server can't deliver. The runner doesn't care.
            if await request.is_disconnected():
                logger.debug(
                    "SSE subscriber disconnected for stream %s; runner continues",
                    session.stream_id,
                )
                return
    except asyncio.CancelledError:
        # The starlette/ASGI layer cancels us when the client drops.
        # Swallow it — the underlying generation lives in its own task.
        return


@router.get("/stream/{stream_id}")
async def stream_response(
    stream_id: uuid.UUID,
    request: Request,
    asks: bool = False,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> StreamingResponse:
    # Hand the auth lookup's DB connection back before the long-lived
    # stream starts — the generation opens its own sessions.
    await db.close()
    # First call: peek at the queued context so we can index the session
    # by conversation id (needed for ``find_active_for_conversation``).
    # Reconnects skip the peek — the in-memory session already has it.
    existing = get_session(stream_id)
    if existing is None:
        ctx = await peek_stream(stream_id)
        if ctx is None:
            # Either the context expired (client took >60s to attach) or
            # this id was already consumed and the session has been
            # evicted. Surface a one-shot SSE error so the frontend
            # shows a message instead of hanging.
            async def _missing() -> AsyncGenerator[str, None]:
                yield _sse({"error": "Stream not found or expired"})
                yield _sse({"done": True})

            return StreamingResponse(
                _missing(),
                media_type="text/event-stream",
                headers={
                    "Cache-Control": "no-cache",
                    "Connection": "keep-alive",
                    "X-Accel-Buffering": "no",
                },
            )
        conversation_id = uuid.UUID(ctx["conversation_id"])
    else:
        conversation_id = existing.conversation_id

    session = await get_or_create_session(
        stream_id=stream_id,
        user_id=user.id,
        conversation_id=conversation_id,
        runner=lambda s: _bridge_generator_to_session(stream_id, user, request, s),
    )
    if asks and session.user_id == user.id:
        # This page can show and answer a card mid-reply (chat/holds.py).
        session.can_ask = True

    return StreamingResponse(
        _subscribe_session_to_response(session, request),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            # Nginx needs this to stop buffering the body for SSE. Our own
            # nginx.conf already disables proxy_buffering but this header is
            # idiomatic and defensive against other reverse proxies.
            "X-Accel-Buffering": "no",
        },
    )


_ALLOWED_EXPORT_FORMATS = {"markdown", "json", "pdf"}


def _content_disposition(filename: str) -> str:
    """Build a ``Content-Disposition: attachment`` header value that
    survives non-ASCII titles by emitting both a plain ASCII fallback
    and an RFC 5987 ``filename*`` parameter. Matches the approach the
    files router uses for user uploads."""
    from urllib.parse import quote as _urlquote

    # Replace any non-ASCII/unsafe char in the fallback with ``_`` so
    # ancient clients still save the file with *some* name.
    ascii_name = "".join(
        c if (32 <= ord(c) < 127 and c != '"') else "_" for c in filename
    )
    utf8_name = _urlquote(filename, safe="")
    return f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{utf8_name}"


@router.get("/conversations/{conversation_id}/export")
async def export_conversation(
    conversation_id: uuid.UUID,
    request: Request,
    fmt: str = Query(
        "markdown",
        pattern="^(markdown|json|pdf)$",
        description="Export format: markdown (default), json, or pdf.",
    ),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> Response:
    """Download a persisted conversation in the requested format.

    Access control is the same as :func:`get_conversation` — owners and
    accepted collaborators can export; everyone else gets a 404. System
    rows are excluded from the Markdown/PDF transcripts (they're
    implementation detail) but preserved in the JSON payload for
    round-trip fidelity with the importer.

    The endpoint returns a streaming :class:`Response` directly rather
    than a Pydantic model because the three formats need three
    different ``Content-Type`` + ``Content-Disposition`` pairs. Large
    PDFs are rendered off-thread via :func:`asyncio.to_thread` so the
    event loop keeps serving other requests while xhtml2pdf typesets.
    """
    if fmt not in _ALLOWED_EXPORT_FORMATS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unknown export format: {fmt}",
        )

    conv, _role = await get_accessible_conversation(conversation_id, user, db)

    # Pull every persisted message in chronological order. No pagination:
    # the largest conversations we support still comfortably fit in
    # memory, and a partial export would produce a confusing artifact.
    msgs_q = await db.execute(
        select(Message)
        .where(Message.conversation_id == conv.id)
        .order_by(Message.created_at.asc(), Message.id.asc())
    )
    messages = list(msgs_q.scalars().all())

    from app.chat.export import (
        render_conversation_json_bytes,
        render_conversation_markdown,
        render_conversation_pdf,
        safe_export_filename,
    )

    filename = safe_export_filename(conv, fmt)
    headers = {"Content-Disposition": _content_disposition(filename)}

    # Markdown and PDF are the visible thread; JSON keeps every version
    # with its parent_id so the round trip rebuilds the tree (R-307).
    if fmt == "markdown":
        body = render_conversation_markdown(
            conv, active_path(messages, conv.active_leaf_message_id)
        ).encode("utf-8")
        media_type = "text/markdown; charset=utf-8"
    elif fmt == "json":
        body = render_conversation_json_bytes(conv, messages)
        media_type = "application/json"
    else:  # pdf
        try:
            body = await asyncio.to_thread(render_conversation_pdf, conv, messages)
        except Exception as exc:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"PDF rendering failed: {exc}",
            ) from exc
        media_type = "application/pdf"

    # Audit: lets admins see export activity in the same timeline as
    # other sensitive actions (budget bumps, MFA changes). Committed here
    # — it used to be staged and never committed, so no export was ever
    # recorded (R-316). Best-effort: the export succeeds regardless.
    conv_id = conv.id
    try:
        await record_event(
            db,
            request=request,
            user_id=user.id,
            event_type="conversation.exported",
            identifier=user.username,
            detail=safe_dict(
                {
                    "conversation_id": str(conv_id),
                    "format": fmt,
                    "message_count": len(messages),
                }
            ),
        )
        await db.commit()
    except Exception:  # pragma: no cover — audit is never critical path
        await db.rollback()
        logging.getLogger("promptly.chat.export").warning(
            "audit-write-failed", exc_info=True
        )

    return Response(content=body, media_type=media_type, headers=headers)


@router.get("/exports/conversations")
async def export_all_conversations(
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> Response:
    """Every conversation the caller owns as one ``promptly.conversations``
    JSON file, re-importable here or on another instance (R-310). Exporting
    hundreds of chats one at a time was the only way out before."""
    from app.chat.export import render_conversations_bundle_bytes

    convs = list(
        (
            await db.execute(
                select(Conversation)
                .where(Conversation.user_id == user.id)
                .order_by(Conversation.created_at.asc())
            )
        ).scalars()
    )
    by_conv: dict[uuid.UUID, list[Message]] = {c.id: [] for c in convs}
    if convs:
        rows = (
            await db.execute(
                select(Message)
                .join(Conversation, Conversation.id == Message.conversation_id)
                .where(Conversation.user_id == user.id)
                .order_by(Message.created_at.asc(), Message.id.asc())
            )
        ).scalars()
        for m in rows:
            by_conv.setdefault(m.conversation_id, []).append(m)
    items = [(c, by_conv.get(c.id, [])) for c in convs]
    # Serialising a few thousand chats is CPU work — off the event loop.
    body = await asyncio.to_thread(render_conversations_bundle_bytes, items)
    n = len(convs)
    try:
        await record_event(
            db,
            request=request,
            user_id=user.id,
            event_type="conversations.exported",
            identifier=user.username,
            detail=safe_dict({"count": n, "format": "json"}),
        )
        await db.commit()
    except Exception:  # pragma: no cover
        await db.rollback()
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    return Response(
        content=body,
        media_type="application/json",
        headers={
            "Content-Disposition": _content_disposition(f"Promptly conversations · {stamp}.json")
        },
    )


# ---------------------------------------------------------------------
# Import — accept an upload, parse it into ParsedConversation records,
# materialise each as a Conversation + Messages pair under the caller.
# ---------------------------------------------------------------------


# Hard cap on a single import payload. Prevents a runaway file from
# DoSing the JSON parser / zip walker; comfortably large enough for a
# full ChatGPT account export, which usually tops out around 50 MB.
_IMPORT_MAX_BYTES = 100 * 1024 * 1024  # 100 MB

# Hard cap on number of messages we'll materialise from a single
# imported conversation. Guards against pathological exports; real
# chats very rarely exceed a few hundred turns.
_IMPORT_MAX_MESSAGES_PER_CONV = 5000


def _clean_text(value: str | None) -> str | None:
    """Postgres text can't hold NUL — one in an export used to fail the
    whole import (R-309)."""
    return value.replace("\x00", "") if isinstance(value, str) else value


def _import_rows(
    conv_id: uuid.UUID, parsed, max_messages: int, base_ts: datetime
) -> tuple[list[Message], uuid.UUID | None, bool]:
    """Messages for one parsed conversation, with the source tree mapped
    onto fresh ids (R-307): regenerations and edits stay siblings, and the
    active leaf is the one the source showed. Linear sources chain in order.
    Messages without a source timestamp get increasing ones from
    ``base_ts`` — one shared ``now()`` let everything ordered by
    ``created_at`` shuffle them. Returns (rows, active leaf id, truncated)."""
    msgs = parsed.messages[:max_messages]
    truncated = len(parsed.messages) > max_messages
    # Every source id first: a child can come before its parent in the file
    # (rows sharing a timestamp sort by id).
    new_ids = [uuid.uuid4() for _ in msgs]
    id_map: dict[str, uuid.UUID] = {
        pm.source_id: mid for pm, mid in zip(msgs, new_ids) if pm.source_id is not None
    }
    rows: list[Message] = []
    prev: uuid.UUID | None = None
    cursor: datetime | None = None
    for pm, mid in zip(msgs, new_ids):
        ts = pm.created_at or ((cursor or base_ts) + timedelta(milliseconds=1))
        cursor = ts if cursor is None or ts > cursor else cursor
        if pm.source_id is not None:
            parent = id_map.get(pm.parent_source_id) if pm.parent_source_id else None
        else:
            parent = prev
        m = Message(
            id=mid,
            conversation_id=conv_id,
            role=pm.role,
            content=_clean_text(pm.content) or "",
            sources=pm.sources,
            parent_id=parent,
            # Attachment snapshots come from another install — their file
            # ids won't resolve here. Kept so the filenames still show as
            # chips; their bytes are never re-fed on a later send.
            attachments=pm.attachments,
            model_id=pm.model_id,
            reasoning_content=_clean_text(pm.reasoning_content),
            tool_calls=pm.tool_calls,
        )
        m.created_at = ts
        rows.append(m)
        prev = mid
    # Parents before children: the batched insert checks the parent_id
    # foreign key row by row. Depth sorts that, stably.
    by_id = {m.id: m for m in rows}
    depth: dict[uuid.UUID, int] = {}

    def _depth(m: Message) -> int:
        seen: list[Message] = []
        cur: Message | None = m
        while cur is not None and cur.id not in depth and len(seen) <= n_rows:
            seen.append(cur)
            cur = by_id.get(cur.parent_id) if cur.parent_id else None
        base = depth.get(cur.id, -1) if cur is not None else -1
        for i, node in enumerate(reversed(seen), start=1):
            depth[node.id] = base + i
        return depth[m.id]

    n_rows = len(rows)
    # Computed up front: a list being sorted reads as empty to its key.
    order = {m.id: _depth(m) for m in rows}
    rows.sort(key=lambda m: order[m.id])
    leaf = id_map.get(parsed.active_leaf_source_id) if parsed.active_leaf_source_id else None
    return rows, leaf or prev, truncated


@router.post("/conversations/import", status_code=status.HTTP_201_CREATED)
async def import_conversations(
    request: Request,
    file: UploadFile = File(...),
    workspace_id: uuid.UUID | None = Form(default=None),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
    _room: None = Depends(require_disk_room),  # WP-7.2
) -> dict[str, Any]:
    """Import chats from a Promptly / ChatGPT / Claude / Markdown file.

    Accepts bulk uploads (ChatGPT exports commonly contain hundreds of
    conversations in a single ``conversations.json``). Each parsed
    conversation becomes a fresh :class:`Conversation` row owned by
    the caller; the original message timestamps are preserved when
    the source provided them so imported chats land in the right
    history buckets on the sidebar.

    Each chat goes in under its own savepoint, so one bad chat is skipped
    and reported instead of failing the lot, and chats already imported
    (same source id) are skipped, so a retry doesn't duplicate everything
    (R-309).

    Optional ``workspace_id`` drops every imported conversation into that
    workspace; anyone who can add chats there can import into it (R-326).
    """
    from app.chat import import_ as importer

    data = await file.read()
    if not data:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is empty.",
        )
    if len(data) > _IMPORT_MAX_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=(
                f"Uploaded file is too large "
                f"(max {_IMPORT_MAX_BYTES // (1024 * 1024)} MB)."
            ),
        )

    # Optional workspace target — the same rule as creating a chat there
    # (owner, admin or editor). Imported chats are private to the importer.
    workspace_db_id: uuid.UUID | None = None
    if workspace_id is not None:
        ws_row, wrole = await get_accessible_workspace(workspace_id, user, db)
        require_workspace_write(wrole)
        workspace_db_id = ws_row.id

    try:
        parsed_list = await asyncio.to_thread(
            importer.parse_upload,
            filename=file.filename or "",
            content_type=file.content_type,
            data=data,
        )
    except importer.ImportError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)
        ) from exc
    del data

    if not parsed_list:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No conversations could be parsed from the upload.",
        )

    keys = {p.source_key for p in parsed_list if p.source_key}
    existing: set[str] = set()
    if keys:
        existing = set(
            (
                await db.execute(
                    select(Conversation.import_source_key).where(
                        Conversation.user_id == user.id,
                        Conversation.import_source_key.in_(list(keys)),
                    )
                )
            ).scalars()
        )

    created: list[dict[str, Any]] = []
    skipped: int = 0
    duplicates: int = 0
    failed: list[str] = []
    truncated: list[str] = []
    total_messages: int = 0
    now = datetime.now(timezone.utc)
    user_id = user.id
    username = user.username

    for parsed in parsed_list:
        # Skip empty shells — importing a chat with zero turns would
        # create a stub row the user has to go clean up later.
        if not parsed.messages:
            skipped += 1
            continue
        if parsed.source_key and parsed.source_key in existing:
            duplicates += 1
            continue

        title = _clean_text(importer.synthesise_title(parsed)) or "Imported conversation"
        conv_id = uuid.uuid4()
        try:
            async with db.begin_nested():
                conv = Conversation(
                    # Someone else's AI wrote half of this. Read only if you ask, and
                    # then only for what you said.
                    memory_captured_through=datetime.now(timezone.utc),
                    id=conv_id,
                    user_id=user_id,
                    title=title,
                    # The source's model/provider ids wouldn't be valid on
                    # this install; NULL inherits the user's current pick.
                    model_id=None,
                    provider_id=None,
                    web_search_mode="off",
                    workspace_id=workspace_db_id,
                    # A title from the source is the one the user knows the
                    # chat by — the next send used to replace it (R-328).
                    title_refined=bool(parsed.title and parsed.title.strip()),
                    import_source_key=(parsed.source_key or None),
                )
                # Preserve the original created_at so date-group bucketing
                # ("Last week", "April 2025", ...) stays accurate.
                if parsed.created_at is not None:
                    conv.created_at = parsed.created_at
                    conv.updated_at = parsed.created_at
                db.add(conv)
                await db.flush()
                rows, leaf, cut = _import_rows(
                    conv_id, parsed, _IMPORT_MAX_MESSAGES_PER_CONV, parsed.created_at or now
                )
                # One batched INSERT per chat instead of a round trip per
                # message (R-309).
                db.add_all(rows)
                await db.flush()
                conv.active_leaf_message_id = leaf
                # Tag latest activity so history-grouping sorts correctly.
                last_ts = next(
                    (pm.created_at for pm in reversed(parsed.messages) if pm.created_at), None
                )
                if last_ts is not None:
                    conv.updated_at = last_ts
                elif parsed.created_at is None:
                    conv.updated_at = now
                await db.flush()
        except Exception:  # noqa: BLE001 — skip this chat, keep the rest
            logging.getLogger("promptly.chat.import").warning(
                "import: chat %r failed", title, exc_info=True
            )
            failed.append(title)
            continue
        if parsed.source_key:
            existing.add(parsed.source_key)
        if cut:
            truncated.append(title)
        total_messages += len(rows)
        created.append(
            {
                "id": str(conv_id),
                "title": title,
                "message_count": len(rows),
                "source": parsed.source_format,
            }
        )

    # Audit row in the same commit — it used to be staged after the commit
    # and never written (R-316).
    try:
        await record_event(
            db,
            request=request,
            user_id=user_id,
            event_type="conversations.imported",
            identifier=username,
            detail=safe_dict(
                {
                    "count": len(created),
                    "skipped": skipped,
                    "duplicates": duplicates,
                    "failed": len(failed),
                    "total_messages": total_messages,
                    "workspace_id": str(workspace_db_id) if workspace_db_id else None,
                    "ext": ext_of(file.filename),
                }
            ),
        )
    except Exception:  # pragma: no cover — audit is never critical path
        logging.getLogger("promptly.chat.import").warning(
            "audit-write-failed", exc_info=True
        )
    await db.commit()

    # Fire-and-forget push so a big ChatGPT account export can be
    # kicked off, the user can switch tabs, and they get a ping when
    # it's done. Skipped silently when VAPID isn't configured. (It
    # referenced an undefined name and never fired — R-316.)
    if created:
        try:
            from app.notifications import notify_user

            target_url = f"/workspaces/{workspace_db_id}" if workspace_db_id else "/chat"
            await notify_user(
                user_id=user_id,
                category="import_done",
                title="Import complete",
                body=(
                    f"{len(created)} conversation"
                    f"{'s' if len(created) != 1 else ''} imported "
                    f"({total_messages} message"
                    f"{'s' if total_messages != 1 else ''})."
                ),
                url=target_url,
                tag="promptly-import",
            )
        except Exception:  # pragma: no cover — push is never critical
            logging.getLogger("promptly.chat.import").warning(
                "push-dispatch-failed", exc_info=True
            )

    return {
        "imported": len(created),
        "skipped": skipped,
        "duplicates": duplicates,
        "failed": failed,
        "truncated": truncated,
        "total_messages": total_messages,
        "conversations": created,
    }


@router.get("/conversations/{conversation_id}/active-stream")
async def get_active_stream(
    conversation_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict[str, str | None]:
    """Tell the client whether a generation is in flight for this convo.

    ``kind`` is "chat" or "research" so the client reattaches with the
    right view (a Deep Research run has its own progress panel).

    Called when the conversation page mounts. If a stream is found, the
    frontend reattaches to it (replays buffered tokens + tails the live
    feed) instead of leaving the user staring at the persisted-but-stale
    transcript while the AI is still talking in the background.
    """
    # Membership check piggy-backs on the existing share helper so the
    # caller can see streams for shared conversations they have access
    # to, not just their own. Raises 404 itself if the user can't see it.
    await get_accessible_conversation(conversation_id, user, db)
    session = find_active_for_conversation(conversation_id=conversation_id)
    if session is None:
        return {"stream_id": None, "kind": None, "label": None}
    return {"stream_id": str(session.stream_id), "kind": session.kind, "label": session.label}


@router.post("/stream/{stream_id}/stop")
async def stop_stream(
    stream_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
) -> dict[str, Any]:
    """Stop an in-flight reply and keep the part that was already written.

    The composer's Stop button used to only abort the browser's ``fetch``.
    Generation doesn't live on that connection though — it runs as a
    background task writing into an in-process buffer, which is what lets
    a user navigate away and reattach — so the model kept going, the
    tokens were still billed, and the *whole* reply was persisted. The
    stream looked stopped until you reloaded and found the finished answer
    sitting there.

    Returns the partial assistant message when one was saved, so the
    client can drop it straight into the transcript instead of showing a
    gap until the next refetch.
    """
    session = get_session(stream_id)
    if session is None:
        # Already finished and evicted, or never existed. Nothing to stop
        # is not an error — the user got what they asked for either way.
        return {"stopped": False, "message": None}
    if session.user_id != user.id:
        # Collaborators can watch a shared stream (see get_active_stream),
        # but only the person who started it may cut it off.
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the sender can stop this reply.",
        )

    saved = await stop_session(session, done_event=_sse({"done": True}))
    if not saved:
        return {"stopped": True, "message": None}

    conv = await db.get(Conversation, session.conversation_id)
    if conv is None or conv.active_leaf_message_id is None:
        return {"stopped": True, "message": None}
    msg = await db.get(Message, conv.active_leaf_message_id)
    if msg is None or msg.role != "assistant":
        return {"stopped": True, "message": None}
    return {
        "stopped": True,
        "message": MessageResponse.model_validate(msg).model_dump(mode="json"),
    }


# Keep the scaffold ping for sanity checks.
@router.get("/_ping")
async def ping() -> dict[str, str]:
    return {"module": "chat", "status": "ready"}
