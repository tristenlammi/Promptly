//! One message, answered by one agent in a session of its own.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use pp_protocol::timeline::{ApprovalDecision, DeltaField, InputPart, ItemKind};
use pp_protocol::{Access, Effort, Mode, Usage};
use pp_provider::{
    AgentEvent, AgentItem, AgentSession, Provider, SessionConfig, TurnInput, TurnOutcome,
};
use tokio::sync::{mpsc, oneshot};

use crate::offer::DEFAULT_MODEL;
use crate::tools::{Call, Tool, Tools};

/// Where answers have their empty folders, under the feed's own.
pub const SCRATCH: &str = "answers";
const START_LIMIT: Duration = Duration::from_secs(90);
/// The server gives up on one stretch of talk at 15 minutes, and may take a while over a tool
/// in between: this is only for a program that hangs.
const TURN_LIMIT: Duration = Duration::from_secs(60 * 60);
const CLOSE_LIMIT: Duration = Duration::from_secs(5);

const WANTED_A_TOOL: &str = "it wanted to do something on this computer, which a chat in Promptly \
can't. Ask in another way, or choose another model";

/// What tells an agent that is not started without its tools to leave them alone.
const JUST_TALK: &str = "[From the app, not the person. This is a chat, not a coding task. Answer \
in words only: use no tools, run no commands, and read or write no files.]";
const JUST_PROMPTLY: &str = "[From the app, not the person. This is a chat, not a coding task. \
The only tools you may use are those of the server \"promptly\" (their names start with pp_). Use \
none of your own: run no commands, search nothing yourself, and read or write no files.]";

pub struct Question {
    pub model: String,
    pub effort: Option<String>,
    pub system: String,
    pub prompt: String,
    /// Promptly's own tools for this message, run by the server.
    pub tools: Vec<Tool>,
}

pub enum Piece {
    Text(String),
    Think(String),
}

/// Answers, handing each piece to `out`. The program has ended when this returns, however it
/// returns; `stop` makes it end early.
pub async fn answer(
    provider: Arc<dyn Provider>,
    dir: &Path,
    q: Question,
    out: impl Fn(Piece) + Send,
    calls: mpsc::UnboundedSender<Call>,
    stop: oneshot::Receiver<()>,
) -> Result<Usage, String> {
    // Where the agent works holds nothing; the instructions lie beside it, not in it.
    let folder = dir.join(SCRATCH).join(unique());
    let cwd = folder.join("empty");
    let system = folder.join("system.txt");
    let made = std::fs::create_dir_all(&cwd).and_then(|()| std::fs::write(&system, &q.system));
    let done = match made {
        Ok(()) => talk(provider, &folder, q, out, calls, stop).await,
        Err(e) => {
            tracing::warn!("no folder for an answer: {e}");
            Err("it had no folder to work in".into())
        }
    };
    if let Err(e) = std::fs::remove_dir_all(&folder) {
        tracing::debug!("an answer's folder stays until the next start: {e}");
    }
    done
}

fn unique() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let n = NEXT.fetch_add(1, Ordering::Relaxed);
    format!("{}-{n}", std::process::id())
}

fn effort(word: Option<&str>) -> Option<Effort> {
    Some(match word? {
        "low" => Effort::Low,
        "medium" => Effort::Medium,
        "high" => Effort::High,
        _ => return None,
    })
}

async fn talk(
    provider: Arc<dyn Provider>,
    folder: &Path,
    q: Question,
    out: impl Fn(Piece) + Send,
    calls: mpsc::UnboundedSender<Call>,
    mut stop: oneshot::Receiver<()>,
) -> Result<Usage, String> {
    let tools = match q.tools.is_empty() {
        true => None,
        // Lives as long as this answer.
        false => Some(Tools::serve(q.tools, &folder.join("tools.json"), calls).await?),
    };
    let model = Some(q.model).filter(|m| m != DEFAULT_MODEL);
    let effort = effort(q.effort.as_deref());
    let (sink, mut events) = mpsc::unbounded_channel();
    let config = SessionConfig {
        thread_id: "promptly".into(),
        cwd: folder.join("empty"),
        model: model.clone(),
        effort,
        mode: Mode::Build,
        // The strictest there is: whatever is asked for ends the answer.
        access: Access::Supervised,
        resume: None,
        fork: false,
        resume_at: None,
        rules: Default::default(),
        hooks: Vec::new(),
        mcp_config: tools.as_ref().map(|t| t.file.clone()),
        talk_only: Some(pp_provider::TalkOnly {
            instructions: folder.join("system.txt"),
            kept: false,
            search: false,
        }),
        helper: None,
    };
    let session = tokio::select! {
        s = tokio::time::timeout(START_LIMIT, provider.start_session(config, sink)) => s
            .map_err(|_| "it did not start in time".to_owned())?
            .map_err(|e| e.to_string())?,
        _ = &mut stop => return Err("stopped".into()),
    };
    let mut parts = vec![InputPart::Text { text: q.prompt }];
    // Claude Code was given the instructions as its own; the others read them first.
    if provider.id() != "claude" {
        let text = format!(
            "{}\n\n{}",
            if tools.is_some() {
                JUST_PROMPTLY
            } else {
                JUST_TALK
            },
            q.system
        );
        parts.insert(0, InputPart::Text { text });
    }
    let input = TurnInput {
        parts,
        model,
        effort,
        mode: Mode::Build,
        access: Access::Supervised,
        rules: Default::default(),
        hooks: Vec::new(),
    };
    let done = match session.start_turn(input).await {
        Err(e) => Err(e.to_string()),
        Ok(()) => tokio::select! {
            r = tokio::time::timeout(TURN_LIMIT, listen(&mut events, session.as_ref(), tools.as_ref(), out)) =>
                r.unwrap_or_else(|_| Err("it took too long and was stopped".into())),
            _ = &mut stop => Err("stopped".into()),
        },
    };
    // Closing ends the program and all it started; so does letting go of the session.
    let _ = tokio::time::timeout(CLOSE_LIMIT, session.close()).await;
    done
}

/// Reads the turn to its end, passing on words and thoughts. Anything else ends it.
async fn listen(
    events: &mut mpsc::UnboundedReceiver<AgentEvent>,
    session: &dyn AgentSession,
    tools: Option<&Tools>,
    out: impl Fn(Piece),
) -> Result<Usage, String> {
    let mut usage = Usage::default();
    let mut open: Vec<Open> = Vec::new();
    let mut spoke = false;
    while let Some(event) = events.recv().await {
        match event {
            AgentEvent::ItemStarted { item } | AgentEvent::ItemUpdated { item } => {
                if talk_of(&item, tools)?.is_some() && !open.iter().any(|o| o.id == item.id) {
                    open.push(Open::new(item));
                }
            }
            AgentEvent::ItemDelta {
                item_id,
                field: DeltaField::Text,
                text,
            } => {
                if let Some(o) = open.iter_mut().find(|o| o.id == item_id) {
                    o.say(text, &mut spoke, &out);
                }
            }
            AgentEvent::ItemCompleted { item } => {
                let Some(whole) = talk_of(&item, tools)? else {
                    continue;
                };
                let whole = whole.to_owned();
                let mut o = match open.iter().position(|o| o.id == item.id) {
                    Some(at) => open.swap_remove(at),
                    None => Open::new(item),
                };
                // One that never streamed, or whose end was not streamed.
                let rest = whole.get(o.said..).unwrap_or_default().to_owned();
                o.say(rest, &mut spoke, &out);
            }
            AgentEvent::ApprovalRequested {
                request_id,
                request,
                ..
            } if tools.is_some_and(|t| t.asked_for(&request)) => {
                let yes = session.approve(&request_id, ApprovalDecision::Approve);
                yes.await.map_err(|e| e.to_string())?;
            }
            AgentEvent::ApprovalRequested { .. } | AgentEvent::QuestionAsked { .. } => {
                return Err(WANTED_A_TOOL.into());
            }
            AgentEvent::Usage(u) => usage = u,
            AgentEvent::TurnCompleted { outcome } => {
                return match outcome {
                    TurnOutcome::Completed => Ok(usage),
                    TurnOutcome::Interrupted => Err("it was stopped".into()),
                    TurnOutcome::Failed { message } => Err(message),
                }
            }
            AgentEvent::Closed { error } => {
                return Err(error.unwrap_or_else(|| "it ended without an answer".into()))
            }
            AgentEvent::SessionStarted { .. }
            | AgentEvent::TurnStarted
            | AgentEvent::ItemDelta { .. }
            | AgentEvent::RequestWithdrawn { .. }
            | AgentEvent::Mark { .. }
            | AgentEvent::RateLimits(_) => {}
        }
    }
    Err("it ended without an answer".into())
}

/// The words of an item that is talk, `None` for one that can be passed over, and an error
/// for one that is something being done.
fn talk_of<'a>(item: &'a AgentItem, tools: Option<&Tools>) -> Result<Option<&'a str>, String> {
    match &item.kind {
        ItemKind::AssistantMessage { text } | ItemKind::Reasoning { text } => Ok(Some(text)),
        ItemKind::UserMessage { .. } | ItemKind::Notice { .. } | ItemKind::Todos { .. } => Ok(None),
        ItemKind::Tool { name, server, .. }
            if tools.is_some_and(|t| t.is_one(name, server.as_deref())) =>
        {
            Ok(None)
        }
        _ => Err(WANTED_A_TOOL.into()),
    }
}

struct Open {
    id: String,
    thought: bool,
    /// How many bytes of it have been passed on.
    said: usize,
}

impl Open {
    fn new(item: AgentItem) -> Self {
        Self {
            thought: matches!(item.kind, ItemKind::Reasoning { .. }),
            id: item.id,
            said: 0,
        }
    }

    fn say(&mut self, text: String, spoke: &mut bool, out: &impl Fn(Piece)) {
        if text.is_empty() {
            return;
        }
        let first = self.said == 0;
        self.said += text.len();
        if self.thought {
            out(Piece::Think(text));
            return;
        }
        // Two messages of one turn are two paragraphs of one answer.
        out(Piece::Text(if first && *spoke {
            format!("\n\n{text}")
        } else {
            text
        }));
        *spoke = true;
    }
}
