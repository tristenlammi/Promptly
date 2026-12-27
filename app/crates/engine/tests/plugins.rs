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
            assert_eq!(holding(&dirs.data(), secret), Vec::<String>::new());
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
        (json!({"offer": "github"}), "needs"),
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
