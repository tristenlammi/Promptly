"""Pydantic schemas for the Files API."""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Final, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.auth.email_address import ShownEmail
from app.files.safety import UnsafeUploadError, sanitize_filename

Scope = Literal["mine", "shared"]
# Drive stage 1 list surfaces. Deep-linkable so the eventual "Promptly
# Drive" PWA (stage 3) can pick a start_url without forking.
FileListView = Literal["mine", "shared", "starred", "recent", "trash", "search"]
ShareAccessMode = Literal["public", "invite"]
ShareResourceType = Literal["file", "folder", "album", "form"]  # album: a photo album (WP-9.5); form: answer link (Forms)


class GranteeBrief(BaseModel):
    """One entry in a resource's grantee pill / share modal list.

    Two per-grantee permission flags:

    * ``can_copy`` — false = view only, true = view + "Copy to my
      files". Always meaningful regardless of resource type.
    * ``can_edit`` — false = read-only, true = full collaborative
      edit access. Currently only honoured on Drive Document files
      (``source_kind="document"``); the router refuses ``can_edit=true``
      on folder grants and on non-document files so a stored ``true``
      always corresponds to something a grantee can actually do.

    The user fields are denormalised on read so the frontend can
    render avatars / pills without a second round trip.
    """

    model_config = ConfigDict(from_attributes=True)

    grant_id: uuid.UUID
    user_id: uuid.UUID
    username: str
    email: ShownEmail | None = None
    can_copy: bool
    can_edit: bool = False
    # WP-6.6: comment-only role, and whether this person joined through a
    # comment / edit link (the grant lasts while the link does).
    can_comment: bool = False
    via_link: bool = False


class GrantSummary(BaseModel):
    """Compact grant info attached to every shareable file/folder row.

    ``role`` tells the client which actions to render: an ``owner``
    sees the manage-grants modal trigger, a ``grantee`` sees only
    read-only / copy / edit actions and the appropriate badge.
    ``grantees`` lists everyone *other than the caller* who can see
    this resource so the pill can render names directly. ``owner``
    is set on rows where the caller is a grantee (otherwise the
    caller IS the owner and doesn't need a chip about themselves).

    ``can_copy`` and ``can_edit`` reflect the *caller's* effective
    permission when ``role == "grantee"`` — they collapse the
    direct + ancestor-folder grants down to a single yes/no the UI
    can gate on. They're meaningless and stay ``false`` when
    ``role == "owner"`` (the owner already has both implicitly).
    """

    role: Literal["owner", "grantee"]
    grantees: list[GranteeBrief] = Field(default_factory=list)
    can_copy: bool = False  # only meaningful when role == "grantee"
    can_edit: bool = False  # only meaningful when role == "grantee"
    can_comment: bool = False  # only meaningful when role == "grantee"
    owner: "GranteeBrief | None" = None
    # Live public links on it (owner's view only) — a linked file looked
    # private in Drive (R-208).
    public_links: int = 0


class FolderResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    parent_id: uuid.UUID | None
    name: str
    scope: Scope
    created_at: datetime
    # NULL = ordinary folder. Non-NULL = system-managed folder (e.g.
    # "chat_uploads"); the frontend uses this to swap the icon and hide
    # rename / delete actions.
    system_kind: str | None = None
    # Drive stage 1 timestamps — populated on every read path so the
    # Trash / Starred / Recent views share one shape with the default
    # browse view.
    updated_at: datetime | None = None
    starred_at: datetime | None = None
    trashed_at: datetime | None = None
    hide_from_photos: bool = False
    # Per-user share grants. ``None`` on rows where neither the
    # caller nor anyone else has a grant — keeps the wire payload
    # tiny on the common "private folder" case. See
    # :class:`GrantSummary` for shape + role semantics.
    sharing: GrantSummary | None = None
    # Where it lives (or lived) — "My files / Projects". Filled in by the
    # trash listing and by restore (R-209).
    location: str | None = None


class FileResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    folder_id: uuid.UUID | None
    filename: str
    mime_type: str
    size_bytes: int
    scope: Scope
    created_at: datetime
    # See ``FolderResponse`` for semantics; same three columns live on
    # both tables.
    updated_at: datetime | None = None
    starred_at: datetime | None = None
    trashed_at: datetime | None = None
    # Provenance hint surfaced to the client so the preview / edit
    # routing can decide "this is a Drive Document, open the TipTap
    # editor" vs "this is an AI-generated PDF, open the Markdown side
    # panel" vs "this is an ordinary user upload, open the plain
    # preview". Mirrors ``GeneratedKind`` on the backend and stays
    # nullable for ordinary uploads.
    source_kind: str | None = None
    source_file_id: uuid.UUID | None = None
    # Same shape + semantics as ``FolderResponse.sharing``.
    sharing: GrantSummary | None = None
    # When the content last changed (``updated_at`` is the same value now;
    # kept for older clients).
    modified_at: datetime | None = None
    location: str | None = None
    # What the integrity scrubber found (WP-7.2): ready, or missing /
    # damaged — the file's banner says to restore it from a backup.
    blob_state: str = "ready"
    # A photo's / video's blurred placeholder (WP-7.4), on listings.
    thumbhash: str | None = None
    # A signed link to the WebP grid tile, once the media worker has made
    # it (WP-7.5) — a plain <img>, no per-tile API call.
    thumb_url: str | None = None


GrantSummary.model_rebuild()


class BreadcrumbEntry(BaseModel):
    id: uuid.UUID | None  # null = scope root
    name: str


class BrowseResponse(BaseModel):
    scope: Scope
    folder: FolderResponse | None
    breadcrumbs: list[BreadcrumbEntry]
    folders: list[FolderResponse]
    files: list[FileResponse]
    writable: bool
    # Set when this folder is (inside) a workspace's folder: its contents
    # are managed from the workspace (R-215).
    workspace_id: uuid.UUID | None = None
    workspace_title: str | None = None
    # More files after these (WP-7.6): pass it back as ``cursor``. Folders
    # come on the first page only.
    next_cursor: str | None = None


def _clean_name(raw: str) -> str:
    """Validator helper that funnels every name field through ``sanitize_filename``."""
    try:
        return sanitize_filename(raw)
    except UnsafeUploadError as e:
        raise ValueError(str(e)) from e


class FolderCreateRequest(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    parent_id: uuid.UUID | None = None
    scope: Scope = "mine"

    @field_validator("name")
    @classmethod
    def _check_name(cls, raw: str) -> str:
        return _clean_name(raw)


class FolderUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=255)
    parent_id: uuid.UUID | None = None
    # When True, `parent_id=None` means "move to scope root" instead of
    # "leave unchanged". Pydantic can't distinguish omitted vs. explicit
    # null on its own.
    move_to_root: bool = False
    # Leave this folder (and everything in it) out of Photos (WP-9.1).
    hide_from_photos: bool | None = None

    @field_validator("name")
    @classmethod
    def _check_name(cls, raw: str | None) -> str | None:
        return _clean_name(raw) if raw is not None else None


class FileUpdateRequest(BaseModel):
    filename: str | None = Field(default=None, min_length=1, max_length=512)
    folder_id: uuid.UUID | None = None
    move_to_root: bool = False

    @field_validator("filename")
    @classmethod
    def _check_filename(cls, raw: str | None) -> str | None:
        # Renames must clear the same bar as fresh uploads — no
        # control bytes, no path separators, no reserved Windows
        # device names.
        return _clean_name(raw) if raw is not None else None


class StorageQuotaResponse(BaseModel):
    """``GET /api/files/quota`` payload.

    All three values are byte counts. ``cap_bytes`` and
    ``remaining_bytes`` are nullable to express "no limit applies".
    """

    cap_bytes: int | None
    used_bytes: int
    # Sheets and whiteboards, shown in usage but not counted toward the cap
    # until ``app_settings.office_quota_from`` (0189).
    office_pending_bytes: int = 0
    remaining_bytes: int | None
    # Of ``used_bytes``: files this person sent in Rooms (not Drive files;
    # listed in Files → Rooms uploads).
    rooms_bytes: int = 0


class AttachmentDescriptor(BaseModel):
    """Snapshot of a file at the moment it was attached to a chat message."""

    id: uuid.UUID
    filename: str
    mime_type: str
    size_bytes: int


class SourceContentResponse(BaseModel):
    """Payload for ``GET /api/files/{id}/source``.

    Returns the editable source backing a rendered artefact. For Phase
    A3 the only supported pair is ``rendered_pdf`` -> ``markdown_source``,
    but the fields are kept generic so the eventual image-source flow
    fits the same shape.
    """

    rendered_file_id: uuid.UUID
    rendered_filename: str
    source_file_id: uuid.UUID
    source_filename: str
    source_mime_type: str
    source_size_bytes: int
    content: str
    # When the rendered child or the source itself was last modified.
    # The editor uses this to display "edited X minutes ago" and (in a
    # future phase) to refuse a stale save.
    rendered_size_bytes: int


class SourceUpdateRequest(BaseModel):
    """Body for ``PUT /api/files/{id}/source``.

    Just the new Markdown content. The editor sends the entire body
    on every save (no diff) — keeps the wire protocol trivial and
    matches the user's mental model of "I saved this version."
    """

    content: str = Field(min_length=0, max_length=200_000)


# --------------------------------------------------------------------
# Drive stage 1 — search / list / share-link DTOs
# --------------------------------------------------------------------
class FileSearchHit(BaseModel):
    """One row of the Drive FTS results feed.

    ``snippet`` is the ``ts_headline`` output with the matched term(s)
    wrapped in ``<mark>...</mark>``. Pre-sanitised: nothing else is
    allowed through, so the frontend can render it with
    ``dangerouslySetInnerHTML``.
    """

    model_config = ConfigDict(from_attributes=True)

    file: FileResponse
    rank: float
    snippet: str | None = None
    # Short, human-readable folder trail like ``"My files / Invoices"``, or
    # ``"Shared by sam / Projects / Q3"`` for something shared with you.
    # Helps disambiguate identically-named files in a flat list.
    breadcrumb: str | None = None
    # Where the trail leads — the containing folder, as an app path (WP-5.4).
    parent_link: str | None = None
    # Why it matched: ``name`` / ``content`` (words) or ``meaning`` (the
    # AI search index — no shared words needed).
    match: str | None = None


class FileSearchResponse(BaseModel):
    query: str
    hits: list[FileSearchHit]
    # Folders whose name matches (first page only, R-213) — yours and ones
    # shared with you (WP-5.4).
    folders: list[FolderResponse] = []
    # Each folder hit's trail, by folder id.
    folder_breadcrumbs: dict[str, str] = {}
    has_more: bool = False
    # First page, when asked for and AI search of your files is on: files
    # about the query that don't contain its words (WP-5.4).
    related: list[FileSearchHit] = []
    # With ``folder_id``: that folder's trail, for the "In …" chip.
    within_trail: str | None = None


class RecentFilesResponse(BaseModel):
    files: list[FileResponse]


class StarredListResponse(BaseModel):
    """Combined starred feed. Folders first, then files."""

    folders: list[FolderResponse]
    files: list[FileResponse]
    # More files after these (WP-7.6); folders come on the first page.
    next_cursor: str | None = None


class TrashListResponse(BaseModel):
    """Combined trash feed. Both tables share the same timestamp
    column so the client merges them by ``trashed_at`` for the UI.
    """

    folders: list[FolderResponse]
    files: list[FileResponse]
    # More files after these (WP-7.6); folders come on the first page.
    next_cursor: str | None = None


class ShareLinkCreateRequest(BaseModel):
    """Body for ``POST /api/files/{id}/share-links``.

    ``access_mode`` ``public`` = anyone-with-link (optionally
    password-gated). ``invite`` = must authenticate as a Promptly
    user; the first authed visit records a grant and subsequent
    visits skip the auth nudge.
    """

    access_mode: ShareAccessMode = "public"
    # WP-6.6: what people with the link can do. ``comment`` / ``edit`` need
    # ``access_mode="invite"`` — editing is never anonymous.
    role: Literal["view", "comment", "edit"] = "view"
    password: str | None = Field(default=None, min_length=4, max_length=128)
    expires_in_days: int | None = Field(default=None, ge=1, le=365)
    # Photos keep their location / camera details for people with the link.
    # Off by default: they get a metadata-free copy.
    keep_location: bool = False


class ShareLinkResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    resource_type: ShareResourceType
    resource_id: uuid.UUID
    token: str
    access_mode: ShareAccessMode
    role: Literal["view", "comment", "edit"] = "view"
    has_password: bool
    keep_location: bool = False
    expires_at: datetime | None
    revoked_at: datetime | None
    access_count: int
    last_accessed_at: datetime | None
    created_at: datetime
    # Full URL suitable for copy-to-clipboard. The backend doesn't
    # know the origin so the frontend overwrites this when it
    # serialises the response; we still include the ``/s/{token}``
    # path here so CLI callers see something useful.
    path: str


class ShareLinkListResponse(BaseModel):
    links: list[ShareLinkResponse]


class OwnedShareLink(ShareLinkResponse):
    """One row of the "Shared links" view: the link plus what it opens."""

    resource_name: str | None = None
    resource_trashed: bool = False


class OwnedShareLinksResponse(BaseModel):
    links: list[OwnedShareLink]


class ShareLinkMetaResponse(BaseModel):
    """``GET /s/{token}/meta`` — surfaces just enough info for the
    landing page to decide whether to prompt for a password.

    We deliberately don't leak the filename / size until after the
    password has been unlocked. The ``resource_type`` + ``created_at``
    fields are fine to expose because the token itself is
    unguessable.
    """

    resource_type: ShareResourceType
    access_mode: ShareAccessMode
    requires_password: bool
    requires_auth: bool
    expires_at: datetime | None
    revoked_at: datetime | None
    created_at: datetime
    # Only set once unlocked / not-gated.
    filename: str | None = None
    mime_type: str | None = None
    size_bytes: int | None = None
    # WP-6.6: a comment / edit link, opened signed in — where its editor is.
    role: Literal["view", "comment", "edit"] = "view"
    open_path: str | None = None


class ShareLinkUnlockRequest(BaseModel):
    password: str = Field(min_length=1, max_length=128)


class ShareLinkUnlockResponse(BaseModel):
    # Short-lived JWT-ish token that the landing page hands back on
    # ``/s/{token}/download`` so the user doesn't re-enter the
    # password for every click.
    unlock_token: str


class ShareFolderBrowseResponse(BaseModel):
    """``GET /s/{token}/browse`` — cut-down browse payload for a
    folder share link. Scoped to the shared subtree only; the
    caller can't traverse up.
    """

    folder: FolderResponse
    breadcrumbs: list[BreadcrumbEntry]
    folders: list[FolderResponse]
    files: list[FileResponse]


# --------------------------------------------------------------------
# Drive stage 4 — Documents (TipTap + Y.js collab)
# --------------------------------------------------------------------
class DocumentCreateRequest(BaseModel):
    """``POST /api/documents`` payload.

    Creates a brand new Drive Document — a ``UserFile`` row with
    ``source_kind="document"`` and a matching ``document_state`` row
    holding an empty Y.Doc. The caller is the author.

    ``name`` is optional; when omitted the server picks the default
    localised title ("Untitled document") so the Drive list doesn't
    show an empty string before the user types anything.
    """

    scope: Scope = "mine"
    folder_id: uuid.UUID | None = None
    name: str | None = Field(default=None, min_length=1, max_length=255)

    @field_validator("name")
    @classmethod
    def _check_name(cls, raw: str | None) -> str | None:
        return _clean_name(raw) if raw is not None else None


class CollabTokenResponse(BaseModel):
    """``GET /api/documents/{id}/collab-token`` payload.

    ``token`` is a short-lived HS256 JWT carrying ``{document_id,
    user_id, perm}``. The editor passes it to Hocuspocus as the
    websocket auth token (see ``onAuthenticate`` on the collab
    server). Expires quickly (~5 minutes) so a copied URL loses
    access fast.
    """

    token: str
    # The file's edit generation (WP-6.2): an editor that loaded an older one
    # reloads instead of merging a replaced state back in.
    epoch: int = 0
    # The server's single answer to "may this user edit the content?" —
    # the editor drives editable / Save / image paste / AI from it instead
    # of guessing from Drive grants (roadmap R-218).
    can_edit: bool = False
    # Unix timestamp. The client uses this to schedule a refresh a
    # few seconds before the old token stops working so an edit
    # session never drops.
    expires_at: int
    # Echo the user's display name / colour back so the caller can
    # pre-fill the collaboration-cursor awareness state without a
    # separate ``/me`` round trip.
    user: "CollabTokenUser"
    # The collab room to join and the file's kind — set by the unified
    # ``POST /api/files/{id}/collab-token`` (WP-3.2).
    room: str | None = None
    kind: str | None = None


class CollabTokenUser(BaseModel):
    id: uuid.UUID
    name: str
    color: str
    # Signed profile-picture URL (None = initials chip) — rides into
    # awareness so collaborator chips can show real pictures.
    avatar: str | None = None


CollabTokenResponse.model_rebuild()


class ManualDocumentSaveRequest(BaseModel):
    """``POST /api/documents/{id}/save`` payload.

    Lets the user-side "Save" button persist the editor's current
    HTML straight to the file blob, bypassing the Hocuspocus collab
    snapshot path. Two reasons we want this even though the collab
    service writes snapshots automatically:

    1. **Fallback when collab is broken.** Cloudflare tunnels, lazy
       proxies, or a stopped collab container all manifest as the
       file silently staying at 0 bytes. A manual save lets the
       owner force a write without waiting on the WS pipeline.
    2. **Explicit "I'm done" affordance.** Closing the laptop on a
       half-typed paragraph shouldn't gamble on whether the 3-second
       collab debounce flushed before the network died.

    The body is the editor's full ``editor.getHTML()`` output. The
    backend re-sanitises with the same allowlist as the collab
    snapshot path so a hostile client can't smuggle in extra HTML
    by going around Hocuspocus.
    """

    # Cap matches the per-document content guard the snapshot path
    # already enforces in spirit (Y.Docs over a few MB of inline
    # text aren't a great experience anyway). 4 MB of plain HTML is
    # comfortably more than the editor will ever produce in a
    # legitimate session.
    html: str = Field(default="", max_length=4 * 1024 * 1024)
    # ``"restore"`` when this save is the result of restoring a version,
    # so the captured version is tagged distinctly. Defaults to a normal
    # manual save.
    source: str | None = Field(default=None, max_length=16)
    # Base64 ``Y.encodeStateAsUpdate(ydoc)`` from the editor. When present
    # the server merges it into the document's CRDT state and renders the
    # HTML from the merge, so a Save made while live sync is down is part
    # of the document — not just a blob the next live edit overwrites
    # (R-022). Merging is idempotent, so it can't duplicate content.
    yjs_state: str | None = Field(default=None, max_length=24 * 1024 * 1024)
    # The edit generation the editor loaded (WP-6.2). After a restore an
    # older editor's state would merge the replaced content back in — such
    # a save is refused and the editor reloads.
    epoch: int | None = None


# --------------------------------------------------------------------
# Document version history (Phase 9)
# --------------------------------------------------------------------
class DocumentVersionMeta(BaseModel):
    """List-row metadata for a document version (no HTML body)."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    created_at: datetime
    size_bytes: int
    source: str
    author_username: str | None = None
    preview: str = ""


class DocumentVersionContent(BaseModel):
    """Full HTML of one version — for preview + client-side restore."""

    id: uuid.UUID
    created_at: datetime
    html: str


# --------------------------------------------------------------------
# Drive stage 5 — peer-to-peer share grants
# --------------------------------------------------------------------
class UserSearchResult(BaseModel):
    """One row from the share-modal user autocomplete."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    username: str
    email: ShownEmail | None = None
    # Convenience flag used by the picker to disable a row that's
    # already on the grant list — saves the modal a separate diff.
    already_granted: bool = False


class UserSearchResponse(BaseModel):
    results: list[UserSearchResult]


class GrantsListResponse(BaseModel):
    """``GET /api/files/{file|folder}/{id}/grants`` payload.

    Owner-only endpoint. ``can_share`` is echoed back so the modal
    can render correctly (in v1 only the owner can manage grants;
    we still return the field to leave room for a future "delegate
    grant management" affordance without a wire change).
    """

    grants: list[GranteeBrief]
    can_share: bool


class CreateGrantRequest(BaseModel):
    grantee_user_id: uuid.UUID
    can_copy: bool = False
    # WP-6.6: comment without editing (Docs, Sheets, Whiteboards).
    can_comment: bool = False
    # Stage 5.1: write access. The router enforces "Editor mode is
    # only valid on a Drive Document file" — folder grants and
    # non-document file grants are rejected with a 400 if this is
    # ``true``. Defaulting to ``false`` keeps every existing client
    # call site working unchanged.
    can_edit: bool = False


class UpdateGrantRequest(BaseModel):
    can_copy: bool
    # Optional so partial updates (just ``can_copy`` changes) still
    # round-trip without forcing the modal to re-send the edit
    # flag. ``None`` means "leave can_edit alone"; ``True`` /
    # ``False`` overwrite the stored value.
    can_edit: bool | None = None
    can_comment: bool | None = None


# Hard cap from the product spec — refused at the API layer rather
# than the DB so the error message stays readable. Bumping it would
# need a UX pass on the pill (currently truncates after a few
# names).
MAX_GRANTS_PER_RESOURCE: Final[int] = 10


class CopyToMineResponse(BaseModel):
    """``POST /api/files/files/{file_id}/copy-to-mine`` payload.

    Returns the freshly-cloned ``UserFile`` row owned by the caller
    so the Drive UI can update the listing without a refetch.
    """

    file: FileResponse


class DocumentAssetResponse(BaseModel):
    """``POST /api/documents/{id}/assets`` payload.

    Returned when the editor uploads an inline image or audio clip
    from inside a doc. ``url`` is the authenticated download path
    the TipTap node uses as its ``src`` attribute.
    """

    id: uuid.UUID
    filename: str
    mime_type: str
    size_bytes: int
    # The stable path the document stores (R-228) …
    url: str
    # … and a short-lived signed link to show it right away.
    display_url: str | None = None
