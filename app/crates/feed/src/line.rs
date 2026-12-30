//! The line to the server: dialled from here, held open, dialled again when it drops. What
//! goes over it is written down in the server's `computer_models/link.py`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot, Semaphore};
use tokio::task::JoinSet;
use tokio_tungstenite::tungstenite::Message;

use crate::answer::{self, Piece, Question};
use crate::saved::Link;
use crate::tools::{Call, Tool};
use crate::{away, lock, offer, Inner, Stage, Tell};

/// The longest an ordered end takes before it is cut short.
pub const END_LIMIT: Duration = Duration::from_secs(7);
const DIAL_LIMIT: Duration = Duration::from_secs(20);
const PING: Duration = Duration::from_secs(25);
/// Nothing heard for this long: the line is dead.
const SILENT: Duration = Duration::from_secs(70);
/// How often it is looked whether an agent came, went or was signed in.
const LOOK: Duration = Duration::from_secs(15);
/// How often the agents are asked again (each is started for a moment).
const PROBE: Duration = Duration::from_secs(30 * 60);
const AT_ONCE: usize = 2;
/// Pages with projects open at once; the server allows fewer.
const MOST_PAGES: usize = 30;
/// Files of the page: this many are asked for at once at most, and so many are read at a time.
const MOST_FILES: usize = 200;
const FILES_AT_ONCE: usize = 4;
/// The server passes on frames of 512 KB from a page; one much longer is not one of those.
const MOST_PIECE: usize = 1024 * 1024;
/// The server takes frames of 512 KB; text can grow sixfold on its way into JSON.
const PIECE: usize = 60 * 1024;

/// The server's "I don't know this computer".
const CLOSE_BAD: u16 = 4401;
const CLOSE_REVOKED: u16 = 4403;

enum End {
    /// Told to, from here.
    Told,
    Refused,
    Lost,
}

/// Holds the line until told to end, or the server says this computer is not welcome.
pub async fn hold(inner: Arc<Inner>, link: Link, mut tell: mpsc::UnboundedReceiver<Tell>) {
    let mut pause = Duration::from_secs(2);
    loop {
        let began = Instant::now();
        match dial(&inner, &link, &mut tell).await {
            End::Told => return,
            End::Refused => {
                tracing::info!("the Promptly server no longer knows this computer");
                inner.over().await;
                inner.removed();
                return;
            }
            End::Lost => {
                inner.line_lost();
                inner.stage(Stage::Away);
            }
        }
        if began.elapsed() > Duration::from_secs(60) {
            pause = Duration::from_secs(2);
        }
        let until = tokio::time::sleep(pause);
        tokio::pin!(until);
        loop {
            tokio::select! {
                _ = &mut until => break,
                t = tell.recv() => if !goes_on(&t) { return },
            }
        }
        pause = (pause * 2).min(Duration::from_secs(60));
    }
}

/// While there is no line, news is dropped and offers are looked at when there is one.
fn goes_on(told: &Option<Tell>) -> bool {
    matches!(told, Some(Tell::Offers | Tell::News(_) | Tell::Asks(_)))
}

fn address(server: &str) -> String {
    // http becomes ws, https becomes wss.
    format!(
        "{}/api/computer-models/ws",
        server.replacen("http", "ws", 1)
    )
}

/// One connection, from dialling to its end.
async fn dial(inner: &Arc<Inner>, link: &Link, tell: &mut mpsc::UnboundedReceiver<Tell>) -> End {
    let connecting = tokio::time::timeout(
        DIAL_LIMIT,
        tokio_tungstenite::connect_async(address(&link.server)),
    );
    tokio::pin!(connecting);
    let ws = loop {
        tokio::select! {
            got = &mut connecting => match got {
                Ok(Ok((ws, _))) => break ws,
                Ok(Err(e)) => {
                    tracing::debug!("the line to Promptly could not be opened: {e}");
                    return End::Lost;
                }
                Err(_) => return End::Lost,
            },
            t = tell.recv() => if !goes_on(&t) { return End::Told },
        }
    };
    let (mut send, mut receive) = ws.split();
    let hello = json!({ "t": "hello", "id": link.id, "key": link.key });
    if send.send(text(&hello)).await.is_err() {
        return End::Lost;
    }

    let (out, mut outgoing) = mpsc::unbounded_channel::<Value>();
    let mut work = Answers {
        inner: inner.clone(),
        out,
        running: JoinSet::new(),
        stops: HashMap::new(),
        calls: Arc::default(),
    };
    // Few at a time: what waits here waits in the engine's own queue, which has an end.
    let (away_out, mut from_pages) = mpsc::channel::<Value>(16);
    let mut pages = Pages {
        inner: inner.clone(),
        computer: link.id.clone(),
        out: away_out,
        open: HashMap::new(),
        running: JoinSet::new(),
        files: JoinSet::new(),
        turns: Arc::new(Semaphore::new(FILES_AT_ONCE)),
    };
    let mut opened = Value::Null;
    let mut booking = Value::Null;
    let for_booking = work.out.clone();
    let mut heard = Instant::now();
    let mut offered = Value::Null;
    let mut welcome = false;
    let mut ping = tokio::time::interval(PING);
    let mut look = tokio::time::interval(LOOK);
    let mut probe = tokio::time::interval(PROBE);
    let end = loop {
        let mut offers = false;
        let sent = tokio::select! {
            m = receive.next() => {
                heard = Instant::now();
                match m {
                    Some(Ok(Message::Text(t))) => match serde_json::from_str::<Value>(&t) {
                        Ok(msg) => match msg["t"].as_str() {
                            Some("welcome") => {
                                welcome = true;
                                offers = true;
                                inner.desk.line_is(for_booking.clone());
                                tracing::info!("this computer's models are connected to Promptly");
                                inner.stage(Stage::On);
                                Ok(())
                            }
                            Some("ask") => { work.ask(&msg); Ok(()) }
                            Some("result") => { work.result(&msg); Ok(()) }
                            Some("open") => { pages.open(&msg); Ok(()) }
                            Some("data") => { pages.data(msg); Ok(()) }
                            Some("close") => { pages.close(&msg); Ok(()) }
                            Some("file") => { pages.file(&msg); Ok(()) }
                            Some("hand" | "hand_show" | "hand_hide" | "hand_watch" | "hand_end") if welcome => {
                                inner.handed_over(&msg);
                                Ok(())
                            }
                            Some("stop") => { work.stop(&msg); Ok(()) }
                            Some("ping") => send.send(text(&json!({ "t": "pong" }))).await,
                            _ => Ok(()),
                        },
                        Err(_) => Ok(()),
                    },
                    Some(Ok(Message::Close(why))) => {
                        let code = why.map_or(0, |w| u16::from(w.code));
                        break if matches!(code, CLOSE_BAD | CLOSE_REVOKED) { End::Refused } else { End::Lost };
                    }
                    Some(Ok(_)) => Ok(()),
                    Some(Err(_)) | None => break End::Lost,
                }
            }
            Some(msg) = outgoing.recv() => send.send(text(&msg)).await,
            Some(msg) = from_pages.recv() => send.send(text(&msg)).await,
            Some(_) = work.running.join_next() => Ok(()),
            Some(_) = pages.running.join_next() => Ok(()),
            _ = ping.tick() => {
                if heard.elapsed() > SILENT {
                    break End::Lost;
                }
                if welcome { send.send(text(&json!({ "t": "ping" }))).await } else { Ok(()) }
            }
            _ = look.tick() => { offers = true; Ok(()) }
            _ = probe.tick() => {
                let registry = inner.registry.clone();
                tokio::spawn(async move { registry.probe_all().await; });
                Ok(())
            }
            t = tell.recv() => match t {
                Some(Tell::Offers) => { offers = true; Ok(()) }
                Some(Tell::News(n)) => match welcome {
                    true => send.send(text(&away::news(&n))).await,
                    false => Ok(()),
                },
                Some(Tell::Asks(name)) => match welcome {
                    true => send.send(text(&json!({ "t": "asks", "name": name }))).await,
                    false => Ok(()),
                },
                Some(Tell::End { forget: true }) => {
                    let _ = send.send(text(&json!({ "t": "forget" }))).await;
                    break End::Told;
                }
                Some(Tell::End { forget: false }) | None => break End::Told,
            },
        };
        if sent.is_err() {
            break End::Lost;
        }
        if offers && welcome {
            let found = inner.registry.cached();
            let now = offer::message(&found, &lock(&inner.saved).agents);
            if now != offered {
                if send.send(text(&now)).await.is_err() {
                    break End::Lost;
                }
                offered = now;
                // The list of agents in the settings may have changed with it.
                inner.set(|_| {});
            }
            let now = inner.away_message();
            if now != opened {
                if send.send(text(&now)).await.is_err() {
                    break End::Lost;
                }
                opened = now;
            }
            let on = lock(&inner.saved).hands;
            let now = inner.desk.message(on);
            if now != booking {
                if send.send(text(&now)).await.is_err() {
                    break End::Lost;
                }
                booking = now;
            }
            if let Some(done) = inner.desk.done() {
                if send.send(text(&done)).await.is_err() {
                    inner.desk.not_heard(&done);
                    break End::Lost;
                }
            }
        }
    };
    drop(pages);
    inner.desk.line_ends();
    work.end().await;
    let _ = tokio::time::timeout(Duration::from_secs(1), send.close()).await;
    end
}

fn text(msg: &Value) -> Message {
    Message::text(msg.to_string())
}

/// The answers under way on one connection.
struct Answers {
    inner: Arc<Inner>,
    out: mpsc::UnboundedSender<Value>,
    running: JoinSet<()>,
    stops: HashMap<String, oneshot::Sender<()>>,
    /// Tool calls the server has not answered yet, by the answer's id and the call's.
    calls: Arc<Mutex<HashMap<(String, String), oneshot::Sender<String>>>>,
}

impl Answers {
    fn ask(&mut self, msg: &Value) {
        let word = |key: &str| msg[key].as_str().unwrap_or_default().to_owned();
        let (id, agent) = (word("id"), word("agent"));
        let refuse = |why: &str| {
            let _ = self
                .out
                .send(json!({ "t": "end", "id": id, "ok": false, "error": why }));
        };
        self.stops.retain(|_, stop| !stop.is_closed());
        if self.stops.len() >= AT_ONCE {
            return refuse("it is still answering another message. Try again in a moment");
        }
        let found = self.inner.registry.cached();
        if !offer::allowed(&agent, &found, &lock(&self.inner.saved).agents) {
            return refuse("that agent isn't offered to Promptly any more");
        }
        let Some(provider) = self.inner.registry.get(&agent) else {
            return refuse("that agent isn't on it any more");
        };
        let q = Question {
            model: word("model"),
            effort: msg["effort"].as_str().map(str::to_owned),
            system: word("system"),
            prompt: word("prompt"),
            tools: match offer::takes_tools(&agent) {
                true => Tool::read(&msg["tools"]),
                false => Vec::new(),
            },
        };
        let (stop, stopped) = oneshot::channel();
        self.stops.insert(id.clone(), stop);
        let (out, dir) = (self.out.clone(), self.inner.dir.clone());
        let waiting = self.calls.clone();
        self.running.spawn(async move {
            let pieces = |piece: Piece| {
                let (t, s) = match piece {
                    Piece::Text(s) => ("text", s),
                    Piece::Think(s) => ("think", s),
                };
                for s in cut(&s, PIECE) {
                    let _ = out.send(json!({ "t": t, "id": id, "s": s }));
                }
            };
            let (ask, mut asked) = mpsc::unbounded_channel::<Call>();
            let pass_on = async {
                let mut n = 0u32;
                while let Some(call) = asked.recv().await {
                    n += 1;
                    let at = (id.clone(), n.to_string());
                    let _ = out.send(json!({ "t": "call", "id": id, "call": at.1,
                        "name": call.name, "args": call.args }));
                    lock(&waiting).insert(at, call.answer);
                }
                std::future::pending::<()>().await
            };
            let done = tokio::select! {
                done = answer::answer(provider, &dir, q, pieces, ask, stopped) => done,
                () = pass_on => unreachable!("it never ends"),
            };
            lock(&waiting).retain(|(answer, _), _| *answer != id);
            tracing::info!(agent, ok = done.is_ok(), "answered a message from Promptly");
            let _ = out.send(match done {
                Ok(used) => json!({ "t": "end", "id": id, "ok": true,
                    "in": used.input_tokens, "out": used.output_tokens }),
                Err(why) => json!({ "t": "end", "id": id, "ok": false, "error": why }),
            });
        });
    }

    fn result(&mut self, msg: &Value) {
        let word = |key: &str| msg[key].as_str().unwrap_or_default().to_owned();
        if let Some(call) = lock(&self.calls).remove(&(word("id"), word("call"))) {
            let _ = call.send(word("s"));
        }
    }

    fn stop(&mut self, msg: &Value) {
        if let Some(stop) = msg["id"].as_str().and_then(|id| self.stops.remove(id)) {
            let _ = stop.send(());
        }
    }

    /// Stops them all and waits for their programs to end.
    async fn end(&mut self) {
        for (_, stop) in self.stops.drain() {
            let _ = stop.send(());
        }
        let all = async { while self.running.join_next().await.is_some() {} };
        let _ = tokio::time::timeout(Duration::from_secs(5), all).await;
    }
}

/// The pages with projects open over one connection. Dropping it ends them.
struct Pages {
    inner: Arc<Inner>,
    /// What the server knows this computer by: a device signs for this one.
    computer: String,
    out: mpsc::Sender<Value>,
    open: HashMap<String, mpsc::Sender<Value>>,
    running: JoinSet<()>,
    files: JoinSet<()>,
    turns: Arc<Semaphore>,
}

impl Pages {
    fn open(&mut self, msg: &Value) {
        let Some(id) = msg["id"].as_str().map(str::to_owned) else {
            return;
        };
        self.open.retain(|_, to| !to.is_closed());
        while self.running.try_join_next().is_some() {}
        if self.open.len() >= MOST_PAGES {
            return;
        }
        let (to, into) = mpsc::channel(64);
        self.open.insert(id.clone(), to);
        let pipe = away::Pipe {
            id,
            out: self.out.clone(),
            into,
        };
        self.running
            .spawn(away::page(self.inner.clone(), self.computer.clone(), pipe));
    }

    /// One that says more than is taken from it is let go.
    fn data(&mut self, msg: Value) {
        let id = msg["id"].as_str().unwrap_or_default().to_owned();
        let too_long = msg["s"].as_str().is_some_and(|s| s.len() > MOST_PIECE);
        if self
            .open
            .get(&id)
            .is_some_and(|to| too_long || to.try_send(msg).is_err())
        {
            self.open.remove(&id);
        }
    }

    fn close(&mut self, msg: &Value) {
        self.open.remove(msg["id"].as_str().unwrap_or_default());
    }

    fn file(&mut self, msg: &Value) {
        let word = |key: &str| msg[key].as_str().unwrap_or_default().to_owned();
        while self.files.try_join_next().is_some() {}
        if self.files.len() >= MOST_FILES {
            return;
        }
        self.files.spawn(away::file(
            self.inner.clone(),
            word("id"),
            word("path"),
            self.out.clone(),
            self.turns.clone(),
        ));
    }
}

/// `s` in pieces of at most `most` bytes, never inside a character.
pub(crate) fn cut(s: &str, most: usize) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = s;
    while rest.len() > most {
        let mut at = most;
        while !rest.is_char_boundary(at) {
            at -= 1;
        }
        let (now, later) = rest.split_at(at);
        out.push(now);
        rest = later;
    }
    out.push(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_address_follows_the_scheme() {
        assert_eq!(
            address("https://http.example.org"),
            "wss://http.example.org/api/computer-models/ws"
        );
        assert_eq!(
            address("http://localhost:8080"),
            "ws://localhost:8080/api/computer-models/ws"
        );
    }

    #[test]
    fn pieces_never_split_a_character() {
        let s = "é".repeat(10);
        let got = cut(&s, 5);
        assert!(got.iter().all(|p| p.len() <= 5));
        assert_eq!(got.concat(), s);
        assert_eq!(cut("", 5), [""]);
    }
}
