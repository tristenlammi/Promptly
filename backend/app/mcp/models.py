"""ORM models for MCP connectors (Phase 10a).

An ``McpConnector`` is an admin-configured remote MCP server. Its discovered
tool catalog is cached on the row; auth (if any) is a single HTTP header
whose value is Fernet-encrypted at rest (same as provider API keys). The
``availability`` field decides who can use it: ``global`` (everyone) or
``restricted`` — reachable via the user groups (``connector_groups``) and
individual users (``connector_users``) it's granted to (identity scope)
and/or the workspaces it's attached to (context scope,
``workspace_mcp_connectors``).
"""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.db_types import TimestampMixin, UUIDPKMixin


class McpConnector(UUIDPKMixin, TimestampMixin, Base):
    __tablename__ = "mcp_connectors"
    __table_args__ = (
        # Slug namespaces tools (``mcp__<slug>__<tool>``); single-tenant so it is
        # globally unique across the instance.
        UniqueConstraint("slug", name="uq_mcp_connectors_slug"),
    )

    name: Mapped[str] = mapped_column(String(120), nullable=False)
    # Stable slug derived from the name; used to namespace tools as
    # ``mcp__<slug>__<tool>``. Unique per org.
    slug: Mapped[str] = mapped_column(String(40), nullable=False)
    # Connector kind: 'mcp' (remote MCP server) | 'unifi' | 'omada' (native
    # first-party connectors that call an appliance's official API directly).
    # For native kinds the tool catalog is fixed and dispatch routes to our
    # own client instead of the MCP protocol.
    kind: Mapped[str] = mapped_column(
        String(16), nullable=False, default="mcp", server_default="mcp"
    )
    # The endpoint URL: an MCP server URL (kind=mcp) or the appliance's
    # console URL (kind=unifi/omada).
    url: Mapped[str] = mapped_column(Text, nullable=False)

    # Wire protocol for kind='mcp': 'http' (streamable-HTTP, the current
    # standard and the default) or 'sse' (the older transport that plenty
    # of servers still expose — Home Assistant's among them). Ignored by
    # native kinds, which don't speak MCP at all.
    transport: Mapped[str] = mapped_column(
        String(8), nullable=False, default="http", server_default="http"
    )

    # Optional single auth header (e.g. ``Authorization``). The value is
    # Fernet-encrypted at rest; NULL header name = no auth.
    auth_header_name: Mapped[str | None] = mapped_column(
        String(64), nullable=True
    )
    auth_value_encrypted: Mapped[str | None] = mapped_column(
        Text, nullable=True
    )

    enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="true"
    )
    # 'global' | 'workspace'. (Group-restricted lands with the Groups phase.)
    availability: Mapped[str] = mapped_column(
        String(16), nullable=False, default="global", server_default="global"
    )

    # Per-tool allow-list (list of tool names the model may call). NULL =
    # every discovered tool is allowed; [] = none.
    allowed_tools: Mapped[list[str] | None] = mapped_column(
        JSONB, nullable=True
    )

    # Cached ``tools/list`` catalog: [{name, description, input_schema,
    # annotations}]. Refreshed on demand / on save.
    tool_catalog: Mapped[list[dict[str, Any]]] = mapped_column(
        JSONB, nullable=False, default=list, server_default="'[]'::jsonb"
    )
    tools_refreshed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    # Health (R-158): stamped by every refresh and by every call from chat,
    # commands and automations, so the admin list can say whether the
    # connector actually works. A tool reporting its own failure ("no device
    # called garage") isn't a connector problem and doesn't count.
    last_ok_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    last_error_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    consecutive_failures: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )

    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )

    def __repr__(self) -> str:
        return f"<McpConnector slug={self.slug!r} url={self.url!r}>"


class WorkspaceMcpConnector(Base):
    """Join: which workspaces a restricted connector is attached to
    (context-based scope — its tools appear in chats inside those
    workspaces)."""

    __tablename__ = "workspace_mcp_connectors"

    workspace_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"),
        primary_key=True,
    )
    connector_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("mcp_connectors.id", ondelete="CASCADE"),
        primary_key=True,
    )
    # Attached from Settings, This Promptly, Connectors rather than by the workspace's owner
    # or admins. Workspace-side saves leave these alone: they used to wipe
    # every row and re-add only what the owner could personally reach,
    # silently detaching the admin's choices (R-156).
    attached_by_admin: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )


class ConnectorGroup(Base):
    """Join: which user groups a restricted connector is granted to
    (identity-based scope — members can use its tools in any chat)."""

    __tablename__ = "connector_groups"

    connector_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("mcp_connectors.id", ondelete="CASCADE"),
        primary_key=True,
    )
    group_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user_groups.id", ondelete="CASCADE"),
        primary_key=True,
    )


class ConnectorUser(Base):
    """Join: which individual users a restricted connector is granted to
    (identity-based scope — the named user can use its tools in any chat,
    without needing to belong to a group)."""

    __tablename__ = "connector_users"

    connector_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("mcp_connectors.id", ondelete="CASCADE"),
        primary_key=True,
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"),
        primary_key=True,
    )
