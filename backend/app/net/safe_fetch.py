"""SSRF-safe HTTP client (Phase 3.3).

The chat layer issues outbound HTTP requests on behalf of the user
(search providers configured by the admin, future tool-calling, etc.).
A poorly-checked URL is the canonical way an attacker pivots from the
public app to the internal network — pointing the search provider at
``http://169.254.169.254/latest/meta-data/`` to scrape AWS instance
credentials, ``http://localhost:6379`` to probe Redis, and so on.

``safe_fetch`` is a thin ``httpx`` wrapper that refuses to send a
request when *any* of the following are true:

1. URL scheme isn't ``http`` or ``https``.
2. Hostname resolves to a private / loopback / link-local / multicast /
   reserved IP — for both IPv4 and IPv6, against *every* address the
   resolver returns (so a hostile DNS that returns one public + one
   private answer still loses).
3. The hostname is on a hardcoded refusal list (``localhost``,
   ``ip6-localhost``, etc.) — belts-and-braces in case someone bypasses
   the resolver with ``/etc/hosts`` shenanigans.

On the wire we additionally enforce:

* A short connect + read timeout (default 5s) so an attacker can't
  use the search provider as a slowloris pump against our workers.
* A capped response body (default 10 MiB) — we read in chunks and
  drop the connection the moment we cross the limit.

DNS rebinding (security review M2): the socket connects to the very
address that was checked, never to a second lookup. A hostname that
answered with a public address for the check and ``127.0.0.1`` a moment
later used to get through, because the HTTP client resolved it again.
Now the request goes to the checked IP, with the real hostname kept in the
``Host`` header and as the TLS SNI / certificate name
(:class:`_PinnedTransport`), so HTTPS still verifies the site's own
certificate. Every redirect hop is checked and pinned the same way.
"""
from __future__ import annotations

import asyncio
import ipaddress
import logging
import socket
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from urllib.parse import urlparse

import httpx

from app.config import get_settings

logger = logging.getLogger("promptly.net.safe_fetch")

# Sensible defaults shared across every call site. Override per-call
# when you actually need to.
DEFAULT_TIMEOUT_SECONDS = 5.0
DEFAULT_MAX_BYTES = 10 * 1024 * 1024  # 10 MiB

# Hostnames we always refuse, regardless of what they resolve to.
# Avoids the case where DNS resolution is somehow bypassed (e.g. an
# entry in /etc/hosts on a hardened deployment that maps "internal"
# to a public-looking IP we'd normally allow).
_NEVER_HOSTNAMES = frozenset(
    {
        "localhost",
        "localhost.localdomain",
        "ip6-localhost",
        "ip6-loopback",
        "broadcasthost",
        # AWS / GCP / Azure metadata service hostnames. They're not
        # routable from the public internet, but a misconfigured DNS
        # resolver could return a valid private IP for them, so we
        # belt-and-braces the names too.
        "metadata.google.internal",
        "metadata.goog",
    }
)

_ALLOWED_SCHEMES = frozenset({"http", "https"})


class UnsafeURLError(ValueError):
    """Raised when ``safe_fetch`` refuses a URL.

    Carries a short ``reason`` code so callers can audit what
    happened without exposing the raw URL or resolved IP to end
    users (both can be sensitive).
    """

    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason


class ResponseTooLargeError(ValueError):
    """Raised when a response exceeds the configured byte cap."""


# --------------------------------------------------------------------
# Address validation
# --------------------------------------------------------------------
def _ip_is_blocked(ip: ipaddress._BaseAddress) -> tuple[bool, str]:
    """Return ``(blocked, reason_label)`` for one IP address.

    Reason is a short code suitable for the audit log. The full RFC
    list we cover:

    * Private (RFC 1918, RFC 4193) — 10/8, 172.16/12, 192.168/16,
      fc00::/7.
    * Loopback (127/8, ::1).
    * Link-local (169.254/16, fe80::/10).
    * Multicast (224.0.0.0/4, ff00::/8).
    * Reserved / unspecified (0.0.0.0/8, ::/128, 240.0.0.0/4, etc.).
    * IPv4-mapped IPv6 (``::ffff:0.0.0.0/96``) — re-checked as IPv4.
    """
    # IPv4-mapped IPv6 → unwrap and re-check, otherwise an attacker
    # could bypass the IPv4 ban by submitting ``::ffff:127.0.0.1``.
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        return _ip_is_blocked(ip.ipv4_mapped)

    if ip.is_unspecified:
        return True, "unspecified"
    if ip.is_loopback:
        return True, "loopback"
    if ip.is_link_local:
        return True, "link_local"
    if ip.is_multicast:
        return True, "multicast"
    if ip.is_reserved:
        return True, "reserved"
    if ip.is_private:
        return True, "private"
    # ``ipaddress`` doesn't classify ``169.254.169.254`` as link-local
    # in all stdlib versions even though IANA does — belt-and-braces.
    if isinstance(ip, ipaddress.IPv4Address):
        if int(ip) >> 16 == (169 << 8) | 254:
            return True, "link_local"
    # Anything else that isn't public internet. Enumerating categories
    # missed 100.64.0.0/10 (carrier-grade NAT — where Tailscale puts every
    # device), 192.0.0.0/24 and future special ranges (R-015).
    if not ip.is_global:
        return True, "non_public"

    return False, "ok"


def _resolve_all(hostname: str) -> list[ipaddress._BaseAddress]:
    """Return every IP the OS resolver gives us for ``hostname``.

    We refuse the request if *any* answer is unsafe — a malicious
    record returning ``[8.8.8.8, 127.0.0.1]`` doesn't get to slip
    the loopback past us just because the public address is listed
    first.
    """
    try:
        # ``getaddrinfo`` covers both IPv4 + IPv6 in one call. We
        # don't pass a port because we just want the addresses.
        infos = socket.getaddrinfo(
            hostname,
            None,
            type=socket.SOCK_STREAM,
        )
    except socket.gaierror as e:
        raise UnsafeURLError(
            "dns_failure",
            f"DNS lookup failed for {hostname!r}",
        ) from e

    out: list[ipaddress._BaseAddress] = []
    for info in infos:
        sockaddr = info[4]
        # IPv4 sockaddr is (host, port); IPv6 is (host, port, flowinfo, scopeid).
        host = sockaddr[0]
        try:
            out.append(ipaddress.ip_address(host))
        except ValueError:
            # Something the resolver gave us isn't a valid IP literal.
            # Skip it — we'd rather have one less candidate than 500.
            continue
    return out


def _deny_check(hostname: str, addresses, deny_hosts: frozenset[str]) -> None:
    """Refuse a name on the deny list, or any address one of those names
    resolves to — so a raw container IP can't get around the name check."""
    if not deny_hosts:
        return
    if hostname in deny_hosts:
        raise UnsafeURLError("blocked_internal", f"Refusing to fetch {hostname!r} — an internal Promptly service")

    def answers(name: str) -> list:
        try:
            return _resolve_all(name)
        except Exception:  # noqa: BLE001 — not resolvable here = nothing to block
            return []

    # All at once: with the internet out, a name that isn't running here takes
    # seconds to say so, and one after another that was over a minute.
    with ThreadPoolExecutor(max_workers=len(deny_hosts)) as pool:
        denied = {ip for found in pool.map(answers, deny_hosts) for ip in found}
    for ip in addresses:
        if ip in denied:
            raise UnsafeURLError("blocked_internal", f"Refusing to fetch {hostname!r} — an internal Promptly service")


def assert_url_is_safe(
    url: str, *, allow_private: bool = False, deny_hosts: frozenset[str] = frozenset()
) -> str:
    """Return the validated URL, raise ``UnsafeURLError`` if not safe (see
    :func:`_check_url`). ``safe_fetch`` also connects to the checked address."""
    _check_url(url, allow_private=allow_private, deny_hosts=deny_hosts)
    return url


def _check_url(
    url: str, *, allow_private: bool = False, deny_hosts: frozenset[str] = frozenset()
) -> ipaddress._BaseAddress | None:
    """Check ``url``; return the address to connect to (``None`` for an IP
    literal, which is itself checked), or raise ``UnsafeURLError``.

    Public API for callers that want to do the validation up front
    without actually fetching (e.g. webhook configuration).

    Hostnames listed in ``Settings.SSRF_ALLOWED_HOSTS`` skip the
    private-IP check — the docker-compose ``searxng`` service is the
    canonical example, since it has to resolve to an internal IP for
    the OOB experience to work.

    ``allow_private=True`` (the automation HTTP node's explicit opt-in
    for self-hosters automating their own LAN) relaxes the private /
    loopback block, but the cloud instance-metadata range (169.254/16,
    fe80::/10, known IMDS hostnames) stays refused unconditionally —
    it's never a legitimate automation target, only credential theft.

    ``deny_hosts`` are refused by name and by every address they resolve
    to, whatever ``allow_private`` says — used to keep automations away
    from Promptly's own internal services.
    """
    parsed = urlparse(url)
    if parsed.scheme.lower() not in _ALLOWED_SCHEMES:
        raise UnsafeURLError(
            "bad_scheme",
            f"Only http(s) URLs are allowed (got {parsed.scheme!r})",
        )

    hostname = (parsed.hostname or "").lower()
    if not hostname:
        raise UnsafeURLError("bad_url", "URL has no hostname")

    if hostname in _METADATA_HOSTNAMES:
        raise UnsafeURLError(
            "blocked_metadata",
            f"Refusing to fetch the metadata service ({hostname!r})",
        )
    if not allow_private and hostname in _NEVER_HOSTNAMES:
        # ``_NEVER_HOSTNAMES`` wins even if the operator allowlists
        # the same name — refusing ``localhost`` is non-negotiable
        # (unless the caller explicitly opted into private targets).
        raise UnsafeURLError(
            "blocked_hostname",
            f"Refusing to fetch {hostname!r}",
        )

    explicit_allow = hostname in get_settings().ssrf_allowed_hosts_set

    def _check_ip(ip: ipaddress._BaseAddress) -> None:
        if _ip_is_metadata(ip):
            raise UnsafeURLError(
                "blocked_metadata",
                f"Refusing to fetch {hostname!r} — metadata-service address",
            )
        if allow_private:
            return
        blocked, reason = _ip_is_blocked(ip)
        if blocked:
            raise UnsafeURLError(
                f"blocked_ip:{reason}",
                f"Refusing to fetch {hostname!r} — resolves to a {reason} address",
            )

    # If the hostname is itself an IP literal, validate directly —
    # don't round-trip through DNS, that's pointless and slow.
    try:
        literal = ipaddress.ip_address(hostname)
    except ValueError:
        literal = None

    if literal is not None:
        _deny_check(hostname, [literal], deny_hosts)
        if explicit_allow and not _ip_is_metadata(literal):
            return None
        _check_ip(literal)
        return None  # already an address: nothing to pin

    # A denied name is refused before any lookup — whether or not it
    # resolves from here.
    if deny_hosts and hostname in deny_hosts:
        _deny_check(hostname, [], deny_hosts)
    addresses = _resolve_all(hostname)
    if not addresses:
        raise UnsafeURLError(
            "dns_failure",
            f"No IP addresses returned for {hostname!r}",
        )
    _deny_check(hostname, addresses, deny_hosts)

    if explicit_allow:
        # Allowlisted name — we still ran DNS so that a typo or
        # broken resolver fails loudly, but we skip the private-IP
        # check on purpose (metadata is still refused).
        for ip in addresses:
            if _ip_is_metadata(ip):
                raise UnsafeURLError(
                    "blocked_metadata",
                    f"Refusing to fetch {hostname!r} — metadata-service address",
                )
        return _pick(addresses)

    for ip in addresses:
        _check_ip(ip)
    return _pick(addresses)


def _pick(addresses: list[ipaddress._BaseAddress]) -> ipaddress._BaseAddress:
    """The checked address to connect to: IPv4 first (containers often have
    no IPv6 route), otherwise the resolver's order."""
    v4 = [a for a in addresses if isinstance(a, ipaddress.IPv4Address)]
    return (v4 or addresses)[0]


class _PinnedTransport(httpx.AsyncHTTPTransport):
    """Connect to the address that was checked, not a fresh DNS answer.

    ``pins`` maps a hostname to its checked IP. The request keeps its URL
    for everything the caller sees (``response.url``); only the copy sent
    on the wire points at the IP, with the hostname kept in ``Host`` and,
    for HTTPS, as the SNI and certificate name (``sni_hostname``)."""

    def __init__(self, pins: dict[str, str], **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self._pins = pins

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        host = request.url.host
        ip = self._pins.get(host)
        if ip is None:
            return await super().handle_async_request(request)
        extensions = dict(request.extensions)
        if request.url.scheme == "https":
            extensions["sni_hostname"] = host
        pinned = httpx.Request(
            request.method,
            request.url.copy_with(host=ip),
            headers=request.headers,  # carries Host: <hostname>
            stream=request.stream,
            extensions=extensions,
        )
        return await super().handle_async_request(pinned)


# --------------------------------------------------------------------
# Provider base_url validation (narrower than assert_url_is_safe)
# --------------------------------------------------------------------
# Hostnames that front a cloud instance-metadata service. Always refused
# for a model-provider base_url even though a *private* address is fine —
# the metadata endpoint is never a model server, only an SSRF
# credential-theft target.
_METADATA_HOSTNAMES = frozenset(
    {
        "metadata.google.internal",
        "metadata.goog",
    }
)


def _ip_is_metadata(ip: ipaddress._BaseAddress) -> bool:
    """True for the link-local range that hosts cloud IMDS.

    169.254.169.254 (AWS / Azure / GCP) and the whole 169.254/16 +
    fe80::/10 link-local space. Loopback and ordinary private ranges are
    deliberately *not* flagged here — self-hosted model servers live
    there.
    """
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        return _ip_is_metadata(ip.ipv4_mapped)
    if ip.is_link_local:
        return True
    if isinstance(ip, ipaddress.IPv4Address) and int(ip) >> 16 == (169 << 8) | 254:
        return True
    return False


def _ip_is_public(ip: ipaddress._BaseAddress) -> bool:
    """True only for globally-routable addresses. Used by ``strict`` mode to
    refuse loopback / private / link-local / reserved / multicast — the check we
    want for *untrusted* (non-admin, hosted-tenant) provider URLs, where a
    private target would be an SSRF pivot into our own network."""
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return bool(ip.is_global) and not ip.is_multicast


def assert_provider_url_safe(
    url: str, *, resolve: bool = True, strict: bool = False
) -> str:
    """Validate a model-provider ``base_url``.

    Default (admin / self-host) is loose: loopback / private / docker addresses
    are **allowed**, because self-hosted model servers (Ollama, LM Studio, vLLM)
    legitimately live there and the default Ollama provider points at
    ``http://localhost:11434``. It refuses non-http(s) schemes and cloud
    instance-metadata endpoints (169.254/16 + fe80::/10 + known IMDS hostnames).

    ``strict=True`` is for **untrusted callers** — a regular hosted user adding
    their own BYOK provider. It additionally refuses any non-public address, so
    a tenant can't point a provider at ``http://localhost:6379`` /
    ``http://10.0.0.5`` and use our server to probe the internal network. Public
    cloud provider endpoints (OpenAI, Anthropic, OpenRouter, …) all pass.

    ``resolve=True`` (create/update time) also runs DNS and re-checks every
    resolved IP. ``resolve=False`` (the hot request path) checks only literals +
    hostnames so we never block the async event loop on ``getaddrinfo``.
    """
    parsed = urlparse(url)
    if parsed.scheme.lower() not in _ALLOWED_SCHEMES:
        raise UnsafeURLError(
            "bad_scheme",
            f"Only http(s) provider URLs are allowed (got {parsed.scheme!r})",
        )
    hostname = (parsed.hostname or "").lower()
    if not hostname:
        raise UnsafeURLError("bad_url", "Provider URL has no hostname")

    if hostname in _METADATA_HOSTNAMES:
        raise UnsafeURLError(
            "blocked_metadata",
            f"Refusing a provider URL pointing at the metadata service ({hostname!r})",
        )

    def _check(ip: ipaddress._BaseAddress, *, resolved: bool) -> None:
        if _ip_is_metadata(ip):
            raise UnsafeURLError(
                "blocked_metadata",
                f"Refusing a provider URL pointing at the metadata service ({hostname!r})",
            )
        if strict and not _ip_is_public(ip):
            raise UnsafeURLError(
                "blocked_private",
                f"Refusing a non-public provider URL ({hostname!r}) — hosted "
                "accounts can only reach public model endpoints.",
            )

    try:
        literal = ipaddress.ip_address(hostname)
    except ValueError:
        literal = None

    if literal is not None:
        _check(literal, resolved=False)
        return url

    # A bare hostname (not an IP literal). In strict mode a non-IP host like
    # "localhost" must be resolved to be judged, so force resolution there.
    if resolve or strict:
        resolved_any = False
        for ip in _resolve_all(hostname):
            resolved_any = True
            _check(ip, resolved=True)
        if strict and not resolved_any:
            raise UnsafeURLError(
                "bad_url", f"Could not resolve provider host {hostname!r}"
            )
    return url


# --------------------------------------------------------------------
# HTTP wrapper
# --------------------------------------------------------------------
async def safe_fetch(
    method: str,
    url: str,
    *,
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
    max_bytes: int = DEFAULT_MAX_BYTES,
    headers: dict[str, str] | None = None,
    params: dict[str, Any] | None = None,
    json: Any = None,
    content: str | bytes | None = None,
    client: httpx.AsyncClient | None = None,
    follow_redirects: bool = True,
    allow_private: bool = False,
    deny_hosts: frozenset[str] = frozenset(),
) -> httpx.Response:
    """Issue an SSRF-safe HTTP request.

    Behaves like ``httpx.AsyncClient.request`` but:

    * Validates the URL against the SSRF allowlist before opening a
      socket. **Also re-validates the redirect target on every hop**
      so a public URL can't 302 us to ``http://127.0.0.1:6379``.
    * Caps ``timeout_seconds`` for the whole request lifecycle.
    * Caps the response body to ``max_bytes`` — we stream and bail
      mid-read rather than buffering the whole thing first.

    Pass an existing ``client`` if you need connection pooling across
    multiple requests; otherwise we open a one-shot client per call.
    """
    method = method.upper()
    current_url = url
    # ``assert_url_is_safe`` runs a synchronous ``getaddrinfo``. On this
    # deliberately single-worker backend a slow resolver would stall the
    # entire event loop — every user's SSE stream included — so the
    # validation (here and on every redirect hop) runs in a worker
    # thread. ``assert_provider_url_safe`` documents the same hazard.
    pins: dict[str, str] = {}

    async def _check_and_pin(target: str) -> None:
        ip = await asyncio.to_thread(
            _check_url, target, allow_private=allow_private, deny_hosts=deny_hosts
        )
        if ip is not None:
            pins[httpx.URL(target).host] = str(ip)

    await _check_and_pin(current_url)

    own_client = client is None
    if own_client:
        client = httpx.AsyncClient(
            timeout=timeout_seconds,
            # We drive the redirect loop ourselves so we can re-run
            # the SSRF guard on every hop.
            follow_redirects=False,
            # Connects to the checked address only (DNS rebinding, M2).
            transport=_PinnedTransport(pins),
        )

    assert client is not None  # appeases mypy after the conditional create

    try:
        body_kwargs: dict[str, Any] = {}
        if json is not None:
            body_kwargs["json"] = json
        elif content is not None:
            body_kwargs["content"] = content

        # Manual redirect loop. Bound at 5 hops to match httpx's
        # default and stop a redirect chain from amplifying a
        # slow-loris attack.
        response: httpx.Response | None = None
        for hop in range(6):
            request = client.build_request(
                method,
                current_url,
                headers=headers,
                params=params if hop == 0 else None,
                **body_kwargs,
            )
            response = await client.send(request, stream=True)
            if not (
                follow_redirects
                and response.is_redirect
                and "location" in response.headers
            ):
                break
            location = response.headers["location"]
            # Resolve relative redirects against the URL we just
            # fetched, so ``/login`` after ``https://x.com/page``
            # becomes ``https://x.com/login``.
            next_url = str(httpx.URL(current_url).join(location))
            await response.aclose()
            response = None
            await _check_and_pin(next_url)
            # Never carry the caller's headers to another origin — they're
            # where credentials live (Authorization, X-API-Key…), and a
            # redirect would otherwise hand them to whoever it points at.
            a, b = httpx.URL(current_url), httpx.URL(next_url)
            if (a.scheme, a.host, a.port) != (b.scheme, b.host, b.port):
                headers = None
            current_url = next_url
            # On a redirect the body is not re-sent — drop ``json``.
            body_kwargs.clear()
        else:
            # We exhausted the hop budget without breaking out (the
            # else-on-for fires when the loop didn't ``break``).
            if response is not None:
                await response.aclose()
            raise UnsafeURLError(
                "redirect_loop",
                f"Refusing to follow more than 5 redirects from {url!r}",
            )

        assert response is not None

        # Stream the body in chunks, enforcing ``max_bytes``. We
        # must close the streaming response after we're done so the
        # connection is released back to the pool.
        try:
            chunks: list[bytes] = []
            total = 0
            async for chunk in response.aiter_bytes():
                total += len(chunk)
                if total > max_bytes:
                    raise ResponseTooLargeError(
                        f"Response from {url!r} exceeds {max_bytes} bytes"
                    )
                chunks.append(chunk)
            # Hand the buffered body back to httpx so callers can use
            # ``.json()`` / ``.text`` exactly as they would with a
            # vanilla ``httpx`` response.
            response._content = b"".join(chunks)  # type: ignore[attr-defined]
        finally:
            await response.aclose()

        return response

    finally:
        if own_client:
            await client.aclose()


__all__ = [
    "DEFAULT_MAX_BYTES",
    "DEFAULT_TIMEOUT_SECONDS",
    "ResponseTooLargeError",
    "UnsafeURLError",
    "assert_provider_url_safe",
    "assert_url_is_safe",
    "safe_fetch",
]
