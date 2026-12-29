"""Provider abstraction layer.

Supported provider types
------------------------
``openrouter``        Aggregator with the richest model metadata; also the
                      only type that can drive ``generate_image`` today
                      because OpenRouter exposes image output via its
                      OpenAI-shaped ``/chat/completions`` endpoint.
``openai``            Native OpenAI.
``anthropic``         Anthropic's OpenAI-compatibility layer for chat
                      (Bearer auth); the native ``/v1/models`` endpoint
                      for catalog fetches (``x-api-key`` auth).
``gemini``            Google AI Studio's OpenAI-compatibility layer.
``ollama``            Local Ollama server's OpenAI-compatibility layer.
                      No API key required.
``openai_compatible`` Generic catch-all for self-hosted OpenAI-shaped
                      endpoints (vLLM, LocalAI, LM Studio, …).
``deepseek``          DeepSeek's hosted API (``api.deepseek.com``).
                      OpenAI-compatible at the wire level — the
                      dedicated type exists so the chat router can
                      attach DeepSeek's ``thinking`` + ``reasoning_effort``
                      request fields when the conversation has reasoning
                      enabled, and so the Add Provider UI can pre-fill
                      the base URL.
``atlascloud``        Atlas Cloud's hosted aggregator API
                      (``api.atlascloud.ai/v1``). OpenAI-compatible at
                      the wire level; the dedicated type exists purely so
                      the Add Provider UI can pre-fill the base URL.

All seven non-openrouter types are driven through the OpenAI SDK because
they all expose an OpenAI-shaped ``/v1/chat/completions`` endpoint.
Only the catalog (``list_models``) and credential check
(``test_connection``) branches need per-type logic — the streaming and
tool-calling path is identical.

Multimodal content (Phase 2 of the file-attachment plan)
--------------------------------------------------------
``ChatMessage.content`` accepts either a plain ``str`` (legacy / text-only
turns) or a list of :class:`ContentPart` instances (multimodal turns).
``ContentPart`` is currently :class:`TextPart` or :class:`ImagePart`; PDFs
and audio can plug in here later without touching call sites.

Serialisation rules:

* ``content: str`` → ``{"role": ..., "content": "<str>"}`` — the same wire
  shape we sent before this refactor. Existing call sites are completely
  unchanged.
* ``content: list[ContentPart]`` → ``{"role": ..., "content": [<parts>]}``
  using the OpenAI-style typed-array shape that OpenRouter, OpenAI and
  Anthropic-via-router all accept. Per-part ``to_openai()`` lives on each
  part class so adding a new modality is a one-place edit.

Tool calling (Phase A1 of the AI-artefacts plan)
------------------------------------------------
``stream_chat_events`` is the modern entrypoint that surfaces
**structured stream events** (text deltas, tool-call deltas, usage). The
chat router consumes these directly so the model can call registered
tools mid-stream. ``stream_chat`` is kept as a thin text-only wrapper so
every other caller (titler, search distiller) keeps the
exact wire shape they had before.
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import contextlib
import json
import logging
import uuid
from collections.abc import AsyncGenerator
from dataclasses import dataclass, field
from typing import Any, Union

import httpx
from openai import AsyncOpenAI, OpenAIError

from app.auth.utils import decrypt_secret
from app.models_config.models import ModelProvider
from app.net.safe_fetch import UnsafeURLError, assert_provider_url_safe

logger = logging.getLogger("promptly.modelrouter")

OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"

# OpenRouter recommends these headers for routing + analytics. They also
# appear in rate-limit dashboards for the app.
OPENROUTER_HEADERS = {
    "HTTP-Referer": "https://promptly.local",
    "X-Title": "Promptly",
}

# Per-type defaults for ``base_url``. ``None`` means the type requires
# the admin to supply one at provider-create time (``openai_compatible``
# is intentionally generic and has no single canonical host).
DEFAULT_BASE_URLS: dict[str, str | None] = {
    "openrouter": OPENROUTER_BASE_URL,
    "openai": "https://api.openai.com/v1",
    # Anthropic's OpenAI-compat endpoint for chat. List models still
    # uses the native API path with ``x-api-key`` — see list_models.
    "anthropic": "https://api.anthropic.com/v1",
    # Google AI Studio's OpenAI-compat endpoint. The trailing ``openai``
    # segment is required; the upstream also serves a non-compat shape
    # without it which the OpenAI SDK can't talk to.
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai",
    # Local dev default. ``host.docker.internal`` would also be valid
    # when Promptly itself runs in Docker; admins override via base_url.
    "ollama": "http://localhost:11434/v1",
    "openai_compatible": None,
    # DeepSeek's hosted API. The OpenAI SDK appends ``/chat/completions``
    # to this base, which matches DeepSeek's documented path exactly —
    # no ``/v1`` segment is needed (and adding one returns 404). The
    # ``/anthropic`` sibling endpoint isn't used; we drive everything
    # through the OpenAI-compat shape because that's what every other
    # provider in this file does.
    "deepseek": "https://api.deepseek.com",
    # Atlas Cloud — an OpenAI-compatible aggregator (300+ models across
    # DeepSeek/Qwen/Kimi/GLM/GPT/Claude…) at a single endpoint. Wire-shape
    # is a drop-in OpenAI ``/v1`` base; the dedicated type just pre-fills
    # this URL in the Add Provider UI. ``GET /models`` returns the standard
    # ``{"data": [{"id": ...}]}`` shape, so catalog + streaming both go
    # through the shared OpenAI-compat path.
    "atlascloud": "https://api.atlascloud.ai/v1",
}

SUPPORTED_PROVIDER_TYPES: frozenset[str] = frozenset(DEFAULT_BASE_URLS)

# Provider types that don't require an API key. Ollama's OpenAI-compat
# endpoint accepts any placeholder token (including an empty string),
# so the admin can save an Ollama provider without entering one.
KEYLESS_PROVIDER_TYPES: frozenset[str] = frozenset({"ollama"})


def _coerce_pricing(value: Any) -> dict[str, Any] | None:
    """Normalise a catalog ``pricing`` field to a dict (or ``None``).

    OpenRouter/OpenAI expose ``pricing`` as a plain dict, but some
    OpenAI-compatible aggregators (e.g. Atlas Cloud) wrap it in a
    single-element ``[{...}]`` list. We persist the catalog verbatim, and
    ``ModelInfo.pricing`` is typed ``dict | None`` — so storing a list
    would 500 the providers list on the next read. Unwrap the first dict;
    discard anything else.
    """
    if isinstance(value, list):
        return next((item for item in value if isinstance(item, dict)), None)
    return value if isinstance(value, dict) else None


class ProviderError(Exception):
    """Raised when a provider request fails (auth, network, model unavailable).

    Optionally carries the upstream HTTP ``status_code`` and a
    ``retry_after`` (seconds, parsed from rate-limit headers) so the chat
    layer can classify the failure (429 / 401 / 5xx) and render an
    actionable card — with a retry countdown for rate limits — instead of
    dumping the raw upstream string.
    """

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        retry_after: float | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.retry_after = retry_after


def _transport_error_message(exc: Exception) -> str:
    """A readable message for a network-level failure. Phrased so the chat
    layer's classifier files it as a provider hiccup (retry), not a bug."""
    if isinstance(exc, httpx.TimeoutException):
        return "The model timed out before finishing."
    detail = str(exc) or type(exc).__name__
    return f"Connection error talking to the model: {detail}"


def _openai_error_meta(exc: Exception) -> dict[str, Any]:
    """Extract ``status_code`` + ``retry_after`` from an OpenAI SDK error.

    ``APIStatusError`` subclasses (rate-limit, auth, server) carry a
    numeric ``.status_code`` and the raw ``.response``; a 429 response
    sets a ``retry-after`` header in seconds. Connection / timeout errors
    carry neither, so callers fall back to message-string classification.
    """
    meta: dict[str, Any] = {}
    status = getattr(exc, "status_code", None)
    if isinstance(status, int):
        meta["status_code"] = status
    response = getattr(exc, "response", None)
    headers = getattr(response, "headers", None)
    if headers is not None:
        try:
            raw = headers.get("retry-after") or headers.get("Retry-After")
        except Exception:  # noqa: BLE001 — defensive; never break error handling
            raw = None
        if raw:
            try:
                meta["retry_after"] = float(raw)
            except (TypeError, ValueError):
                pass
    return meta


# ====================================================================
# Multimodal content parts
# ====================================================================
@dataclass
class TextPart:
    """A text fragment inside a multimodal user message."""

    text: str

    def to_openai(self) -> dict[str, Any]:
        return {"type": "text", "text": self.text}


@dataclass
class ImagePart:
    """An image fed to a vision-capable model.

    ``url`` may be either a remote ``https://`` URL or an inline
    ``data:image/<mime>;base64,...`` URL. We don't try to download/inline
    here — that's the caller's job (the chat router, in Phase 4).

    ``detail`` mirrors OpenAI's ``image_url.detail`` knob (``"auto"`` /
    ``"low"`` / ``"high"``). Most routers accept it; those that don't will
    silently ignore the field.
    """

    url: str
    detail: str = "auto"

    def to_openai(self) -> dict[str, Any]:
        return {
            "type": "image_url",
            "image_url": {"url": self.url, "detail": self.detail},
        }


# Type alias for anything that can sit inside a `content[]` array. Adding
# a new modality (PdfPart, AudioPart, …) is a matter of defining a new
# dataclass with a `to_openai()` method and extending this union.
ContentPart = Union[TextPart, ImagePart]


# ====================================================================
# Tool calling — stream events
# ====================================================================
# OpenAI's streaming API delivers tool calls in *deltas*: the same
# ``index`` accumulates ``id`` / ``function.name`` / ``function.arguments``
# across multiple chunks, with arguments arriving as a JSON string built
# up character-by-character. We surface those deltas raw so the chat
# router can buffer them itself (the buffering rules are router-side
# policy: when to commit, how to error on bad JSON, what to log, etc.).
#
# The four event kinds below are the *only* shapes that come out of
# ``stream_chat_events``. Keeping it a closed union (instead of free-form
# dicts) means a typo in a key name on either side breaks at import time
# instead of silently swallowing a token.


@dataclass
class TextDelta:
    """A chunk of assistant text. Concatenate ``text`` to build the reply."""

    text: str


@dataclass
class ToolCallDelta:
    """One slice of a tool call.

    ``index`` is the position in the model's ``tool_calls`` array; multiple
    deltas with the same index belong to the same call and must be merged
    by the caller. ``id`` and ``name`` are stable once seen but typically
    only arrive on the *first* delta for an index. ``arguments`` is a
    *partial* JSON string that grows over time; the caller concatenates
    every delta's ``arguments`` for the same ``index`` and parses the
    final accumulated string when the stream finishes.
    """

    index: int
    id: str | None = None
    name: str | None = None
    arguments: str | None = None


@dataclass
class ReasoningDelta:
    """Chain-of-thought fragment from a thinking-mode response.

    DeepSeek's thinking mode streams two parallel channels on every
    chunk: ``delta.content`` (the user-facing reply) and
    ``delta.reasoning_content`` (the internal chain-of-thought).
    The chat router accumulates both — the visible reply hits the
    SSE stream as usual, the reasoning is persisted on the message
    so it can be replayed on follow-up turns when DeepSeek demands
    it (tool-call multi-turn case). See migration
    ``0049_msgs_reasoning`` for the API behaviour.

    Providers that don't emit reasoning channels simply never yield
    this event — the surface degrades cleanly on OpenAI / Anthropic /
    Gemini.
    """

    text: str


@dataclass
class FinishEvent:
    """End-of-turn marker.

    ``reason`` mirrors OpenAI's ``finish_reason``:

    * ``"stop"`` — the model produced a complete reply, nothing more to do.
    * ``"tool_calls"`` — the model wants to invoke one or more tools; the
      caller should run them and then issue a follow-up call with the
      results appended.
    * ``"length"`` / ``"content_filter"`` / ``None`` — provider-specific
      truncation; the caller treats these the same as ``"stop"``.
    """

    reason: str | None = None


@dataclass
class UsageEvent:
    """Token-accounting summary that arrives in the final chunk.

    Emitted only when the caller passed ``include_usage=True``. Mirrors the
    shape of OpenAI's ``usage`` block — fields default to ``None`` because
    some providers omit individual counts.
    """

    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    total_tokens: int | None = None
    # Provider-reported USD cost for this hop. OpenRouter populates
    # ``usage.cost`` on every stream; direct OpenAI / Anthropic do not.
    # The chat loop sums it across hops and persists it on the
    # assistant message + folds it into the daily rollup so admins can
    # see real spend without round-tripping a price table.
    cost_usd: float | None = None
    # The part of ``prompt_tokens`` read from the provider's prompt cache
    # and the part of ``completion_tokens`` spent thinking, when the
    # provider says (``None`` otherwise). They are priced differently, so
    # the usage ledger keeps them.
    cached_tokens: int | None = None
    reasoning_tokens: int | None = None


def _detail(usage: Any, block: str, *names: str) -> int | None:
    """One count out of a usage block's ``*_details`` sub-object, which the
    SDK hands over as a model, a dict, or not at all."""
    details = getattr(usage, block, None)
    if details is None:
        extra = getattr(usage, "model_extra", None) or {}
        details = extra.get(block)
    for name in names:
        value = details.get(name) if isinstance(details, dict) else getattr(details, name, None)
        if value is not None:
            return _safe_int(value)
    return None


def _reported_cost(usage: Any) -> float | None:
    """The cost a provider sent with a reply, or None.

    OpenRouter reports ``usage.cost`` on every completion ("the total
    amount charged to your account", in credits, which are US dollars).
    Direct OpenAI / Anthropic send none, so this stays None for them and
    the ledger estimates from the price table.

    With the owner's own provider key behind OpenRouter (BYOK), ``cost`` is
    only what OpenRouter itself charged; what the upstream provider charged
    is in ``cost_details.upstream_inference_cost`` ("the actual cost
    charged by the upstream AI provider", OpenRouter usage-accounting
    docs). The two are added when the reply is marked ``is_byok``, so a
    BYOK reply isn't recorded at a twentieth of its real cost. OpenRouter's
    docs don't spell the BYOK case out, so this is a best reading of them.
    """
    cost = _safe_float(getattr(usage, "cost", None))
    if cost is None:
        return None
    extra = getattr(usage, "model_extra", None) or {}
    byok = getattr(usage, "is_byok", None)
    if byok is None:
        byok = extra.get("is_byok")
    if byok is True:
        details = getattr(usage, "cost_details", None)
        if details is None:
            details = extra.get("cost_details")
        upstream = (
            details.get("upstream_inference_cost")
            if isinstance(details, dict)
            else getattr(details, "upstream_inference_cost", None)
        )
        upstream = _safe_float(upstream)
        if upstream is not None and upstream > 0:
            cost += upstream
    return cost


def _usage_event(usage: Any) -> "UsageEvent":
    """A provider's ``usage`` block as a ``UsageEvent``.

    Cached input: OpenAI-style ``prompt_tokens_details.cached_tokens``;
    DeepSeek puts ``prompt_cache_hit_tokens`` on the block itself.
    Reasoning: ``completion_tokens_details.reasoning_tokens``.
    """
    cached = _detail(usage, "prompt_tokens_details", "cached_tokens")
    if cached is None:
        top = getattr(usage, "prompt_cache_hit_tokens", None)
        if top is None:
            top = (getattr(usage, "model_extra", None) or {}).get("prompt_cache_hit_tokens")
        cached = _safe_int(top)
    return UsageEvent(
        prompt_tokens=_safe_int(getattr(usage, "prompt_tokens", None)),
        completion_tokens=_safe_int(getattr(usage, "completion_tokens", None)),
        total_tokens=_safe_int(getattr(usage, "total_tokens", None)),
        cost_usd=_reported_cost(usage),
        cached_tokens=cached,
        reasoning_tokens=_detail(usage, "completion_tokens_details", "reasoning_tokens"),
    )


def _approx_tokens(chars: int) -> int:
    """About four characters to a token: only for a call the provider sent
    no usage for (a stream cut short), and marked as a guess."""
    return (max(0, chars) + 3) // 4


def _prompt_chars(messages: Any, system: str | None, tools: Any) -> int:
    """How much text a request carried, for the same guess. Images are
    skipped (their bytes say nothing about their token count)."""

    def _content(c: Any) -> int:
        if isinstance(c, str):
            return len(c)
        if isinstance(c, list):
            total = 0
            for part in c:
                if isinstance(part, TextPart):
                    total += len(part.text or "")
                elif isinstance(part, dict) and part.get("type") == "text":
                    total += len(str(part.get("text") or ""))
            return total
        return 0

    total = len(system or "")
    for m in messages or []:
        if isinstance(m, dict):
            total += _content(m.get("content"))
            for tc in m.get("tool_calls") or []:
                fn = (tc or {}).get("function") or {}
                total += len(str(fn.get("name") or "")) + len(str(fn.get("arguments") or ""))
        else:
            total += _content(getattr(m, "content", None))
    if tools:
        try:
            total += len(json.dumps(tools))
        except (TypeError, ValueError):
            pass
    return total


StreamEvent = Union[
    TextDelta, ReasoningDelta, ToolCallDelta, FinishEvent, UsageEvent
]


def _serialize_part(part: ContentPart) -> dict[str, Any]:
    """Serialise a single content part. Defensive isinstance check so a
    bad union member raises a clear error rather than silently producing
    a broken payload."""
    if isinstance(part, (TextPart, ImagePart)):
        return part.to_openai()
    raise TypeError(f"Unsupported ContentPart subtype: {type(part).__name__}")


@dataclass
class ChatMessage:
    role: str  # 'system' | 'user' | 'assistant'
    content: str | list[ContentPart] = field(default="")
    # DeepSeek thinking-mode chain-of-thought (assistant rows only).
    # Captured from streamed ``delta.reasoning_content`` and persisted
    # on the ``Message`` ORM row; round-tripped back to DeepSeek on
    # follow-up turns because the API 400s on tool-call multi-turn
    # conversations when it's missing. ``None`` means "no reasoning
    # captured" — the message dict won't carry the field on the wire,
    # which is exactly what we want for non-DeepSeek providers and
    # for DeepSeek-but-thinking-disabled turns.
    reasoning_content: str | None = None

    def to_openai(self) -> dict[str, Any]:
        # Plain-string fast path keeps every legacy caller wire-identical
        # to the pre-refactor behaviour.
        if isinstance(self.content, str):
            base: dict[str, Any] = {"role": self.role, "content": self.content}
        else:
            # Multimodal path: emit the typed array shape.
            base = {
                "role": self.role,
                "content": [_serialize_part(p) for p in self.content],
            }
        if self.reasoning_content:
            # Only set when non-empty — DeepSeek docs don't say
            # ``""`` is illegal, but skipping it altogether matches
            # how the API itself omits the field on plain replies.
            base["reasoning_content"] = self.reasoning_content
        return base

    def is_multimodal(self) -> bool:
        return not isinstance(self.content, str)


def _safe_int(value: Any) -> int | None:
    """Coerce a number-ish value to int, returning None on anything weird.

    Some providers send token counts as floats or strings depending on
    the codec; normalise here so downstream maths can't trip over a
    surprise type.
    """
    if value is None:
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _safe_float(value: Any) -> float | None:
    """Sister of :func:`_safe_int` for fractional values (e.g. ``cost``)."""
    if value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


# ====================================================================
# Image generation — data URL helpers + result dataclass
# ====================================================================
def _bytes_to_data_url(data: bytes, mime_type: str) -> str:
    """Encode raw bytes as a ``data:<mime>;base64,<payload>`` URL.

    OpenRouter's image-input messages accept inline data URLs directly
    on ``image_url.url``; this is a simple wrapper so the encoding
    rules live in one place.
    """
    import base64

    encoded = base64.b64encode(data).decode("ascii")
    return f"data:{mime_type};base64,{encoded}"


def _data_url_to_bytes(url: str) -> tuple[bytes, str]:
    """Inverse of :func:`_bytes_to_data_url`.

    Strict on purpose: only base64 data URLs are accepted (the only
    encoding OpenRouter actually returns today). Returns ``(raw_bytes,
    mime_type)``. Raises :class:`ValueError` for anything malformed.
    """
    import base64

    if not url.startswith("data:"):
        raise ValueError("not a data: URL")
    head, _, payload = url[5:].partition(",")
    if not payload:
        raise ValueError("data URL missing payload")
    if ";base64" not in head:
        raise ValueError("data URL is not base64-encoded")
    mime_type = head.split(";", 1)[0] or "application/octet-stream"
    try:
        raw = base64.b64decode(payload, validate=False)
    except (ValueError, TypeError) as e:
        raise ValueError(f"invalid base64 payload: {e}") from e
    return raw, mime_type


@dataclass
class GeneratedImage:
    """The structured result of :meth:`ModelRouter.generate_image`.

    ``content`` carries the raw bytes (caller persists via
    ``persist_generated_file``); ``caption`` is the assistant's
    accompanying text — Gemini Image often replies with one or two
    sentences alongside the image, which makes for a nicer chat
    transcript when surfaced as a tool message.
    """

    content: bytes
    mime_type: str
    caption: str | None = None
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    total_tokens: int | None = None
    # Some OpenRouter responses include a `cost` float in `usage` (USD).
    # When present we surface it on the tool chip so the user can see
    # what they just paid for.
    cost_usd: float | None = None


def _api_key_for(provider: ModelProvider) -> str:
    """Decrypt and return the provider's API key.

    ``ollama`` doesn't actually authenticate, so we fabricate a
    placeholder token when no key is stored — the OpenAI SDK requires
    *something* in the ``Authorization`` header and Ollama cheerfully
    ignores it.
    """
    if not provider.api_key:
        if provider.type in KEYLESS_PROVIDER_TYPES:
            return "ollama"
        raise ProviderError(f"Provider {provider.name!r} has no API key configured")
    try:
        return decrypt_secret(provider.api_key)
    except ValueError as e:
        raise ProviderError(f"Unable to decrypt API key for {provider.name!r}: {e}") from e


def _resolve_base_url(provider: ModelProvider) -> str:
    """Return the effective base URL for a provider, no trailing slash.

    Every outbound provider call funnels through here, so it's also the
    last-line SSRF guard against the cloud metadata endpoint for any
    provider row that predates create-time validation. The check is
    literal-only (``resolve=False``) so it never blocks the async event
    loop on DNS — create/update-time validation in the router does the
    full resolving check. Loopback / private hosts stay allowed so
    self-hosted model servers keep working.
    """
    if provider.base_url:
        url = provider.base_url.rstrip("/")
        try:
            assert_provider_url_safe(url, resolve=False)
        except UnsafeURLError as e:
            raise ProviderError(
                f"Provider {provider.name!r} has an unsafe base_url: {e}"
            ) from e
        return url
    if provider.type == "ollama":
        # The Ollama this stack is wired to (bundled container, or the
        # host's). "localhost" inside the backend container is the
        # container itself, so the wizard's "Local (Ollama)" tile — which
        # leaves base_url empty — never reached anything (R-258).
        import os

        return os.environ.get("OLLAMA_URL", "http://ollama:11434").rstrip("/") + "/v1"
    default = DEFAULT_BASE_URLS.get(provider.type)
    if not default:
        raise ProviderError(
            f"Provider type {provider.type!r} requires an explicit base_url"
        )
    return default.rstrip("/")


def _headers_for(provider: ModelProvider) -> dict[str, str]:
    """Per-type extra HTTP headers. Only OpenRouter needs any today."""
    if provider.type == "openrouter":
        return dict(OPENROUTER_HEADERS)
    return {}


def _detect_vision(raw_model: dict[str, Any]) -> bool:
    """Decide whether an OpenRouter catalog row supports image input.

    OpenRouter ships an ``architecture`` block on each model. Newer rows
    use a structured ``input_modalities`` list; older rows only have a
    ``modality`` string of the form ``"text+image->text"``. We accept
    either signal and also fall back to a tag scan so a model with neither
    field but a ``vision`` tag still lights up.
    """
    arch = raw_model.get("architecture")
    if isinstance(arch, dict):
        modalities = arch.get("input_modalities")
        if isinstance(modalities, list) and "image" in modalities:
            return True
        modality = arch.get("modality")
        if isinstance(modality, str) and "image" in modality.split("->")[0]:
            return True

    tags = raw_model.get("tags")
    if isinstance(tags, list) and any(
        isinstance(t, str) and t.lower() in {"vision", "multimodal"} for t in tags
    ):
        return True
    return False


def _detect_image_output(raw_model: dict[str, Any]) -> bool:
    """Decide whether an OpenRouter catalog row can *emit* images.

    Mirror of :func:`_detect_vision` but for the *output* side. Same
    ``architecture`` block, but read ``output_modalities`` (newer rows)
    or the right-hand side of ``"text+image->text+image"``-style
    ``modality`` strings (older rows). Falls back to a tag scan so
    image-only models tagged ``image-generation`` still light up.
    """
    arch = raw_model.get("architecture")
    if isinstance(arch, dict):
        modalities = arch.get("output_modalities")
        if isinstance(modalities, list) and "image" in modalities:
            return True
        modality = arch.get("modality")
        if isinstance(modality, str):
            parts = modality.split("->")
            if len(parts) > 1 and "image" in parts[1]:
                return True

    tags = raw_model.get("tags")
    if isinstance(tags, list) and any(
        isinstance(t, str)
        and t.lower() in {"image-generation", "image_output", "image-output"}
        for t in tags
    ):
        return True
    return False


def _detect_image_only(raw_model: dict[str, Any]) -> bool:
    """True when a model emits images but *not* text (image-only).

    Dedicated image generators like ``openai/gpt-image-2`` list
    ``output_modalities == ["image"]`` (no ``"text"``). They must be
    called with ``modalities: ["image"]`` — passing the usual
    ``["image", "text"]`` makes them reject the request since they can't
    produce text. Dual-output models (Gemini Image, ``gpt-5.4-image-2``)
    return False here and keep the ``["image", "text"]`` default.
    """
    arch = raw_model.get("architecture")
    if isinstance(arch, dict):
        out = arch.get("output_modalities")
        if isinstance(out, list):
            return "image" in out and "text" not in out
        modality = arch.get("modality")
        if isinstance(modality, str):
            parts = modality.split("->")
            if len(parts) > 1:
                return "image" in parts[1] and "text" not in parts[1]
    return False


def _detect_reasoning(raw_model: dict[str, Any]) -> bool:
    """Decide whether an OpenRouter catalog row has *native* reasoning.

    OpenRouter exposes ``supported_parameters`` per model; reasoning models
    advertise ``reasoning`` / ``include_reasoning`` there. Falls back to a
    tag scan and then the id heuristic so a model with neither still gets a
    reasonable verdict.
    """
    sp = raw_model.get("supported_parameters")
    if isinstance(sp, list) and any(
        isinstance(p, str) and p in {"reasoning", "include_reasoning"} for p in sp
    ):
        return True
    tags = raw_model.get("tags")
    if isinstance(tags, list) and any(
        isinstance(t, str) and t.lower() in {"reasoning", "thinking"} for t in tags
    ):
        return True
    return _detect_reasoning_by_id("openrouter", str(raw_model.get("id", "")))


def _detect_reasoning_by_id(provider_type: str, model_id: str) -> bool:
    """Best-effort "does this model reason natively?" from the id alone.

    Used at send time (where we only have provider + model id, not the
    catalog row) to decide native-knob vs prompt-fallback. OpenRouter ids
    carry the vendor prefix (``openai/o3``), so stripping it first lets the
    same heuristics serve both direct providers and OpenRouter.
    """
    # Only where an effort knob is actually wired (below, in
    # ``stream_chat_events``). Elsewhere — direct Anthropic (its
    # OpenAI-compatible endpoint ignores ``reasoning_effort``), Ollama, any
    # OpenAI-compatible server — the Effort control was shown and did
    # nothing (R-275); reporting False hides it.
    if provider_type not in ("deepseek", "openrouter", "openai", "gemini"):
        return False
    if provider_type == "deepseek":
        # The hosted DeepSeek API exposes thinking / reasoning_effort for
        # its chat models (handled via ``extra_body``).
        return True
    mid = model_id.split("/")[-1].lower()
    # OpenAI reasoning families (o-series, gpt-5 thinking).
    if any(p in mid for p in ("o1", "o3", "o4", "gpt-5")):
        return True
    # Anthropic extended thinking (Claude 3.7+ / 4 / 5). Not 3.5: "claude-3-5-sonnet".
    if "claude" in mid and any(
        t in mid for t in ("3.7", "3-7", "-4", "opus-4", "sonnet-4", "haiku-4", "opus-5", "sonnet-5", "haiku-5", "fable-5")
    ):
        return True
    # Google Gemini thinking.
    if "gemini" in mid and any(t in mid for t in ("2.5", "2-5", "-3", "thinking")):
        return True
    # Explicit reasoning markers in the id.
    if any(t in mid for t in ("reasoner", "reasoning", "thinking", "r1", "deepseek-v4")):
        return True
    return False


def _own_output_limit(value: Any) -> int | None:
    """A provider's own figure for the most a model may write in one reply,
    or None when its model list doesn't give one. Never a number of ours."""
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def _model_tool_support(provider: "ModelProvider", model_id: str) -> bool | None:
    """Does this model expose native function-calling?

    Returns ``True`` / ``False`` from the cached catalog's ``supports_tools``
    flag, or ``None`` when unknown — either the model isn't in the catalog or
    the catalog predates the flag (hasn't been refreshed since it shipped).
    Callers gate conservatively: only *drop* tools on an explicit ``False`` and
    only tighten OpenRouter routing on an explicit ``True``, so a stale catalog
    can't regress a model that actually works.
    """
    for row in provider.models or []:
        if isinstance(row, dict) and row.get("id") == model_id:
            val = row.get("supports_tools")
            return val if isinstance(val, bool) else None
    return None


def _model_takes_temperature(provider: "ModelProvider", model_id: str) -> bool:
    """Does an OpenRouter model accept ``temperature``? From the cached
    catalog's ``supports_temperature`` when it's there; otherwise every
    model except Anthropic's, whose current API rejects sampling params."""
    for row in provider.models or []:
        if isinstance(row, dict) and row.get("id") == model_id:
            val = row.get("supports_temperature")
            if isinstance(val, bool):
                return val
            break
    return not model_id.lower().startswith("anthropic/")


def _model_reasoning_support(provider: "ModelProvider", model_id: str) -> bool:
    """Does this model reason natively — from the provider's own catalog
    (OpenRouter says so per model) when it's there, else a guess from the
    id. The guess alone missed families it doesn't name (Qwen 3.x, GLM…),
    so their thinking was never turned off and short calls — a photo's
    description — came back empty."""
    if provider.type in ("deepseek", "openrouter", "openai", "gemini"):
        for row in provider.models or []:
            if isinstance(row, dict) and row.get("id") == model_id:
                val = row.get("supports_native_reasoning")
                if isinstance(val, bool):
                    return val
                break
    return _detect_reasoning_by_id(provider.type, model_id)


def _known_context_window(provider_type: str, model_id: str) -> int | None:
    """Best-effort context-window lookup for providers that don't
    return ``context_length`` on their ``/models`` endpoint.

    Anthropic's REST catalog (as of April 2026) still omits the
    context-window field, so we hard-code the well-documented limits
    for the Claude-3 and Claude-4 families — everything in those
    families ships with a 200k window, so the map stays short.

    Ollama runs locally and every installed model has its own
    ``num_ctx`` configured at pull time; we can't know it without
    probing the model file, so we return ``None`` and let the TopNav
    pill hide itself rather than display a number we'd have to
    guess at. Users with local stacks can set a default in
    ``modelfile`` overrides later if we want to surface it.

    OpenAI / Gemini / DeepSeek don't return a context length on their
    ``/models`` endpoints either, so we map the well-documented public
    windows by id substring. The values are the model's *advertised* API
    context window — close enough for a soft gauge and far better than
    hiding the indicator entirely (the previous behaviour).

    Return ``None`` when we genuinely don't know — never fabricate a
    number. The pill treats ``None`` as "no indicator"."""
    mid = model_id.lower()
    if provider_type == "anthropic":
        # Fallback only — the Models API reports ``max_input_tokens`` and
        # listing uses that. Per Anthropic's context-windows docs (checked
        # 2026-10-08): these lines have 1M tokens, no beta header; every
        # other Claude model has 200k. "Any Claude 4 is 1M" overstated Opus
        # 4.5/4.1/4, Sonnet 4.5/4 and Haiku 4.5 (R-277).
        if "claude" not in mid:
            return None
        norm = mid.replace(".", "-")
        one_million = (
            "fable", "mythos", "opus-5", "sonnet-5", "haiku-5",
            "opus-4-8", "opus-4-7", "opus-4-6", "sonnet-4-6",
        )
        return 1_000_000 if any(t in norm for t in one_million) else 200_000
    if provider_type == "openai":
        # Order matters — check the most specific ids first.
        if "gpt-4.1" in mid:
            return 1_047_576
        if "gpt-4o" in mid or "chatgpt-4o" in mid:
            return 128_000
        if (
            "gpt-4-turbo" in mid
            or "gpt-4-0125" in mid
            or "gpt-4-1106" in mid
            or "gpt-4-vision" in mid
        ):
            return 128_000
        # o-series reasoning models (o1 / o3 / o4): 200k window.
        if "o1" in mid or "o3" in mid or "o4" in mid:
            return 200_000
        if "gpt-4" in mid:
            return 8_192  # base GPT-4
        if "gpt-3.5" in mid:
            return 16_385
        return None
    if provider_type == "gemini":
        if "1.5-pro" in mid:
            return 2_000_000
        if "1.5-flash" in mid or "2.0" in mid or "2.5" in mid:
            return 1_000_000
        if "gemini-pro" in mid or "1.0" in mid:
            return 32_000
        return None
    if provider_type == "deepseek":
        # DeepSeek V4 (deepseek-v4-pro / deepseek-v4-flash) exposes a 1M
        # context window, and the legacy deepseek-chat / deepseek-reasoner
        # ids now route to V4-flash — so all current hosted models get 1M.
        # (64k was the V3/R1 launch window; 128k was the V3.2 era; 1M is
        # the default across DeepSeek's services as of 2026.) Verified
        # against api-docs.deepseek.com.
        if "deepseek" in mid:
            return 1_048_576
        return None
    # Ollama / openai_compatible: the real window is the runtime ``num_ctx``,
    # which we can't know from here — leave it ``None`` so the pill hides
    # rather than showing a misleading capability max.
    return None


def _detect_vision_by_id(provider_type: str, model_id: str) -> bool:
    """Cheap per-type heuristic for whether a model can read images.

    Non-openrouter providers don't return structured modality info on
    their ``/models`` endpoint, so we match known vision families by
    id. Err on the side of ``False`` for unknown entries — a wrong
    ``True`` would let the user attach an image the model silently
    drops, whereas a wrong ``False`` is just a missing "Vision" badge.
    """
    mid = model_id.lower()
    if provider_type == "openai":
        # gpt-4o*, gpt-4.1*, gpt-4-turbo*, gpt-4-vision*, o1*, o3*, o4*
        if mid.startswith(("gpt-4o", "gpt-4.1", "gpt-4-turbo", "gpt-4-vision")):
            return True
        if mid.startswith(("o1", "o3", "o4", "chatgpt-4o")):
            return True
        return False
    if provider_type == "anthropic":
        # Every Claude 3+ model supports image input.
        return "claude-3" in mid or "claude-4" in mid or "claude-sonnet" in mid or "claude-opus" in mid or "claude-haiku" in mid
    if provider_type == "gemini":
        # Every Gemini 1.5+ (and the ``*-pro-vision`` legacy) reads images.
        return (
            mid.startswith("gemini-1.5")
            or mid.startswith("gemini-2")
            or mid.startswith("gemini-3")
            or "vision" in mid
        )
    if provider_type == "ollama":
        # Known vision-capable open model families.
        keywords = (
            "llava", "bakllava", "moondream", "qwen2-vl", "qwen-vl",
            "minicpm-v", "vision", "llama3.2-vision", "llama-3.2-vision",
            # DeepSeek-VL2 hosted via Ollama (community ports exist).
            "deepseek-vl",
        )
        return any(k in mid for k in keywords)
    if provider_type == "deepseek":
        # The hosted line has converged on one multimodal model. As of
        # 2026-09-10, ``deepseek-flash`` (V4.1-Flash) has *native* vision,
        # and the older ``deepseek-v4-flash`` / ``deepseek-v4-flash-
        # vision-exp`` ids are kept as aliases routed to it — so the whole
        # ``*flash*`` family reads images. Verified against
        # api-docs.deepseek.com/updates + /quick_start/pricing.
        #
        # Matching the family rather than exact ids, because this is the
        # second id in three weeks: ``vision`` alone missed the model that
        # dropped the word from its name. ``deepseek-vl*`` stays matched
        # for operators pointing this provider at their own vLLM box.
        #
        # NOT matched, deliberately:
        #   deepseek-v4-pro         — text-only today. DeepSeek routes it
        #                             to V4.1-Flash from 2026-09-14, after
        #                             which this under-reports it by one
        #                             badge; that beats claiming vision on
        #                             a model that would drop the image.
        #                             It's being retired, so it should
        #                             leave the catalog rather than get a
        #                             date-dependent rule here.
        #   deepseek-chat/-reasoner — legacy text-only aliases.
        return (
            "flash" in mid
            or "vision" in mid
            or "deepseek-vl" in mid
            or "vl2" in mid
        )
    # openrouter / openai_compatible / anything else → let the richer
    # catalog logic decide (openrouter) or default off.
    return False


# --------------------------------------------------------------------
# OpenRouter per-model endpoint privacy lookup
# --------------------------------------------------------------------
# OpenRouter's ``/api/v1/models`` listing doesn't include the
# data-policy details that determine whether a model will actually
# respond for a given account's privacy settings (ZDR toggles,
# training opt-out, etc.). Those live on the per-model ``/endpoints``
# resource, which is one request per model. We fan these out in
# parallel with a capped semaphore so an OR outage can't hang the
# refresh for a catalog of 300+ models, and summarise the endpoints
# into a compact blob the frontend can render as badges.

_OPENROUTER_ENDPOINTS_CONCURRENCY = 12
_OPENROUTER_ENDPOINTS_TIMEOUT = 8.0


async def _fetch_openrouter_privacy_bulk(
    *,
    client: httpx.AsyncClient,
    base_url: str,
    headers: dict[str, str],
    model_ids: list[str],
) -> dict[str, dict[str, Any] | None]:
    """Fetch privacy/data-policy summaries for every OpenRouter model.

    Returns a mapping of ``model_id`` → ``{endpoints_count, training_endpoints,
    retains_prompts_endpoints, zdr_endpoints, max_retention_days}`` or
    ``None`` when the lookup failed for that specific model. Never
    raises — errors are swallowed per-model so one flaky lookup
    doesn't black out the whole catalog refresh.
    """
    if not model_ids:
        return {}

    sem = asyncio.Semaphore(_OPENROUTER_ENDPOINTS_CONCURRENCY)

    async def _one(model_id: str) -> tuple[str, dict[str, Any] | None]:
        async with sem:
            try:
                resp = await client.get(
                    f"{base_url}/models/{model_id}/endpoints",
                    headers=headers,
                    timeout=_OPENROUTER_ENDPOINTS_TIMEOUT,
                )
                resp.raise_for_status()
            except httpx.HTTPError as e:
                # Soft failure — we just don't show a privacy badge for
                # this model. Don't blow up the catalog refresh.
                logger.debug(
                    "OpenRouter /endpoints lookup failed for %s: %s",
                    model_id,
                    e,
                )
                return model_id, None

            try:
                body = resp.json()
            except ValueError:
                return model_id, None

        data = body.get("data") if isinstance(body, dict) else None
        endpoints = (
            data.get("endpoints") if isinstance(data, dict) else None
        ) or []
        summary = _summarise_endpoint_privacy(endpoints)
        return model_id, summary

    results = await asyncio.gather(
        *(_one(mid) for mid in model_ids),
        return_exceptions=False,
    )
    return {mid: privacy for mid, privacy in results}


def _summarise_endpoint_privacy(
    endpoints: list[Any],
) -> dict[str, Any] | None:
    """Reduce a list of OpenRouter endpoint dicts to a compact summary.

    We count, across all endpoints for a model, how many:

    * allow training on user data (``data_policy.training == true``),
    * retain prompts at all (``data_policy.retains_prompts`` or
      ``retention_days > 0``),
    * qualify as "zero data retention" (neither of the above).

    Plus the worst-case retention window. The frontend derives a
    human badge from these numbers — keeping the interpretation on
    the frontend means we don't have to ship a backend change every
    time we want to phrase a badge differently.
    """
    total = 0
    training = 0
    retains = 0
    zdr = 0
    max_retention: int | None = None

    for e in endpoints:
        if not isinstance(e, dict):
            continue
        total += 1
        policy = e.get("data_policy") or {}
        if not isinstance(policy, dict):
            policy = {}

        is_training = bool(policy.get("training"))
        # Some OR endpoints omit ``retains_prompts`` and only set
        # ``retention_days`` > 0; treat either signal as retention.
        rd = policy.get("retention_days")
        rd_int = int(rd) if isinstance(rd, (int, float)) else None
        is_retaining = bool(
            policy.get("retains_prompts")
            or (rd_int is not None and rd_int > 0)
        )

        if is_training:
            training += 1
        if is_retaining:
            retains += 1
        if not is_training and not is_retaining:
            zdr += 1

        if rd_int is not None and rd_int > 0:
            if max_retention is None or rd_int > max_retention:
                max_retention = rd_int

    if total == 0:
        # ``/endpoints`` returned an empty list — means OR knows the
        # model exists but can't route it to anyone. Distinct from
        # "we didn't fetch" (``None``), so we preserve the zero-count
        # summary and let the frontend render a "No endpoints
        # available" note instead of a privacy badge.
        return {
            "endpoints_count": 0,
            "training_endpoints": 0,
            "retains_prompts_endpoints": 0,
            "zdr_endpoints": 0,
            "max_retention_days": None,
        }

    return {
        "endpoints_count": total,
        "training_endpoints": training,
        "retains_prompts_endpoints": retains,
        "zdr_endpoints": zdr,
        "max_retention_days": max_retention,
    }


def _client_for(provider: ModelProvider) -> AsyncOpenAI:
    """Build an AsyncOpenAI client aimed at ``provider``.

    All supported providers expose an OpenAI-shaped
    ``/chat/completions`` endpoint — the only thing that varies is the
    ``base_url``, auth key, and a small set of per-type headers
    (OpenRouter wants ``HTTP-Referer`` / ``X-Title``; everyone else
    wants nothing).
    """
    if provider.type not in SUPPORTED_PROVIDER_TYPES:
        raise ProviderError(
            f"Unsupported provider type: {provider.type!r}. "
            f"Supported: {sorted(SUPPORTED_PROVIDER_TYPES)}"
        )
    return AsyncOpenAI(
        api_key=_api_key_for(provider),
        base_url=_resolve_base_url(provider),
        default_headers=_headers_for(provider),
        # The SDK default (600 s read, 2 retries) let one stalled upstream
        # hold a turn for about 30 minutes (R-273). ``read`` is the longest
        # silence between bytes, not the whole reply: generous, because a
        # CPU-only local model can take minutes to its first token.
        timeout=_PROVIDER_TIMEOUT,
        max_retries=1,
    )


_PROVIDER_TIMEOUT = httpx.Timeout(connect=10.0, read=300.0, write=60.0, pool=10.0)


def _who_pays(bill_to: uuid.UUID | None) -> uuid.UUID | None:
    """The person a call is recorded against: the one the caller named,
    else the one the request (or job) is for (``billing.usage_context``)."""
    if bill_to is not None:
        return bill_to
    from app.billing.usage_context import payer

    return payer()


async def _fill_ollama_context_windows(
    provider: ModelProvider, rows: list[dict[str, Any]]
) -> None:
    """Fill ``context_window`` for Ollama models, which ``/v1/models``
    doesn't report (R-303): the model's own window from ``/api/show``,
    capped at ``OLLAMA_CONTEXT_LENGTH`` for the Ollama this stack runs —
    that's what a request actually gets. Best effort."""
    import os

    base = _resolve_base_url(provider)
    native = base[:-3] if base.endswith("/v1") else base
    stack_ollama = os.environ.get("OLLAMA_URL", "http://ollama:11434").rstrip("/")
    try:
        configured = int(os.environ.get("OLLAMA_CONTEXT_LENGTH", "") or 0) or None
    except ValueError:
        configured = None
    cap = configured if native.rstrip("/") == stack_ollama else None

    async def _one(client: httpx.AsyncClient, row: dict[str, Any]) -> None:
        try:
            r = await client.post(f"{native}/api/show", json={"model": row["id"]})
            r.raise_for_status()
            info = r.json().get("model_info") or {}
            window = next(
                (int(v) for k, v in info.items() if k.endswith(".context_length") and v),
                None,
            )
        except Exception:  # noqa: BLE001 — unknown stays unknown
            window = None
        if window and cap:
            window = min(window, cap)
        row["context_window"] = window or cap

    async with httpx.AsyncClient(timeout=5.0) as client:
        await asyncio.gather(*(_one(client, r) for r in rows[:50]))


class ModelRouter:
    """Unified streaming interface for chat completions.

    All concrete methods normalise provider-specific errors to `ProviderError`
    and yield plain strings for tokens so downstream code never has to branch
    on provider type.
    """

    async def stream_chat_events(
        self,
        *,
        provider: ModelProvider,
        model_id: str,
        messages: list[ChatMessage] | list[dict[str, Any]],
        system: str | None = None,
        temperature: float = 0.7,
        max_tokens: int | None = None,
        tools: list[dict[str, Any]] | None = None,
        tool_choice: str | dict[str, Any] | None = None,
        include_usage: bool = False,
        reasoning_effort: str | None = None,
        route_by: str | None = None,
        source: str = "other",
        bill_to: uuid.UUID | None = None,
        count_message: bool = False,
        project_id: uuid.UUID | None = None,
        reservation_id: uuid.UUID | None = None,
        person_turn: uuid.UUID | None = None,
    ) -> AsyncGenerator[StreamEvent, None]:
        """Stream a chat completion as structured events, and record it.

        Every chat-style model call in the app comes through here, and this
        is where each one is written to the usage ledger
        (``billing.ledger.record_call``): exactly one row per call that
        reached the provider, whoever the caller is and whether or not it
        looks at usage itself. Callers never record usage on their own.

        * ``source`` — the feature making the call (``billing.ledger.SOURCES``).
        * ``bill_to`` — who pays; defaults to the person the request or job
          is for (``billing.usage_context``).
        * ``count_message`` — True on the first call of a chat turn.
        * ``project_id`` / ``reservation_id`` — for Projects and for calls
          made under a budget hold (``billing.budget``).
        * ``person_turn`` — the person who sent the message this answers
          (see :meth:`_provider_stream`). Only the chat reply passes it.

        The provider is always asked for usage. ``include_usage`` only says
        whether the caller wants to see it: when True, ONE ``UsageEvent`` is
        yielded, after everything else (a provider that repeats a running
        total on several chunks is not counted twice). If the stream is cut
        short before usage arrives (Stop, a dropped connection), the tokens
        are estimated from the length of the text and the row is marked as
        an estimate. A call that failed before the provider sent anything
        is not recorded: nothing was used.

        See :meth:`_provider_stream` for the wire behaviour.
        """
        user_id = _who_pays(bill_to)
        last_usage: UsageEvent | None = None
        out_chars = 0
        started = False
        completed = False

        def _row() -> dict[str, Any] | None:
            if not started and last_usage is None:
                return None
            guessed = last_usage is None or (
                last_usage.prompt_tokens is None and last_usage.completion_tokens is None
            )
            if guessed:
                inp = _approx_tokens(_prompt_chars(messages, system, tools))
                out = _approx_tokens(out_chars)
            else:
                inp = last_usage.prompt_tokens or 0
                out = last_usage.completion_tokens or 0
            return dict(
                user_id=user_id,
                source=source,
                provider_id=getattr(provider, "id", None),
                provider_type=getattr(provider, "type", None),
                model_id=model_id,
                input_tokens=inp,
                output_tokens=out,
                cached_tokens=None if guessed else last_usage.cached_tokens,
                reasoning_tokens=None if guessed else last_usage.reasoning_tokens,
                reported_cost_usd=None if last_usage is None else last_usage.cost_usd,
                tokens_estimated=guessed,
                count_message=count_message,
                project_id=project_id,
                reservation_id=reservation_id,
            )

        from app.billing import ledger

        inner = self._provider_stream(
            provider=provider,
            model_id=model_id,
            messages=messages,
            system=system,
            temperature=temperature,
            max_tokens=max_tokens,
            tools=tools,
            tool_choice=tool_choice,
            include_usage=True,
            reasoning_effort=reasoning_effort,
            route_by=route_by,
            person_turn=person_turn,
        )
        try:
            async for ev in inner:
                if isinstance(ev, UsageEvent):
                    last_usage = ev
                    continue
                started = True
                if isinstance(ev, (TextDelta, ReasoningDelta)):
                    out_chars += len(ev.text or "")
                elif isinstance(ev, ToolCallDelta):
                    out_chars += len(ev.name or "") + len(ev.arguments or "")
                yield ev
            completed = True
        finally:
            if not completed:
                # Stopped, dropped or failed part-way: we may be inside a
                # cancellation, so don't wait on the database here.
                row = _row()
                if row is not None:
                    ledger.record_call_soon(**row)
                # Hang up on the provider now rather than when the garbage
                # collector gets round to it.
                try:
                    await inner.aclose()
                except BaseException:  # noqa: BLE001 — already on the way out
                    pass
        row = _row()
        if row is not None:
            # Shielded: a Stop or a timeout landing during this write must
            # not lose the row for a call that ran to its end.
            await ledger.record_call_to_the_end(**row)
        if include_usage and last_usage is not None:
            yield last_usage

    async def _provider_stream(
        self,
        *,
        provider: ModelProvider,
        model_id: str,
        messages: list[ChatMessage] | list[dict[str, Any]],
        system: str | None = None,
        temperature: float = 0.7,
        max_tokens: int | None = None,
        tools: list[dict[str, Any]] | None = None,
        tool_choice: str | dict[str, Any] | None = None,
        include_usage: bool = False,
        reasoning_effort: str | None = None,
        route_by: str | None = None,
        person_turn: uuid.UUID | None = None,
    ) -> AsyncGenerator[StreamEvent, None]:
        """The provider call itself: one streamed chat completion.

        Not called directly by features: :meth:`stream_chat_events` wraps it
        and records the usage.

        This is the modern entrypoint that the chat router uses to drive
        the tool-calling loop. Unlike :meth:`stream_chat`, it surfaces
        ``ToolCallDelta`` and ``FinishEvent`` so the caller can detect a
        ``finish_reason == "tool_calls"`` mid-stream, dispatch the tools,
        and then re-enter with the same ``messages`` list extended by an
        ``assistant`` row carrying the tool calls and one ``tool`` row
        per result.

        ``messages`` accepts either ``ChatMessage`` instances (which are
        serialised via ``to_openai()``) **or** raw OpenAI-shaped dicts.
        The dict path exists so the tool loop can append the
        provider-native ``{"role": "assistant", "tool_calls": [...]}`` /
        ``{"role": "tool", "tool_call_id": ..., "content": ...}`` rows
        without round-tripping them through the typed dataclass — those
        shapes have no first-class representation today.

        ``tools`` is the OpenAI-format list:
        ``[{"type": "function", "function": {"name", "description",
        "parameters": <jsonschema>}}, ...]``. Pass ``None`` when no tools
        are enabled and the provider treats it as a plain text turn.

        ``person_turn`` is the person who started this turn themselves, by
        sending a message. **Only the chat reply passes it.** It matters to
        one kind of provider: the models on a person's own computer
        (``app/computer_models``) answer nothing else, so every background
        caller, which has no person to name, is refused there.
        """
        if provider.type == "computer":
            from app.computer_models import core as computer_core

            async with contextlib.aclosing(
                computer_core.stream(
                    provider=provider,
                    model_id=model_id,
                    messages=messages,
                    system=system,
                    reasoning_effort=reasoning_effort,
                    person_turn=person_turn,
                    tools=tools,
                )
            ) as answer:
                async for ev in answer:
                    if include_usage or not isinstance(ev, UsageEvent):
                        yield ev
            return
        client = _client_for(provider)

        # Effort is applied only via the provider's native reasoning knob
        # (below). Models without a native knob never reach here with an
        # effort set — the UI only offers the Effort control on
        # reasoning-capable models — but we still gate the native branches
        # on this flag as defence-in-depth against a stale request.
        native_reasoning = _model_reasoning_support(provider, model_id)

        payload_messages: list[dict[str, Any]] = []
        if system:
            payload_messages.append({"role": "system", "content": system})
        for m in messages:
            if isinstance(m, ChatMessage):
                payload_messages.append(m.to_openai())
            else:
                payload_messages.append(m)

        # ``reasoning_content`` is required on thinking-mode tool-call turns
        # for DeepSeek (the API 400s with "must be passed back" without it)
        # and at-best ignored / at-worst rejected by every other model's
        # strict schema validator. DeepSeek reaches us via the direct
        # ``deepseek`` provider AND through OpenRouter / openai_compatible
        # proxies (ids like ``deepseek/deepseek-r1``), so gate on the
        # *model*, not the provider type — otherwise an OpenRouter-hosted
        # DeepSeek turn loses its reasoning and the API rejects the follow-up.
        keeps_reasoning = (
            provider.type == "deepseek" or "deepseek" in model_id.lower()
        )
        if not keeps_reasoning:
            for msg in payload_messages:
                msg.pop("reasoning_content", None)

        create_kwargs: dict[str, Any] = dict(
            model=model_id,
            messages=payload_messages,
            temperature=temperature,
            stream=True,
        )
        # Only pin an output cap when the caller asked for one. Sending
        # ``max_tokens=null`` trips some OpenAI-compat layers, and when
        # it's omitted entirely the model writes until it naturally
        # stops or hits the context window — which is what we want so
        # long replies stop getting truncated mid-sentence.
        if max_tokens is not None:
            create_kwargs["max_tokens"] = max_tokens
        # Gate tools on native support. A model with no native function-calling
        # can't run tools cleanly — OpenRouter fakes it via prompting and leaks
        # the tool-call markup into the reply — so don't offer tools we KNOW it
        # can't use. Unknown (stale catalog) → leave as-is and lean on the
        # sanitizer. ``None`` here also skips the require_parameters tightening.
        tool_support = _model_tool_support(provider, model_id)
        if tools and tool_support is False:
            logger.info(
                "Dropping tools for %s/%s — no native function-calling support",
                provider.type,
                model_id,
            )
            tools = None
        if tools:
            create_kwargs["tools"] = tools
            if tool_choice is not None:
                create_kwargs["tool_choice"] = tool_choice
        if include_usage:
            create_kwargs["stream_options"] = {"include_usage": True}

        # Direct OpenAI: ``max_tokens`` is deprecated in favour of
        # ``max_completion_tokens``, and the reasoning families (o-series,
        # gpt-5) reject both ``max_tokens`` and any non-default
        # ``temperature`` with a 400 — so every chat with them failed (R-256).
        if provider.type == "openai":
            if "max_tokens" in create_kwargs:
                create_kwargs["max_completion_tokens"] = create_kwargs.pop("max_tokens")
            if _detect_reasoning_by_id("openai", model_id):
                create_kwargs.pop("temperature", None)

        # Direct Anthropic: Claude 4.7 and later (Opus 4.7/4.8/5/5.5, Sonnet
        # 5/5.5, Haiku 5.5, Fable) reject ``temperature`` / ``top_p`` /
        # ``top_k`` with a 400 ("`temperature` is deprecated for this
        # model"), and from API version 2026-10-21 every model does. So it's
        # never sent; an older Claude samples at its default (temperature 1).
        if provider.type == "anthropic":
            for key in ("temperature", "top_p", "top_k"):
                create_kwargs.pop(key, None)
        # The same Claude models through OpenRouter: with
        # ``require_parameters`` (below) OpenRouter won't route a
        # ``temperature`` to an endpoint that can't take it, so the request
        # 404s ("No endpoints found that can handle the requested
        # parameters"). Go by the catalog's ``supported_parameters`` when we
        # have it, else assume Claude rejects sampling params.
        elif provider.type == "openrouter" and not _model_takes_temperature(provider, model_id):
            for key in ("temperature", "top_p", "top_k"):
                create_kwargs.pop(key, None)

        # DeepSeek-specific request shaping. ``thinking`` and
        # ``reasoning_effort`` are non-OpenAI fields that the DeepSeek
        # API merges into ``/chat/completions``; the OpenAI SDK passes
        # them through verbatim when we drop them into ``extra_body``.
        # We only attach them when the active provider is DeepSeek so
        # other upstreams can't 400 on unknown params. ``None`` means
        # "let DeepSeek's own default kick in" (currently: thinking
        # enabled, medium effort on V4); ``"off"`` disables thinking
        # explicitly; ``"low"``/``"medium"``/``"high"`` enable it at
        # the matching effort.
        if provider.type == "deepseek" and reasoning_effort is not None:
            if reasoning_effort == "off":
                create_kwargs["extra_body"] = {
                    "thinking": {"type": "disabled"}
                }
            elif reasoning_effort in {"low", "medium", "high"}:
                create_kwargs["extra_body"] = {
                    "thinking": {"type": "enabled"},
                    "reasoning_effort": reasoning_effort,
                }
            # Any other value (a stale Redis context written before
            # this code shipped, say) is treated as "no override" and
            # silently dropped — better to fall back to the provider
            # default than to fail the stream on a typo.
        elif (
            native_reasoning
            and provider.type == "openrouter"
            and reasoning_effort is not None
        ):
            # OpenRouter's unified ``reasoning`` param spans every reasoning
            # model it routes (OpenAI/Anthropic/Gemini/DeepSeek), so one
            # mapping covers them all. ``off`` disables the thinking pass.
            if reasoning_effort == "off":
                # OpenRouter's documented way to turn thinking off.
                create_kwargs["extra_body"] = {"reasoning": {"effort": "none"}}
            elif reasoning_effort in {"low", "medium", "high"}:
                create_kwargs["extra_body"] = {
                    "reasoning": {"effort": reasoning_effort}
                }
        elif (
            native_reasoning
            and provider.type == "openai"
            and reasoning_effort in {"low", "medium", "high"}
        ):
            # Direct OpenAI reasoning models take a first-class
            # ``reasoning_effort`` param (o-series / gpt-5 thinking).
            create_kwargs["reasoning_effort"] = reasoning_effort
        elif (
            native_reasoning
            and provider.type == "gemini"
            and reasoning_effort in {"low", "medium", "high"}
        ):
            # Gemini's OpenAI-compatible endpoint takes ``reasoning_effort``
            # too (ai.google.dev/gemini-api/docs/openai). "off" isn't sent:
            # most Gemini models can't turn thinking off.
            create_kwargs["reasoning_effort"] = reasoning_effort
        # Native reasoning models on providers we don't have a param for
        # just use their built-in default; non-native models were already
        # handled via the system-prompt directive above.

        # OpenRouter routes each model across several underlying endpoints, and
        # some don't parse tool calls into structured ``tool_calls`` — they leak
        # the markup into content (intermittent, even on tool-capable models —
        # the DeepSeek-v4 "<|DSML|…>" leak). ``require_parameters`` forces
        # routing to endpoints that support every requested param (incl.
        # ``tools``), killing those leaks at the source. Gated on *known* tool
        # support so a stale-catalog non-tool model can't hit an unroutable
        # request. Merged so it doesn't clobber the ``reasoning`` extra_body.
        if provider.type == "openrouter" and tools and tool_support is True:
            eb = create_kwargs.setdefault("extra_body", {})
            if isinstance(eb, dict):
                eb.setdefault("provider", {})["require_parameters"] = True

        # ``route_by="speed"``: OpenRouter serves one model from several hosts
        # and by default picks the cheapest, which can write at a fifth of the
        # speed of the fastest. Asked for speed, it picks by measured tokens a
        # second instead (Projects: a builder's whole job is waiting on this).
        # The cost stays right either way: OpenRouter reports what it charged.
        if provider.type == "openrouter" and route_by == "speed":
            eb = create_kwargs.setdefault("extra_body", {})
            if isinstance(eb, dict):
                eb.setdefault("provider", {})["sort"] = "throughput"

        try:
            stream = await client.chat.completions.create(**create_kwargs)
        except OpenAIError as e:
            raise ProviderError(
                f"Upstream error starting stream: {e}", **_openai_error_meta(e)
            ) from e
        except httpx.HTTPError as e:
            raise ProviderError(_transport_error_message(e)) from e

        try:
            async for chunk in stream:
                # The final usage chunk on OpenAI/OpenRouter has an empty
                # `choices` list but carries `usage`. Capture it before
                # skipping the chunk so usage isn't lost when no choices
                # accompany it.
                if include_usage:
                    usage = getattr(chunk, "usage", None)
                    if usage is not None:
                        yield _usage_event(usage)
                if not chunk.choices:
                    continue
                choice = chunk.choices[0]
                delta = choice.delta

                # Text deltas — the bread-and-butter case.
                token = getattr(delta, "content", None)
                if token:
                    yield TextDelta(text=token)

                # DeepSeek thinking-mode chain-of-thought stream. The
                # OpenAI SDK surfaces unknown delta fields as plain
                # attributes (model_dump-friendly), so ``reasoning_content``
                # comes through transparently. We emit it as a separate
                # event so the chat router can accumulate + persist it
                # without conflating it with the user-visible content
                # buffer. Other providers never emit this field so the
                # ``getattr`` returns None and the branch is a no-op.
                # DeepSeek's native field is ``reasoning_content``; OpenRouter
                # (and some openai-compat proxies) normalise the same channel
                # to ``reasoning``. Read both so thinking text is captured —
                # and so it can be replayed on DeepSeek tool-call follow-ups
                # instead of being silently lost on the OpenRouter path.
                reasoning_token = getattr(
                    delta, "reasoning_content", None
                ) or getattr(delta, "reasoning", None)
                if reasoning_token:
                    yield ReasoningDelta(text=reasoning_token)

                # Tool-call deltas — multiple per stream, indexed.
                tool_calls = getattr(delta, "tool_calls", None) or []
                for tc in tool_calls:
                    fn = getattr(tc, "function", None)
                    yield ToolCallDelta(
                        index=getattr(tc, "index", 0) or 0,
                        id=getattr(tc, "id", None),
                        name=getattr(fn, "name", None) if fn else None,
                        arguments=getattr(fn, "arguments", None) if fn else None,
                    )

                # End-of-turn marker. Yielded once per choice with a
                # finish_reason; intermediate chunks have ``None`` here.
                finish_reason = getattr(choice, "finish_reason", None)
                if finish_reason is not None:
                    yield FinishEvent(reason=finish_reason)
        except OpenAIError as e:
            raise ProviderError(
                f"Upstream error during stream: {e}", **_openai_error_meta(e)
            ) from e
        except httpx.HTTPError as e:
            # The SDK iterates the response body unwrapped, so a read
            # timeout or a connection the upstream dropped arrives as a raw
            # httpx error that nothing downstream caught: the partial
            # reply vanished with no error at all (R-255).
            raise ProviderError(_transport_error_message(e)) from e
        finally:
            await client.close()

    async def stream_chat(
        self,
        *,
        provider: ModelProvider,
        model_id: str,
        messages: list[ChatMessage],
        system: str | None = None,
        temperature: float = 0.7,
        max_tokens: int | None = 4096,
        usage_out: dict[str, Any] | None = None,
        reasoning_effort: str | None = None,
        source: str = "other",
        bill_to: uuid.UUID | None = None,
        project_id: uuid.UUID | None = None,
    ) -> AsyncGenerator[str, None]:
        """Yield content tokens from the provider's streaming endpoint.

        Utility calls (titles, memory, captions, compaction, Ask…) are
        recorded in the usage ledger by :meth:`stream_chat_events`, under
        ``source``, against ``bill_to`` or (by default) the user the
        request is for — see ``app.billing.usage_context``.

        Backwards-compatible wrapper around :meth:`stream_chat_events` so
        the titler / search distiller keep their text-only
        contract. New code that needs tool calls or richer events should
        use ``stream_chat_events`` directly.

        ``reasoning_effort`` is forwarded to the DeepSeek thinking knobs
        (ignored for every other provider, see ``stream_chat_events``).
        Pass ``"off"`` for short utility calls like title generation so a
        thinking-capable model doesn't burn the whole budget reasoning
        about a two-word label.
        """
        async for ev in self.stream_chat_events(
            provider=provider,
            model_id=model_id,
            messages=messages,
            system=system,
            temperature=temperature,
            max_tokens=max_tokens,
            include_usage=True,
            reasoning_effort=reasoning_effort,
            source=source,
            bill_to=bill_to,
            project_id=project_id,
        ):
            if isinstance(ev, TextDelta):
                yield ev.text
            elif isinstance(ev, UsageEvent):
                if usage_out is not None:
                    if ev.prompt_tokens is not None:
                        usage_out["prompt_tokens"] = ev.prompt_tokens
                    if ev.completion_tokens is not None:
                        usage_out["completion_tokens"] = ev.completion_tokens
                    if ev.total_tokens is not None:
                        usage_out["total_tokens"] = ev.total_tokens
                    if ev.cost_usd is not None:
                        usage_out["cost_usd"] = ev.cost_usd
            # ToolCallDelta / FinishEvent are intentionally swallowed:
            # legacy callers don't pass tools and don't care about the
            # finish reason. If a misconfigured provider ever emits a
            # tool_calls delta on a no-tools request, the partial output
            # is harmless to discard.

    async def generate_image(
        self,
        *,
        provider: ModelProvider,
        model_id: str,
        prompt: str,
        source_image: tuple[bytes, str] | None = None,
        modalities: list[str] | None = None,
        use_images_api: bool = False,
        timeout: float = 120.0,
        bill_to: uuid.UUID | None = None,
        project_id: uuid.UUID | None = None,
    ) -> "GeneratedImage":
        """Generate (or edit) an image, and record it in the usage ledger
        (one row, source ``image``; the cost is the provider's own figure
        when it sends one, otherwise an estimate or "unknown" like any
        other call). See :meth:`_generate_image_raw`."""
        result = await self._generate_image_raw(
            provider=provider,
            model_id=model_id,
            prompt=prompt,
            source_image=source_image,
            modalities=modalities,
            use_images_api=use_images_api,
            timeout=timeout,
        )
        from app.billing import ledger

        await ledger.record_call_to_the_end(
            user_id=_who_pays(bill_to),
            source="image",
            provider_id=getattr(provider, "id", None),
            provider_type=getattr(provider, "type", None),
            model_id=model_id,
            input_tokens=result.prompt_tokens,
            output_tokens=result.completion_tokens,
            reported_cost_usd=result.cost_usd,
            quantity=1,
            unit="images",
            project_id=project_id,
        )
        return result

    async def _generate_image_raw(
        self,
        *,
        provider: ModelProvider,
        model_id: str,
        prompt: str,
        source_image: tuple[bytes, str] | None = None,
        modalities: list[str] | None = None,
        use_images_api: bool = False,
        timeout: float = 120.0,
    ) -> "GeneratedImage":
        """Generate (or edit) an image via OpenRouter's image-capable models.

        Two wire paths, selected by ``use_images_api``:

        * **False (default)** — dual-output models (Gemini Image,
          ``gpt-5.4-image-2``) that emit image *and* text run through
          ``/chat/completions`` with a ``modalities`` field; the image
          comes back on ``message.images``.
        * **True** — dedicated image-*only* generators
          (``openai/gpt-image-2``, ``gpt-image-1``) are **rejected** by
          ``/chat/completions`` (404 "use the /images endpoint"), so they
          go through OpenRouter's Unified Image API at ``/images`` and the
          image comes back base64-encoded on ``data[].b64_json``.

        Bypasses the OpenAI SDK on purpose (chat path): image generation
        uses two OpenAI-incompatible fields — a top-level ``modalities``
        request parameter and an ``images`` array on the response — which
        the SDK silently strips, so we hit the HTTP API directly.

        Raises :class:`ProviderError` for network failures, non-2xx
        responses, or a 200 that contained no image.
        """
        if provider.type != "openrouter":
            raise ProviderError(
                "Image generation is only available through OpenRouter "
                "today. Switch to an OpenRouter-backed model to use the "
                "generate_image tool."
            )

        api_key = _api_key_for(provider)
        base = _resolve_base_url(provider)
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            **OPENROUTER_HEADERS,
        }

        # Image-only generators reject /chat/completions — route them to
        # OpenRouter's Unified Image API instead.
        if use_images_api:
            return await self._generate_image_via_images_api(
                base=base,
                headers=headers,
                model_id=model_id,
                prompt=prompt,
                source_image=source_image,
                timeout=timeout,
            )

        url = f"{base}/chat/completions"

        # Build the user message content. Pure-prompt → string content;
        # editing → array with the image first then the instruction
        # (the order most multi-modal models seem to prefer).
        content: str | list[dict[str, Any]]
        if source_image is None:
            content = prompt
        else:
            img_bytes, img_mime = source_image
            data_url = _bytes_to_data_url(img_bytes, img_mime)
            content = [
                {"type": "image_url", "image_url": {"url": data_url}},
                {"type": "text", "text": prompt},
            ]

        payload: dict[str, Any] = {
            "model": model_id,
            "messages": [{"role": "user", "content": content}],
            "modalities": modalities or ["image", "text"],
        }

        async with httpx.AsyncClient(timeout=timeout) as client:
            try:
                resp = await client.post(url, headers=headers, json=payload)
            except httpx.HTTPError as e:
                raise ProviderError(f"Network error generating image: {e}") from e

        if resp.status_code >= 400:
            # Try to surface the upstream error message — OpenRouter is
            # usually descriptive ("model does not support image
            # output", "insufficient credits", etc.).
            detail = resp.text[:400]
            try:
                body = resp.json()
                if isinstance(body, dict):
                    err = body.get("error")
                    if isinstance(err, dict) and err.get("message"):
                        detail = str(err["message"])
                    elif isinstance(err, str):
                        detail = err
            except ValueError:
                pass
            raise ProviderError(
                f"Image generation failed (HTTP {resp.status_code}): {detail}"
            )

        try:
            body = resp.json()
        except ValueError as e:
            raise ProviderError(f"Image generation returned non-JSON body: {e}") from e

        choices = body.get("choices") or []
        if not choices:
            raise ProviderError("Image generation returned no choices")
        message = choices[0].get("message") or {}
        images = message.get("images") or []
        if not images:
            # The model accepted the request but returned text only.
            # Surface the assistant's text so the caller can pass it
            # back as a tool error for the model to react to.
            text = message.get("content") or ""
            raise ProviderError(
                "Model returned no image. "
                f"Assistant said: {text!r}" if text else
                "Model returned no image."
            )

        first = images[0]
        url_field = (first.get("image_url") or {}).get("url")
        if not isinstance(url_field, str) or not url_field.startswith("data:"):
            raise ProviderError(
                "Model returned an image without an inline data URL"
            )
        try:
            img_bytes, img_mime = _data_url_to_bytes(url_field)
        except ValueError as e:
            raise ProviderError(f"Could not decode generated image: {e}") from e

        usage = body.get("usage") or {}
        return GeneratedImage(
            content=img_bytes,
            mime_type=img_mime,
            caption=message.get("content") or None,
            prompt_tokens=_safe_int(usage.get("prompt_tokens")),
            completion_tokens=_safe_int(usage.get("completion_tokens")),
            total_tokens=_safe_int(usage.get("total_tokens")),
            cost_usd=_safe_float(usage.get("cost")),
        )

    async def _generate_image_via_images_api(
        self,
        *,
        base: str,
        headers: dict[str, str],
        model_id: str,
        prompt: str,
        source_image: tuple[bytes, str] | None,
        timeout: float,
    ) -> "GeneratedImage":
        """Call OpenRouter's Unified Image API for image-only models.

        ``POST {base}/images`` with ``{model, prompt}`` (plus
        ``input_references`` for edits). The image comes back
        base64-encoded on ``data[0].b64_json`` with a ``media_type``.
        """
        url = f"{base}/images"
        payload: dict[str, Any] = {"model": model_id, "prompt": prompt}
        if source_image is not None:
            img_bytes, img_mime = source_image
            data_url = _bytes_to_data_url(img_bytes, img_mime)
            payload["input_references"] = [
                {"type": "image_url", "image_url": {"url": data_url}}
            ]

        async with httpx.AsyncClient(timeout=timeout) as client:
            try:
                resp = await client.post(url, headers=headers, json=payload)
            except httpx.HTTPError as e:
                raise ProviderError(f"Network error generating image: {e}") from e

        if resp.status_code >= 400:
            detail = resp.text[:400]
            try:
                body = resp.json()
                if isinstance(body, dict):
                    err = body.get("error")
                    if isinstance(err, dict) and err.get("message"):
                        detail = str(err["message"])
                    elif isinstance(err, str):
                        detail = err
            except ValueError:
                pass
            raise ProviderError(
                f"Image generation failed (HTTP {resp.status_code}): {detail}"
            )

        try:
            body = resp.json()
        except ValueError as e:
            raise ProviderError(
                f"Image generation returned non-JSON body: {e}"
            ) from e

        data = body.get("data") or []
        if not data or not isinstance(data[0], dict):
            raise ProviderError("Image generation returned no image data")
        first = data[0]
        b64 = first.get("b64_json")
        if not isinstance(b64, str) or not b64:
            raise ProviderError(
                "Image generation returned an entry without b64_json bytes"
            )
        try:
            img_bytes = base64.b64decode(b64)
        except (binascii.Error, ValueError) as e:
            raise ProviderError(f"Could not decode generated image: {e}") from e

        usage = body.get("usage") or {}
        return GeneratedImage(
            content=img_bytes,
            mime_type=first.get("media_type") or "image/png",
            caption=None,
            prompt_tokens=_safe_int(usage.get("prompt_tokens")),
            completion_tokens=_safe_int(usage.get("completion_tokens")),
            total_tokens=_safe_int(usage.get("total_tokens")),
            cost_usd=_safe_float(usage.get("cost")),
        )

    async def list_models(self, provider: ModelProvider) -> list[dict[str, Any]]:
        """Fetch the live model catalog for a provider.

        Dispatches per-type: OpenRouter keeps its bespoke endpoint for
        the rich modality / pricing metadata; Anthropic uses its native
        ``/v1/models`` with ``x-api-key`` auth; everyone else fetches
        the OpenAI-compat ``/models`` list (works for OpenAI, Gemini,
        Ollama, and any generic ``openai_compatible`` server).
        """
        if provider.type == "openrouter":
            return await self._list_models_openrouter(provider)
        if provider.type == "anthropic":
            return await self._list_models_anthropic(provider)
        if provider.type in {
            "openai",
            "gemini",
            "ollama",
            "openai_compatible",
            # DeepSeek's ``GET /models`` returns the standard
            # ``{"data": [{"id": ...}]}`` shape used by everyone else.
            "deepseek",
            # Atlas Cloud is OpenAI-compatible incl. its ``/models`` list.
            "atlascloud",
        }:
            return await self._list_models_openai_compat(provider)
        raise ProviderError(
            f"list_models not implemented for {provider.type!r}"
        )

    async def _list_models_openrouter(
        self, provider: ModelProvider
    ) -> list[dict[str, Any]]:
        api_key = _api_key_for(provider)
        base = _resolve_base_url(provider)
        list_url = f"{base}/models"
        headers = {"Authorization": f"Bearer {api_key}", **OPENROUTER_HEADERS}

        async with httpx.AsyncClient(timeout=15.0) as client:
            try:
                resp = await client.get(list_url, headers=headers)
                resp.raise_for_status()
            except httpx.HTTPError as e:
                raise ProviderError(f"Failed to fetch model list: {e}") from e

            raw_models = [
                m
                for m in (resp.json().get("data", []) or [])
                if isinstance(m, dict) and "id" in m
            ]

            # Image-*only* generators (``openai/gpt-image-2``,
            # ``gpt-image-1``, some Flux) are omitted from the default
            # ``/models`` chat catalog — OpenRouter only returns them
            # under the ``output_modalities=image`` slice. Fetch that
            # slice too and merge any ids we don't already have, so
            # dedicated image models are pickable in Settings, This Promptly, Models →
            # Defaults. Best-effort: a failure here must not sink the
            # whole catalog refresh (the chat models already fetched are
            # far more important than the handful of image-only ones).
            try:
                img_resp = await client.get(
                    list_url,
                    headers=headers,
                    params={"output_modalities": "image"},
                )
                img_resp.raise_for_status()
                seen_ids = {m["id"] for m in raw_models}
                for m in (img_resp.json().get("data", []) or []):
                    if (
                        isinstance(m, dict)
                        and m.get("id")
                        and m["id"] not in seen_ids
                    ):
                        raw_models.append(m)
                        seen_ids.add(m["id"])
            except httpx.HTTPError as e:
                logger.info("image-only model slice fetch failed: %s", e)

            # Fan out per-model endpoint metadata in parallel so we can
            # surface privacy/data-policy badges in the model picker.
            # The ``/endpoints`` API is free (metadata only, no tokens)
            # but it's one request per model — cap concurrency so an OR
            # outage can't knock us over and a refresh stays snappy for
            # catalogs of 300+ models.
            privacy_by_id = await _fetch_openrouter_privacy_bulk(
                client=client,
                base_url=base,
                headers=headers,
                model_ids=[m["id"] for m in raw_models],
            )

        out: list[dict[str, Any]] = []
        for m in raw_models:
            entry: dict[str, Any] = {
                "id": m["id"],
                "display_name": m.get("name") or m["id"],
                "context_window": m.get("context_length"),
                # The most it may write in one reply, as OpenRouter reports it
                # (None when it doesn't). Projects sizes its replies from this.
                "max_output_tokens": _own_output_limit((m.get("top_provider") or {}).get("max_completion_tokens") if isinstance(m.get("top_provider"), dict) else None),
                "pricing": _coerce_pricing(m.get("pricing")),
                "description": m.get("description"),
                "supports_vision": _detect_vision(m),
                "supports_image_output": _detect_image_output(m),
                # Image-only generators need ``modalities: ["image"]`` at
                # call time — see generate_image._modalities_for.
                "image_only": _detect_image_only(m),
                "supports_native_reasoning": _detect_reasoning(m),
                # Whether this model exposes native function-calling. Models
                # without it can't do tools cleanly — OpenRouter fakes it via
                # prompting, which leaks the tool-call markup into content — so
                # the chat path drops tools for them (see _model_tool_support).
                "supports_tools": "tools" in (m.get("supported_parameters") or []),
                # Claude 4.7+ rejects ``temperature``; sending it to a model
                # that can't take it makes OpenRouter's routing fail.
                **(
                    {"supports_temperature": "temperature" in m["supported_parameters"]}
                    if isinstance(m.get("supported_parameters"), list)
                    else {}
                ),
            }
            # Only include the privacy key when we actually fetched
            # endpoint data — an explicit ``null`` would look like
            # "fetch worked but no info", when really we never asked.
            pv = privacy_by_id.get(m["id"])
            if pv is not None:
                entry["privacy"] = pv
            out.append(entry)
        return out

    async def _list_models_openai_compat(
        self, provider: ModelProvider
    ) -> list[dict[str, Any]]:
        """Fetch ``/models`` from any OpenAI-compatible endpoint.

        Used for OpenAI, Gemini, Ollama, and the generic
        ``openai_compatible`` type. Context window + pricing aren't
        exposed in the shared shape, so we fall back to id-based
        heuristics for vision detection and leave the numeric fields
        blank.
        """
        api_key = _api_key_for(provider)
        url = f"{_resolve_base_url(provider)}/models"
        headers = {"Authorization": f"Bearer {api_key}"}

        async with httpx.AsyncClient(timeout=15.0) as client:
            try:
                resp = await client.get(url, headers=headers)
                resp.raise_for_status()
            except httpx.HTTPError as e:
                raise ProviderError(f"Failed to fetch model list: {e}") from e

        try:
            body = resp.json()
        except ValueError as e:
            raise ProviderError(f"Model list returned non-JSON: {e}") from e

        data = body.get("data") if isinstance(body, dict) else None
        if not isinstance(data, list):
            raise ProviderError("Model list response missing 'data' array")

        out: list[dict[str, Any]] = []
        for m in data:
            if not isinstance(m, dict):
                continue
            model_id = m.get("id")
            if not isinstance(model_id, str):
                continue
            out.append(
                {
                    "id": model_id,
                    "display_name": (
                        m.get("display_name")
                        or m.get("name")
                        or model_id
                    ),
                    "context_window": m.get("context_length")
                    or m.get("context_window"),
                    "max_output_tokens": _own_output_limit(m.get("max_output_tokens") or m.get("max_completion_tokens")),
                    "pricing": _coerce_pricing(m.get("pricing")),
                    "description": m.get("description"),
                    "supports_vision": _detect_vision_by_id(
                        provider.type, model_id
                    ),
                    # Image *output* only wires up via OpenRouter today.
                    "supports_image_output": False,
                    "supports_native_reasoning": _detect_reasoning_by_id(
                        provider.type, model_id
                    ),
                }
            )
        # Ollama hasn't historically sorted its catalog; sort by id for
        # a deterministic display order in the admin UI.
        if provider.type == "ollama":
            out.sort(key=lambda r: r["id"])
            await _fill_ollama_context_windows(provider, out)
        return out

    async def _list_models_anthropic(
        self, provider: ModelProvider
    ) -> list[dict[str, Any]]:
        """Fetch Anthropic's catalog via its native API.

        The OpenAI-compat layer doesn't mirror ``/models``, so we hit
        ``/v1/models`` directly with ``x-api-key`` + ``anthropic-version``
        headers. Response shape:
        ``{"data": [{"type": "model", "id": "...", "display_name": "..."}]}``.
        """
        api_key = _api_key_for(provider)
        base = _resolve_base_url(provider)
        url = f"{base}/models"
        headers = {
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
        }

        # Paged: the endpoint returns 20 per page by default, so the catalog
        # used to stop at the first 20 models (R-277).
        data: list[Any] = []
        after: str | None = None
        async with httpx.AsyncClient(timeout=15.0) as client:
            for _ in range(20):
                params: dict[str, Any] = {"limit": 1000}
                if after:
                    params["after_id"] = after
                try:
                    resp = await client.get(url, headers=headers, params=params)
                    resp.raise_for_status()
                except httpx.HTTPError as e:
                    raise ProviderError(f"Failed to fetch model list: {e}") from e
                try:
                    body = resp.json()
                except ValueError as e:
                    raise ProviderError(f"Model list returned non-JSON: {e}") from e
                page = body.get("data") if isinstance(body, dict) else None
                if not isinstance(page, list):
                    raise ProviderError("Model list response missing 'data' array")
                data.extend(page)
                after = body.get("last_id") if body.get("has_more") else None
                if not after:
                    break

        out: list[dict[str, Any]] = []
        for m in data:
            if not isinstance(m, dict):
                continue
            model_id = m.get("id")
            if not isinstance(model_id, str):
                continue
            out.append(
                {
                    "id": model_id,
                    "display_name": m.get("display_name") or model_id,
                    # The API's own figure when it gives one.
                    "context_window": (
                        m.get("max_input_tokens")
                        if isinstance(m.get("max_input_tokens"), int)
                        else _known_context_window("anthropic", model_id)
                    ),
                    # Likewise, only if the API's model list gives it.
                    "max_output_tokens": _own_output_limit(m.get("max_tokens")),
                    "pricing": None,
                    "description": None,
                    "supports_vision": _detect_vision_by_id(
                        "anthropic", model_id
                    ),
                    "supports_image_output": False,
                    "supports_native_reasoning": _detect_reasoning_by_id(
                        "anthropic", model_id
                    ),
                }
            )
        return out

    async def test_connection(self, provider: ModelProvider) -> dict[str, Any]:
        """Validate the provider's credentials.

        * OpenRouter uses its authenticated ``/auth/key`` probe so an
          invalid key returns a definitive 401 (the public ``/models``
          endpoint would cheerfully accept garbage).
        * Every other provider is validated by fetching the model list,
          since that endpoint requires auth across OpenAI / Anthropic /
          Gemini and is the cheapest read Ollama answers for.
        """
        try:
            _api_key_for(provider)  # surface key/decrypt errors up-front
        except ProviderError as e:
            return {"ok": False, "error": str(e)}

        if provider.type == "openrouter":
            return await self._test_connection_openrouter(provider)

        try:
            models = await self.list_models(provider)
        except ProviderError as e:
            msg = str(e)
            # Map common 401s to a nicer message so the admin card
            # shows "Invalid API key" instead of a raw HTTPError dump.
            if "401" in msg or "Unauthorized" in msg:
                return {"ok": False, "error": "Invalid API key"}
            return {"ok": False, "error": msg}
        return {"ok": True, "model_count": len(models)}

    async def _test_connection_openrouter(
        self, provider: ModelProvider
    ) -> dict[str, Any]:
        api_key = _api_key_for(provider)
        url = f"{_resolve_base_url(provider)}/auth/key"
        headers = {"Authorization": f"Bearer {api_key}", **OPENROUTER_HEADERS}

        async with httpx.AsyncClient(timeout=10.0) as client:
            try:
                resp = await client.get(url, headers=headers)
            except httpx.HTTPError as e:
                return {"ok": False, "error": f"Network error: {e}"}

        if resp.status_code == 401:
            return {"ok": False, "error": "Invalid API key"}
        if resp.status_code >= 400:
            return {"ok": False, "error": f"HTTP {resp.status_code}: {resp.text[:200]}"}

        # Count the catalog with one plain /models read. The full refresh
        # (300+ per-model /endpoints privacy calls) ran here and was thrown
        # away, making Test slow and noisy (R-302).
        try:
            async with httpx.AsyncClient(timeout=15.0) as client:
                r = await client.get(f"{_resolve_base_url(provider)}/models", headers=headers)
                r.raise_for_status()
                data = r.json().get("data")
            return {"ok": True, "model_count": len(data) if isinstance(data, list) else None}
        except Exception:  # noqa: BLE001 — the key is fine; the count is a bonus
            return {"ok": True, "model_count": None}


# Module-level singleton — stateless, safe to share.
model_router = ModelRouter()
