"""Projects: a live preview at an address of its own.

``https://<label>.<preview domain>/`` (or ``http://<label>.localhost:<port>/``
on a local install): the app at the root of an origin of its own, with its own
cookies and storage, and still nothing of Promptly's. What is tested here is
the server's end of that (``app/projects/preview_origin.py``): the label and
the host it is read from, the one-time ticket and the cookie it buys, that a
preview host is never Promptly, what is taken out of each direction (Promptly's
cookies never to the app, no ``Domain`` on the app's cookies), the refusal
when Promptly's cookies would reach a preview, the admin's setting, and that
all of it dies with the preview. The computer is the stand-in, as in
``test_projects_preview.py``.
"""
from __future__ import annotations

import asyncio
import json
import pathlib
import re
import time
import uuid
import pytest

from tests import test_projects_loop as loop  # noqa: F401
from tests.projects_fake import client, hdr, paired, person, project, turn_on, wait  # noqa: F401
from tests.projects_preview_fake import Answer
from tests.test_projects_preview import FILES, PAGE, Socket, _app, _isolated, _made, _static

P = "/api/projects"


@pytest.fixture(autouse=True)
def _clean():
    from app.billing import pricing
    from app.projects import engine, preview, preview_origin

    pricing.invalidate_price_cache()
    engine.reset()
    preview.reset()
    preview_origin.reset()
    yield
    engine.reset()
    preview.reset()
    preview_origin.reset()
    pricing.invalidate_price_cache()


def _pv(proj):
    from app.projects import preview

    return preview.of_project(uuid.UUID(proj["id"]))


def _host(proj, suffix: str = "localhost:8091") -> dict[str, str]:
    return {"Host": f"{_pv(proj).label}.{suffix}"}


async def _in(client, user, proj, *, suffix: str = "localhost:8091", framed: bool = False, to: str | None = None):
    """Go in the way the owner's page does: a ticket, then ``/__promptly/enter``. The cookie header to send after."""
    t = await client.post(f"{P}/{proj['id']}/preview/ticket", headers=hdr(user))
    assert t.status_code == 200, t.text
    headers = _host(proj, suffix) | ({"Sec-Fetch-Dest": "iframe", "Sec-Fetch-Site": "cross-site"} if framed else {"Sec-Fetch-Dest": "document", "Sec-Fetch-Site": "cross-site"})
    r = await client.get("/__promptly/enter", params={"t": t.json()["ticket"]} | ({"to": to} if to else {}), headers=headers)
    assert r.status_code == 303, r.text
    name, _, rest = r.headers["set-cookie"].partition("=")
    return {**_host(proj, suffix), "Cookie": f"{name}={rest.split(';')[0]}"}, r


def _not_promptly(r) -> None:
    """An answer at a preview host is never one of Promptly's own pages or API answers."""
    assert "sandbox" not in r.headers.get("content-security-policy", ""), "not boxed: the origin is its own"
    assert r.headers["x-robots-tag"] == "noindex, nofollow"
    assert r.headers["referrer-policy"] in ("no-referrer", "same-origin")
    assert "access-control-allow-credentials" not in r.headers


# ------------------------------------------------------------------ the label and the host


def test_a_label_is_a_dns_label_with_room_for_a_service_and_says_nothing_of_the_key():
    from app.projects import preview
    from app.projects import preview_origin as po

    labels = {preview.new_label() for _ in range(200)}
    assert len(labels) == 200
    for label in labels:
        assert re.fullmatch(r"pv[a-z2-7]{52}", label) and len(label) == 54
        assert len(f"{label}-65535") <= 63, "a second service of the same preview still fits a DNS label"
    label = next(iter(labels))
    for host, want in (
        (f"{label}.localhost", (label, None, "localhost")),
        (f"{label}.localhost:8091", (label, None, "localhost")),
        (f"{label.upper()}.LOCALHOST:8091", (label, None, "localhost")),
        (f"{label}.preview.example.org", (label, None, "preview.example.org")),
        (f"{label}.preview.example.org.", (label, None, "preview.example.org")),
        (f"{label}-5173.preview.example.org:8443", (label, 5173, "preview.example.org")),
    ):
        got = po.parse_host(host)
        assert got is not None and (got.label, got.service, got.suffix) == want, host
    assert po.parse_host(f"{label}.localhost:8091").authority == f"{label}.localhost:8091"
    # Promptly's own hosts, and anything that is not exactly the shape, are not preview hosts.
    for host in ("localhost", "localhost:8091", "127.0.0.1:8091", "promptly.example.org", "test", "backend", "preview.example.org", "pv.localhost", label, f"{label[:-1]}.localhost",
                 f"{label}x.localhost", f"x{label}.localhost", f"a.{label}.localhost", f"{label}-.localhost", f"{label}-123456.localhost", f"{label}.", f"{label}..", "", None, b"\xff", "x" * 400):  # fmt: skip
        assert po.parse_host(host) is None, host


async def test_the_label_alone_opens_nothing_a_one_time_ticket_from_the_owner_does(user, client, db):
    pc, proj, url = await _static(client, user)
    shown = (await client.get(f"{P}/{proj['id']}/preview", headers=hdr(user))).json()["preview"]
    label = shown["own"]["label"]
    assert shown["own"] == {"label": _pv(proj).label, "path": "/"} and label not in url and url.split("/")[4] not in label
    host = {"Host": f"{label}.localhost:8091"}

    # Knowing the address is not enough, for anybody: no page, and the app is not asked.
    before = len(pc.preview.asked)
    for headers in (host, host | hdr(user), host | {"Cookie": "promptly-preview=" + "x" * 43}, host | {"Cookie": f"promptly-preview={url.split('/')[4]}"}):
        for path in ("/", "/style.css", "/docs/", "/api/projects/pv/" + url.split("/")[4] + "/"):
            r = await client.get(path, headers=headers | {"Accept": "text/html"})
            assert r.status_code == 403 and "Open this preview from Promptly" in r.text and "Shop" not in r.text, path
            _not_promptly(r)
    assert len(pc.preview.asked) == before

    # Only the project's owner is given a ticket.
    stranger, boss = await person(db, "user"), await person(db, "admin")
    assert (await client.post(f"{P}/{proj['id']}/preview/ticket", headers=hdr(stranger))).status_code in (403, 404)
    assert (await client.post(f"{P}/{proj['id']}/preview/ticket", headers=hdr(boss))).status_code == 404
    assert (await client.post(f"{P}/{proj['id']}/preview/ticket")).status_code == 401
    ticket = (await client.post(f"{P}/{proj['id']}/preview/ticket", headers=hdr(user))).json()["ticket"]
    assert len(ticket) >= 40 and ticket not in (label, url)

    # A ticket is for its own preview's address, and a wrong one opens nothing.
    for bad in ("", "nope", ticket[:-1] + ("A" if ticket[-1] != "A" else "B"), "x" * 43):
        r = await client.get("/__promptly/enter", params={"t": bad}, headers=host)
        assert r.status_code == 403 and "set-cookie" not in r.headers, bad
    # It lets one browser in, once: a cookie that only this host gets, that a script cannot read.
    r = await client.get("/__promptly/enter", params={"t": ticket, "to": "/docs/?a=1"}, headers=host)
    assert r.status_code == 303 and r.headers["location"] == "/docs/?a=1"
    cookie = r.headers["set-cookie"]
    name, _, value = cookie.split(";")[0].partition("=")
    attrs = {a.strip().lower() for a in cookie.split(";")[1:]}
    assert name == "promptly-preview" and len(value) >= 40 and value != ticket
    assert attrs == {"path=/", "httponly", "secure", "samesite=lax"}, "host-only: no Domain"
    assert r.headers["cache-control"] == "no-store" and r.headers["referrer-policy"] == "no-referrer"
    again = await client.get("/__promptly/enter", params={"t": ticket}, headers=host)
    assert again.status_code == 403 and "set-cookie" not in again.headers, "used once"

    # With the cookie the app is there, at the root of its own origin.
    mine = host | {"Cookie": f"{name}={value}"}
    r = await client.get("/", headers=mine)
    assert r.status_code == 200 and r.text == PAGE
    _not_promptly(r)
    assert "access-control-allow-origin" not in r.headers
    assert (await client.get("/style.css?v=2", headers=mine)).text == "h1{color:teal}"
    assert (await client.get("/docs/", headers=mine)).text == "<h1>Docs</h1>"
    assert (await client.get("/.env", headers=mine)).status_code == 404
    assert [a["path"] for a in pc.preview.asked[-4:]] == ["/", "/style.css?v=2", "/docs/", "/.env"]
    # Going in again with the cookie already there (back, reload) just goes on.
    r = await client.get("/__promptly/enter", params={"t": ticket, "to": "/docs/"}, headers=mine)
    assert r.status_code == 303 and r.headers["location"] == "/docs/" and "set-cookie" not in r.headers
    # Where to go after is a path of the app's, never another place, never this server's own corner.
    for to in ("//evil.example/x", "https://evil.example", "/\\evil", "docs", "/__promptly/enter?t=1", "/a b"):
        t2 = (await client.post(f"{P}/{proj['id']}/preview/ticket", headers=hdr(user))).json()["ticket"]
        assert (await client.get("/__promptly/enter", params={"t": t2, "to": to}, headers=host)).headers["location"] == "/", to
    # The cookie is this preview's: another preview's host does not take it.
    other = await project(client, user, pc, name="Other site")
    pc.folders[other["folder"]["id"]]["files"] = dict(FILES)
    assert (await client.post(f"{P}/{other['id']}/preview", headers=hdr(user), json={"static_dir": ""})).status_code == 200
    assert (await client.get("/", headers={"Host": f"{_pv(other).label}.localhost:8091", "Cookie": f"{name}={value}"})).status_code == 403
    # Nothing else lives under this server's own corner of the address.
    assert (await client.get("/__promptly/else", headers=mine)).status_code == 404
    assert (await client.post("/__promptly/enter", params={"t": "x"}, headers=mine)).status_code == 405
    # The boxed address still works beside it, as boxed as ever.
    boxed = await client.get(url)
    assert boxed.text == PAGE
    _isolated(boxed)


async def test_tickets_run_out_and_only_so_many_wait(user, client, db):
    from app.projects import preview_origin as po

    pc, proj, url = await _static(client, user)
    pv = _pv(proj)
    old = (await client.post(f"{P}/{proj['id']}/preview/ticket", headers=hdr(user))).json()["ticket"]
    for digest in pv.tickets:
        pv.tickets[digest] = time.monotonic() - 1
    assert (await client.get("/__promptly/enter", params={"t": old}, headers=_host(proj))).status_code == 403
    for _ in range(po.MAX_TICKETS + 5):
        po.ticket(pv)
    assert len(pv.tickets) == po.MAX_TICKETS
    for _ in range(po.MAX_SESSIONS + 5):
        po.let_in(pv, embedded=False)
    assert len(pv.sessions) == po.MAX_SESSIONS


async def test_framed_by_promptly_at_another_site_the_cookies_are_partitioned(user, client, db):
    def app(ask):
        return Answer(200, [["Content-Type", "text/html"], ["Set-Cookie", "sid=abc; Path=/; HttpOnly; SameSite=Lax"], ["Set-Cookie", "cart=3; Secure; SameSite=Strict; Max-Age=60"]], b"ok")

    pc, proj, url = await _app(client, user, app)
    # In a tab of its own: an ordinary first-party cookie, and the app's cookies as it wrote them.
    top, entered = await _in(client, user, proj)
    assert "samesite=lax" in entered.headers["set-cookie"].lower() and "partitioned" not in entered.headers["set-cookie"].lower()
    assert (await client.get("/", headers=top)).headers.get_list("set-cookie") == ["sid=abc; Path=/; HttpOnly; SameSite=Lax", "cart=3; Secure; SameSite=Strict; Max-Age=60"]
    # In Promptly's frame at another site (the browser says so, not the page): third-party there, so kept
    # only as partitioned cookies, which are sent inside Promptly's page and nowhere else.
    framed, entered = await _in(client, user, proj, framed=True)
    attrs = {a.strip().lower() for a in entered.headers["set-cookie"].split(";")[1:]}
    assert attrs == {"path=/", "httponly", "secure", "samesite=none", "partitioned"}
    assert (await client.get("/", headers=framed)).headers.get_list("set-cookie") == [
        "sid=abc; Path=/; HttpOnly; SameSite=None; Secure; Partitioned",
        "cart=3; Max-Age=60; SameSite=None; Secure; Partitioned",
    ]
    # Framed by a page of the same site (the preview domain is under Promptly's own): first-party, as in a tab.
    t = (await client.post(f"{P}/{proj['id']}/preview/ticket", headers=hdr(user))).json()["ticket"]
    r = await client.get("/__promptly/enter", params={"t": t}, headers=_host(proj) | {"Sec-Fetch-Dest": "iframe", "Sec-Fetch-Site": "same-site"})
    assert "samesite=lax" in r.headers["set-cookie"].lower()


# ------------------------------------------------------------------ a preview host is never Promptly


async def test_at_a_preview_host_there_is_no_promptly_at_all(user, client, db):
    pc, proj, url = await _app(client, user, lambda ask: Answer(body=b"the app: " + ask["path"].encode()))
    host = _host(proj)
    token = hdr(user)
    # Promptly's own routes, asked for at the preview's host with the owner's own sign-in: not Promptly's answers.
    for path in ("/api/auth/me", "/api/health", "/api/projects", f"/api/projects/{proj['id']}/preview", "/api/admin/projects/settings", "/docs", "/openapi.json", url):
        r = await client.get(path, headers=host | token)
        assert r.status_code == 403 and "Open this preview from Promptly" in r.text, path
        assert "username" not in r.text and "enabled" not in r.text
    mine, _ = await _in(client, user, proj)
    for path in ("/api/auth/me", "/api/health", "/api/projects", "/api/admin/projects/settings", "/openapi.json"):
        r = await client.get(path, headers=mine | token)
        assert r.text == "the app: " + path, "the app's own route of that name, not Promptly's"
    # A change sent there never reaches Promptly either (this would have switched Projects off).
    r = await client.patch("/api/admin/projects/settings", headers=mine | token, json={"enabled": False})
    assert r.text == "the app: /api/admin/projects/settings"
    assert (await client.get("/api/admin/projects/settings", headers=token)).json()["enabled"] is True
    # A label nobody has, a second service (not served yet), and a preview name under a domain nobody set: nothing.
    from app.projects import preview

    for name in (f"{preview.new_label()}.localhost", f"{_pv(proj).label}-5173.localhost", f"{_pv(proj).label}.evil.example", f"{_pv(proj).label}.preview.example.org"):
        r = await client.get("/", headers={"Host": name, "Cookie": mine["Cookie"]} | token)
        assert r.status_code == 404 and "the app" not in r.text and "isn't open" in r.text, name
        _not_promptly(r)
        assert (await client.get("/api/health", headers={"Host": name})).status_code == 404
    # And Promptly's own host is untouched by any of it.
    assert (await client.get("/api/health")).status_code == 200
    assert (await client.get("/__promptly/ping", params={"n": "abcdefgh1234"})).status_code == 404


# ------------------------------------------------------------------ what crosses


async def test_promptlys_cookies_never_reach_the_app_and_the_apps_own_do(user, client, db):
    pc, proj, url = await _app(client, user, lambda ask: Answer(body=b"ok"))
    mine, _ = await _in(client, user, proj)
    entry = mine["Cookie"].split("=", 1)[1]
    host = mine["Host"]
    sent = {
        "Host": host,
        "Cookie": f"promptly_refresh=secret-session; sid=app-session; promptly-preview={entry}; __Host-promptly-preview={entry}; promptly_trusted_device=tdev; __Host-app=1; theme=dark",
        "Authorization": "Bearer the-apps-own-token",
        "Origin": f"http://{host}",
        "Referer": f"http://{host}/cart?step=2",
        "X-Forwarded-For": "203.0.113.7",
        "X-Real-IP": "203.0.113.7",
        "CF-Connecting-IP": "203.0.113.7",
        "Forwarded": "for=203.0.113.7",
        "Sec-Fetch-Site": "same-origin",
        "X-App": "kept",
        "Content-Type": "application/json",
    }
    assert (await client.post("/api/login?x=1", headers=sent, content=b'{"a":1}')).text == "ok"
    ask = pc.preview.asked[-1]
    got = {k.lower(): v for k, v in ask["headers"]}
    assert ask["path"] == "/api/login?x=1" and ask["body"] == b'{"a":1}'
    # The app's own cookies and its own sign-in go on; nothing named like Promptly's does, nor the way in.
    assert got["cookie"] == "sid=app-session; __Host-app=1; theme=dark"
    assert got["authorization"] == "Bearer the-apps-own-token"
    whole = json.dumps(ask["headers"])
    for never in ("secret-session", "tdev", entry, "promptly"):
        assert never not in whole, never
    # To the app, its own page is where it would be running by itself...
    assert got["origin"] == "http://localhost:5173" and got["referer"] == "http://localhost:5173/cart?step=2"
    assert got["sec-fetch-site"] == "same-origin" and got["x-app"] == "kept"
    for gone in ("host", "x-forwarded-for", "x-real-ip", "cf-connecting-ip", "forwarded"):
        assert gone not in got, gone
    # ...and a request another site made is still that other site's, so the app's own guards work.
    await client.post("/api/login", headers={"Host": host, "Cookie": mine["Cookie"], "Origin": "https://evil.example", "Referer": "https://evil.example/x", "Sec-Fetch-Site": "cross-site"}, content=b"x")
    got = {k.lower(): v for k, v in pc.preview.asked[-1]["headers"]}
    assert got["origin"] == "https://evil.example" and "referer" not in got and got["sec-fetch-site"] == "cross-site" and "cookie" not in got
    # Promptly's own page's address is never told to the app either.
    await client.get("/", headers={"Host": host, "Cookie": mine["Cookie"], "Referer": "http://localhost:8091/projects/p/1"})
    assert "referer" not in {k.lower() for k, _ in pc.preview.asked[-1]["headers"]}


async def test_the_apps_cookies_are_its_own_labels_only_and_it_cannot_reach_past_this_server(user, client, db):
    def app(ask):
        return Answer(
            200,
            [
                ["Content-Type", "text/html; charset=utf-8"],
                ["Set-Cookie", "sid=abc; Domain=example.org; Path=/; HttpOnly"],
                ["Set-Cookie", "wide=1; domain=.preview.example.org; Secure"],
                ["Set-Cookie", "local=1; DOMAIN = localhost ;Max-Age=5"],
                ["Set-Cookie", "plain=1"],
                ["Set-Cookie", "__Host-own=1; Path=/; Secure"],
                ["Set-Cookie", "__Secure-own=1; Secure; Domain=example.org"],
                ["Set-Cookie", "promptly_refresh=planted; Path=/api/auth; Domain=example.org"],
                ["Set-Cookie", "promptly-preview=planted; Path=/"],
                ["Set-Cookie", "__Host-promptly-preview=planted; Path=/; Secure"],
                ["Set-Cookie", "no-equals-sign"],
                ["Set-Cookie2", "x=1"],
                ["Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; script-src 'self' 'unsafe-inline'"],
                ["X-Frame-Options", "DENY"],
                ["X-Accel-Redirect", "/internal/media/someone-elses.jpg"],
                ["X-Accel-Buffering", "no"],
                ["Strict-Transport-Security", "max-age=63072000; includeSubDomains"],
                ["Clear-Site-Data", '"cache", "cookies", "storage"'],
                ["Alt-Svc", 'h3=":443"'],
                ["Referrer-Policy", "unsafe-url"],
                ["X-Robots-Tag", "all"],
                ["Access-Control-Allow-Origin", "https://app.example"],
                ["Service-Worker-Allowed", "/"],
                ["WWW-Authenticate", 'Basic realm="app"'],
                ["Cache-Control", "max-age=60"],
                ["ETag", '"v1"'],
                ["X-Custom", "kept"],
                ["Bad Name", "x"],
            ],
            b"<p>app</p>",
        )

    pc, proj, url = await _app(client, user, app)
    mine, _ = await _in(client, user, proj)
    r = await client.get("/", headers=mine)
    assert r.status_code == 200 and r.text == "<p>app</p>"
    # No cookie of the app's names a domain: each is host-only on the preview's own label, so the browser
    # never sends it to Promptly, to another preview, or to anything else under the domain.
    cookies = r.headers.get_list("set-cookie")
    assert cookies == ["sid=abc; Path=/; HttpOnly", "wide=1; Secure", "local=1; Max-Age=5", "plain=1", "__Host-own=1; Path=/; Secure", "__Secure-own=1; Secure"]
    assert not any("domain" in c.lower() for c in cookies) and "planted" not in str(r.headers)
    # Its own content policy, caching, CORS and the rest are its own business at its own origin...
    assert r.headers["content-security-policy"] == "default-src 'self'; script-src 'self' 'unsafe-inline'", "minus who may frame it"
    assert (r.headers["cache-control"], r.headers["etag"], r.headers["x-custom"]) == ("max-age=60", '"v1"', "kept")
    assert r.headers["access-control-allow-origin"] == "https://app.example" and r.headers["service-worker-allowed"] == "/" and "www-authenticate" in r.headers
    # ...but it cannot steer the web server, pin the name to https, clear cookies above itself, or say where its address goes.
    for gone in ("x-accel-redirect", "x-accel-buffering", "strict-transport-security", "alt-svc", "set-cookie2", "x-frame-options"):
        assert gone not in r.headers, gone
    assert r.headers["clear-site-data"] == '"cache", "storage"'
    assert r.headers.get_list("referrer-policy") == ["same-origin"] and r.headers.get_list("x-robots-tag") == ["noindex, nofollow"]
    assert "sandbox" not in r.headers["content-security-policy"]


async def test_a_redirect_inside_the_app_stays_at_its_own_address(user, client, db):
    where = {"to": "/"}
    pc, proj, url = await _app(client, user, lambda ask: Answer(302, [["Location", where["to"]], ["Referrer-Policy", "no-referrer"]], b""))
    mine, _ = await _in(client, user, proj)
    for to, want in (
        ("/login?next=%2Fcart", "/login?next=%2Fcart"),
        ("http://localhost:5173/a/b?x=1", "/a/b?x=1"),
        ("http://127.0.0.1:5173", "/"),
        ("next/page", "next/page"),
        ("https://example.com/away", "https://example.com/away"),
        ("http://localhost:9999/other-port", "http://localhost:9999/other-port"),
    ):
        where["to"] = to
        r = await client.get("/go", headers=mine)
        assert r.status_code == 302 and r.headers["location"] == want, to
        assert r.headers["referrer-policy"] == "no-referrer", "a quieter policy of the app's own is kept"


async def test_an_app_that_was_told_its_prefix_is_asked_for_whole_paths_at_either_address(user, client, db):
    from app.projects import preview

    pc, proj = await _made(client, user)
    pc.preview.apps[5173] = lambda ask: Answer(body=ask["path"].encode())
    from app.projects import relay

    key = preview.new_key()
    got = await relay.request(uuid.UUID(pc.runner_id), user.id, "preview.open", {"base": f"{preview.PREFIX}{key}/", "port": 5173, "wait_s": 1}, folder=proj["folder"]["id"], timeout=10)
    pv = preview.remember(uuid.UUID(proj["id"]), user.id, uuid.UUID(pc.runner_id), proj["folder"]["id"], key, got, keep_prefix=True)
    shown = (await client.get(f"{P}/{proj['id']}/preview", headers=hdr(user))).json()["preview"]
    assert shown["own"] == {"label": pv.label, "path": pv.base}
    mine, entered = await _in(client, user, proj, to=shown["own"]["path"] + "cart")
    assert entered.headers["location"] == pv.base + "cart"
    assert (await client.get(pv.base + "cart", headers=mine)).text == pv.base + "cart"
    assert (await client.get("/elsewhere", headers=mine)).text == "/elsewhere"


# ------------------------------------------------------------------ Promptly's cookies must be host-only


def test_every_cookie_promptly_sets_is_host_only():
    """A cookie with ``Domain=`` is sent to every name below it, a preview's
    included. Promptly sets none; this keeps it so."""
    root = pathlib.Path(__file__).resolve().parents[1] / "app"
    found = 0
    for path in root.rglob("*.py"):
        src = path.read_text(encoding="utf-8")
        for m in re.finditer(r"\.(set_cookie|delete_cookie)\(", src):
            found += 1
            depth, at = 1, m.end()
            while depth and at < len(src):
                depth += {"(": 1, ")": -1}.get(src[at], 0)
                at += 1
            call = src[m.end() : at]
            assert not re.search(r"\bdomain\s*=", call), f"{path.name}: a cookie with a Domain would be sent to preview addresses: {call[:80]}"
        if path.name != "preview_origin.py":
            assert not re.search(r"""["']Set-Cookie["']\s*:""", src, re.I), f"{path.name} writes a Set-Cookie header by hand: check it is host-only, then list it here"
    assert found >= 8, "the cookie-setting calls were found and read"
    from app.config import Settings

    assert not any("COOKIE_DOMAIN" in name.upper() for name in Settings.model_fields), "a cookie domain setting now exists: preview_origin.cookie_problem reads COOKIE_DOMAIN"


async def test_own_addresses_are_refused_while_promptlys_cookies_would_reach_them(user, client, db, monkeypatch):
    from app import config
    from app.projects import preview_origin as po

    assert po.cookie_problem(None) is None and po.cookie_problem("preview.example.org") is None
    pc, proj, url = await _static(client, user)
    mine, _ = await _in(client, user, proj)
    assert (await client.get("/", headers=mine)).status_code == 200

    real = config.get_settings()

    class Wide:
        """The real settings, plus a cookie domain."""

        def __init__(self, domain: str) -> None:
            self.COOKIE_DOMAIN = domain

        def __getattr__(self, name: str):
            return getattr(real, name)

    def wide(domain: str):
        fake = Wide(domain)
        monkeypatch.setattr(config, "get_settings", lambda: fake)

    # Which names a cookie domain covers.
    for cookie_domain, suffix, covered in (
        ("example.org", "preview.example.org", True),
        (".example.org", "preview.example.org", True),
        ("EXAMPLE.org", "example.org", True),
        ("ai.example.org", "preview.ai.example.org", True),
        ("ai.example.org", "preview.example.org", False),
        ("example.org", "notexample.org", False),
        ("example.org", "example.org.evil.net", False),
        ("localhost", None, True),
        ("example.org", None, False),
    ):
        wide(cookie_domain)
        assert (po.cookie_problem(suffix) is not None) is covered, (cookie_domain, suffix)

    # Covered: the admin is told in plain words, the setting is not taken, and no preview has an address of its own.
    wide("example.org")
    r = await client.patch("/api/admin/projects/settings", headers=hdr(user), json={"preview_domain": "*.preview.example.org"})
    assert r.status_code == 409 and "COOKIE_DOMAIN" in r.json()["detail"] and "boxed" in r.json()["detail"]
    assert (await client.get("/api/admin/projects/settings", headers=hdr(user))).json()["preview_domain"] is None
    wide("localhost")
    said = (await client.get(f"{P}/preview-address", headers=hdr(user))).json()
    assert said["problem"] and "COOKIE_DOMAIN" in said["problem"]
    r = await client.get("/", headers=mine)
    assert r.status_code == 404 and PAGE not in r.text
    assert (await client.get("/__promptly/enter", params={"t": "x"}, headers=_host(proj))).status_code == 404
    # The boxed preview is what is left, and it still works.
    assert (await client.get(url)).text == PAGE
    monkeypatch.undo()
    assert (await client.get("/", headers=mine)).status_code == 200


# ------------------------------------------------------------------ the admin's setting, and trying it


async def test_an_admin_sets_a_preview_domain_and_previews_are_shown_under_it(user, client, db):
    from app.projects import preview_origin as po

    await turn_on(client, user)
    S = "/api/admin/projects/settings"
    stranger = await person(db, "user")
    assert (await client.patch(S, headers=hdr(stranger), json={"preview_domain": "*.preview.example.org"})).status_code == 403
    for bad in ("preview.example.org", "*.localhost", "*.org", "*", "*.exa mple.org", "*.*.example.org", "*.example.org/path", "*.203.0.113.7", "*.example.org:99999", "*.-bad.example.org", "x" * 300):
        r = await client.patch(S, headers=hdr(user), json={"preview_domain": bad})
        assert r.status_code == 422, bad
    for typed, kept in (("*.Preview.Example.org", "*.preview.example.org"), (" https://*.preview.example.org/ ", "*.preview.example.org"), ("*.pv.example.org:8443", "*.pv.example.org:8443")):
        r = await client.patch(S, headers=hdr(user), json={"preview_domain": typed})
        assert r.status_code == 200 and r.json() == {"enabled": True, "preview_domain": kept, "preview_problem": None}, typed
    # Saving the address leaves the switch alone, and the other way round.
    assert (await client.patch(S, headers=hdr(user), json={"enabled": True})).json()["preview_domain"] == "*.pv.example.org:8443"
    assert (await client.patch(S, headers=hdr(user), json={"preview_domain": "*.preview.example.org"})).json()["enabled"] is True
    said = (await client.get(f"{P}/preview-address", headers=hdr(user))).json()
    assert said["domain"] == "*.preview.example.org" and said["problem"] is None
    assert (await client.get(f"{P}/preview-address", headers=hdr(stranger))).status_code in (403, 404)

    pc, proj, url = await _static(client, user)
    # Under the domain: let in with the ``__Host-`` cookie (the browser itself then refuses any but a host-only, Secure one).
    mine, entered = await _in(client, user, proj, suffix="preview.example.org")
    assert entered.headers["set-cookie"].startswith("__Host-promptly-preview=")
    assert (await client.get("/", headers=mine)).text == PAGE
    # Under localhost too (the server's own computer), and under nothing else.
    assert (await client.get("/", headers={"Host": f"{_pv(proj).label}.localhost", "Cookie": mine["Cookie"]})).text == PAGE
    for suffix in ("example.org", "other.example.org", "preview.example.org.evil.net", "pv.example.org"):
        assert (await client.get("/", headers={"Host": f"{_pv(proj).label}.{suffix}", "Cookie": mine["Cookie"]})).status_code == 404, suffix
    # Cleared: only localhost again, at once.
    assert (await client.patch(S, headers=hdr(user), json={"preview_domain": ""})).json()["preview_domain"] is None
    assert (await client.get("/", headers=mine)).status_code == 404
    assert po.suffix_of("*.preview.example.org:8443") == "preview.example.org" and po.suffix_of(None) is None


async def test_an_address_can_be_tried_from_the_browser_before_it_is_saved(user, client, db):
    await turn_on(client, user)
    said = (await client.get(f"{P}/preview-address", headers=hdr(user))).json()
    probe = said["probe"]
    assert said["domain"] is None and re.fullmatch(r"pv[a-z2-7]{52}", probe["label"]) and len(probe["proof"]) == 32
    # Any host shaped like a preview's answers, whatever is after the label: the domain is not saved yet.
    for suffix in ("localhost:8091", "preview.example.org", "anything.else.example"):
        r = await client.get("/__promptly/ping", params={"n": probe["nonce"]}, headers={"Host": f"{probe['label']}.{suffix}"})
        assert r.status_code == 200 and r.json() == {"promptly_preview": True, "proof": probe["proof"]}, suffix
        assert r.headers["access-control-allow-origin"] == "*" and r.headers["cache-control"] == "no-store" and "set-cookie" not in r.headers
    # The answer is this server's own: another nonce, another answer; and it says nothing else.
    other = await client.get("/__promptly/ping", params={"n": "0123456789abcdef"}, headers={"Host": f"{probe['label']}.localhost"})
    assert other.json()["proof"] != probe["proof"]
    for bad in ("", "short", "<script>alert(1)</script>", "x" * 65):
        assert (await client.get("/__promptly/ping", params={"n": bad}, headers={"Host": f"{probe['label']}.localhost"})).status_code == 400
    assert (await client.post("/__promptly/ping", params={"n": probe["nonce"]}, headers={"Host": f"{probe['label']}.localhost"})).status_code == 400
    # Each ask gets a fresh label and nonce; the label is nobody's preview.
    again = (await client.get(f"{P}/preview-address", headers=hdr(user))).json()["probe"]
    assert again["label"] != probe["label"] and again["nonce"] != probe["nonce"]
    assert (await client.get("/", headers={"Host": f"{probe['label']}.localhost"})).status_code == 404


# ------------------------------------------------------------------ lifetimes


async def test_the_address_and_the_cookie_die_with_the_preview(user, client, db):
    from app.projects import preview

    pc, proj, url = await _static(client, user)
    mine, _ = await _in(client, user, proj)
    pv = _pv(proj)
    assert (await client.get("/", headers=mine)).status_code == 200
    # Not used for two hours, or twelve hours old.
    pv.used -= preview.IDLE_S + 1
    assert (await client.get("/", headers=mine)).status_code == 404
    assert _pv(proj) is None and pv.sessions == {} and pv.tickets == {}

    async def opened(what: dict):
        assert (await client.post(f"{P}/{proj['id']}/preview", headers=hdr(user), json=what)).status_code == 200
        return (await _in(client, user, proj))[0]

    mine = await opened({"static_dir": ""})
    _pv(proj).born -= preview.MAX_AGE_S + 1
    assert (await client.get("/", headers=mine)).status_code == 404
    # Replaced: a new label, and the old address and its cookie are dead at once, at the new address too.
    first = await opened({"static_dir": ""})
    second = await opened({"static_dir": "docs"})
    assert first["Host"] != second["Host"]
    assert (await client.get("/", headers=first)).status_code == 404
    assert (await client.get("/", headers={"Host": second["Host"], "Cookie": first["Cookie"]})).status_code == 403
    assert (await client.get("/", headers=second)).text == "<h1>Docs</h1>"
    # Stopped.
    assert (await client.delete(f"{P}/{proj['id']}/preview", headers=hdr(user))).json() == {"stopped": True}
    assert (await client.get("/", headers=second)).status_code == 404
    assert (await client.post(f"{P}/{proj['id']}/preview/ticket", headers=hdr(user))).status_code == 404
    # The owner is no longer an admin: within a minute, dead for whoever holds the cookie.
    mine = await opened({"static_dir": ""})
    user.role = "user"
    await db.commit()
    _pv(proj).checked -= preview.RECHECK_S + 1
    assert (await client.get("/", headers=mine)).status_code == 404 and _pv(proj) is None
    user.role = "admin"
    await db.commit()
    # A project deleted.
    other = await project(client, user, pc, name="Other site")
    pc.folders[other["folder"]["id"]]["files"] = dict(FILES)
    assert (await client.post(f"{P}/{other['id']}/preview", headers=hdr(user), json={"static_dir": ""})).status_code == 200
    theirs = (await _in(client, user, other))[0]
    assert (await client.get("/", headers=theirs)).status_code == 200
    assert (await client.delete(f"{P}/{other['id']}", headers=hdr(user))).status_code == 200
    assert (await client.get("/", headers=theirs)).status_code == 404
    # Projects switched off: every preview's address stops at once, and turning it back on brings none back.
    boss = await person(db, "admin")
    mine = await opened({"static_dir": ""})
    await turn_on(client, boss, False)
    assert (await client.get("/", headers=mine)).status_code == 404
    await turn_on(client, boss, True)
    assert (await client.get("/", headers=mine)).status_code == 404


# ------------------------------------------------------------------ the app's WebSocket


class OwnSocket(Socket):
    def __init__(self, host: str, path: str, cookie: str | None, subprotocols: list[str] | None = None) -> None:
        super().__init__(path, subprotocols)
        self.host, self.cookie = host, cookie

    async def open(self) -> "OwnSocket":
        from app.main import app

        headers = [(b"host", self.host.encode()), (b"origin", f"http://{self.host}".encode()), (b"user-agent", b"TestBrowser/1.0")]
        if self.cookie:
            headers.append((b"cookie", self.cookie.encode()))
        scope = {
            "type": "websocket", "asgi": {"version": "3.0", "spec_version": "2.3"}, "http_version": "1.1", "scheme": "ws",
            "path": self.path, "raw_path": self.path.encode(), "query_string": b"token=abc", "root_path": "",
            "headers": headers, "client": ("203.0.113.9", 50001), "server": ("test", 80), "subprotocols": self.subprotocols, "state": {},
        }  # fmt: skip
        await self.to_app.put({"type": "websocket.connect"})
        self.task = asyncio.create_task(app(scope, self.to_app.get, self._send))
        return self


async def test_the_apps_websocket_works_at_its_own_address_for_a_browser_that_was_let_in(user, client, db):
    pc, proj, url = await _app(client, user, lambda ask: Answer(body=b"page"))
    mine, _ = await _in(client, user, proj)
    ws = await OwnSocket(mine["Host"], "/hmr", mine["Cookie"] + "; sid=app-session; promptly_refresh=secret-session", ["vite-hmr"]).open()
    assert (await ws.hear("websocket.accept")).get("subprotocol") == "vite-hmr"
    ask = pc.preview.asked[-1]
    got = {k.lower(): v for k, v in ask["headers"]}
    assert ask["upgrade"] is True and ask["path"] == "/hmr?token=abc", "from the root: no prefix"
    assert got["origin"] == "http://localhost:5173" and got["cookie"] == "sid=app-session"
    assert "secret-session" not in json.dumps(ask["headers"]) and mine["Cookie"].split("=", 1)[1] not in json.dumps(ask["headers"])
    assert (await ws.hear())["text"] == "hello from the app"
    await ws.say("update please")
    assert (await ws.hear())["text"] == "UPDATE PLEASE"
    pv = _pv(proj)
    await ws.leave()
    await wait(lambda: pv.sockets == 0)
    # Without the way in, at the wrong label, or at this server's own corner: refused before anything is opened.
    before = len(pc.preview.asked)
    from app.projects import preview

    for host, path, cookie in ((mine["Host"], "/hmr", None), (mine["Host"], "/hmr", "promptly-preview=" + "x" * 43), (f"{preview.new_label()}.localhost", "/hmr", mine["Cookie"]), (mine["Host"], "/__promptly/enter", mine["Cookie"])):
        bad = await OwnSocket(host, path, cookie).open()
        await bad.task
        assert bad.accepted is None and bad.closed is not None, (host, path)
    assert len(pc.preview.asked) == before


# ------------------------------------------------------------------ the frame around it, on Promptly's own address


async def test_the_framing_page_names_one_preview_host_and_holds_nothing(user, client, db):
    from app.projects import preview

    await turn_on(client, user)
    label = preview.new_label()
    F = f"{P}/preview-frame"
    # No session is asked for or read: the page is the same for everybody, and has no secret in it.
    r = await client.get(F, params={"h": f"{label}.localhost:8091"})
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/html")
    csp = r.headers["content-security-policy"]
    nonce = re.search(r"script-src 'nonce-([A-Za-z0-9_-]{16,})'", csp).group(1)
    host = f"{label}.localhost:8091"
    assert f"frame-src http://{host} https://{host};" in csp and f"connect-src http://{host} https://{host};" in csp
    assert "default-src 'none'" in csp and "frame-ancestors 'self'" in csp and "unsafe-inline' 'unsafe" not in csp and "*" not in csp
    assert f'data-host="{host}"' in r.text and f'<script nonce="{nonce}">' in r.text and 'data-local="1"' in r.text
    assert r.headers["cache-control"] == "no-store" and "set-cookie" not in r.headers and "x-frame-options" not in r.headers
    assert (await client.get(F, params={"h": host})).headers["content-security-policy"] != csp, "a new nonce each time"
    # Only a preview's host, under localhost or the domain an admin set; anything else gets no page at all.
    for bad in ("evil.example", "localhost:8091", f"{label}.evil.example", f"{label}.preview.example.org", f"{label}-5173.localhost", f"{label}.localhost:8091/x", f'{label}.localhost"><script>', f"{label}.localhost 'unsafe-inline'", "", "x" * 400):
        r = await client.get(F, params={"h": bad})
        assert r.status_code == 400 and "<script" not in r.text and "frame-src" not in r.headers["content-security-policy"], bad
    assert (await client.get(F)).status_code == 400
    # Trying an address that is not saved yet: it may be asked whether it is this Promptly, and nothing may be framed.
    r = await client.get(F, params={"h": f"{label}.preview.example.org", "try": "1"})
    assert r.status_code == 200 and 'data-show="0"' in r.text and 'data-local="0"' in r.text
    assert f"connect-src https://{label}.preview.example.org;" in r.headers["content-security-policy"] and "frame-src" not in r.headers["content-security-policy"]
    # Once the domain is set, its previews are framed over https only.
    assert (await client.patch("/api/admin/projects/settings", headers=hdr(user), json={"preview_domain": "*.preview.example.org"})).status_code == 200
    r = await client.get(F, params={"h": f"{label}.preview.example.org"})
    assert r.status_code == 200 and f"frame-src https://{label}.preview.example.org;" in r.headers["content-security-policy"] and "http://" not in r.headers["content-security-policy"]
    # At a preview's own host there is no such page (there is no Promptly there).
    assert (await client.get(F, params={"h": host}, headers={"Host": host})).status_code == 404
