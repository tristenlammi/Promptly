//! What becomes of work that was running when the app last closed.
//!
//! Closing the app stops every agent: a helper's turn is cut off, and whoever was waiting
//! for it (the coordinating agent, an issue's fix) would never hear of it. At the next
//! start the engine puts that right:
//!
//! - the coordinating agent of each thread whose helpers were cut off is told which, with
//!   their run ids, and that their work so far is still in their copies; with
//!   `Settings::resume_work` it is given a turn to hear it at once and pick them up again,
//!   otherwise it hears with the person's next message;
//! - an issue whose check or fix was cut off goes back in line.
//!
//! The person's own messages that were waiting stay held, as before: those were not sent yet.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use pp_protocol::api::threads::Thread;

use crate::actor::Cmd;
use crate::core::Engine;
use crate::util::clip;

/// What the timeline says a turn is for, when the app tells the coordinator at start-up.
pub const NOTICE: &str = "The app was closed while helpers were working.";
/// The engine listens and its agents are found before anyone is woken.
const SETTLE: Duration = Duration::from_secs(3);

const FILE: &str = "cut-off.json";
/// How every note begins that an agent is to act on.
const NEWS: &str = "[This message is from the app";

/// Write down which threads are at work, as the app is about to stop them all.
pub async fn remember(engine: &Engine) {
    use pp_protocol::api::threads::ThreadStatus;
    let Ok(threads) = engine.store.threads(None, true).await else {
        return;
    };
    let ids: Vec<String> = threads
        .into_iter()
        .filter(|t| matches!(t.status, ThreadStatus::Running | ThreadStatus::NeedsYou))
        .map(|t| t.id)
        .collect();
    let file = engine.data_dir.join(FILE);
    if ids.is_empty() {
        let _ = tokio::fs::remove_file(&file).await;
        return;
    }
    if let Ok(bytes) = serde_json::to_vec(&ids) {
        if let Err(e) = tokio::fs::write(&file, bytes).await {
            tracing::warn!("what was at work was not written down: {e}");
        }
    }
}

/// What [`remember`] wrote at the last stop. Read once: the file is taken away.
pub fn recall(data_dir: &std::path::Path) -> Vec<String> {
    let file = data_dir.join(FILE);
    let ids = std::fs::read(&file)
        .ok()
        .and_then(|b| serde_json::from_slice::<Vec<String>>(&b).ok())
        .unwrap_or_default();
    let _ = std::fs::remove_file(&file);
    ids
}

/// Helpers the app runs for itself: nobody waits to hear of them.
fn own(name: &str) -> bool {
    name == crate::map::WRITER || name == crate::issues::CHECKER
}

fn note_for(parent_cut: bool, runs: &[Thread]) -> String {
    let lines: Vec<String> = runs
        .iter()
        .filter_map(|t| {
            let h = t.helper.as_ref()?;
            let place = match &t.workspace.branch {
                Some(branch)
                    if t.workspace.kind == pp_protocol::api::threads::WorkspaceKind::Worktree =>
                {
                    format!("its work so far is in its own copy, on the branch \"{branch}\"")
                }
                _ => "it worked in your folder, where what it changed so far still is".to_owned(),
            };
            Some(format!(
                "- {} (run \"{}\"): {place}. Its task: {}",
                h.name,
                t.id,
                clip(&h.task, 300)
            ))
        })
        .collect();
    format!(
        "[This message is from the app, not typed by the person. The app was closed while {} of your helpers {} still working, so {} stopped before finishing:\n{}\n\n{}\
         Nothing they had done is lost. For each one whose task is still needed, hand it a follow-up with the delegate tool and its run id, telling it to look at what it has done so far and carry on from there; do not start the task afresh with a new run. \
         Then tell the person in a line or two what you picked up again. If a plan was under way, carry on with it as it stood.]",
        lines.len(),
        if lines.len() == 1 { "was" } else { "were" },
        if lines.len() == 1 { "it was" } else { "they were" },
        lines.join("\n"),
        if parent_cut {
            "Your own turn was cut off at the same moment: whatever you were about to do then is not done. "
        } else {
            ""
        },
    )
}

/// What a leader is told of finished work whose check or review the closing app cut short.
fn unread_note(runs: &[Thread]) -> String {
    let lines: Vec<String> = runs
        .iter()
        .map(|t| format!("- run \"{}\": {}", t.id, clip(&t.title, 200)))
        .collect();
    format!(
        "[This message is from the app, not typed by the person. The app was closed while finished work of your helpers was being checked and read, so that did not end:\n{}\n\n\
         The work itself is done and committed. Ask for each review again with the review tool and the run id, then merge what is sound.]",
        lines.join("\n")
    )
}

/// Put right what the last run left: `cut_off` are the threads that were at work when it
/// ended. Answers at once; coordinators are woken a moment later.
pub fn after_restart(engine: &Arc<Engine>, cut_off: Vec<String>) {
    let engine = engine.clone();
    tokio::spawn(async move {
        let resume = engine
            .store
            .settings()
            .await
            .map(|s| s.resume_work)
            .unwrap_or(true);
        crate::variants::after_restart(&engine).await;
        // An issue's fix is started again by the app itself: the coordinator is not asked
        // to pick it up as well, or the same fault would be fixed twice.
        let mut issue_runs = crate::issues::after_restart(&engine, resume).await;
        issue_runs.extend(crate::jobs::after_restart(&engine, resume).await);
        // The helpers that were cut off, by the thread they worked for.
        let mut by_parent: BTreeMap<String, Vec<Thread>> = BTreeMap::new();
        for id in &cut_off {
            let Ok(Some(thread)) = engine.store.thread(id).await else {
                continue;
            };
            let Some(helper) = &thread.helper else {
                continue;
            };
            if own(&helper.name) || issue_runs.contains(id) || helper.reviews.is_some() {
                // Whoever waits for a review is told of the work it was of, below.
                continue;
            }
            by_parent.entry(helper.of.clone()).or_default().push(thread);
        }
        // News that came in just before the app closed, for coordinators that will not be
        // woken for anything else.
        let mut waiting = engine.store.threads_with_told().await.unwrap_or_default();
        waiting.retain(|id| resume && !by_parent.contains_key(id));
        // Finished work whose check or review was going on: nobody is doing that any more.
        let mut unread: BTreeMap<String, Vec<Thread>> = BTreeMap::new();
        for thread in engine.store.threads(None, true).await.unwrap_or_default() {
            if thread.helper.as_ref().is_some_and(|h| h.in_review) {
                let thread =
                    crate::team::set_on_run(&engine, thread, |h| h.in_review = false).await;
                if let Some(h) = &thread.helper {
                    unread.entry(h.of.clone()).or_default().push(thread);
                }
            }
        }
        // A review its leader asked for itself is on no such work: it hears of it as before.
        for id in &cut_off {
            let Ok(Some(thread)) = engine.store.thread(id).await else {
                continue;
            };
            let Some(of) = thread.helper.as_ref().filter(|h| {
                h.reviews
                    .as_ref()
                    .is_some_and(|run| !unread.values().flatten().any(|t| &t.id == run))
            }) else {
                continue;
            };
            let of = of.of.clone();
            by_parent.entry(of).or_default().push(thread);
        }
        waiting.retain(|id| !by_parent.contains_key(id) && !unread.contains_key(id));
        if by_parent.is_empty() && waiting.is_empty() && unread.is_empty() {
            return;
        }
        for parent_id in unread.keys() {
            by_parent.entry(parent_id.clone()).or_default();
        }
        tokio::time::sleep(SETTLE).await;
        for id in waiting {
            let told = engine.store.told(&id).await.unwrap_or_default();
            if told.iter().all(|n| n.starts_with(crate::jobs::NOTE)) {
                continue;
            }
            let Ok(Some(thread)) = engine.store.thread(&id).await else {
                continue;
            };
            // Only news is worth a turn: a note for its information waits for the person.
            let told = engine.store.told(&id).await.unwrap_or_default();
            if thread.archived
                || !told.iter().any(|n| n.contains(NEWS))
                || !crate::team::led(&engine, &thread).await
            {
                continue;
            }
            if let Ok(tx) = engine.actor(&id) {
                let notice = crate::team::WAKE_NOTICE.to_owned();
                let _ = tx.send(Cmd::Wake { notice }).await;
            }
        }
        for (parent_id, runs) in by_parent {
            let Ok(Some(parent)) = engine.store.thread(&parent_id).await else {
                continue;
            };
            if parent.archived {
                continue;
            }
            let read = unread.get(&parent_id).map(Vec::as_slice).unwrap_or(&[]);
            let mut notes = Vec::new();
            if !runs.is_empty() {
                notes.push(note_for(cut_off.contains(&parent_id), &runs));
            }
            if !read.is_empty() {
                notes.push(unread_note(read));
            }
            let note = notes.join("\n\n");
            // A coordinator is given a turn for it; any other agent hears with what the
            // person says next (it was in the middle of its own turn, which they will see).
            let wake = resume && crate::team::led(&engine, &parent).await;
            if wake {
                if let Ok(tx) = engine.actor(&parent_id) {
                    let notice = NOTICE.to_owned();
                    let said = note.clone();
                    if tx
                        .send(Cmd::HelperNews { note: said, notice })
                        .await
                        .is_ok()
                    {
                        continue;
                    }
                }
            }
            let mut told = engine.store.told(&parent_id).await.unwrap_or_default();
            told.push(note);
            if let Err(e) = engine.store.set_told(&parent_id, &told).await {
                tracing::warn!("thread {parent_id}: what was cut off was not kept: {e}");
            }
        }
    });
}
