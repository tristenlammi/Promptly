"""User ORM model."""
from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import BigInteger, Boolean, DateTime, Integer, String, event
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base
from app.db_types import CreatedAtMixin, UUIDPKMixin


class User(UUIDPKMixin, CreatedAtMixin, Base):
    __tablename__ = "users"

    email: Mapped[str] = mapped_column(String(320), unique=True, nullable=False, index=True)
    username: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)

    # "admin" (full access + can manage users/providers) or "user" (chat only,
    # restricted by allowed_models).
    role: Mapped[str] = mapped_column(
        String(16), nullable=False, default="user", server_default="user"
    )

    # Per-user whitelist of model IDs surfaced in the chat model picker.
    # NULL  = full access to the admin's curated pool (providers.enabled_models).
    # []    = explicit "no access".
    # [...] = subset of the admin's curated pool.
    # Ignored for admins (they always see everything).
    allowed_models: Mapped[list[str] | None] = mapped_column(
        JSONB, nullable=True, default=None
    )

    # Per-user capability gate for the ``generate_image`` chat tool.
    # TRUE (default) = the tool is advertised to the model and fires when
    # the user asks for a picture. FALSE = the tool is withheld entirely
    # so image generation is unavailable for this user. Admins toggle it
    # from the user editor. Admins themselves are never gated by it.
    can_generate_images: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="true"
    )

    # Study: who lessons are pitched at, fixed by an admin ("child" / "teen"
    # / "adult"). NULL = the person chooses. An admin sets the band; they
    # never see anyone's subjects or progress.
    study_level_lock: Mapped[str | None] = mapped_column(String(8), nullable=True)

    # May this user's automation HTTP steps reach addresses on the local
    # network (LAN, Tailscale, the Docker host)? FALSE by default — any
    # user used to be able to tick that box per step (R-008, R-015).
    # Admins are never gated. Internal Promptly services stay off-limits
    # even with it.
    can_reach_private_network: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )

    # May this user use Automations (scheduled / webhook / event flows)?
    # FALSE by default — an admin turns it on per account. Admins are never
    # gated. Off also stops their saved automations from running.
    can_use_automations: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )

    # Part of the household: sees and changes what everybody at home shares.
    # FALSE for people invited as a guest; only an admin changes it (0541).
    # Ask ``app/people/home.py``, never this column.
    lives_here: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="true"
    )

    # Locked to the model(s) in ``allowed_models`` — groups can't widen the
    # set, and the chat picker shows the name with no dropdown (0241).
    model_locked: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )

    # User settings: default_model, default_search_on, preferred_search_provider, theme, ...
    settings: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default="{}"
    )

    # ------------------------------------------------------------------
    # Profile appearance (0132_user_avatars)
    # ------------------------------------------------------------------
    # Non-null = a profile picture exists on disk (avatars/<id>.webp).
    # The timestamp also versions the signed avatar URL for cache-busting.
    avatar_updated_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, default=None
    )
    # User-chosen initials-chip colour ("#RRGGBB"). NULL = deterministic
    # palette hash (the same one collab cursors use).
    avatar_color: Mapped[str | None] = mapped_column(
        String(16), nullable=True, default=None
    )

    @property
    def avatar_url(self) -> str | None:
        """Signed picture URL (None = initials chip). A property so every
        ``model_validate(user)`` serializer picks it up without threading."""
        from app.auth.avatars import avatar_url_for  # avoid import cycle

        return avatar_url_for(self)

    # ------------------------------------------------------------------
    # Account security state (added in 0007_security_foundation)
    # ------------------------------------------------------------------
    # Counter of consecutive failed login attempts. Reset to 0 on success.
    # When it reaches the configured threshold, ``locked_at`` is set and
    # subsequent logins are refused until an admin unlocks the account.
    failed_login_attempts: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    # Non-null = account is locked. Cleared by admin unlock.
    locked_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, default=None
    )
    # Hard-disabled by an admin. Refused at login *and* at every
    # authenticated request (no waiting for the access token to expire).
    disabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    # Force the user through a password-change screen on next login.
    # Set when an admin creates an account (so the temp password isn't
    # sticky) or after an admin reset.
    must_change_password: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    # Embedded in every JWT (`tv` claim). When the value here doesn't
    # match the value in the token, the token is rejected. Bumping it
    # is how we instantly log a user out everywhere — used on lockout,
    # disable, password change, MFA reset, and the explicit "log out
    # everywhere" button.
    token_version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default="0"
    )
    # Surfaced in the user's own profile + admin user table so suspicious
    # logins are easy to notice.
    # When the account was last active — stamped when its session refreshes
    # (app open, and every few minutes while in use). "Last seen" used to
    # mean the last password sign-in, weeks ago for anyone who stays
    # signed in (R-192).
    last_seen_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    last_login_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, default=None
    )
    last_login_ip: Mapped[str | None] = mapped_column(
        String(64), nullable=True, default=None
    )

    # ------------------------------------------------------------------
    # MFA enrollment status (added in 0008_mfa)
    # ------------------------------------------------------------------
    # Denormalised mirror of ``user_mfa_secrets.method`` (only set after
    # the user has *verified* their first code). NULL → not enrolled.
    # Kept here so the login hot path can answer "do I need to challenge
    # this user?" with a single SELECT, no joins.
    mfa_enrolled_method: Mapped[str | None] = mapped_column(
        String(16), nullable=True, default=None
    )
    # The SSO identity this account is bound to: the provider's issuer and
    # its stable subject id, recorded on first SSO sign-in and matched on
    # from then on. Matching on email alone let anyone who could get that
    # address at the provider sign in as the account (R-140).
    oidc_issuer: Mapped[str | None] = mapped_column(String(512), nullable=True)
    oidc_subject: Mapped[str | None] = mapped_column(String(255), nullable=True)
    mfa_enrolled_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, default=None
    )
    # The one-time banner after an admin changed this account (0422,
    # admin privacy AP5): when, and what (latest wins). Cleared when the
    # person closes it. See app/auth/admin_notice.py.
    admin_notice_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True, default=None
    )
    admin_notice_kind: Mapped[str | None] = mapped_column(String(32), nullable=True, default=None)

    # ------------------------------------------------------------------
    # Quota overrides (added in 0009_phase3_quotas)
    # ------------------------------------------------------------------
    # NULL on every column means "fall back to the instance-wide default"
    # configured in ``app_settings``. A non-NULL value here always wins
    # (including 0, which is "this user gets nothing"). All three are
    # BIGINT so ``cap > used`` comparisons can never overflow.
    storage_cap_bytes: Mapped[int | None] = mapped_column(
        BigInteger, nullable=True, default=None
    )
    daily_token_budget: Mapped[int | None] = mapped_column(
        BigInteger, nullable=True, default=None
    )
    monthly_token_budget: Mapped[int | None] = mapped_column(
        BigInteger, nullable=True, default=None
    )
    # Dollar limit for a calendar month in USD micros (NULL = the server
    # default, which may be none).
    monthly_cost_budget_micros: Mapped[int | None] = mapped_column(
        BigInteger, nullable=True, default=None
    )

    @property
    def has_mfa(self) -> bool:
        return self.mfa_enrolled_method is not None

    @property
    def is_admin(self) -> bool:
        return self.role == "admin"

    @property
    def is_locked(self) -> bool:
        """True if a brute-force lockout is currently in force.

        Lockouts auto-expire ``LOCKOUT_COOLDOWN_MINUTES`` after ``locked_at``
        (0 = never, i.e. permanent until an admin unlock). The stale
        ``locked_at`` row isn't cleared here — the next login attempt (or an
        admin unlock) does that. This property only stops an already-expired
        lock from refusing live requests in ``get_current_user``.
        """
        if self.locked_at is None:
            return False
        from app.config import get_settings

        cooldown = get_settings().LOCKOUT_COOLDOWN_MINUTES
        if cooldown <= 0:
            return True
        from datetime import datetime, timedelta, timezone

        expires_at = self.locked_at + timedelta(minutes=cooldown)
        return datetime.now(timezone.utc) < expires_at

    def __repr__(self) -> str:
        return f"<User id={self.id} username={self.username!r} role={self.role}>"


# Today cards a new account starts without: most people never use these
# three, and Customise brings any of them back. Only at creation, so
# everyone already here keeps the Today they have.
NEW_ACCOUNT_TODAY_HIDDEN = ("passwords", "forms", "automations")


@event.listens_for(User, "before_insert")
def _new_account_today(_mapper: Any, _connection: Any, user: User) -> None:
    settings = dict(user.settings or {})
    if "today_hidden" not in settings:
        settings["today_hidden"] = list(NEW_ACCOUNT_TODAY_HIDDEN)
        user.settings = settings
