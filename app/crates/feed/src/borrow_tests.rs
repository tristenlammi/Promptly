//! Using an agent on another computer, against a stand-in for the server and with the same
//! kind of tool server the engine has.

use std::time::Duration;

use futures::{SinkExt, StreamExt};
use pp_protocol::{Access, Mode};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::WebSocketStream;

use super::*;
use crate::tools::{Call, Tool, Tools as Served};

type Ws = WebSocketStream<TcpStream>;

async fn say(ws: &mut Ws, msg: Value) {
    ws.send(Message::text(msg.to_string())).await.unwrap();
}

async fn heard(ws: &mut Ws, kind: &str) -> Value {
    let next = async {
        loop {
            if let Message::Text(t) = ws.next().await.expect("the line ended").unwrap() {
                let msg: Value = serde_json::from_str(&t).unwrap();
                if msg["t"] == kind {
                    return msg;
                }
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(20), next)
        .await
        .unwrap_or_else(|_| panic!("no {kind:?} came"))
}

fn computers() -> Value {
    json!([{ "id": "7", "name": "STUDY-PC", "agents": [{ "id": "claude", "name": "Claude Code",
        "models": [{ "id": "sonnet", "name": "Sonnet", "effort": true }, { "id": "haiku", "name": "Haiku", "effort": false }] }] }])
}

struct Rig {
    borrow: Borrow,
    ws: Ws,
    dir: tempfile::TempDir,
    line: tokio::task::JoinHandle<Ended>,
}

/// A connection with one other computer on it.
async fn rig() -> Rig {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("system.txt"), "Be brief.").unwrap();
    let borrow = Borrow::new(&dir.path().join("talks"));
    let mut seen = borrow.changes();
    let me = borrow.clone();
    let line = tokio::spawn(async move { me.hold(&origin, "t1", Some("9".into())).await });
    let (tcp, _) = listener.accept().await.unwrap();
    let mut ws = tokio_tungstenite::accept_async(tcp).await.unwrap();
    let hello = heard(&mut ws, "hello").await;
    assert_eq!(
        (&hello["ticket"], &hello["link"]),
        (&json!("t1"), &json!("9"))
    );
    say(&mut ws, json!({ "t": "welcome" })).await;
    say(&mut ws, json!({ "t": "offers", "computers": computers() })).await;
    seen.changed().await.unwrap();
    Rig {
        borrow,
        ws,
        dir,
        line,
    }
}

fn config(rig: &Rig, tools: Option<PathBuf>, resume: Option<String>) -> SessionConfig {
    SessionConfig {
        thread_id: "t".into(),
        cwd: rig.dir.path().to_owned(),
        model: None,
        effort: None,
        mode: Mode::Build,
        access: Access::Supervised,
        resume,
        fork: false,
        resume_at: None,
        rules: Default::default(),
        hooks: Vec::new(),
        mcp_config: tools,
        talk_only: Some(pp_provider::TalkOnly {
            instructions: rig.dir.path().join("system.txt"),
            kept: true,
            search: true,
        }),
        helper: None,
    }
}

fn message(text: &str) -> TurnInput {
    TurnInput {
        parts: vec![InputPart::Text { text: text.into() }],
        model: Some("7/claude/sonnet".into()),
        effort: Some(Effort::High),
        mode: Mode::Build,
        access: Access::Supervised,
        rules: Default::default(),
        hooks: Vec::new(),
    }
}

/// Everything up to the end of the turn.
async fn rest(events: &mut mpsc::UnboundedReceiver<AgentEvent>) -> (Vec<AgentItem>, TurnOutcome) {
    let mut items = Vec::new();
    loop {
        let next = tokio::time::timeout(Duration::from_secs(20), events.recv());
        match next.await.unwrap().unwrap() {
            AgentEvent::ItemCompleted { item } => items.push(item),
            AgentEvent::TurnCompleted { outcome } => return (items, outcome),
            _ => {}
        }
    }
}

#[tokio::test]
async fn it_answers_with_this_computers_tools_and_knows_what_was_said() {
    let mut rig = rig().await;
    let there = rig.borrow.provider();
    let info = there.probe().await;
    assert_eq!(
        (info.name.as_str(), info.installed),
        ("Claude Code on STUDY-PC", true)
    );
    assert_eq!(info.models[0].id, "7/claude/sonnet");

    let file = rig.dir.path().join("tools.json");
    let (calls, mut asked) = mpsc::unbounded_channel::<Call>();
    let list = json!([{ "name": "read", "description": "d" }, { "name": "look" }]);
    let _served = Served::serve(Tool::read(&list), &file, calls)
        .await
        .unwrap();
    let (sink, mut events) = mpsc::unbounded_channel();
    let session = there
        .start_session(config(&rig, Some(file.clone()), None), sink)
        .await
        .unwrap();
    let Some(AgentEvent::SessionStarted {
        resume: Some(name), ..
    }) = events.recv().await
    else {
        panic!("it has no name");
    };

    session
        .start_turn(message("What is this page?"))
        .await
        .unwrap();
    let ask = heard(&mut rig.ws, "ask").await;
    assert_eq!(
        (
            &ask["computer"],
            &ask["agent"],
            &ask["model"],
            &ask["effort"]
        ),
        (
            &json!("7"),
            &json!("claude"),
            &json!("sonnet"),
            &json!("high")
        )
    );
    assert_eq!(ask["prompt"], "What is this page?");
    assert!(ask["system"].as_str().unwrap().starts_with("Be brief."));
    // A picture can't go there.
    assert_eq!(ask["tools"].as_array().unwrap().len(), 1);
    let id = ask["id"].clone();
    say(&mut rig.ws, json!({ "t": "think", "id": id, "s": "hm" })).await;
    say(&mut rig.ws, json!({ "t": "text", "id": id, "s": "One " })).await;
    say(
        &mut rig.ws,
        json!({ "t": "text", "id": id, "s": "moment." }),
    )
    .await;
    say(
        &mut rig.ws,
        json!({ "t": "call", "id": id, "call": "1", "name": "read", "args": { "tab": 2 } }),
    )
    .await;
    let call = asked.recv().await.unwrap();
    assert_eq!(
        (call.name.as_str(), &call.args),
        ("read", &json!({ "tab": 2 }))
    );
    call.answer
        .send("Ponds and how to keep them.".into())
        .unwrap();
    let result = heard(&mut rig.ws, "result").await;
    assert_eq!(
        (&result["call"], &result["s"]),
        (&json!("1"), &json!("Ponds and how to keep them."))
    );
    say(
        &mut rig.ws,
        json!({ "t": "text", "id": id, "s": "It is about ponds." }),
    )
    .await;
    say(
        &mut rig.ws,
        json!({ "t": "end", "id": id, "ok": true, "in": 5, "out": 2 }),
    )
    .await;
    let (items, outcome) = rest(&mut events).await;
    assert_eq!(outcome, TurnOutcome::Completed);
    let kinds: Vec<String> = items
        .iter()
        .map(|i| match &i.kind {
            ItemKind::Reasoning { text } => format!("think {text}"),
            ItemKind::AssistantMessage { text } => format!("say {text}"),
            ItemKind::Tool { name, output, .. } => {
                format!("tool {name}: {}", output.as_deref().unwrap_or(""))
            }
            other => format!("{other:?}"),
        })
        .collect();
    assert_eq!(
        kinds,
        [
            "think hm",
            "say One moment.",
            "tool read: Ponds and how to keep them.",
            "say It is about ponds."
        ]
    );
    session.close().await;

    // After the app was started again, the conversation goes on.
    let (sink, mut events) = mpsc::unbounded_channel();
    let session = there
        .start_session(config(&rig, None, Some(name)), sink)
        .await
        .unwrap();
    session
        .start_turn(message("And the second part?"))
        .await
        .unwrap();
    let ask = heard(&mut rig.ws, "ask").await;
    let prompt = ask["prompt"].as_str().unwrap();
    for part in [
        "What is this page?",
        "It is about ponds.",
        "how to keep them",
        "And the second part?",
    ] {
        assert!(prompt.contains(part), "{part}: {prompt}");
    }
    say(
        &mut rig.ws,
        json!({ "t": "end", "id": ask["id"], "ok": false, "error": "it did not start in time" }),
    )
    .await;
    let (_, outcome) = rest(&mut events).await;
    assert_eq!(
        outcome,
        TurnOutcome::Failed {
            message: "Your other computer couldn't answer: it did not start in time.".into()
        }
    );
}

#[tokio::test]
async fn stopping_and_a_lost_line_end_the_turn() {
    let mut rig = rig().await;
    let there = rig.borrow.provider();
    let (sink, mut events) = mpsc::unbounded_channel();
    let session = there
        .start_session(config(&rig, None, None), sink)
        .await
        .unwrap();
    session.start_turn(message("Go on")).await.unwrap();
    let id = heard(&mut rig.ws, "ask").await["id"].clone();
    say(&mut rig.ws, json!({ "t": "text", "id": id, "s": "Well" })).await;
    while !matches!(events.recv().await, Some(AgentEvent::ItemDelta { .. })) {}
    session.interrupt().await.unwrap();
    let (items, outcome) = rest(&mut events).await;
    assert_eq!(
        (items[0].status, outcome),
        (ItemStatus::Cancelled, TurnOutcome::Interrupted)
    );
    assert_eq!(heard(&mut rig.ws, "stop").await["id"], id);

    session.start_turn(message("Again")).await.unwrap();
    heard(&mut rig.ws, "ask").await;
    drop(rig.ws);
    let (_, outcome) = rest(&mut events).await;
    assert_eq!(
        outcome,
        TurnOutcome::Failed {
            message: LOST.into()
        }
    );
    assert_eq!(rig.line.await.unwrap(), Ended::Lost);
    // And it is no agent any more until the other computer is there again.
    assert!(!there.probe().await.installed);
    session.start_turn(message("Anyone?")).await.unwrap();
    let (_, outcome) = rest(&mut events).await;
    assert_eq!(
        outcome,
        TurnOutcome::Failed {
            message: NONE.into()
        }
    );
}

#[tokio::test]
async fn it_does_nothing_but_talk() {
    let rig = rig().await;
    let (sink, _events) = mpsc::unbounded_channel();
    let mut work = config(&rig, None, None);
    work.talk_only = None;
    assert!(rig
        .borrow
        .provider()
        .start_session(work, sink)
        .await
        .is_err());
    // Nor is it lent on by this computer.
    let info = rig.borrow.provider().probe().await;
    let all = [("computer".to_owned(), true)].into();
    assert!(!crate::offer::allowed("computer", &[info.clone()], &all));
    assert!(crate::offer::choices(&[info], &all).is_empty());
}

#[test]
fn a_long_conversation_loses_its_beginning() {
    let mut talk = Talk::default();
    talk.add(Who::Person, "the very first".into());
    talk.add(Who::Tool, "é".repeat(5_000));
    talk.add(Who::Agent, "x".repeat(MOST_TALK - 500));
    talk.add(Who::Person, "and now?".into());
    let p = talk.prompt();
    assert!(p.len() < MOST_TALK + 1_000 && p.contains("and now?") && p.contains("left out"));
    assert!(!p.contains("the very first"));
}
