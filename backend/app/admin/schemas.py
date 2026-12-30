"""Pydantic schemas for the admin user-management API."""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.auth.email_address import EmailAddress, ShownEmail

from app.auth.password_policy import (
    MAX_PASSWORD_LENGTH,
    MIN_PASSWORD_LENGTH,
    validate_password_strength,
)

UserRole = Literal["admin", "user"]


class AdminUserResponse(BaseModel):
    """Expanded view of a user for the admin panel."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    # Display-only: read back whatever is stored. Not ``EmailStr`` — historical
    # / seeded / test accounts can hold non-RFC addresses (e.g. ``@x.test``),
    # and one such row must not 500 the entire admin user list. Input schemas
    # (create/update) validate new addresses with the shared lenient rule.
    # "" for someone who joined with an invite and gave none.
    email: ShownEmail
    username: str
    role: UserRole
    # NULL = full access to the admin-curated pool. Admins always have
    # full access regardless of this field.
    allowed_models: list[str] | None = None
    # Whether the ``generate_image`` chat tool is available to this user.
    # Admins are never gated by it (always effectively True for them).
    can_generate_images: bool = True
    # Study: who lessons are pitched at, fixed by an admin (None = they choose).
    study_level_lock: Literal["child", "teen", "adult"] | None = None
    # Whether the user's automation HTTP steps may reach the local network.
    can_reach_private_network: bool = False
    # Whether the user may use Automations (off unless an admin turns it on).
    can_use_automations: bool = False
    # Part of the household: sees and changes what everybody at home shares.
    lives_here: bool = True
    # Locked to ``allowed_models`` (groups can't widen it; no picker).
    model_locked: bool = False
    # Groups this user belongs to (role bundles — grant connectors + models).
    group_ids: list[uuid.UUID] = []
    created_at: datetime

    # ----- Security state (Phase 1) -----
    failed_login_attempts: int = 0
    locked_at: datetime | None = None
    disabled: bool = False
    must_change_password: bool = False
    last_login_at: datetime | None = None
    last_login_ip: str | None = None
    last_seen_at: datetime | None = None

    # ----- MFA enrollment (admin visibility) -----
    # NULL method = the user has NOT enrolled any second factor. Lets an
    # admin see at a glance who's unprotected and nudge them.
    mfa_enrolled_method: str | None = None
    mfa_enrolled_at: datetime | None = None

    # ----- Quota overrides (Phase 3) -----
    # NULL on any of these means "use the org-wide default from
    # app_settings". Admins may set 0 to revoke a user's spend
    # without disabling them outright (useful during offboarding).
    storage_cap_bytes: int | None = None
    daily_token_budget: int | None = None
    monthly_token_budget: int | None = None
    # Monthly dollar limit in USD micros (NULL = the server default).
    monthly_cost_budget_micros: int | None = None

    # ----- Storage, for the Users list -----
    # A total and the limit that applies (theirs, else the app's; NULL =
    # no limit). Numbers only: never what the files are.
    storage_used_bytes: int = 0
    storage_limit_bytes: int | None = None


class AdminUserUsageDay(BaseModel):
    """One row of the per-user daily usage rollup."""

    day: datetime  # serialised as date — Pydantic accepts both
    prompt_tokens: int
    completion_tokens: int
    messages_sent: int

    @property
    def total_tokens(self) -> int:
        return self.prompt_tokens + self.completion_tokens


class AdminUserUsageResponse(BaseModel):
    """Per-user usage snapshot returned by ``GET /admin/users/{id}/usage``.

    The recent-history list is bounded so the admin UI doesn't have to
    paginate; ``daily_total`` and ``monthly_total`` are the values
    actually used for budget enforcement so the UI can render the same
    "X / Y" gauge the chat sees.
    """

    daily_used: int
    daily_cap: int | None
    monthly_used: int
    monthly_cap: int | None
    storage_used_bytes: int
    storage_cap_bytes: int | None
    history: list[AdminUserUsageDay]
    # This month's cost (USD micros) and the dollar limit, if one is set.
    monthly_cost_micros: int = 0
    monthly_cost_cap_micros: int | None = None


class AuthEventResponse(BaseModel):
    """One row from the security audit log."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    user_id: uuid.UUID | None
    identifier: str
    ip: str
    user_agent: str
    event_type: str
    detail: str | None
    created_at: datetime


class PasswordResetRequest(BaseModel):
    """Admin-initiated password reset.

    The new password is set, ``must_change_password`` is flipped on so
    the user is forced to change it on next login, and the user's
    ``token_version`` is bumped so any active session is killed.
    """

    password: str = Field(
        min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH
    )

    @field_validator("password")
    @classmethod
    def _strong_password(cls, v: str) -> str:
        validate_password_strength(v)
        return v


class AppSettingsResponse(BaseModel):
    """Admin-visible global app settings.

    SMTP password is never echoed; instead a boolean flag tells the UI
    whether one is currently stored.
    """

    model_config = ConfigDict(from_attributes=True)

    mfa_required: bool

    smtp_host: str | None
    smtp_port: int | None
    smtp_username: str | None
    smtp_use_tls: bool
    smtp_from_address: str | None
    smtp_from_name: str | None
    smtp_password_set: bool
    smtp_configured: bool

    # ----- P Maps live traffic: the key is never echoed -----
    maps_traffic_key_set: bool = False

    # ----- SSO (OIDC single sign-on) -----
    # Client secret is never echoed; ``oidc_client_secret_set`` flags whether
    # one is stored. ``oidc_configured`` = enabled AND all three of
    # issuer/client-id/secret present, so the UI can show a clear status.
    oidc_enabled: bool = False
    oidc_issuer: str | None = None
    oidc_client_id: str | None = None
    oidc_button_label: str | None = None
    oidc_scopes: str | None = None
    oidc_trust_unverified_email: bool = False
    oidc_satisfies_mfa: bool = False
    oidc_client_secret_set: bool = False
    oidc_configured: bool = False

    # ----- Phase 3 org-wide quota defaults -----
    # NULL on any of these means "no default — users without a
    # personal override are uncapped".
    default_storage_cap_bytes: int | None = None
    max_upload_bytes_large: int | None = None
    default_daily_token_budget: int | None = None
    default_monthly_token_budget: int | None = None
    # Monthly dollar limit (USD micros) for anyone without their own.
    default_monthly_cost_budget_micros: int | None = None
    # Costs are kept in USD; these add a second, clearly approximate figure
    # in another currency at a rate the admin sets (1 USD = rate). Both
    # null = USD only.
    display_currency: str | None = None
    display_currency_rate: float | None = None
    usage_ledger_since: datetime | None = None

    # ----- Public origins (CORS allow-list, wizard-driven) -----
    # The fully-qualified origins the operator wants the API to
    # accept cross-origin requests from, in addition to the always-
    # allowed localhost defaults. Empty array on a fresh install —
    # the first-run wizard's "Public URL" step writes the first entry.
    public_origins: list[str] = Field(default_factory=list)

    # ----- Chat tool limits -----
    # Per-turn cap on ``web_search`` tool invocations. Lives here so
    # admins can tune it without redeploying when a chatty model keeps
    # overshooting the default.
    chat_max_web_searches_per_turn: int

    # ----- Vision relay -----
    # The admin-selected vision-capable model used to caption images
    # bound for non-vision chat models. Both fields are nullable; the
    # frontend gates the feature on ``vision_relay_configured`` (both
    # set). The frontend filters the model picker to ``supports_vision``
    # entries so the admin can only pick a model that can actually
    # see images.
    vision_relay_provider_id: uuid.UUID | None = None
    vision_relay_model_id: str | None = None
    vision_relay_configured: bool

    # ----- Global default chat model -----
    # Workspace-wide fallback for newly-created conversations when the
    # creating user has no personal default. Mirror of the vision-relay
    # pair: both fields nullable individually; the API constrains them
    # to move together so the row can't end up half-configured.
    default_chat_provider_id: uuid.UUID | None = None
    default_chat_model_id: str | None = None
    default_chat_configured: bool

    # ----- Deep Research model (Phase 11) -----
    research_provider_id: uuid.UUID | None = None
    research_model_id: str | None = None
    research_configured: bool

    # ----- Memory extraction model -----
    memory_provider_id: uuid.UUID | None = None
    memory_model_id: str | None = None
    memory_configured: bool

    # ----- Image generation model -----
    # Admin-selected model the ``generate_image`` tool renders with.
    # Frontend filters the picker to ``supports_image_output`` entries.
    image_gen_provider_id: uuid.UUID | None = None
    image_gen_model_id: str | None = None
    image_gen_configured: bool

    # ----- Voice model -----
    # Low-latency model used for real-time voice-mode turns; overrides the
    # user's chat model on spoken turns only.
    voice_provider_id: uuid.UUID | None = None
    voice_model_id: str | None = None
    voice_configured: bool

    # ----- Study model (0483) -----
    # The model that teaches in the Study app; null = the default chat model.
    study_provider_id: uuid.UUID | None = None
    study_model_id: str | None = None
    study_configured: bool = False
    # Marking and looking again; null = the one above does everything.
    study_mark_provider_id: uuid.UUID | None = None
    study_mark_model_id: str | None = None
    study_mark_configured: bool = False
    booking_provider_id: uuid.UUID | None = None
    booking_model_id: str | None = None
    booking_configured: bool = False

    # ----- Photos vision (PH-2) -----
    photos_vision_provider_id: uuid.UUID | None = None
    photos_vision_model_id: str | None = None
    photos_vision_configured: bool = False
    photos_vision_monthly_limit: int = 2000

    updated_at: datetime


class AppSettingsUpdate(BaseModel):
    """PATCH payload for ``app_settings``.

    Every field is optional. ``smtp_password`` deserves special care:
      - omitted     → unchanged
      - empty str   → clear the stored password
      - non-empty   → encrypt + store

    The three quota defaults follow the standard "unset = unchanged,
    explicit null = clear (back to unlimited)" convention; the router
    consults ``model_fields_set`` to tell the two apart.
    """

    mfa_required: bool | None = None

    smtp_host: str | None = Field(default=None, max_length=255)
    smtp_port: int | None = Field(default=None, ge=1, le=65535)
    smtp_username: str | None = Field(default=None, max_length=255)
    smtp_password: str | None = Field(default=None, max_length=512)
    # P Maps live traffic: same idiom (omitted = unchanged, "" = clear).
    maps_traffic_key: str | None = Field(default=None, max_length=256)
    smtp_use_tls: bool | None = None
    smtp_from_address: EmailAddress | None = None
    smtp_from_name: str | None = Field(default=None, max_length=128)

    # ----- SSO (OIDC) — client secret follows the smtp_password idiom
    # (omitted = unchanged, "" = clear, value = encrypt + store). -----
    oidc_enabled: bool | None = None
    oidc_issuer: str | None = Field(default=None, max_length=512)
    oidc_client_id: str | None = Field(default=None, max_length=512)
    oidc_client_secret: str | None = Field(default=None, max_length=1024)
    oidc_button_label: str | None = Field(default=None, max_length=64)
    oidc_scopes: str | None = Field(default=None, max_length=256)
    oidc_trust_unverified_email: bool | None = None
    oidc_satisfies_mfa: bool | None = None

    # ge=0 (not ge=1) so an admin can park the org at "0 tokens for
    # everyone unless overridden" during a kill-switch incident.
    default_storage_cap_bytes: int | None = Field(default=None, ge=0)
    max_upload_bytes_large: int | None = Field(default=None, ge=1)
    default_daily_token_budget: int | None = Field(default=None, ge=0)
    default_monthly_token_budget: int | None = Field(default=None, ge=0)
    default_monthly_cost_budget_micros: int | None = Field(default=None, ge=0)
    display_currency: str | None = Field(default=None, min_length=3, max_length=3, pattern="^[A-Za-z]{3}$")
    display_currency_rate: float | None = Field(default=None, gt=0, le=1_000_000)

    # ----- Public origins (CORS allow-list) -----
    # Set from the first-run wizard's "Public URL" step and editable
    # later under Settings, This Promptly, Address and email. The list-shape lets a deployment
    # with multiple ingress hostnames (e.g. an internal alias plus a
    # public DNS name) accept both. The router validates each entry
    # is a fully-qualified scheme://host[:port] before persisting.
    public_origins: list[str] | None = Field(default=None, max_length=20)

    # ----- Chat tool limits -----
    # Range bounded to 1..20: 0 would break web search entirely (use
    # the per-conversation ``web_search_mode = "off"`` instead) and
    # anything above ~10 is almost certainly a runaway loop chewing
    # through the user's search-API quota.
    chat_max_web_searches_per_turn: int | None = Field(default=None, ge=1, le=20)

    # ----- Vision relay -----
    # Two-field tuple — both must be set together to enable the
    # feature, or both must be cleared to disable. The router enforces
    # this invariant (sending only one half is a 400) so we don't end
    # up with a half-configured row that silently no-ops at runtime.
    # ``None`` here means "omitted, leave unchanged" — the router uses
    # ``model_fields_set`` to distinguish that from "explicit null =
    # clear". The two halves must therefore be sent together when the
    # admin wants to either enable or disable the relay.
    vision_relay_provider_id: uuid.UUID | None = None
    vision_relay_model_id: str | None = Field(default=None, max_length=255)

    # ----- Global default chat model -----
    # Same paired semantics as vision relay: both fields must move
    # together (the router 400s on a single-half PATCH) so the
    # singleton row can't end up half-configured. Omit both to leave
    # unchanged; pass both with values to set; pass both as null to
    # clear.
    default_chat_provider_id: uuid.UUID | None = None
    default_chat_model_id: str | None = Field(default=None, max_length=255)

    # ----- Deep Research model (Phase 11) -----
    # Send both halves together (same paired semantics as vision relay /
    # default chat): value + value to set, null + null to clear, omit
    # both to leave unchanged.
    research_provider_id: uuid.UUID | None = None
    research_model_id: str | None = Field(default=None, max_length=255)

    # ----- Memory extraction model -----
    # Same paired semantics. Favor the fast/cheap tier — capture and
    # consolidation are small strict-JSON extraction jobs.
    memory_provider_id: uuid.UUID | None = None
    memory_model_id: str | None = Field(default=None, max_length=255)

    # ----- Image generation model -----
    # Same paired semantics as the other model pairs: both halves move
    # together (value+value to set, null+null to clear, omit both to
    # leave unchanged). Pick a model that can actually emit images.
    image_gen_provider_id: uuid.UUID | None = None
    image_gen_model_id: str | None = Field(default=None, max_length=255)

    # ----- Voice model -----
    # Same paired semantics. Favor a fast/low-latency model — voice turns
    # value responsiveness over raw capability.
    voice_provider_id: uuid.UUID | None = None
    voice_model_id: str | None = Field(default=None, max_length=255)

    # ----- Study model -----
    # Same paired semantics. Favor a strong model: it plans courses and grades.
    study_provider_id: uuid.UUID | None = None
    study_model_id: str | None = Field(default=None, max_length=255)
    study_mark_provider_id: uuid.UUID | None = None
    study_mark_model_id: str | None = Field(default=None, max_length=255)
    booking_provider_id: uuid.UUID | None = None
    booking_model_id: str | None = Field(default=None, max_length=255)

    # ----- Photos vision (PH-2) -----
    # Same paired semantics; the limit is photos a cloud model may describe
    # a month, across everyone.
    photos_vision_provider_id: uuid.UUID | None = None
    photos_vision_model_id: str | None = Field(default=None, max_length=255)
    photos_vision_monthly_limit: int | None = Field(default=None, ge=0, le=1_000_000)


class AdminUserCreate(BaseModel):
    email: EmailAddress
    username: str = Field(min_length=3, max_length=64, pattern=r"^[A-Za-z0-9_.-]+$")
    password: str = Field(
        min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH
    )
    role: UserRole = "user"

    @field_validator("password")
    @classmethod
    def _strong_password(cls, v: str) -> str:
        validate_password_strength(v)
        return v
    # None = full access (to the admin-curated pool). Provide a list to
    # restrict. Empty list = no models.
    allowed_models: list[str] | None = None
    # Initial group memberships (role bundles).
    group_ids: list[uuid.UUID] = []
    # Per-user quota overrides. ``None`` (the default) leaves the user
    # on the org-wide settings; passing a number — including 0 — sets
    # an explicit override at create time.
    storage_cap_bytes: int | None = Field(default=None, ge=0)
    daily_token_budget: int | None = Field(default=None, ge=0)
    monthly_token_budget: int | None = Field(default=None, ge=0)
    monthly_cost_budget_micros: int | None = Field(default=None, ge=0)
    # Capability toggles from the create dialog — previously dropped on the
    # floor, so a user meant to be locked down got everything (R-260).
    can_generate_images: bool | None = None
    can_reach_private_network: bool | None = None
    can_use_automations: bool | None = None
    # Study: fix who lessons are pitched at from the start (a child account).
    # None lets the person choose.
    study_level_lock: Literal["child", "teen", "adult"] | None = None
    model_locked: bool | None = None
    # Admin-chosen passwords are hand-delivered; make the person pick their
    # own on first sign-in (R-259). The dialog can untick it.
    must_change_password: bool = True


class AdminUserUpdate(BaseModel):
    """PATCH payload. Unset fields are left unchanged.

    ``allowed_models`` and the three quota fields share the same
    "tri-state" convention: omitted = unchanged, explicit ``null`` =
    revert to the org-wide default, list/integer = explicit override.
    The router consults ``model_fields_set`` to tell omitted from
    explicit-null.
    """

    model_config = ConfigDict(populate_by_name=True)

    email: EmailAddress | None = None
    username: str | None = Field(
        default=None, min_length=3, max_length=64, pattern=r"^[A-Za-z0-9_.-]+$"
    )
    # Optional password reset. Held to the same strength policy as create.
    password: str | None = Field(
        default=None, min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH
    )
    role: UserRole | None = None

    @field_validator("password")
    @classmethod
    def _strong_password(cls, v: str | None) -> str | None:
        if v is not None:
            validate_password_strength(v)
        return v
    allowed_models: list[str] | None = None
    # Omit to leave unchanged; send a bool to toggle image-gen access.
    can_generate_images: bool | None = None
    # Study: fix who lessons are pitched at ("child" / "teen" / "adult");
    # null lets the person choose again. Omit to leave unchanged.
    study_level_lock: Literal["child", "teen", "adult"] | None = None
    # Omit to leave unchanged; send a bool to allow/deny local-network
    # access for the user's automation HTTP steps.
    can_reach_private_network: bool | None = None
    # Omit to leave unchanged; send a bool to turn Automations on/off.
    can_use_automations: bool | None = None
    # Omit to leave unchanged; send a bool: do they live here?
    lives_here: bool | None = None
    # Omit to leave unchanged; send a bool to lock/unlock their model.
    model_locked: bool | None = None
    # Omit to leave membership unchanged; send a (possibly empty) list to
    # replace the user's group set.
    group_ids: list[uuid.UUID] | None = None

    # Quota overrides. ``ge=0`` (not ``ge=1``) so an admin can park a
    # user at "no tokens" without disabling the whole account.
    storage_cap_bytes: int | None = Field(default=None, ge=0)
    daily_token_budget: int | None = Field(default=None, ge=0)
    monthly_token_budget: int | None = Field(default=None, ge=0)
    monthly_cost_budget_micros: int | None = Field(default=None, ge=0)


class AdminModelOption(BaseModel):
    """Lightweight model row shown in the admin "assign models" picker."""

    model_config = ConfigDict(protected_namespaces=())

    provider_id: uuid.UUID
    provider_name: str
    model_id: str
    display_name: str
    context_window: int | None = None
    # Custom Models surface here too (model_id = "custom:<uuid>") so they can
    # be granted per-user / per-group; the flag lets the picker badge them.
    is_custom: bool = False
    base_display_name: str | None = None
    # The built-in Promptly model: first in the list, and ticked by default
    # when an admin makes a new person's list (they can untick it).
    is_builtin: bool = False


# --------------------------------------------------------------------
# Analytics (admin "Analytics" tab)
# --------------------------------------------------------------------
# All cost values are returned as float USD already converted from the
# integer ``cost_usd_micros`` columns at the API boundary, so the
# frontend never has to think about micros.


class AnalyticsSummary(BaseModel):
    """Headline numbers for the analytics dashboard.

    All ``*_today`` / ``*_window`` figures are computed against the
    ``usage_daily`` rollup, not the raw ``messages`` table, so the
    cost stays bounded even for very chatty users.
    """

    window_days: int

    total_users: int
    active_users_window: int

    messages_today: int
    messages_window: int

    prompt_tokens_window: int
    completion_tokens_window: int
    total_tokens_window: int

    cost_usd_today: float
    cost_usd_window: float

    # What the cost figure is made of (see ``billing.pricing``). The part
    # of ``cost_usd_window`` that is an estimate from the price table (the
    # rest was reported by the provider), and how many calls had no known
    # cost: those add nothing to the figure, so it is a floor, not a total.
    estimated_cost_usd_window: float = 0.0
    unknown_cost_calls_window: int = 0
    embedding_tokens_window: int = 0
    # Calls made for no one (background work with no owner): kept in the
    # ledger, in nobody's totals.
    unattributed_calls_window: int = 0
    unattributed_cost_usd_window: float = 0.0
    # When per-call recording started; earlier days hold provider-reported
    # dollars only. And the admin-set second currency (1 USD = rate), if any.
    ledger_since: datetime | None = None
    display_currency: str | None = None
    display_currency_rate: float | None = None


class AnalyticsTimeseriesPoint(BaseModel):
    """One row per day for the headline trend chart."""

    day: datetime
    messages: int
    prompt_tokens: int
    completion_tokens: int
    cost_usd: float
    estimated_cost_usd: float = 0.0
    unknown_cost_calls: int = 0
    embedding_tokens: int = 0


class AnalyticsUserRow(BaseModel):
    """Per-user roll-up for the "top users" table."""

    user_id: uuid.UUID
    username: str
    email: ShownEmail
    messages_window: int
    prompt_tokens_window: int
    completion_tokens_window: int
    cost_usd_window: float
    last_active_at: datetime | None
    estimated_cost_usd_window: float = 0.0
    unknown_cost_calls_window: int = 0


class AnalyticsModelRow(BaseModel):
    """Per-model roll-up for the "by model" table."""

    model_config = ConfigDict(protected_namespaces=())

    model_id: str
    messages_window: int
    prompt_tokens_window: int
    completion_tokens_window: int
    cost_usd_window: float
    # Every call to the model in the window (chat replies and everything
    # else), from the usage ledger.
    calls_window: int = 0
    # "reported" (the provider's own figure), "estimated" (some or all of
    # it worked out from the price table), "free", or "unknown" (no price:
    # the cost is not known, which is not the same as zero).
    cost_kind: Literal["reported", "estimated", "free", "unknown"] = "reported"
    estimated_cost_usd_window: float = 0.0
    unknown_cost_calls_window: int = 0


class AnalyticsSourceRow(BaseModel):
    """Per-feature roll-up (chat, helper agents, memory, embeddings…)."""

    source: str
    calls_window: int
    prompt_tokens_window: int
    completion_tokens_window: int
    cost_usd_window: float
    cost_kind: Literal["reported", "estimated", "free", "unknown"] = "reported"
    estimated_cost_usd_window: float = 0.0
    unknown_cost_calls_window: int = 0


# --------------------------------------------------------------------
# Observability (admin "Console" tab)
# --------------------------------------------------------------------
class ErrorEventRow(BaseModel):
    """One captured exception row."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    created_at: datetime
    fingerprint: str
    level: str
    logger: str
    exception_class: str | None
    message: str
    route: str | None
    method: str | None
    status_code: int | None
    request_id: str | None
    user_id: uuid.UUID | None
    resolved_at: datetime | None


class ErrorEventDetail(ErrorEventRow):
    """Single error with its stack + extra payload."""

    stack: str | None
    extra: dict[str, Any] | None


class ErrorGroupRow(BaseModel):
    """One row per unique fingerprint for the grouped issues view."""

    fingerprint: str
    level: str
    logger: str
    exception_class: str | None
    sample_message: str
    occurrences: int
    last_seen_at: datetime
    first_seen_at: datetime
    resolved: bool
