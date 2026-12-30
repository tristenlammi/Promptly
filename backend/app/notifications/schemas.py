"""Pydantic schemas for the notifications router."""
from __future__ import annotations

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field

#: "HH:MM", 24-hour.
_CLOCK = r"^([01]\d|2[0-3]):[0-5]\d$"


class SubscribePayload(BaseModel):
    """Shape the frontend sends after a successful
    ``registration.pushManager.subscribe()`` — mirrors the
    ``PushSubscriptionJSON`` the browser exposes via
    ``subscription.toJSON()`` so no hand-shaping needed client-side."""

    endpoint: str
    keys: dict[str, str]
    user_agent: str | None = None
    label: str | None = None
    #: On a phone whose Promptly app shows notifications itself: the SHA-256
    #: of the app's push address (the app's launcher hands it to the page).
    covered_by: str | None = Field(default=None, max_length=64)


class SubscriptionSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    label: str | None = None
    user_agent: str | None = None
    created_at: datetime
    last_used_at: datetime | None = None
    #: The device's own switch: off, nothing is pushed to it.
    enabled: bool = True
    #: A phone or tablet (they start on; computers start off).
    mobile: bool = False
    #: SHA-256 of the push endpoint, so a page can find its own row.
    endpoint_hash: str = ""
    #: The Promptly Android app, showing notifications itself (no browser).
    app: bool = False
    #: A phone's browser, quiet while the app on that phone does it instead.
    covered: bool = False
    #: Promptly for desktop (the installed Windows app).
    desktop: bool = False


class SubscriptionUpdate(BaseModel):
    """Patch payload for the Devices list: its name and its switch;
    everything else is opaque push-service config."""

    label: str | None = Field(default=None, max_length=120)
    enabled: bool | None = None
    #: See ``SubscribePayload.covered_by``; "" clears it.
    covered_by: str | None = Field(default=None, max_length=64)


class PreferencesSchema(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    enabled: bool
    export_ready: bool
    import_done: bool
    shared_message: bool
    task_complete: bool
    mention: bool
    assignment: bool
    invite: bool
    item_reminder: bool = True
    room_message: bool = True
    calendar: bool = True
    passwords: bool = True
    mail: bool = True
    form_response: bool = True
    call: bool = True
    # Calls: don't ring during quiet hours (0284; off = calls always ring).
    call_quiet_hold: bool = False
    notes: bool = True
    porch: bool = True
    # Talk (0370): "Sent to your phone".
    talk_followup: bool = True
    maps: bool = True
    projects: bool = True
    sent_tab: bool = True
    booking: bool = True
    # Quiet hours (0320) — "HH:MM" in the person's own time zone.
    quiet_enabled: bool = False
    quiet_start: str = "22:00"
    quiet_end: str = "07:00"
    # A different pair for Friday and Saturday nights (periods ending on a
    # Saturday or Sunday); off = same times every night.
    quiet_weekend: bool = False
    quiet_weekend_start: str | None = None
    quiet_weekend_end: str | None = None
    # Categories set to "Daily summary" instead of instant.
    summary_categories: list[str] = Field(default_factory=list)
    # How each kind reaches the person: ``sound``, ``silent``, ``summary``,
    # ``list`` (only in the bell) or ``off`` (``dispatch.way_of``).
    ways: dict[str, str] = Field(default_factory=dict)
    # Read-only context for the settings page.
    summary_capable: list[str] = Field(default_factory=list)
    summary_time: str = "08:00"
    timezone: str = "UTC"
    quiet_now: bool = False


class PreferencesUpdate(BaseModel):
    """Patch: every field optional so the UI can flip one toggle
    without having to send the whole object. Unset fields are
    ignored."""

    enabled: bool | None = None
    export_ready: bool | None = None
    import_done: bool | None = None
    shared_message: bool | None = None
    task_complete: bool | None = None
    mention: bool | None = None
    assignment: bool | None = None
    invite: bool | None = None
    item_reminder: bool | None = None
    room_message: bool | None = None
    calendar: bool | None = None
    passwords: bool | None = None
    mail: bool | None = None
    form_response: bool | None = None
    call: bool | None = None
    call_quiet_hold: bool | None = None
    notes: bool | None = None
    porch: bool | None = None
    talk_followup: bool | None = None
    maps: bool | None = None
    projects: bool | None = None
    sent_tab: bool | None = None
    booking: bool | None = None
    quiet_enabled: bool | None = None
    quiet_start: str | None = Field(default=None, pattern=_CLOCK)
    quiet_end: str | None = Field(default=None, pattern=_CLOCK)
    quiet_weekend: bool | None = None
    quiet_weekend_start: str | None = Field(default=None, pattern=_CLOCK)
    quiet_weekend_end: str | None = Field(default=None, pattern=_CLOCK)
    summary_categories: list[str] | None = Field(default=None, max_length=32)
    ways: dict[str, str] | None = Field(default=None, max_length=40)


class NotificationActor(BaseModel):
    """Who triggered the notification — drives the inbox row avatar."""

    username: str
    avatar_url: str | None = None
    avatar_color: str | None = None


class NotificationRow(BaseModel):
    """One inbox entry."""

    id: uuid.UUID
    category: str
    title: str
    body: str
    url: str | None = None
    workspace_id: uuid.UUID | None = None
    actor: NotificationActor | None = None
    read_at: datetime | None = None
    created_at: datetime


class InboxResponse(BaseModel):
    items: list[NotificationRow]
    unread_count: int


class PublicKeyResponse(BaseModel):
    public_key: str


class TestPushResponse(BaseModel):
    # Accepted by the push service (it will deliver when the device is on).
    sent: int
    failed: int = 0
    # Devices whose browser had unsubscribed; dropped from the list.
    removed: int = 0
