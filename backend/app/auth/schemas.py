"""Pydantic schemas for the auth module."""
from __future__ import annotations

import re
import uuid
from datetime import datetime
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator, model_validator

from app.auth.email_address import EmailAddress, ShownEmail

from app.auth.password_policy import (
    MAX_PASSWORD_LENGTH,
    MIN_PASSWORD_LENGTH,
    validate_password_strength,
)
from app.home.widget import Widget

UserRole = Literal["admin", "user"]


class RegisterRequest(BaseModel):
    email: EmailAddress
    username: str = Field(min_length=3, max_length=64, pattern=r"^[A-Za-z0-9_.-]+$")
    password: str = Field(min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH)

    @field_validator("password")
    @classmethod
    def _strong_password(cls, v: str) -> str:
        validate_password_strength(v)
        return v


class SetupRequest(BaseModel):
    """First-run bootstrap payload.

    Identical in shape to RegisterRequest but handled by a dedicated endpoint
    that is only callable while the DB has zero admins. The resulting user is
    promoted straight to `role="admin"`.
    """

    email: EmailAddress
    username: str = Field(min_length=3, max_length=64, pattern=r"^[A-Za-z0-9_.-]+$")
    password: str = Field(min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH)

    @field_validator("password")
    @classmethod
    def _strong_password(cls, v: str) -> str:
        validate_password_strength(v)
        return v
    # The code the installer printed (see ``Settings.SETUP_TOKEN``).
    setup_code: str | None = Field(default=None, max_length=200)


class SetupStatusResponse(BaseModel):
    requires_setup: bool
    # The installer printed a setup code that step 1 must ask for.
    setup_code_required: bool = False


class SsoStatusResponse(BaseModel):
    """Public probe so the login screen knows whether to show an SSO button.

    Exposes whether OIDC is enabled, the button label, and the origin the
    button sends the browser to (``provider_origin``: scheme, host, port).
    That origin is what anyone sees by pressing the button, so it gives
    nothing away; Promptly for desktop reads it here because it is the one
    other site its window is allowed to visit. Never the client id/secret,
    the issuer's path or anything else.
    """

    enabled: bool
    button_label: str | None = None
    provider_origin: str | None = None


class ChangePasswordRequest(BaseModel):
    """Self-service password change (``POST /api/auth/me/password``).

    Requires the current password (so a stolen access token alone can't
    change it), enforces the strength policy on the new one, and bumps the
    user's ``token_version`` so every OTHER session is logged out.
    """

    current_password: str = Field(min_length=1, max_length=MAX_PASSWORD_LENGTH)
    new_password: str = Field(
        min_length=MIN_PASSWORD_LENGTH, max_length=MAX_PASSWORD_LENGTH
    )

    @field_validator("new_password")
    @classmethod
    def _strong_password(cls, v: str) -> str:
        validate_password_strength(v)
        return v


class LoginRequest(BaseModel):
    """Login payload.

    Historically the field was ``identifier`` (email or username). The frontend
    sends ``email`` — accept both for backwards compatibility and clamp to a
    single canonical ``identifier`` attribute for the router to consume.
    """

    model_config = ConfigDict(populate_by_name=True)

    identifier: str = Field(default="", min_length=0, max_length=320)
    email: str | None = Field(default=None, max_length=320)
    password: str = Field(min_length=1, max_length=128)

    @model_validator(mode="after")
    def _coerce_identifier(self) -> "LoginRequest":
        if not self.identifier and self.email:
            self.identifier = self.email
        if not self.identifier:
            raise ValueError("identifier or email is required")
        return self


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int  # seconds


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    email: ShownEmail
    username: str
    role: UserRole
    # NULL = full access to the admin's curated pool. Admins effectively
    # ignore this field (they always see everything).
    allowed_models: list[str] | None = None
    # May the user's automation HTTP steps reach the local network? Admins
    # always may; the flow editor hides the option otherwise.
    can_reach_private_network: bool = False
    # May the user use Automations? Admins always may; the sidebar entry and
    # "New automation" buttons hide otherwise. Server re-checks.
    can_use_automations: bool = False
    # Part of the household (Admin → Users, "Lives here"): what everybody at
    # home shares is hidden otherwise. Server re-checks.
    lives_here: bool = True
    # Locked to one model: the chat picker shows its name, no dropdown.
    model_locked: bool = False
    settings: dict[str, Any]
    # Profile appearance: signed picture URL (None = initials chip; a
    # model property, so it serializes from anywhere) and the chosen
    # chip colour (None = deterministic palette hash).
    avatar_url: str | None = None
    avatar_color: str | None = None
    created_at: datetime
    # Surfaced so the frontend can route the user to a password-change
    # screen on next login when the admin reset their password.
    must_change_password: bool = False
    # Shown in the user's own profile.
    last_login_at: datetime | None = None
    # A one-time banner: an admin changed this account (AP5). Both None
    # once the person has closed it.
    admin_notice_at: datetime | None = None
    admin_notice_kind: str | None = None


class DirectoryUser(BaseModel):
    """Minimal user row surfaced by the ``@``-picker in share dialogs.

    Deliberately shaped like :class:`app.chat.shares.ShareUserBrief`
    (``user_id`` / ``username`` / ``email``) so the existing share
    creation flow can send the same payload back. Sensitive fields
    (role, settings, login telemetry) are omitted — the directory is
    available to every authenticated user, not just admins, so we
    only expose what's needed to pick someone to share with.
    """

    model_config = ConfigDict(from_attributes=True)

    user_id: uuid.UUID
    username: str
    # Email is NOT returned by the directory on a public/multi-user host — it
    # would let any authenticated user harvest every account's email for
    # phishing + targeted lockout. The picker resolves invites by username or
    # a free-typed email, so it never needs the directory to hand emails back.
    email: str | None = None
    # Appearance for the picker rows (safe to expose: avatars are
    # visible to every authenticated user anyway).
    avatar_url: str | None = None
    avatar_color: str | None = None


# New members start with the bigger optional surfaces hidden; the first
# sign-in prompt (and Account → Sidebar features) turns them on.
NEW_MEMBER_HIDDEN_NAV = ("places", "workspaces", "tasks")

# The cards the Today page can show, in their default order.
TODAY_SECTIONS = (
    "attention", "suggestions", "glance", "recent", "events", "meds", "tasks", "habits", "health", "nutrition", "workout", "meals", "coming",
    "budget", "trip", "study", "journal", "people", "work", "rooms", "automations", "photos", "discover", "morning", "maps",
    "voice", "mail", "passwords", "forms", "notes", "porch", "learn", "brief", "weather", "waiting",
)


HOME_TILE = re.compile(r"home-[a-z0-9]{1,16}")


class TodayHome(BaseModel):
    """One of a home's cards on Today."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^home-[a-z0-9]{1,16}$")
    home: uuid.UUID
    widget: Widget

    @field_serializer("home")
    def _as_text(self, v: uuid.UUID) -> str:
        return str(v)  # (settings are kept as JSON)


class VoicePrefs(BaseModel):
    """Voice & video settings (Calls), stored as ``user.settings.voice``."""

    model_config = ConfigDict(extra="forbid")

    input_mode: Literal["vad", "ptt"] | None = None
    ptt_key: str | None = Field(default=None, max_length=32)
    ptt_release_ms: int | None = Field(default=None, ge=0, le=1000)
    auto_sensitivity: bool | None = None
    sensitivity_db: float | None = Field(default=None, ge=-100, le=0)
    noise: Literal["off", "standard", "enhanced"] | None = None
    echo: bool | None = None
    agc: bool | None = None
    input_volume: int | None = Field(default=None, ge=0, le=200)
    output_volume: int | None = Field(default=None, ge=0, le=200)
    sounds: bool | None = None
    stream_quality: Literal["720p30", "1080p30", "1080p60"] | None = None
    stream_hint: Literal["detail", "motion"] | None = None
    data_saver: bool | None = None
    tips_seen: bool | None = None


_Hex = Annotated[str, Field(pattern=r"^#[0-9a-f]{6}$")]
_AppId = Annotated[str, Field(pattern=r"^[a-z0-9_-]{1,40}$")]


class ThemeSurfaces(BaseModel):
    model_config = ConfigDict(extra="forbid")

    back: _Hex
    panel: _Hex


class ThemeOwn(BaseModel):
    """A person's own colours: one accent, and what lies behind and on it for light and for dark."""

    model_config = ConfigDict(extra="forbid")

    accent: _Hex
    light: ThemeSurfaces
    dark: ThemeSurfaces


class ThemeColours(BaseModel):
    """Which theme (``frontend/src/theme/palette.ts`` has the list), or ``own``. The person's own
    colours stay beside the name of another, to go back to."""

    model_config = ConfigDict(extra="forbid")

    name: str = Field(pattern=r"^[a-z]{2,20}$")
    own: ThemeOwn | None = None


class UserPreferencesUpdate(BaseModel):
    """Body for ``PATCH /api/auth/me/preferences``.

    Every field is optional — the endpoint merges the supplied keys
    into ``user.settings``, leaving everything else untouched. Keep the
    set of recognised keys narrow on purpose: ``settings`` is a JSONB
    grab-bag and we don't want random clients dumping arbitrary blobs
    into it. Adding a new preference is a one-line edit here.

    Currently tracked:

    * ``default_tools_enabled`` — initial state of the per-chat Tools
      toggle. Defaults to ON for new accounts so the AI can actually
      use the artefact tools without the user discovering a hidden
      switch first.
    * ``default_web_search_mode`` — initial state of the per-chat Web
      Search three-mode picker. One of ``"off"`` | ``"auto"`` |
      ``"always"``. Defaults to ``"auto"`` for new accounts: the model
      decides per turn via the ``web_search`` tool, which is the right
      balance between "always pay for search" and "user has to remember
      to flip a switch before asking a current-events question".
    * ``location`` — free-form locality string (e.g.
      ``"Sunshine Coast, QLD, Australia"``). Surfaces silently in the
      chat system prompt as ambient context so the model "just knows"
      the user's region without anyone having to retell it. Capped at
      120 chars to keep the prompt overhead negligible. Pass an empty
      string to clear.
    * ``timezone`` — IANA zone name (e.g. ``"Australia/Brisbane"``).
      Drives the "current local time" snippet of the same ambient
      context block. Validated against the host's ``zoneinfo`` DB at
      patch time so an invalid value doesn't silently reach the
      prompt builder. Pass an empty string to clear.
    * ``default_model_id`` / ``default_provider_id`` — preferred model
      every NEW chat starts with. Stored as strings (provider id is a
      UUID, kept stringly to round-trip cleanly through JSONB and the
      ``""``-means-clear convention shared by the other prefs). The
      pair is treated atomically by the frontend — choosing a default
      always sends both. Existing chats are unaffected; the picker on
      a loaded conversation reflects ``conversation.model_id`` /
      ``provider_id`` instead, so swapping models mid-chat doesn't
      leak into the next new chat.
    """

    model_config = ConfigDict(extra="forbid")

    default_tools_enabled: bool | None = None
    default_web_search_mode: Literal["off", "auto", "always"] | None = None
    # ``...`` here would force the field to always be present; instead
    # we accept ``None`` (no change) and ``""`` (clear). The field
    # validators normalise both inputs.
    location: str | None = Field(default=None, max_length=120)
    timezone: str | None = Field(default=None, max_length=64)
    default_model_id: str | None = Field(default=None, max_length=128)
    default_provider_id: str | None = Field(default=None, max_length=64)
    # Per-user interface curation: the set of *optional* top-level nav
    # surfaces this user has chosen to hide from their sidebar. Purely
    # cosmetic — hiding a section doesn't disable the underlying feature
    # or its routes, it just declutters the nav. Unknown keys are dropped
    # so a stale client can't poison the list. ``[]`` = show everything.
    hidden_nav: list[str] | None = None
    # Per-user interface curation, opt-*in* side: surfaces that ship hidden by
    # default and only appear once the user turns them on here. Empty now that
    # the Study feature (the only such surface) was removed; retained for
    # API-shape stability. Absent / ``[]`` = nothing opted in.
    enabled_nav: list[str] | None = None
    # The apps in the dock, in order: "today" first (it says that this is the
    # whole dock; a list without it is from the old sidebar), then built-in
    # apps ("rooms") and Item Store kinds. Apps they no longer have are
    # skipped when the dock draws.
    nav_apps: list[str] | None = None
    # The dock's icons: plain grey ones, or in the apps' own colours.
    nav_app_icons: Literal["line", "color"] | None = None
    # Colours the person gave apps, by the app's id. None is the usual one
    # again; apps that aren't named keep theirs.
    app_colours: dict[_AppId, _Hex | None] | None = Field(default=None, max_length=60)
    # The theme, the same on every device: light or dark, and which colours.
    theme_mode: Literal["light", "dark", "system"] | None = None
    theme_colours: ThemeColours | None = None
    # Names under the dock's icons, or only the icons. Not set: names, until
    # the person knows their way and is asked once.
    dock_names: bool | None = None
    # Notes: the grid of cards or one column (saved per person, every device).
    notes_view: Literal["grid", "list"] | None = None
    # The Today page, curated: cards hidden from it, and the order the rest
    # appear in (keys from ``TODAY_SECTIONS``; unknown ones are dropped).
    today_hidden: list[str] | None = None
    today_order: list[str] | None = None
    # The tiles made two columns wide, and with a "-" those made one ("-events").
    today_wide: list[str] | None = None
    # The board as the person laid it out: per kind of screen, each tile's
    # column, row, width and height in cells. A layout that is None is
    # forgotten, and that board arranges itself again.
    today_grid: dict[Literal["wide", "narrow", "phone"], dict[str, tuple[int, int, int, int]] | None] | None = None
    # Cards of a home (Promptly Home) on Today, each a tile of its own with
    # the key "home-…" in the layout above. Only ids: what they show, and
    # whether this person may see it, is Home's to say each time.
    today_home: list[TodayHome] | None = Field(default=None, max_length=12)
    # One-shot flag: the org admin has finished (or skipped) the post-signup
    # onboarding wizard. Gates the wizard so it shows once and never nags again,
    # even if they later remove every provider. Purely a client-driven marker.
    onboarding_completed: bool | None = None
    # One-shot flag: this member has been through the first-sign-in "pick
    # your apps" prompt (Places / Workspaces / Automations start hidden).
    features_chosen: bool | None = None
    # An admin closed the "Finish setting up" card on Today. The checklist
    # itself stays in Settings, This Promptly.
    setup_card_dismissed: bool | None = None
    # Master switch for cross-chat memory (Phase 6). When off, the
    # post-turn extraction pass is skipped and saved facts are not
    # injected into the system prompt. Absent = on (the default).
    # Retained for backwards compatibility; ``memory_mode`` supersedes it.
    memory_enabled: bool | None = None
    # Memory behaviour (supersedes ``memory_enabled``):
    #   * ``"off"``    — never inject, never auto-capture.
    #   * ``"auto"``   — inject saved facts AND auto-capture durable ones.
    #   * ``"manual"`` — inject saved facts, but only the user adds them;
    #     the post-turn auto-capture pass is skipped. Lets a user curate
    #     their own persona without the AI volunteering facts.
    memory_mode: Literal["off", "auto", "manual"] | None = None
    # Health, money and other sensitive facts: ``"save"`` (the default) keeps
    # them like any other fact; ``"ask"`` holds them as suggestions to approve.
    memory_sensitive: Literal["save", "ask"] | None = None
    # Conversations the user has hidden from *their own* sidebar. Used as
    # a "remove from my history" that never touches another user's copy
    # (e.g. a chat that reached them before per-chat sharing was retired,
    # which they don't own and so can't delete). Stored as id strings.
    hidden_conversations: list[str] | None = None
    # Account-wide custom system prompt. Free-text persona / standing
    # instructions ("always reply in British English", "be terse") that
    # get injected into the system prompt of EVERY new chat. The global
    # counterpart to per-conversation ``system_prompt`` and per-project
    # ``instructions``; both of those take precedence over this. ``None``
    # = no change, ``""`` (or whitespace-only) clears it. Capped to keep
    # the per-turn prompt overhead bounded.
    custom_system_prompt: str | None = Field(default=None, max_length=8000)
    # Preferred text-to-speech voice for read-aloud + voice mode. A Kokoro
    # voice id like ``"af_heart"`` (``[accent][gender]_name``). ``None`` =
    # no change; ``""`` clears it (falls back to the server default).
    # Format-validated (not allowlisted against the live model) so the
    # backend doesn't have to track the exact voice catalogue.
    tts_voice: str | None = Field(default=None, max_length=64)
    # Talk (Voice Phase 3, WP-T4), Account -> Voice: speaking speed, how you
    # take turns, whether talking over it interrupts, captions, and whether
    # a conversation started outside a chat is kept like any chat or
    # temporary (gone in an hour, never in memory). Read by
    # ``talk/access.py::voice_prefs``.
    tts_speed: float | None = Field(default=None, ge=0.9, le=1.3)
    talk_turn_mode: Literal["hands_free", "tap"] | None = None
    talk_interrupt: Literal["talk", "tap"] | None = None
    talk_captions: bool | None = None
    talk_save: Literal["chat", "temporary"] | None = None
    # Talk phase 2: which parts "Read me my day" reads (``today/briefing.py``;
    # unset = all of them), and whether a car's or headset's Bluetooth button
    # may start Talk while the phone is locked (Android reads it; off).
    briefing_sections: list[Literal["weather", "sleep", "events", "tasks", "bills", "birthdays", "mail"]] | None = Field(default=None, max_length=7)
    talk_bluetooth_locked: bool | None = None
    # Preferred display currency (ISO 4217 code, e.g. ``"AUD"``). Surfaces in
    # the ambient personal-context block and takes precedence over whatever
    # the user's location would imply — so someone whose locale is ambiguous
    # (or who simply wants a different currency) gets consistent pricing.
    # ``None`` = no change; ``""`` clears it (falls back to locale inference).
    currency: str | None = Field(default=None, max_length=8)
    # Units and time format for every app (items/shared.py): new app files
    # start with them and changing them here updates each app's own setting.
    units: Literal["metric", "imperial"] | None = None
    clock: Literal["auto", "12h", "24h"] | None = None
    # Note-editor spell-check preferences (user-scoped so they follow the
    # account across devices, not just one browser's localStorage).
    #   * ``spellcheck_enabled`` — draw the live misspelling underlines.
    #   * ``spellcheck_autocorrect`` — replace a misspelled word with the top
    #     suggestion when the user types a word boundary (space / punctuation).
    #   * ``spellcheck_lang`` — dictionary language code (see the frontend
    #     ``SPELL_LANGUAGES`` set). ``""`` clears back to the browser default.
    #   * ``spellcheck_words`` — the user's personal dictionary (words they
    #     "Add to dictionary"-ed). Replaces the whole list; normalised below.
    spellcheck_enabled: bool | None = None
    spellcheck_autocorrect: bool | None = None
    spellcheck_lang: str | None = Field(default=None, max_length=8)
    spellcheck_words: list[str] | None = None
    # Voice channels (Calls): Voice & video settings that follow you to
    # every device (device choices stay in the browser). ``voice`` is
    # merged key by key; ``voice_volumes`` ({user id: 0-200 %}) and
    # ``voice_local_mutes`` ([user id]) replace the whole value.
    voice: VoicePrefs | None = None
    voice_volumes: dict[str, int] | None = None
    voice_local_mutes: list[str] | None = None

    @field_validator("voice_volumes")
    @classmethod
    def _clean_voice_volumes(cls, v: dict[str, int] | None) -> dict[str, int] | None:
        if v is None:
            return None
        out: dict[str, int] = {}
        for k, pct in list(v.items())[:500]:
            try:
                key = str(uuid.UUID(str(k)))
            except ValueError:
                continue
            out[key] = max(0, min(200, int(pct)))
        return out

    @field_validator("voice_local_mutes")
    @classmethod
    def _clean_voice_local_mutes(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        out: list[str] = []
        for k in v[:500]:
            try:
                key = str(uuid.UUID(str(k)))
            except ValueError:
                continue
            if key not in out:
                out.append(key)
        return out

    @field_validator("spellcheck_lang")
    @classmethod
    def _clean_spellcheck_lang(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip().lower()
        if v == "":
            return ""  # "" → clear (frontend falls back to browser locale)
        allowed = {"en", "en-gb", "en-au", "es", "fr", "pt"}
        if v not in allowed:
            raise ValueError("Unsupported spell-check language.")
        return v

    @field_validator("spellcheck_words")
    @classmethod
    def _clean_spellcheck_words(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        # Normalise: lower-case, letters/apostrophes only, deduped, bounded so
        # a client can't dump an unbounded blob into the JSONB settings column.
        seen: list[str] = []
        for item in v:
            word = str(item).strip().lower()
            if not word or len(word) > 64:
                continue
            if not re.fullmatch(r"[^\W\d_][\w'’-]*", word, re.UNICODE):
                continue
            if word not in seen:
                seen.append(word)
            if len(seen) >= 2000:
                break
        return seen

    @field_validator("currency")
    @classmethod
    def _clean_currency(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip().upper()
        if v == "":
            return ""  # "" → clear (falls back to location-based inference)
        # ISO 4217 alpha codes are three letters; accept 3–4 to be lenient
        # but reject anything that isn't plain letters so junk never reaches
        # the prompt.
        if not re.fullmatch(r"[A-Z]{3,4}", v):
            raise ValueError("Invalid currency code.")
        return v

    @field_validator("tts_voice")
    @classmethod
    def _clean_tts_voice(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip().lower()
        if v == "":
            return ""  # "" → clear (handled by the merge layer)
        # Kokoro ids are short, lowercase ``xx_name`` tokens. Reject
        # anything else rather than persisting junk into settings.
        if not re.fullmatch(r"[a-z]{2}_[a-z]+", v):
            raise ValueError("Invalid voice id.")
        return v

    @field_validator("hidden_nav")
    @classmethod
    def _clean_hidden_nav(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        allowed = {"workspaces", "tasks", "today", "places"}
        # Preserve order, dedupe, and drop anything outside the optional
        # set (Chat + Files are core and can never be hidden).
        seen: list[str] = []
        for item in v:
            key = str(item).strip().lower()
            # Pre-rename key from when Workspaces were "Projects".
            if key == "projects":
                key = "workspaces"
            if key in allowed and key not in seen:
                seen.append(key)
        return seen

    @field_validator("today_wide")
    @classmethod
    def _clean_today_wide(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        keys = [str(item).strip().lower() for item in v]
        return list(dict.fromkeys(k for k in keys if k.removeprefix("-") in TODAY_SECTIONS))

    @field_validator("today_grid")
    @classmethod
    def _clean_today_grid(cls, v: dict | None) -> dict | None:
        if v is None:
            return None
        def fits(at: tuple[int, int, int, int]) -> bool:
            x, y, w, h = at
            return 0 <= x < 60 and 0 <= y < 1000 and 1 <= w <= 60 and 1 <= h <= 40
        return {
            screen: None if tiles is None else {k: list(at) for k, at in tiles.items() if (k in TODAY_SECTIONS or HOME_TILE.fullmatch(k)) and fits(at)}
            for screen, tiles in v.items()
        }

    @field_validator("today_hidden", "today_order")
    @classmethod
    def _clean_today(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        seen: list[str] = []
        for item in v:
            key = str(item).strip().lower()
            if key in TODAY_SECTIONS and key not in seen:
                seen.append(key)
        return seen

    @field_validator("nav_apps")
    @classmethod
    def _clean_nav_apps(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        seen: list[str] = []
        for item in v:
            key = str(item).strip().lower()
            if re.fullmatch(r"[a-z0-9_-]{1,40}", key) and key not in seen:
                seen.append(key)
        # "today" and every app there is: the dock takes as many as fit.
        return seen[:40]

    @field_validator("enabled_nav")
    @classmethod
    def _clean_enabled_nav(cls, v: list[str] | None) -> list[str] | None:
        if v is None:
            return None
        # Only opt-in (default-hidden) surfaces belong here. Kept as its own
        # allowlist so a key can't be both opt-in and opt-out at once. Empty
        # since the Study feature (the sole opt-in surface) was removed — the
        # field stays for API-shape stability and now accepts nothing.
        allowed: set[str] = set()
        seen: list[str] = []
        for item in v:
            key = str(item).strip().lower()
            if key in allowed and key not in seen:
                seen.append(key)
        return seen

    @field_validator("hidden_conversations")
    @classmethod
    def _clean_hidden_conversations(
        cls, v: list[str] | None
    ) -> list[str] | None:
        if v is None:
            return None
        # Dedupe, keep insertion order, cap the list so a buggy client
        # can't bloat the settings blob. Values are opaque id strings.
        seen: list[str] = []
        for item in v:
            key = str(item).strip()
            if key and key not in seen:
                seen.append(key)
            if len(seen) >= 500:
                break
        return seen

    @field_validator("location")
    @classmethod
    def _normalise_location(cls, v: str | None) -> str | None:
        # Trim whitespace so ``"  "`` round-trips to a clear, and so
        # leading/trailing spaces never leak into the system prompt.
        if v is None:
            return None
        v = v.strip()
        return v  # empty string means "clear this field"

    @field_validator("custom_system_prompt")
    @classmethod
    def _normalise_custom_system_prompt(cls, v: str | None) -> str | None:
        # Trim so a whitespace-only paste collapses to ``""`` (which the
        # merge layer treats as "clear"), and stray leading/trailing
        # newlines never bloat the system prompt.
        if v is None:
            return None
        return v.strip()

    @field_validator("timezone")
    @classmethod
    def _validate_timezone(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        if v == "":
            return ""
        try:
            ZoneInfo(v)
        except ZoneInfoNotFoundError as exc:
            raise ValueError(
                f"Unknown timezone {v!r} — must be a valid IANA zone name "
                "(e.g. 'Australia/Brisbane')."
            ) from exc
        return v


class AuthResponse(BaseModel):
    """Login / register response — user + access token in one payload.

    The ``status`` discriminator lets the frontend type-narrow:

    * ``"ok"``                       — real session, ``access_token``
                                        + ``user`` populated.
    * ``"mfa_required"``             — second factor needed; ``user`` /
                                        ``access_token`` are absent and
                                        ``challenge_token`` carries the
                                        short-lived JWT to POST at
                                        /auth/mfa/verify.
    * ``"mfa_enrollment_required"``  — first-factor OK but the user has
                                        no method enrolled while
                                        ``app_settings.mfa_required`` is
                                        on. Walk them through the
                                        enrollment wizard with
                                        ``enrollment_token``.
    """

    status: Literal["ok", "mfa_required", "mfa_enrollment_required"] = "ok"
    user: UserResponse | None = None
    access_token: str | None = None
    token_type: str = "bearer"
    expires_in: int | None = None
    # MFA challenge fields. Only populated when status != "ok".
    challenge_token: str | None = None
    enrollment_token: str | None = None
    method: Literal["totp", "email"] | None = None
    # Masked email destination shown when method == "email".
    email_hint: str | None = None
