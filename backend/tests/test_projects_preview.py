"""Projects: the live preview.

The owner sees the project running inside Promptly. What is tested here is the
server's end: who may open and see a preview, that a previewed page can never
act as Promptly (isolation headers, a key in the path and no session), what is
taken out of a request on its way to the app and out of the app's answer on
its way back, and the limits. The computer is the stand-in
(``projects_fake.py`` + ``projects_preview_fake.py``): an "app" is a function.
"""
from __future__ import annotations

import asyncio
import json
import uuid
from typing import Any

import pytest

from tests import test_projects_loop as loop
from tests.projects_fake import client, hdr, paired, person, project, turn_on, wait  # noqa: F401
from tests.projects_preview_fake import Answer

P = "/api/projects"
PAGE = "<!doctype html><title>Shop</title><link rel=stylesheet href=style.css><h1>Shop</h1>"
FILES = {"index.html": PAGE, "style.css": "h1{color:teal}", "docs/index.html": "<h1>Docs</h1>", ".env": "SECRET=hunter2", "README.md": "hello"}


@pytest.fixture(autouse=True)
def _clean():
    from app.billing import pricing
    from app.projects import engine, preview

    pricing.invalidate_price_cache()
    engine.reset()
    preview.reset()
    yield
    engine.reset()
    preview.reset()
    pricing.invalidate_price_cache()


async def _made(client, user, files: dict[str, str] | None = None):
    await turn_on(client, user)
    pc = await paired(client, user)
    proj = await project(client, user, pc)
    pc.folders[proj["folder"]["id"]]["files"] = dict(files if files is not None else FILES)
    return pc, proj


async def _static(client, user, files: dict[str, str] | None = None):
    pc, proj = await _made(client, user, files)
    r = await client.post(f"{P}/{proj['id']}/preview", headers=hdr(user), json={"static_dir": ""})
    assert r.status_code == 200, r.text
    return pc, proj, r.json()["preview"]["url"]


async def _app(client, user, app, port: int = 5173):
    pc, proj = await _made(client, user)
    pc.preview.apps[port] = app
    r = await client.post(f"{P}/{proj['id']}/preview", headers=hdr(user), json={"port": port})
    assert r.status_code == 200, r.text
    return pc, proj, r.json()["preview"]["url"]


def _isolated(r) -> None:
    """Every answer of the preview route, whatever it is, is one the browser will not run as Promptly."""
    csp = r.headers["content-security-policy"]
    assert csp.startswith("sandbox ") and "allow-same-origin" not in csp and "allow-top-navigation" not in csp, csp
    assert "allow-scripts" in csp and "frame-ancestors 'self'" in csp
    assert r.headers["referrer-policy"] == "no-referrer"
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["access-control-allow-origin"] == "*" and "access-control-allow-credentials" not in r.headers
    assert "set-cookie" not in r.headers and "x-frame-options" not in r.headers


# ------------------------------------------------------------------ who may


async def test_only_the_owner_starts_sees_and_stops_a_preview(user, client, db):
    pc, proj = await _made(client, user)
    mine = f"{P}/{proj['id']}/preview"
    nothing = (await client.get(mine, headers=hdr(user))).json()
    assert nothing == {"computer_online": True, "preview": None, "ports": []}
    # Something is listening in the sandbox: it is offered.
    pc.preview.apps[5173] = lambda ask: Answer(body=b"app")
    assert (await client.get(mine, headers=hdr(user))).json()["ports"] == [5173]

    other_admin = await person(db, "admin")
    someone = await person(db, "user")
    for who in (other_admin, someone):
        assert (await client.get(mine, headers=hdr(who))).status_code == 404
        assert (await client.post(mine, headers=hdr(who), json={"static_dir": ""})).status_code == 404
        assert (await client.delete(mine, headers=hdr(who))).status_code == 404
    for call in (client.get(mine), client.post(mine, json={"static_dir": ""}), client.delete(mine)):
        assert (await call).status_code == 401
    assert not [m for m in pc.asked if m["op"] == "preview.open"], "none of that reached the computer"

    # One thing or the other, and only a real port.
    for bad in ({}, {"port": 5173, "static_dir": ""}, {"port": 80}, {"port": 70000}, {"port": "x"}, {"static_dir": "a" * 500}, {"command": "npm run dev"}):
        assert (await client.post(mine, headers=hdr(user), json=bad)).status_code == 422, bad
    for outside in ("../x", ".git", "nowhere"):
        r = await client.post(mine, headers=hdr(user), json={"static_dir": outside})
        assert r.status_code == 422, (outside, r.text)

    r = await client.post(mine, headers=hdr(user), json={"static_dir": ""})
    assert r.status_code == 200, r.text
    shown = r.json()["preview"]
    assert shown["mode"] == "static" and shown["url"].startswith("/api/projects/pv/") and shown["url"].endswith("/")
    key = shown["url"].split("/")[4]
    assert len(key) >= 40
    assert (await client.get(mine, headers=hdr(user))).json()["preview"]["url"] == shown["url"]
    # The key is given to the owner and nobody else: no other route of Projects says it.
    for path in (P, f"{P}/{proj['id']}", f"{P}/runners"):
        assert key not in (await client.get(path, headers=hdr(user))).text
    assert (await client.get(mine, headers=hdr(other_admin))).status_code == 404

    # The runner was told the path prefix (for an app that has to be told), and nothing else of the key.
    opened = [m for m in pc.asked if m["op"] == "preview.open"][-1]
    assert opened["args"] == {"base": shown["url"], "wait_s": 20, "static_dir": ""} and opened["folder"] == proj["folder"]["id"]

    assert (await client.delete(mine, headers=hdr(user))).json() == {"stopped": True}
    assert (await client.get(mine, headers=hdr(user))).json()["preview"] is None
    assert (await client.get(shown["url"])).status_code == 404
    assert (await client.delete(mine, headers=hdr(user))).json() == {"stopped": False}


async def test_a_page_is_served_to_whoever_holds_the_key_and_isolated_from_promptly(user, client, db):
    pc, proj, url = await _static(client, user)
    # No session at all: the key in the path is what opens it.
    r = await client.get(url)
    assert r.status_code == 200 and r.text == PAGE and r.headers["content-type"].startswith("text/html")
    _isolated(r)
    css = await client.get(url + "style.css?v=2")
    assert css.text == "h1{color:teal}" and css.headers["content-type"].startswith("text/css")
    _isolated(css)
    assert (await client.get(url + "docs/")).text == "<h1>Docs</h1>"
    # Hidden files are not pages.
    hidden = await client.get(url + ".env")
    assert hidden.status_code == 404 and "hunter2" not in hidden.text
    _isolated(hidden)
    # Without the closing slash the browser is sent to the one with (relative links depend on it).
    bare = await client.get(url[:-1] + "?x=1")
    assert bare.status_code == 308 and bare.headers["location"] == url + "?x=1"
    _isolated(bare)
    # A folder without its slash stays inside the preview.
    moved = await client.get(url + "docs")
    assert moved.status_code == 301 and moved.headers["location"] == url + "docs/"

    # A key that is wrong, the wrong shape, or someone's guess: the same plain no, still isolated.
    key = url.split("/")[4]
    for bad in (key[:-1] + ("A" if key[-1] != "A" else "B"), "x" * 43, "short", key + "extra" * 10, "%2e%2e", "pv"):
        r = await client.get(f"/api/projects/pv/{bad}/")
        assert r.status_code == 404 and "Shop" not in r.text, bad
        _isolated(r)
        assert (await client.get(f"/api/projects/pv/{bad}")).status_code == 404
    # Nothing else of the server is reachable through the route.
    for path in ("//evil.example/x", "/\\evil"):
        r = await client.get(url[:-1] + path)
        assert r.status_code in (400, 404), path
        _isolated(r)
    asked = [a["path"] for a in pc.preview.asked]
    assert all(p.startswith("/") and not p.startswith("//") for p in asked), asked
    # The session is not what opens it, and a signed-in stranger with the key sees only the app.
    stranger = await person(db, "user")
    assert (await client.get(url, headers=hdr(stranger))).text == PAGE


async def test_the_browsers_own_question_before_a_cross_origin_request_is_answered_here(user, client, db):
    pc, proj, url = await _app(client, user, lambda ask: Answer(body=b"ok"))
    before = len(pc.preview.asked)
    r = await client.options(url + "api/items", headers={"Origin": "null", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type, x-app"})
    assert r.status_code == 204 and r.headers["access-control-allow-origin"] == "*"
    assert "POST" in r.headers["access-control-allow-methods"] and r.headers["access-control-allow-headers"] == "content-type, x-app"
    assert "access-control-allow-credentials" not in r.headers
    _isolated(r)
    assert len(pc.preview.asked) == before, "the app is not asked"
    # An OPTIONS of the app's own goes to the app.
    assert (await client.options(url + "api/items")).text == "ok"


# ------------------------------------------------------------------ what crosses


async def test_promptlys_cookies_and_sign_in_never_reach_the_app(user, client, db):
    pc, proj, url = await _app(client, user, lambda ask: Answer(body=b"ok"))
    token = hdr(user)["Authorization"]
    sent = {
        "Cookie": "refresh_token=secret-session; theme=dark",
        "Authorization": token,
        "Referer": "https://promptly.example/projects/p/1",
        "Origin": "https://promptly.example",
        "X-Forwarded-For": "203.0.113.7",
        "X-Real-IP": "203.0.113.7",
        "CF-Connecting-IP": "203.0.113.7",
        "Forwarded": "for=203.0.113.7",
        "Sec-Fetch-Site": "same-origin",
        "Sec-Fetch-Mode": "navigate",
        "X-App": "kept",
        "Accept-Language": "en-AU",
        "If-None-Match": '"abc"',
    }
    assert (await client.get(url + "page?x=1&y=%20z", headers=sent)).text == "ok"
    ask = pc.preview.asked[-1]
    got = {k.lower(): v for k, v in ask["headers"]}
    assert ask["path"] == "/page?x=1&y=%20z" and ask["method"] == "GET"
    for gone in ("cookie", "authorization", "referer", "origin", "x-forwarded-for", "x-real-ip", "cf-connecting-ip", "forwarded", "sec-fetch-site", "sec-fetch-mode", "host"):
        assert gone not in got, gone
    assert got["x-app"] == "kept" and got["accept-language"] == "en-AU" and got["if-none-match"] == '"abc"'
    assert "secret-session" not in json.dumps(ask["headers"]) and token not in json.dumps(ask["headers"])

    # A header the app's own page put on its own request does go on (the browser, not the page, says which it is)...
    await client.post(url + "api/login", headers={"Authorization": "Bearer the-apps-own", "Sec-Fetch-Site": "cross-site", "Content-Type": "application/json"}, content=b'{"a":1}')
    ask = pc.preview.asked[-1]
    got = {k.lower(): v for k, v in ask["headers"]}
    assert got["authorization"] == "Bearer the-apps-own" and ask["body"] == b'{"a":1}' and got["content-type"] == "application/json"
    # ...and to the app a change is a request from its own page.
    assert got["origin"] == "http://localhost:5173"
    # But never one a page of Promptly's own attached, nor one typed into the address bar.
    for site in ("same-origin", "same-site", "none", None):
        headers = {"Authorization": token} | ({"Sec-Fetch-Site": site} if site else {})
        await client.get(url, headers=headers)
        assert "authorization" not in {k.lower() for k, _ in pc.preview.asked[-1]["headers"]}, site


async def test_the_apps_answer_is_an_allow_list_and_it_cannot_loosen_anything(user, client, db):
    def app(ask):
        return Answer(
            200,
            [
                ["Content-Type", "text/html; charset=utf-8"],
                ["Set-Cookie", "refresh_token=planted; Path=/"],
                ["Set-Cookie2", "x=1"],
                ["Content-Security-Policy", "default-src *; sandbox allow-same-origin allow-scripts"],
                ["Content-Security-Policy-Report-Only", "default-src *"],
                ["X-Frame-Options", "DENY"],
                ["X-Accel-Redirect", "/internal/media/someone-elses.jpg"],
                ["X-Accel-Buffering", "no"],
                ["Clear-Site-Data", '"cookies", "storage"'],
                ["Service-Worker-Allowed", "/"],
                ["Strict-Transport-Security", "max-age=0"],
                ["Access-Control-Allow-Origin", "https://evil.example"],
                ["Access-Control-Allow-Credentials", "true"],
                ["Cross-Origin-Resource-Policy", "same-origin"],
                ["Referrer-Policy", "unsafe-url"],
                ["WWW-Authenticate", 'Basic realm="x"'],
                ["Refresh", "0; url=https://evil.example"],
                ["Link", "</api/auth/me>; rel=preload"],
                ["X-Content-Type-Options", "sniff-away"],
                ["Bad Name", "x"],
                ["X-Custom", "kept"],
                ["ETag", '"v1"'],
                ["Cache-Control", "max-age=60"],
                ["Content-Disposition", "inline"],
            ],
            b"<p>app</p>",
        )

    pc, proj, url = await _app(client, user, app)
    r = await client.get(url)
    assert r.status_code == 200 and r.text == "<p>app</p>"
    _isolated(r)
    for gone in ("set-cookie", "set-cookie2", "content-security-policy-report-only", "x-frame-options", "x-accel-redirect", "x-accel-buffering", "clear-site-data", "service-worker-allowed", "strict-transport-security", "access-control-allow-credentials", "www-authenticate", "refresh", "link"):
        assert gone not in r.headers, gone
    assert r.headers.get_list("content-security-policy") == [r.headers["content-security-policy"]], "one policy: this route's"
    assert r.headers["cross-origin-resource-policy"] == "cross-origin"
    assert (r.headers["x-custom"], r.headers["etag"], r.headers["cache-control"], r.headers["content-disposition"]) == ("kept", '"v1"', "max-age=60", "inline")
    assert "planted" not in str(r.headers) and "evil.example" not in str(r.headers)


async def test_a_redirect_inside_the_app_stays_inside_the_preview(user, client, db):
    where = {"to": "/login?next=%2Fcart"}
    pc, proj, url = await _app(client, user, lambda ask: Answer(302, [["Location", where["to"]]], b""))
    base = url[:-1]
    for to, want in (
        ("/login?next=%2Fcart", base + "/login?next=%2Fcart"),
        ("/", base + "/"),
        ("http://localhost:5173/a/b", base + "/a/b"),
        ("http://127.0.0.1:5173", base + "/"),
        ("http://[::1]:5173/x", base + "/x"),
        ("next/page", "next/page"),
        ("https://example.com/away", "https://example.com/away"),
        ("http://localhost:9999/other-port", "http://localhost:9999/other-port"),
        ("//evil.example/x", "//evil.example/x"),
        (url + "already", url + "already"),
    ):
        where["to"] = to
        r = await client.get(url + "go")
        assert r.status_code == 302 and r.headers["location"] == want, to
        _isolated(r)
    assert len([a for a in pc.preview.asked if a["path"] == "/go"]) == 10, "handed back each time, never followed here"


async def test_a_large_answer_and_a_stream_of_events_come_in_pieces(user, client, db):
    big = bytes(i % 251 for i in range(700_000))

    def app(ask):
        if ask["path"] == "/big":
            return Answer(200, [["Content-Type", "application/octet-stream"], ["Content-Length", str(len(big))]], big)
        if ask["path"] == "/events":
            return Answer(200, [["Content-Type", "text/event-stream"]], b"", pieces=[b"data: 1\n\n", b"data: 2\n\n", b"data: 3\n\n"])
        if ask["path"] == "/nothing":
            return Answer(204, [], b"")
        return Answer(304, [["ETag", '"v1"']], b"")

    pc, proj, url = await _app(client, user, app)
    r = await client.get(url + "big")
    assert r.status_code == 200 and r.content == big
    _isolated(r)
    reads = [m for m in pc.asked if m["op"] == "preview.read"]
    assert len(reads) == 2 and all(m["args"]["wait_ms"] == 15000 for m in reads), "one piece with the head, the rest asked for"
    assert all(len(m["args"]) == 3 for m in reads)
    events = await client.get(url + "events")
    assert events.text == "data: 1\n\ndata: 2\n\ndata: 3\n\n" and events.headers["content-type"].startswith("text/event-stream")
    assert (await client.get(url + "nothing")).status_code == 204
    cached = await client.get(url + "page", headers={"If-None-Match": '"v1"'})
    assert cached.status_code == 304 and cached.content == b""
    head = await client.head(url + "big")
    assert head.status_code == 200 and head.content == b""
    from app.projects import preview

    pv = preview.of_project(uuid.UUID(proj["id"]))
    assert pv is not None and (pv.open, pv.starting) == (0, 0), "nothing is left counted as open"
    assert pc.preview.streams == {}


async def test_a_request_body_goes_up_in_pieces_and_has_a_ceiling(user, client, db):
    pc, proj, url = await _app(client, user, lambda ask: Answer(201, [["Content-Type", "text/plain"]], f"got {len(ask['body'])}".encode()))
    body = bytes(i % 7 for i in range(600_000))
    r = await client.post(url + "upload", content=body)
    assert r.status_code == 201 and r.text == "got 600000"
    assert pc.preview.asked[-1]["body"] == body
    fetch = [m for m in pc.asked if m["op"] == "preview.fetch"][-1]
    writes = [m for m in pc.asked if m["op"] == "preview.write"]
    assert fetch["args"]["length"] == 600_000 and fetch["args"]["more"] is True
    assert [w["args"]["end"] for w in writes] == [False, True]
    # No frame to the computer carries more than one piece.
    assert max(len(m["args"].get("body", "")) for m in [fetch, *writes]) <= 349_528
    # Too much is refused here, before the computer hears of it.
    before = len(pc.asked)
    r = await client.post(url + "upload", headers={"Content-Length": str(40 * 1024 * 1024)}, content=b"x")
    assert r.status_code == 413
    _isolated(r)
    assert len(pc.asked) == before


# ------------------------------------------------------------------ the limits


async def test_a_key_runs_out_and_a_stopped_preview_is_gone(user, client, db):
    from app.projects import preview

    pc, proj, url = await _static(client, user)
    pv = preview.of_project(uuid.UUID(proj["id"]))
    assert pv is not None and (await client.get(url)).status_code == 200
    # Used a moment ago: still good. Not used for two hours: gone.
    pv.used -= preview.IDLE_S - 60
    assert (await client.get(url)).status_code == 200
    pv.used -= preview.IDLE_S + 1
    assert (await client.get(url)).status_code == 404
    assert preview.of_project(uuid.UUID(proj["id"])) is None
    assert (await client.get(f"{P}/{proj['id']}/preview", headers=hdr(user))).json()["preview"] is None

    # Twelve hours old, however busy.
    url = (await client.post(f"{P}/{proj['id']}/preview", headers=hdr(user), json={"static_dir": ""})).json()["preview"]["url"]
    pv = preview.of_project(uuid.UUID(proj["id"]))
    pv.born -= preview.MAX_AGE_S + 1
    assert (await client.get(url)).status_code == 404

    # Starting another makes a new key: the old address stops working at once.
    first = (await client.post(f"{P}/{proj['id']}/preview", headers=hdr(user), json={"static_dir": ""})).json()["preview"]["url"]
    second = (await client.post(f"{P}/{proj['id']}/preview", headers=hdr(user), json={"static_dir": "docs"})).json()["preview"]["url"]
    assert first != second and (await client.get(first)).status_code == 404
    assert (await client.get(second)).text == "<h1>Docs</h1>"

    # Deleting the project stops it, on the computer too.
    assert (await client.delete(f"{P}/{proj['id']}", headers=hdr(user))).status_code == 200
    assert (await client.get(second)).status_code == 404
    assert pc.preview.open == {}


async def test_a_key_does_not_outlive_its_owners_access(user, client, db):
    from app.projects import preview

    pc, proj, url = await _static(client, user)
    pv = preview.of_project(uuid.UUID(proj["id"]))
    boss = await person(db, "admin")
    # Still an admin: looked at again after a minute, and fine.
    pv.checked -= preview.RECHECK_S + 1
    assert (await client.get(url)).status_code == 200
    # No longer an admin: within the minute nothing changes, after it the key is dead for whoever holds it.
    user.role = "user"
    await db.commit()
    assert (await client.get(url)).status_code == 200
    pv.checked -= preview.RECHECK_S + 1
    r = await client.get(url)
    assert r.status_code == 404
    _isolated(r)
    assert preview.of_project(uuid.UUID(proj["id"])) is None
    user.role = "admin"
    await db.commit()

    # Projects switched off: every preview's address stops at once.
    url = (await client.post(f"{P}/{proj['id']}/preview", headers=hdr(user), json={"static_dir": ""})).json()["preview"]["url"]
    assert (await client.get(url)).status_code == 200
    await turn_on(client, boss, False)
    assert (await client.get(url)).status_code == 404
    await turn_on(client, boss, True)
    assert (await client.get(url)).status_code == 404, "and turning it back on brings none of them back"


async def test_too_much_at_once_an_app_that_is_not_up_and_a_computer_that_is_away(user, client, db):
    from app.projects import preview

    pc, proj, url = await _app(client, user, lambda ask: Answer(body=b"up"))
    pv = preview.of_project(uuid.UUID(proj["id"]))
    before = len(pc.asked)
    for attr, most in (("open", preview.MAX_OPEN), ("starting", preview.MAX_STARTING)):
        setattr(pv, attr, most)
        r = await client.get(url)
        assert r.status_code == 503 and r.headers["retry-after"] == "2", attr
        _isolated(r)
        setattr(pv, attr, 0)
    assert len(pc.asked) == before, "the computer was not asked"

    # Nothing answering on the port yet: a page that tries again by itself, for a person; plain words for a script.
    app = pc.preview.apps.pop(5173)
    r = await client.get(url, headers={"Accept": "text/html,*/*"})
    assert r.status_code == 502 and 'http-equiv="refresh"' in r.text and "port 5173" in r.text
    _isolated(r)
    r = await client.get(url + "app.js", headers={"Accept": "*/*"})
    assert r.status_code == 502 and "<" not in r.text
    state = (await client.get(f"{P}/{proj['id']}/preview", headers=hdr(user))).json()
    assert state["preview"]["listening"] is False and state["preview"]["port"] == 5173
    pc.preview.apps[5173] = app
    assert (await client.get(url)).text == "up"

    # Paused on the computer.
    pc.fail["preview.fetch"] = ("Paused.", "paused")
    r = await client.get(url)
    assert r.status_code == 503 and "paused" in r.text.lower()
    pc.fail.clear()

    # The computer goes away: nothing is shown, and the preview is still there when it is back.
    await pc.drop()
    r = await client.get(url, headers={"Accept": "text/html"})
    assert r.status_code == 503 and "away" in r.text
    _isolated(r)
    state = (await client.get(f"{P}/{proj['id']}/preview", headers=hdr(user))).json()
    assert state["computer_online"] is False and state["preview"]["url"] == url
    assert (await client.post(f"{P}/{proj['id']}/preview", headers=hdr(user), json={"port": 5173})).status_code == 409
    await pc.connect()
    await wait(lambda: __import__("app.projects.relay", fromlist=["x"]).online(uuid.UUID(pc.runner_id)))
    assert (await client.get(url)).text == "up"

    # The computer has stopped it behind this server's back: gone here too.
    pc.preview.open.clear()
    r = await client.get(url)
    assert r.status_code == 410
    _isolated(r)
    assert (await client.get(url)).status_code == 404


async def test_a_computer_that_answers_nonsense_cannot_get_anything_through(user, client, db):
    pc, proj, url = await _app(client, user, lambda ask: Answer(body=b"fine"))
    fid = proj["folder"]["id"]

    async def answer(data: Any):
        """The next fetch is answered with exactly this."""

        async def do(runner, rid, op, args, msg, folder):
            await runner._finish(rid, ok=True, data=data)

        real = pc.preview.do
        pc.preview.do = lambda *a: do(pc, *a[1:])  # type: ignore[method-assign]
        try:
            return await client.get(url)
        finally:
            pc.preview.do = real  # type: ignore[method-assign]

    for bad in (
        "not a dict",
        {"status": "200", "headers": [], "body": "", "done": True},
        {"status": 99, "headers": [], "body": "", "done": True},
        {"status": 101, "headers": [], "body": "", "done": True},
        {"status": 700, "headers": [], "body": "", "done": True},
        {"status": True, "headers": [], "body": "", "done": True},
        {"status": 200, "headers": [], "body": "@@not base64@@", "done": True},
        {"status": 200, "headers": [], "body": 5, "done": True},
        {"status": 200, "headers": [], "body": "QUFB" * 90_000, "done": True},
    ):
        r = await answer(bad)
        assert r.status_code == 502, bad if isinstance(bad, str) else {k: str(v)[:40] for k, v in bad.items()}
        _isolated(r)
    # Headers of the wrong shape are left out, not passed on.
    r = await answer({"status": 200, "headers": [["Set-Cookie", "a=b"], ["X-Ok", "yes"], ["X-Bad", "a\r\nSet-Cookie: c=d"], ["X Bad", "v"], [1, 2], "x", ["X-Long", "v" * 9000], ["Location", "/\r\nSet-Cookie: e=f"]], "body": "aGk=", "done": True})
    assert r.status_code == 200 and r.text == "hi" and r.headers["x-ok"] == "yes"
    assert "set-cookie" not in r.headers and "x-bad" not in r.headers and "x-long" not in r.headers and "location" not in r.headers
    _isolated(r)
    assert fid in pc.preview.open


# ------------------------------------------------------------------ the agent's tools


async def test_an_agent_starts_and_stops_a_preview_and_never_learns_its_address(user, client, db, provider, monkeypatch):
    from app.projects import preview

    pc, proj, thread = await loop._world(client, db, user, provider, files={"index.html": "<h1>hi</h1>"})
    pc.preview.commands["npm run dev"] = (5173, lambda ask: Answer(body=f"dev {ask['path']}".encode()))
    model = loop.Model(
        monkeypatch,
        [
            loop.call(("preview_start", {"command": "npm run dev"})),
            loop.say("It is up: look at the Preview tab."),
        ],
    )
    turn = await loop._ask(client, user, thread, "Show me")
    t = await loop._settled(client, user, turn["id"])
    assert t["status"] == "done", t
    pv = preview.of_project(uuid.UUID(proj["id"]))
    assert pv is not None and pv.mode == "port" and pv.port == 5173 and pv.by_command
    # The computer was told the path prefix; the model, the steps and the page's events were told no key.
    opened = [m for m in pc.asked if m["op"] == "preview.open"][-1]
    assert opened["args"] == {"base": pv.base, "wait_s": 20, "command": "npm run dev"}
    assert pv.key not in json.dumps(t) and pv.key not in json.dumps(model.asked[1]["messages"])
    told = json.loads(model.asked[1]["messages"][-1]["content"])
    assert told["ok"] is True and told["data"]["open"] is True and told["data"]["showing"] == "port 5173" and told["data"]["listening"] is True
    assert "Preview tab" in told["data"]["note"] and "ready on" in told["data"]["log"]
    # The owner sees it.
    state = (await client.get(f"{P}/{proj['id']}/preview", headers=hdr(user))).json()
    assert state["preview"]["url"] == pv.base and state["preview"]["running"] is True and state["ports"] == []
    assert (await client.get(pv.base + "cart")).text == "dev /cart"

    # A second one replaces it; stopping stops the app that was started.
    loop.Model(monkeypatch, [loop.call(("preview_start", {"static_dir": ""})), loop.call(("preview_stop", {})), loop.call(("preview_start", {})), loop.call(("preview_start", {"port": 22})), loop.say("Stopped.")])
    old = pv.base
    turn = await loop._ask(client, user, thread, "Now the plain page, then stop")
    t = await loop._settled(client, user, turn["id"])
    assert t["status"] == "done", t
    results = [s["payload"] for s in t["steps"] if s["kind"] == "result"]
    assert [r["ok"] for r in results] == [True, True, False, False]
    assert results[0]["data"]["showing"] == "the folder (the project folder)" and results[1]["data"] == {"stopped": True}
    assert results[2]["code"] == "refused" and results[3]["code"] == "bad_call"
    assert pc.preview.stopped == ["npm run dev"] and pc.preview.open == {}
    assert preview.of_project(uuid.UUID(proj["id"])) is None
    assert (await client.get(old)).status_code == 404


async def test_an_app_that_was_told_its_prefix_is_asked_for_whole_paths(user, client, db, provider, monkeypatch):
    """A dev server given a base path (``--base "$PROMPTLY_PREVIEW_BASE"``) serves under
    it and expects to be asked for it; anything else is asked for paths from ``/``."""
    from app.projects import preview

    pc, proj, thread = await loop._world(client, db, user, provider, files={"index.html": "hi"})
    vite = 'npx vite --port 5173 --base "$PROMPTLY_PREVIEW_BASE"'
    pc.preview.commands[vite] = (5173, lambda ask: Answer(302, [["Location", ask["path"] + "login"]], b"") if ask["path"].endswith("/go/") else Answer(body=ask["path"].encode()))
    pc.preview.commands["python -m http.server 8000"] = (8000, lambda ask: Answer(body=ask["path"].encode()))
    loop.Model(monkeypatch, [loop.call(("preview_start", {"command": vite})), loop.say("Up.")])
    t = await loop._settled(client, user, (await loop._ask(client, user, thread, "Show me"))["id"])
    assert t["status"] == "done", t
    pv = preview.of_project(uuid.UUID(proj["id"]))
    assert pv.keep_prefix is True
    assert (await client.get(pv.base + "src/main.js?v=1")).text == pv.base + "src/main.js?v=1"
    assert (await client.get(pv.base)).text == pv.base
    # Its own redirects already carry the prefix: they are left as they are.
    r = await client.get(pv.base + "go/")
    assert r.status_code == 302 and r.headers["location"] == pv.base + "go/login"
    ws = await Socket(pv.base + "hmr").open()
    await ws.hear("websocket.accept")
    assert pc.preview.asked[-1]["path"] == pv.base + "hmr?token=abc"
    await ws.leave()
    result = next(s["payload"] for s in t["steps"] if s["kind"] == "result")
    assert result["data"]["paths"] == "The app is asked for whole paths, prefix included." and pv.key not in json.dumps(result)

    # A plain server knows nothing of the prefix: it is taken off. And the model may say which it wants.
    for args, kept in (({"command": "python -m http.server 8000"}, False), ({"command": "python -m http.server 8000", "keep_base": True}, True), ({"command": vite, "keep_base": False}, False)):
        loop.Model(monkeypatch, [loop.call(("preview_start", args)), loop.say("Up.")])
        t = await loop._settled(client, user, (await loop._ask(client, user, thread, "Again"))["id"])
        pv = preview.of_project(uuid.UUID(proj["id"]))
        assert pv.keep_prefix is kept, args
        assert (await client.get(pv.base + "a/b")).text == (pv.base + "a/b" if kept else "/a/b"), args
        assert "keep_base" not in [m for m in pc.asked if m["op"] == "preview.open"][-1]["args"]


async def test_a_preview_the_server_knows_nothing_of_is_stopped(user, client, db):
    """After a server restart the computer may still be showing something whose key is gone."""
    from app.projects import preview

    pc, proj, url = await _app(client, user, lambda ask: Answer(body=b"x"))
    preview.reset()
    assert (await client.get(url)).status_code == 404
    state = (await client.get(f"{P}/{proj['id']}/preview", headers=hdr(user))).json()
    assert state["preview"] is None and pc.preview.open == {}
    # And the port is offered again.
    assert (await client.get(f"{P}/{proj['id']}/preview", headers=hdr(user))).json()["ports"] == [5173]


# ------------------------------------------------------------------ live reload (a WebSocket)


class Socket:
    """A browser's WebSocket to the app, driven as an ASGI client."""

    def __init__(self, path: str, subprotocols: list[str] | None = None) -> None:
        self.path, self.subprotocols = path, subprotocols or []
        self.to_app: asyncio.Queue = asyncio.Queue()
        self.from_app: asyncio.Queue = asyncio.Queue()
        self.accepted: dict[str, Any] | None = None
        self.closed: int | None = None
        self.task: asyncio.Task | None = None

    async def open(self) -> "Socket":
        from app.main import app

        scope = {
            "type": "websocket", "asgi": {"version": "3.0", "spec_version": "2.3"}, "http_version": "1.1", "scheme": "ws",
            "path": self.path, "raw_path": self.path.encode(), "query_string": b"token=abc", "root_path": "",
            "headers": [(b"host", b"test"), (b"origin", b"null"), (b"cookie", b"refresh_token=secret-session"), (b"user-agent", b"TestBrowser/1.0")],
            "client": ("203.0.113.9", 50001), "server": ("test", 80), "subprotocols": self.subprotocols, "state": {},
        }  # fmt: skip
        await self.to_app.put({"type": "websocket.connect"})
        self.task = asyncio.create_task(app(scope, self.to_app.get, self._send))
        return self

    async def _send(self, msg: dict[str, Any]) -> None:
        if msg["type"] == "websocket.accept":
            self.accepted = msg
        elif msg["type"] == "websocket.close" or msg["type"] == "websocket.http.response.start":
            self.closed = msg.get("code", msg.get("status", 1000))
        await self.from_app.put(msg)

    async def hear(self, kind: str = "websocket.send", seconds: float = 3.0) -> dict[str, Any]:
        while True:
            msg = await asyncio.wait_for(self.from_app.get(), timeout=seconds)
            if msg["type"] == kind:
                return msg

    async def say(self, text: str) -> None:
        await self.to_app.put({"type": "websocket.receive", "text": text})

    async def leave(self) -> None:
        await self.to_app.put({"type": "websocket.disconnect", "code": 1001})
        if self.task is not None:
            await asyncio.wait_for(asyncio.shield(self.task), timeout=3)


async def test_a_websocket_of_the_app_is_passed_through_both_ways(user, client, db):
    from app.projects import preview

    pc, proj, url = await _app(client, user, lambda ask: Answer(body=b"page"))
    ws = await Socket(url + "hmr", ["vite-hmr", "other"]).open()
    accepted = await ws.hear("websocket.accept")
    assert accepted.get("subprotocol") == "vite-hmr"
    ask = pc.preview.asked[-1]
    got = {k.lower(): v for k, v in ask["headers"]}
    assert ask["upgrade"] is True and ask["path"] == "/hmr?token=abc"
    assert got["sec-websocket-version"] == "13" and got["origin"] == "http://localhost:5173" and got["sec-websocket-protocol"] == "vite-hmr, other"
    assert "cookie" not in got and "secret-session" not in json.dumps(ask["headers"])
    assert (await ws.hear())["text"] == "hello from the app"
    await ws.say("update please")
    assert (await ws.hear())["text"] == "UPDATE PLEASE"
    await ws.say("x" * 70_000)
    assert (await ws.hear())["text"] == "X" * 70_000
    pv = preview.of_project(uuid.UUID(proj["id"]))
    assert pv.sockets == 1
    await ws.leave()
    await wait(lambda: pv.sockets == 0)
    # The app's end was let go of.
    await wait(lambda: pc.preview.streams == {})

    # A wrong key, or a folder of pages (which has no sockets): refused before anything is opened.
    bad = await Socket("/api/projects/pv/" + "x" * 43 + "/hmr").open()
    await bad.task
    assert bad.accepted is None and bad.closed is not None
    await client.post(f"{P}/{proj['id']}/preview", headers=hdr(user), json={"static_dir": ""})
    page = preview.of_project(uuid.UUID(proj["id"]))
    still = await Socket(page.base + "hmr").open()
    await still.task
    assert still.accepted is None
    # Only so many at once.
    await client.post(f"{P}/{proj['id']}/preview", headers=hdr(user), json={"port": 5173})
    pv = preview.of_project(uuid.UUID(proj["id"]))
    pv.sockets = preview.MAX_SOCKETS
    full = await Socket(pv.base + "hmr").open()
    await full.task
    assert full.accepted is None
    pv.sockets = 0


def test_the_websocket_frames_are_read_and_written_right():
    from app.projects import preview_ws as w

    assert w.accept_for("dGhlIHNhbXBsZSBub25jZQ==") == "s3pPLMBiTxaQ9kYGzzhZRbK+xOo="
    # What this server writes is masked, and a reader that unmasks gets it back.
    for size in (0, 5, 125, 126, 65535, 65536, 200_000):
        payload = bytes(i % 256 for i in range(size))
        framed = w.frame(w.BINARY, payload, mask=b"\x01\x02\x03\x04")
        assert framed[1] & 0x80, "masked"
        assert payload == b"" or payload not in framed or size < 4
        assert w.Reader().feed(framed) == [(w.BINARY, payload)]
    # From an app: whole, in pieces, cut anywhere, with a ping in the middle.
    from tests.projects_preview_fake import server_frame

    hello = server_frame(1, b"hello")
    part1 = bytes([0x01, 3]) + b"abc"
    ping = server_frame(9, b"p")
    part2 = bytes([0x80, 3]) + b"def"
    stream = hello + part1 + ping + part2 + server_frame(8, b"\x03\xe8")
    want = [(w.TEXT, b"hello"), (w.PING, b"p"), (w.TEXT, b"abcdef"), (w.CLOSE, b"\x03\xe8")]
    assert w.Reader().feed(stream) == want
    for cut in range(1, len(stream)):
        r = w.Reader()
        assert r.feed(stream[:cut]) + r.feed(stream[cut:]) == want, cut
    one = w.Reader()
    assert [m for b in stream for m in one.feed(bytes([b]))] == want
    # What isn't the protocol, or is far too much, ends it.
    for bad in (bytes([0xC1, 1]) + b"x", bytes([0x83, 1]) + b"x", bytes([0x80, 1]) + b"x", bytes([0x09, 1]) + b"x", bytes([0x89, 126, 0, 200]) + b"x" * 200, server_frame(1, b"a")[:1] + b"\x7f" + (10**9).to_bytes(8, "big")):
        with pytest.raises(w.Broken):
            w.Reader().feed(bad)
    small = w.Reader(max_message=10)
    with pytest.raises(w.Broken):
        small.feed(bytes([0x01, 6]) + b"aaaaaa" + bytes([0x80, 6]) + b"bbbbbb")


# ------------------------------------------------------------------ with the rest of Projects (decisions, crews, Docker, rewind)


async def test_a_rewind_and_its_undo_stop_an_open_preview(user, client, db, provider, monkeypatch):
    """The app runs in the sandbox on the folder as it was, and may have been
    started by the request being taken back: any rewind closes the preview."""
    from app.projects import preview

    pc, proj, thread = await loop._world(client, db, user, provider, files={"index.html": "<h1>hi</h1>"})
    pid = uuid.UUID(proj["id"])
    pc.preview.commands["npm run dev"] = (5173, lambda ask: Answer(body=b"dev"))
    loop.Model(monkeypatch, [loop.call(("write_file", {"path": "index.html", "text": "<h1>new</h1>"})), loop.call(("preview_start", {"command": "npm run dev"})), loop.say("Up.")])
    turn = await loop._ask(client, user, thread, "Change it and show me")
    t = await loop._settled(client, user, turn["id"])
    assert t["status"] == "done", t
    pv = preview.of_project(pid)
    assert pv is not None and (await client.get(pv.base)).text == "dev"

    r = await client.post(f"{P}/{proj['id']}/rewind", headers=hdr(user), json={"turn_id": turn["id"]})
    assert r.status_code == 200, r.text
    assert r.json()["preview_closed"] is True
    # Its key stops working at once, the computer stopped the app it had started, and the folder is back.
    assert preview.of_project(pid) is None and (await client.get(pv.base)).status_code == 404
    assert pc.preview.stopped == ["npm run dev"] and pc.preview.open == {}
    assert pc.folders[proj["folder"]["id"]]["files"]["index.html"] == "<h1>hi</h1>"
    # The app was stopped before the files were put back, not after.
    ops = [m["op"] for m in pc.asked]
    assert ops.index("preview.close") < len(ops) - 1 - ops[::-1].index("cp.restore")
    assert (await client.get(f"{P}/{proj['id']}/preview", headers=hdr(user))).json()["preview"] is None

    # One the owner started since goes the same way when the rewind is undone.
    r = await client.post(f"{P}/{proj['id']}/preview", headers=hdr(user), json={"static_dir": ""})
    assert r.status_code == 200, r.text
    r = await client.post(f"{P}/{proj['id']}/rewind/undo", headers=hdr(user))
    assert r.status_code == 200 and r.json()["preview_closed"] is True, r.text
    assert preview.of_project(pid) is None and pc.preview.open == {}
    # With nothing open, a rewind says so and asks the computer to close nothing.
    closes = len([m for m in pc.asked if m["op"] == "preview.close"])
    r = await client.post(f"{P}/{proj['id']}/rewind", headers=hdr(user), json={"turn_id": turn["id"]})
    assert r.status_code == 200 and r.json()["preview_closed"] is False, r.text
    assert len([m for m in pc.asked if m["op"] == "preview.close"]) == closes


async def test_changing_the_kind_of_project_stops_an_open_preview(user, client, db, provider):
    """Its sandbox is made again as the other kind, and what ran in the old one is gone."""
    from app.projects import preview

    pc, proj, url = await _static(client, user)
    pid = uuid.UUID(proj["id"])
    assert preview.of_project(pid) is not None
    # Something else about the project changes: the preview stays.
    r = await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"name": "Renamed"})
    assert r.status_code == 200 and "preview_closed" not in r.json() and preview.of_project(pid) is not None
    r = await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"uses_docker": True})
    assert r.status_code == 200 and r.json()["uses_docker"] is True and r.json()["preview_closed"] is True, r.text
    assert preview.of_project(pid) is None and pc.preview.open == {} and (await client.get(url)).status_code == 404
    assert [m["op"] for m in pc.asked][-1] == "preview.close"
    # Saying the same kind again changes nothing; with none open, switching back says nothing of a preview.
    r = await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"uses_docker": True})
    assert r.status_code == 200 and "preview_closed" not in r.json()
    r = await client.patch(f"{P}/{proj['id']}", headers=hdr(user), json={"uses_docker": False})
    assert r.status_code == 200 and "preview_closed" not in r.json()


async def test_a_docker_projects_published_port_is_previewed_like_any_port_and_the_pane_switches_between_services(user, client, db, provider):
    """What the services list's "Preview" does: ``preview.open {port}`` on the
    published port. One preview at a time: another service replaces it."""
    from app.projects import memory, preview

    pc, proj = await _made(client, user)
    pid = uuid.UUID(proj["id"])
    pc.preview.apps[8080] = lambda ask: Answer(body=b"web " + ask["path"].encode())
    pc.preview.apps[9000] = lambda ask: Answer(body=b"admin " + ask["path"].encode())
    r = await client.post(f"{P}/{proj['id']}/preview", headers=hdr(user), json={"port": 8080})
    assert r.status_code == 200, r.text
    first = preview.of_project(pid)
    assert first is not None and first.port == 8080 and (await client.get(first.base + "x")).text == "web /x"
    r = await client.post(f"{P}/{proj['id']}/preview", headers=hdr(user), json={"port": 9000})
    assert r.status_code == 200, r.text
    second = preview.of_project(pid)
    assert second is not None and second.port == 9000 and second.key != first.key and second.label != first.label
    assert (await client.get(second.base + "x")).text == "admin /x"
    # The one before is closed: its address answers nothing, and the computer has one open.
    assert (await client.get(first.base + "x")).status_code == 404 and len(pc.preview.open) == 1
    # The agents of a Docker project are told a published port is shown this way.
    lone, lead = memory.docker_block(True), memory.docker_block(True, "orchestrator")
    assert "preview_start {port: <published port>}" in lone and "services list in the Preview pane" in lone
    assert "preview_start {port: <published port>}" in lead and "A builder's copy cannot be previewed." in lead
