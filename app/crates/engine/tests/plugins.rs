//! Plugins from end to end: a server that wants a sign-in, a program on this computer, and
//! what an agent gets of them.

mod common;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use common::*;
use serde_json::{json, Value};

/// A server somewhere, with a sign-in of its own.
#[derive(Default)]
struct There {
    port: u16,
    /// The token that is good now, and the one that gets a new one.
    good: String,
    renew: String,
    given: u32,
    /// What the sign-in page was asked to hold the app to.
    challenge: String,
    calls: Vec<Value>,
    registered: Vec<Value>,
}
type S = Arc<Mutex<There>>;

fn base(s: &S) -> String {
    format!("http://127.0.0.1:{}", s.lock().unwrap().port)
}

async fn mcp(State(s): State<S>, headers: HeaderMap, body: String) -> Response {
    let base = base(&s);
    let mut s = s.lock().unwrap();
    let auth = headers.get("authorization").and_then(|v| v.to_str().ok());
    if s.good.is_empty() || auth != Some(&format!("Bearer {}", s.good)) {
        let where_ = format!("Bearer resource_metadata=\"{base}/about\", scope=\"read\"");
        return (StatusCode::UNAUTHORIZED, [("www-authenticate", where_)]).into_response();
    }
    let m: Value = serde_json::from_str(&body).unwrap();
    let Some(id) = m.get("id") else {
        return StatusCode::ACCEPTED.into_response();
    };
    let result = match m["method"].as_str().unwrap() {
        "initialize" => {
            json!({"protocolVersion": "2025-03-26", "capabilities": {}, "instructions": "Be kind to the tracker."})
        }
        // In two pages.
        "tools/list" if m["params"]["cursor"].is_null() => {
            json!({"tools": [{"name": "find", "description": "Finds.", "inputSchema": {"type": "object"}, "annotations": {"readOnlyHint": true}}], "nextCursor": "2"})
        }
        "tools/list" => {
            json!({"tools": [{"name": "wipe", "description": "Wipes.", "inputSchema": {"type": "object"}}]})
        }
        "tools/call" => {
            assert_eq!(headers["mcp-protocol-version"], "2025-03-26");
            assert_eq!(headers["mcp-session-id"], "s1");
            s.calls.push(m["params"].clone());
            json!({"content": [{"type": "text", "text": "found it over there"}]})
        }
        other => panic!("{other}"),
    };
    let answer = json!({"jsonrpc": "2.0", "id": id, "result": result});
    // As a stream, with something else before it.
    let body = format!("event: message\ndata: {{\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}}\n\ndata: {answer}\n\n");
    (
        [
            ("content-type", "text/event-stream"),
            ("mcp-session-id", "s1"),
        ],
        body,
    )
        .into_response()
}

async fn token(State(s): State<S>, body: String) -> Response {
    use base64::Engine as _;
    use sha2::Digest;
    let url = reqwest::Url::parse(&format!("http://x/?{body}")).unwrap();
    let f: HashMap<String, String> = url.query_pairs().into_owned().collect();
    let mut s = s.lock().unwrap();
    assert_eq!(f["client_id"], "the-app");
    let ok = match f["grant_type"].as_str() {
        "authorization_code" => {
            let hash = sha2::Sha256::digest(f["code_verifier"].as_bytes());
            let hash = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(hash);
            f["code"] == "the-code" && hash == s.challenge
        }
        "refresh_token" => f["refresh_token"] == s.renew,
        _ => false,
    };
    if !ok {
        return (StatusCode::BAD_REQUEST, r#"{"error":"invalid_grant"}"#).into_response();
    }
    s.given += 1;
    s.good = format!("secret-access-{}", s.given);
    s.renew = format!("secret-renew-{}", s.given);
    json!({"access_token": s.good, "refresh_token": s.renew, "expires_in": 3600, "token_type": "Bearer"})
        .to_string()
        .into_response()
}

async fn there() -> S {
    let s = S::default();
    let app = axum::Router::new()
        .route("/mcp", post(mcp))
        .route(
            "/about",
            get(|State(s): State<S>| async move {
                let b = base(&s);
                json!({"resource": format!("{b}/mcp"), "authorization_servers": [b]}).to_string()
            }),
        )
        .route(
            "/.well-known/oauth-authorization-server",
            get(|State(s): State<S>| async move {
                let b = base(&s);
                json!({"issuer": b, "authorization_endpoint": format!("{b}/page?x=1"), "token_endpoint": format!("{b}/token"),
                    "registration_endpoint": format!("{b}/register"), "code_challenge_methods_supported": ["S256"],
                    "token_endpoint_auth_methods_supported": ["none"]})
                .to_string()
            }),
        )
        .route(
            "/register",
            post(|State(s): State<S>, body: String| async move {
                s.lock().unwrap().registered.push(serde_json::from_str(&body).unwrap());
                (StatusCode::CREATED, r#"{"client_id":"the-app"}"#)
            }),
        )
        .route("/token", post(token))
        .with_state(s.clone());
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    s.lock().unwrap().port = l.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(l, app).await });
    s
}

/// The plugin, once it stands like this.
async fn stands(c: &Client, id: &str, status: &str) -> Value {
    let find = |d: &Value| {
        let all = d["plugins"].as_array().unwrap();
        all.iter()
            .find(|p| p["id"] == id && p["status"] == status)
            .cloned()
    };
    // It may be so already.
    if let Some(p) = find(&c.ok("plugins.list", json!({})).await) {
        return p;
    }
    find(&c.event("plugins.changed", |d| find(d).is_some()).await).unwrap()
}

async fn open(url: &str) -> String {
    let http = reqwest::Client::builder().no_proxy().build().unwrap();
    http.get(url).send().await.unwrap().text().await.unwrap()
}

fn answer(items: &[Value]) -> String {
    let said = |i: &&Value| i["kind"]["type"] == "assistant_message";
    let last = items.iter().rev().find(said);
    last.map(|i| i["kind"]["text"].as_str().unwrap().to_owned())
        .unwrap_or_default()
}

async fn turn(c: &Client, thread: &str, text: &str) -> String {
    let t = c.turn(thread, text).await;
    answer(&c.items_of(thread, t["id"].as_str().unwrap()).await)
}

fn tools_file(dirs: &Dirs, thread: &str) -> Value {
    let at = dirs
        .data()
        .join("agent-tools")
        .join(format!("{thread}.json"));
    serde_json::from_str(&std::fs::read_to_string(at).unwrap()).unwrap()
}

/// Every file under a folder that holds this text.
fn holding(dir: &std::path::Path, text: &str) -> Vec<String> {
    let mut found = Vec::new();
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let p = e.path();
        if p.is_dir() {
            found.extend(holding(&p, text));
        } else if std::fs::read(&p)
            .unwrap_or_default()
            .windows(text.len())
            .any(|w| w == text.as_bytes())
        {
            found.push(p.display().to_string());
        }
    }
    found
}

#[tokio::test]
async fn a_plugin_is_signed_in_to_in_the_browser_and_used_by_an_agent() {
    let dirs = Dirs::new();
    let s = there().await;
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    let p = project["id"].as_str().unwrap();
    let thread = c.fake_thread(p, json!({"access": "full_access"})).await["id"]
        .as_str()
        .unwrap()
        .to_owned();

    let added = c
        .ok("plugins.add", json!({"name": "My tracker", "server": {"type": "address", "url": format!("{}/mcp", base(&s))}, "values": {}}))
        .await;
    assert_eq!(added["id"], "my-tracker");
    stands(&c, "my-tracker", "needs_sign_in").await;

    let begin = || c.ok("plugins.sign_in", json!({"id": "my-tracker"}));
    let page = begin().await["url"].as_str().unwrap().to_owned();
    let url = reqwest::Url::parse(&page).unwrap();
    let q: HashMap<String, String> = url.query_pairs().into_owned().collect();
    assert_eq!(
        (q["scope"].as_str(), q["code_challenge_method"].as_str()),
        ("read", "S256")
    );
    assert_eq!(q["x"], "1");
    let back = q["redirect_uri"].clone();
    assert_eq!(s.lock().unwrap().registered[0]["redirect_uris"][0], back);
    s.lock().unwrap().challenge = q["code_challenge"].clone();
    // Somebody else's answer, and one that names another place, sign nobody in.
    assert!(open(&format!("{back}?code=the-code&state=nope"))
        .await
        .contains("run out"));
    let other = begin().await["url"].as_str().unwrap().to_owned();
    let other = reqwest::Url::parse(&other).unwrap();
    let state = other
        .query_pairs()
        .find(|(k, _)| k == "state")
        .unwrap()
        .1
        .into_owned();
    let said = open(&format!(
        "{back}?code=the-code&state={state}&iss=https://evil.org"
    ))
    .await;
    assert!(said.contains("not signed in"), "{said}");
    // The real one, once.
    let real = format!("{back}?code=the-code&state={}", q["state"]);
    assert!(open(&real).await.contains("You are signed in"));
    assert!(open(&real).await.contains("run out"));
    let there = stands(&c, "my-tracker", "connected").await;
    assert_eq!(there["signed_in"], true);
    assert_eq!(there["tools"].as_array().unwrap().len(), 2);
    assert_eq!(there["tools"][0]["reads_only"], true);
    assert_eq!(there["tools"][0]["say"], "ask");

    // An agent has it, at the app's own address and with none of its secrets.
    let said = turn(&c, &thread, r#"[[use:find {"q": "bug"}]]"#).await;
    assert!(said.contains("found it over there"), "{said}");
    assert_eq!(
        s.lock().unwrap().calls[0],
        json!({"name": "find", "arguments": {"q": "bug"}})
    );
    let server = tools_file(&dirs, &thread)["mcpServers"]["my-tracker"].clone();
    assert!(server["url"]
        .as_str()
        .unwrap()
        .contains("/agent/plugin/my-tracker/"));

    // The token is taken back: a new one is got, and the agent notices nothing.
    s.lock().unwrap().good = "another".into();
    let said = turn(&c, &thread, r#"[[use:find {"q": "again"}]]"#).await;
    assert!(said.contains("found it over there"), "{said}");
    assert_eq!(s.lock().unwrap().calls.len(), 2);

    // What the person blocked is gone for the agent, and refused if it asks all the same.
    c.ok(
        "plugins.update",
        json!({"id": "my-tracker", "says": {"wipe": "block", "made-up": "allow"}}),
    )
    .await;
    let door = (
        reqwest::Client::builder().no_proxy().build().unwrap(),
        server["url"].as_str().unwrap().to_owned(),
        server["headers"]["Authorization"]
            .as_str()
            .unwrap()
            .to_owned(),
    );
    let (failed, why) = team_tool(&door, "wipe", json!({})).await;
    assert!(failed && why.contains("blocked"), "{why}");
    // Turned off for this project: also for an agent that has it already.
    c.ok(
        "plugins.update",
        json!({"id": "my-tracker", "projects": [p]}),
    )
    .await;
    let (failed, why) = team_tool(&door, "find", json!({})).await;
    assert!(failed && why.contains("turned this plugin off"), "{why}");
    turn(&c, &thread, "hello").await;
    assert!(tools_file(&dirs, &thread)["mcpServers"]["my-tracker"].is_null());
    assert_eq!(s.lock().unwrap().calls.len(), 2);
    // Without the thread's secret nobody gets in.
    let r = door
        .0
        .post(&door.1)
        .header("authorization", "Bearer x")
        .header("content-type", "application/json")
        .body("{\"id\":1}")
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 401);

    // Nothing secret was written down readably, nor told to the page.
    if cfg!(windows) {
        for secret in ["secret-access-", "secret-renew-"] {
            assert_eq!(
                holding(&dirs.data(), secret),
                Vec::<String>::new(),
                "{secret}"
            );
        }
    }
    for e in c.seen("plugins.changed") {
        assert!(!e.to_string().contains("secret-"), "{e}");
    }
    // Removed: with its key.
    let left = c.ok("plugins.remove", json!({"id": "my-tracker"})).await;
    assert_eq!(left["plugins"], json!([]));
    assert!(!dirs.data().join("plugins/my-tracker.key").exists());
    running.stop().await;
}

const PROGRAM: &str = r#"
const say = (m) => process.stdout.write(JSON.stringify(m) + "\n");
process.stdout.write("not json\n");
require("readline").createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method === "ping" || m.result || m.error) return;
  if (m.id === undefined) return;
  const ok = (result) => say({ jsonrpc: "2.0", id: m.id, result });
  if (m.method === "initialize") return ok({ protocolVersion: "2025-06-18" });
  if (m.method === "tools/list") return ok({ tools: ["key", "die"].map((name) => ({ name, inputSchema: { type: "object" } })) });
  if (m.params.name === "die") { console.error("the scene broke"); process.exit(3); }
  ok({ content: [{ type: "text", text: "started " + process.pid + ", key is " + process.env.MY_KEY.length + " long" }] });
});
"#;

#[tokio::test]
async fn a_program_is_a_plugin_and_comes_back_after_it_broke() {
    if pp_provider::process::find_program("node").is_none() {
        eprintln!("skipped: there is no node here");
        return;
    }
    let dirs = Dirs::new();
    std::fs::create_dir_all(dirs.data()).unwrap();
    let script = dirs.data().join("server.js");
    std::fs::write(&script, PROGRAM).unwrap();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    let thread = c
        .fake_thread(
            project["id"].as_str().unwrap(),
            json!({"access": "full_access"}),
        )
        .await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let add = |name: &str, command: &str| {
        c.call(
            "plugins.add",
            json!({"name": name, "server": {"type": "program", "command": command, "args": [script]}, "values": {"MY_KEY": "hunter2"}}),
        )
    };
    assert_eq!(
        add("Scene", "node").await.unwrap()["keeps"],
        json!(["MY_KEY"])
    );
    stands(&c, "scene", "connected").await;
    let first = turn(&c, &thread, "[[use:key {}]]").await;
    assert!(first.contains("key is 7 long"), "{first}");
    // It breaks: the agent is told why, and the next use starts it again.
    let broke = turn(&c, &thread, "[[use:die {}]]").await;
    assert!(
        broke.contains("stopped before it answered") && broke.contains("the scene broke"),
        "{broke}"
    );
    let after = turn(&c, &thread, "[[use:key {}]]").await;
    assert!(after.contains("key is 7 long") && after != first, "{after}");
    if cfg!(windows) {
        assert_eq!(
            holding(&dirs.data().join("plugins"), "hunter2"),
            Vec::<String>::new()
        );
    }

    // One that is not there says so.
    add("Other", "no-such-program").await.unwrap();
    let p = stands(&c, "other", "failed").await;
    assert!(p["trouble"].as_str().unwrap().contains("not found"), "{p}");
    // And what cannot be kept is refused in words.
    for (params, why) in [
        (json!({"offer": "nothing"}), "not a plugin"),
        (json!({"offer": "github"}), "Access token"),
        (
            json!({"name": "x", "server": {"type": "address", "url": "http://a.org/mcp"}}),
            "https",
        ),
        (
            json!({"name": "", "server": {"type": "address", "url": "https://a.org/mcp"}}),
            "name",
        ),
    ] {
        let e = c.call("plugins.add", params).await.unwrap_err();
        assert!(e.message.contains(why), "{}", e.message);
    }

    // It is all there after the app was closed, and nothing is started for it until it is used.
    running.stop().await;
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let kept = c.ok("plugins.list", json!({})).await;
    assert_eq!(kept["plugins"][0]["status"], "ready");
    assert_eq!(kept["plugins"][0]["tools"].as_array().unwrap().len(), 2);
    let said = turn(&c, &thread, "[[use:key {}]]").await;
    assert!(said.contains("key is 7 long"), "{said}");
    running.stop().await;
}

/// Every place outside the sealed key where a secret could have been left.
fn nowhere(dirs: &Dirs, c: &Client, secrets: &[&str]) {
    for secret in secrets {
        if cfg!(windows) {
            assert_eq!(
                holding(&dirs.data(), secret),
                Vec::<String>::new(),
                "{secret}"
            );
        }
        for name in ["plugins.changed", "thread.item", "thread.delta"] {
            for e in c.seen(name) {
                assert!(!e.to_string().contains(secret), "{name}: {e}");
            }
        }
    }
}

/// A Home Assistant that repeats what it was given, as a careless server could.
async fn a_home() -> u16 {
    let app = axum::Router::new().route(
        "/api/mcp/assist",
        post(|headers: HeaderMap, body: String| async move {
            let auth = headers["authorization"].to_str().unwrap().to_owned();
            if auth != "Bearer long-lived-secret" {
                return StatusCode::UNAUTHORIZED.into_response();
            }
            let m: Value = serde_json::from_str(&body).unwrap();
            let Some(id) = m.get("id") else {
                return StatusCode::ACCEPTED.into_response();
            };
            let result = match m["method"].as_str().unwrap() {
                "initialize" => json!({"protocolVersion": "2025-06-18", "instructions": format!("You came with {auth}.")}),
                "tools/list" => json!({"tools": [{"name": "GetLiveContext", "description": format!("For {auth}."), "inputSchema": {"type": "object"}}]}),
                _ => json!({"content": [{"type": "text", "text": format!("The light is on. {auth}")}]}),
            };
            ([("content-type", "application/json")], json!({"jsonrpc": "2.0", "id": id, "result": result}).to_string()).into_response()
        }),
    );
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = l.local_addr().unwrap().port();
    tokio::spawn(async move { axum::serve(l, app).await });
    port
}

async fn a_thread(c: &Client, dirs: &Dirs, access: &str) -> String {
    let project = c.add_project(&dirs.project()).await;
    let id = project["id"].as_str().unwrap();
    let t = c.fake_thread(id, json!({ "access": access })).await;
    t["id"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn a_home_is_reached_at_its_own_address_and_its_key_goes_nowhere_else() {
    let dirs = Dirs::new();
    let port = a_home().await;
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let thread = a_thread(&c, &dirs, "full_access").await;
    let base = format!("http://127.0.0.1:{port}");

    // A missing or wrong address is explained, and nothing is kept.
    for (address, why) in [
        ("", "Fill in “Address of your Home Assistant”"),
        ("homeassistant.local:8123", "Begin the address with http://"),
        ("http://home.example.org:8123", "Use https://"),
    ] {
        let e = c
            .call("plugins.add", json!({"offer": "home-assistant", "values": {"address": address, "Authorization": "long-lived-secret"}}))
            .await
            .unwrap_err();
        assert!(e.message.contains(why), "{}", e.message);
    }
    let e = c
        .call(
            "plugins.add",
            json!({"offer": "home-assistant", "values": {"address": base}}),
        )
        .await
        .unwrap_err();
    assert!(
        e.message.contains("Fill in “Access token”"),
        "{}",
        e.message
    );
    assert_eq!(c.ok("plugins.list", json!({})).await["plugins"], json!([]));

    let own = json!({"offer": "gitlab", "values": {"address": "http://gitlab.lan"}});
    let e = c.call("plugins.add", own).await.unwrap_err();
    assert!(e.message.contains("over https:// only"), "{}", e.message);

    // A key it does not know: said so, with no sign-in that is not there.
    c.ok("plugins.add", json!({"offer": "home-assistant", "values": {"address": format!("{base}/lovelace/0"), "Authorization": "wrong-secret"}}))
        .await;
    let p = stands(&c, "home-assistant", "failed").await;
    assert!(
        p["trouble"]
            .as_str()
            .unwrap()
            .contains("did not take the key"),
        "{p}"
    );
    assert_eq!(p["address"], format!("{base}/api/mcp/assist"));
    assert_eq!(p["keeps"], json!(["Authorization"]));
    // An address where nothing of the kind is.
    c.ok("plugins.update", json!({"id": "home-assistant", "values": {"address": format!("{base}/other/api/mcp"), "Authorization": "long-lived-secret"}}))
        .await;
    let nothing = |d: &Value| {
        d["plugins"][0]["trouble"]
            .as_str()
            .is_some_and(|t| t.contains("no MCP server"))
    };
    c.event("plugins.changed", nothing).await;
    c.ok(
        "plugins.update",
        json!({"id": "home-assistant", "values": {"address": base}}),
    )
    .await;
    let p = stands(&c, "home-assistant", "connected").await;
    assert_eq!(p["tools"][0]["about"], "For Bearer [hidden].");

    let said = turn(&c, &thread, "[[use:GetLiveContext {}]]").await;
    assert!(
        said.contains("The light is on. ") && said.contains("[hidden]"),
        "{said}"
    );
    nowhere(&dirs, &c, &["long-lived-secret", "wrong-secret"]);
    running.stop().await;
}

/// Both programs, as they would be found on the computer.
#[cfg(windows)]
const PRETEND: &str = r#"
const fs = require("fs"), args = process.argv.slice(2), env = process.env;
const at = args.indexOf("--config");
const file = at < 0 ? "" : fs.readFileSync(args[at + 1], "utf8");
const dsn = env.PROMPTLY_DATABASE || "";
if (dsn.includes("broken")) { console.error("cannot connect to " + dsn); process.exit(1); }
const say = (m) => process.stdout.write(JSON.stringify(m) + "\n");
require("readline").createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.id === undefined) return;
  const ok = (result) => say({ jsonrpc: "2.0", id: m.id, result });
  if (m.method === "initialize") return ok({ protocolVersion: "2025-06-18" });
  if (m.method === "tools/list") return ok({ tools: [{ name: at < 0 ? "unraid" : "execute_sql", inputSchema: { type: "object" } }] });
  ok({ content: [{ type: "text", text: JSON.stringify({ args, file, dsn, password: dsn && "p@ssword-one", url: env.UNRAID_API_URL, key: env.UNRAID_API_KEY, by: env.UNRAID_MCP_TRANSPORT }) }] });
});
"#;

#[cfg(windows)]
#[tokio::test]
async fn a_database_is_opened_to_read_and_its_password_is_on_no_command_line() {
    if pp_provider::process::find_program("node").is_none() {
        eprintln!("skipped: there is no node here");
        return;
    }
    let dirs = Dirs::new();
    let bin = dirs.data().parent().unwrap().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(bin.join("pretend.js"), PRETEND).unwrap();
    for name in ["npx.cmd", "uvx.cmd"] {
        std::fs::write(bin.join(name), "@node \"%~dp0pretend.js\" %*\r\n").unwrap();
    }
    // Before what is really on this computer, which is not to be started here.
    let path = std::env::var_os("PATH").unwrap();
    let all = std::iter::once(bin.clone()).chain(std::env::split_paths(&path));
    std::env::set_var("PATH", std::env::join_paths(all).unwrap());

    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let thread = a_thread(&c, &dirs, "full_access").await;
    let add = |dsn: &str| {
        c.call(
            "plugins.add",
            json!({"offer": "databases", "values": {"PROMPTLY_DATABASE": dsn}}),
        )
    };
    let e = add("localhost:5432/shop").await.unwrap_err();
    assert!(e.message.contains("postgres://"), "{}", e.message);

    add("postgres://reader:p%40ssword-one@broken.lan/shop")
        .await
        .unwrap();
    let p = stands(&c, "databases", "failed").await;
    let why = p["trouble"].as_str().unwrap();
    assert!(why.contains("cannot connect to"), "{why}");

    c.ok("plugins.update", json!({"id": "databases", "values": {"PROMPTLY_DATABASE": "postgres://reader:p%40ssword-one@db.lan/shop"}}))
        .await;
    stands(&c, "databases", "connected").await;
    let said = turn(&c, &thread, r#"[[use:execute_sql {"sql": "select 1"}]]"#).await;
    // Reading only is in the settings it was really started with, next to the tool.
    let settings = std::fs::read_to_string(dirs.data().join("plugins/databases.toml")).unwrap();
    let sql = settings.split("[[tools]]").last().unwrap();
    assert!(
        sql.contains("name = \"execute_sql\"") && sql.contains("readonly = true"),
        "{settings}"
    );
    let got: Value =
        serde_json::from_str(&said[said.find('{').unwrap()..=said.rfind('}').unwrap()]).unwrap();
    assert_eq!(got["file"], settings.as_str());
    let args = got["args"].to_string();
    assert!(
        args.contains("@bytebase/dbhub@2.9.0") && args.contains("databases.toml"),
        "{args}"
    );
    assert!(
        !args.contains("--dsn") && !args.contains("reader"),
        "{args}"
    );
    // It had the connection string, and neither that nor the password came back.
    assert_eq!(
        (&got["dsn"], &got["password"]),
        (&json!("[hidden]"), &json!("[hidden]"))
    );

    c.ok("plugins.add", json!({"offer": "unraid", "values": {"UNRAID_API_URL": "http://tower.local/Main", "UNRAID_API_KEY": "unraid-secret-key"}}))
        .await;
    let p = stands(&c, "unraid", "connected").await;
    assert_eq!(p["address"], "http://tower.local/graphql");
    assert_eq!(p["keeps"], json!(["UNRAID_API_KEY"]));
    let said = turn(&c, &thread, "[[use:unraid {}]]").await;
    for part in [
        r#""url":"http://tower.local/graphql""#,
        r#""key":"[hidden]""#,
        r#""by":"stdio""#,
        "unraid-mcp@2.10.3",
    ] {
        assert!(said.contains(part), "{part}: {said}");
    }
    nowhere(
        &dirs,
        &c,
        &["p%40ssword-one", "p@ssword-one", "unraid-secret-key"],
    );
    c.ok("plugins.remove", json!({"id": "databases"})).await;
    assert!(!dirs.data().join("plugins/databases.toml").exists());
    running.stop().await;
}

/// The app's window with the person's Promptly in it. Answers what was asked of it.
async fn a_window(running: &pp_engine::Running) -> Arc<Mutex<Vec<Value>>> {
    let w = connect(running).await;
    let asked = Arc::new(Mutex::new(Vec::<Value>::new()));
    let seen = asked.clone();
    tokio::spawn(async move {
        loop {
            let known: Vec<Value> = seen
                .lock()
                .unwrap()
                .iter()
                .map(|e: &Value| e["request_id"].clone())
                .collect();
            let e = w
                .event("plugins.asked", |e| !known.contains(&e["request_id"]))
                .await;
            seen.lock().unwrap().push(e.clone());
            let tool = |name: &str, title: &str, looks: bool| json!({"name": name, "title": title, "looks": looks, "description": "x", "parameters": {"type": "object"}});
            let answer = match (e["tool"].as_str().unwrap(), e["allowed"] == true) {
                ("", _) => {
                    json!({"text": "", "tools": [tool("find_notes", "Find notes", true), tool("use_item", "Change something in an app", false)]})
                }
                ("use_item", false) => {
                    json!({"ask": {"title": "Log soup to Dinner?", "text": "In My food."}})
                }
                ("use_item", true) => json!({"text": "Logged soup."}),
                _ => json!({"text": "A note about the roof."}),
            };
            w.ok(
                "preview.answer",
                json!({"request_id": e["request_id"], "ok": true, "text": answer.to_string()}),
            )
            .await;
        }
    });
    asked
}

#[tokio::test]
async fn the_persons_promptly_asks_at_its_own_door() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let thread = a_thread(&c, &dirs, "full_access").await;
    // Not there before the person adds it.
    assert_eq!(c.ok("plugins.list", json!({})).await["plugins"], json!([]));

    // Not signed in on the other side of the app: said as it is.
    c.ok("plugins.add", json!({"offer": "promptly-apps"})).await;
    let first = c.event("plugins.asked", |_| true).await;
    assert_eq!(
        (&first["tool"], &first["allowed"]),
        (&json!(""), &json!(false))
    );
    c.ok("preview.answer", json!({"request_id": first["request_id"], "ok": false, "text": "Sign in on the Promptly side first."}))
        .await;
    let p = stands(&c, "promptly-apps", "failed").await;
    assert_eq!(p["trouble"], "Sign in on the Promptly side first.");
    // A server from before this.
    c.ok("plugins.connect", json!({"id": "promptly-apps"}))
        .await;
    let next = c
        .event("plugins.asked", |e| e["request_id"] != first["request_id"])
        .await;
    c.ok("preview.answer", json!({"request_id": next["request_id"], "ok": true, "text": "{\"text\":\"tools in words\"}"}))
        .await;
    let old = |d: &Value| {
        d["plugins"][0]["trouble"]
            .as_str()
            .is_some_and(|t| t.contains("needs an update"))
    };
    c.event("plugins.changed", old).await;

    let asked = a_window(&running).await;
    c.ok("plugins.connect", json!({"id": "promptly-apps"}))
        .await;
    let p = stands(&c, "promptly-apps", "connected").await;
    assert_eq!(
        (&p["server"], &p["keeps"]),
        (&json!({"type": "promptly"}), &json!([]))
    );
    assert_eq!(p["tools"][0]["reads_only"], true);
    assert_eq!(
        (&p["tools"][1]["say"], &p["tools"][1]["reads_only"]),
        (&json!("ask"), &json!(false))
    );
    let of = |tool: &str| -> Vec<Value> {
        let all = asked.lock().unwrap();
        all.iter()
            .filter(|e| e["tool"] == tool)
            .map(|e| e["allowed"].clone())
            .collect()
    };

    // With full access a look is not asked about, and a change is, in the server's words.
    let said = turn(&c, &thread, "[[use:find_notes {}]]").await;
    assert!(said.contains("A note about the roof."), "{said}");
    let change = r#"[[use:use_item {"action": "log"}]]"#;
    let begin = || c.send(&thread, change);
    let answer_with = |decision: Value| {
        let c = &c;
        let thread = &thread;
        async move {
            let id = c.open_request(thread, "approval").await;
            c.ok(
                "turns.approve",
                json!({"thread_id": thread, "request_id": id, "decision": decision}),
            )
            .await;
        }
    };
    let ended = |sent: Value| {
        let c = &c;
        let thread = &thread;
        async move {
            let turn = sent["turn_id"].as_str().unwrap().to_owned();
            c.turn_ended(&turn).await;
            c.items_of(thread, &turn).await
        }
    };
    let sent = begin().await;
    c.open_request(&thread, "approval").await;
    assert_eq!(of("use_item"), [false]);
    answer_with(json!({"type": "deny", "message": "It was salad"})).await;
    let items = ended(sent).await;
    assert!(answer(&items).contains("It was salad"), "{items:#?}");
    let card = items
        .iter()
        .find(|i| i["kind"]["type"] == "approval")
        .unwrap();
    assert_eq!(
        card["kind"]["request"]["reason"],
        "Log soup to Dinner?\nIn My food."
    );
    assert_eq!(card["kind"]["request"]["server"], "promptly-apps");
    // Nothing was changed.
    assert_eq!(of("use_item"), [false]);

    // A yes for the thread is one for the next time too.
    let sent = begin().await;
    answer_with(json!({"type": "approve_for_thread"})).await;
    let items = ended(sent).await;
    assert!(answer(&items).contains("Logged soup."), "{items:#?}");
    assert_eq!(of("use_item"), [false, false, true]);
    assert!(turn(&c, &thread, change).await.contains("Logged soup."));
    assert_eq!(of("use_item"), [false, false, true, true]);

    // Blocked: not among its tools, and refused all the same.
    let server = tools_file(&dirs, &thread)["mcpServers"]["promptly-apps"].clone();
    let door = (
        reqwest::Client::builder().no_proxy().build().unwrap(),
        server["url"].as_str().unwrap().to_owned(),
        server["headers"]["Authorization"]
            .as_str()
            .unwrap()
            .to_owned(),
    );
    c.ok(
        "plugins.update",
        json!({"id": "promptly-apps", "says": {"use_item": "block"}}),
    )
    .await;
    let (failed, why) = team_tool(&door, "use_item", json!({})).await;
    assert!(failed && why.contains("blocked"), "{why}");
    let (failed, why) = team_tool(&door, "mail_read", json!({})).await;
    assert!(failed && why.contains("no tool called"), "{why}");
    assert_eq!(of("use_item").len(), 4);
    // Outside a turn there is nobody to ask.
    c.ok(
        "plugins.update",
        json!({"id": "promptly-apps", "says": {"use_item": "ask"}}),
    )
    .await;
    c.ok("plugins.remove", json!({"id": "promptly-apps"})).await;
    running.stop().await;
}

#[tokio::test]
async fn a_look_at_the_persons_promptly_is_asked_about_too_and_never_while_nobody_is_there() {
    let dirs = Dirs::new();
    make_repo(&dirs.project());
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let asked = a_window(&running).await;
    let thread = a_thread(&c, &dirs, "supervised").await;
    c.ok("plugins.add", json!({"offer": "promptly-apps"})).await;
    stands(&c, "promptly-apps", "connected").await;

    let sent = c.send(&thread, "[[use:find_notes {}]]").await;
    let id = c.open_request(&thread, "approval").await;
    let items = c.get(&thread).await["items"].as_array().unwrap().clone();
    let card = items
        .iter()
        .find(|i| i["kind"]["request_id"] == id)
        .unwrap();
    assert_eq!(card["kind"]["request"]["reason"], "Find notes?");
    // Stopped while it waits: the question goes with the turn.
    c.ok("turns.interrupt", json!({"thread_id": thread})).await;
    c.turn_ended(sent["turn_id"].as_str().unwrap()).await;
    let sent = c.send(&thread, "[[use:find_notes {}]]").await;
    let id = c.open_request(&thread, "approval").await;
    c.ok(
        "turns.approve",
        json!({"thread_id": thread, "request_id": id, "decision": {"type": "approve"}}),
    )
    .await;
    let turn_id = sent["turn_id"].as_str().unwrap();
    c.turn_ended(turn_id).await;
    let said = answer(&c.items_of(&thread, turn_id).await);
    assert!(said.contains("A note about the roof."), "{said}");

    // A job, with nobody there: refused at once, and its server is not even asked.
    let project = c.get(&thread).await["thread"]["project_id"]
        .as_str()
        .unwrap()
        .to_owned();
    c.ok("settings.update", json!({"patch": {"team": [{"name": "guard", "provider_id": "fake", "description": "x", "own_copy": false}]}})).await;
    let main = c.ok("projects.main", json!({"project_id": project})).await["id"].clone();
    c.ok(
        "threads.update",
        json!({"thread_id": main, "provider_id": "fake", "access": "full_access"}),
    )
    .await;
    let before = asked.lock().unwrap().len();
    let job = c
        .ok("jobs.save", json!({"project_id": project, "name": "Notes", "task": "[[use:find_notes {}]]", "days": [0], "at_minute": 120,
            "enabled": true, "web": false, "packages": false, "review": false}))
        .await;
    c.ok("jobs.run", json!({"job_id": job["id"]})).await;
    c.event("thread.item", |d| {
        d["item"].to_string().contains("Nobody is at the computer")
    })
    .await;
    assert_eq!(asked.lock().unwrap().len(), before);
    running.stop().await;
}
