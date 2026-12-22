//! Taking saved points of a thread's workspace and recording them.

use std::path::Path;

use pp_checkpoints::Saved;
use pp_protocol::api::checkpoints::Checkpoint;
use pp_protocol::ApiError;
use pp_store::CheckpointRow;

use crate::core::Engine;
use crate::util::now_ms;

/// How many left-out paths the notice names before it says "and N more".
const NAMED_IN_NOTICE: usize = 5;

/// A saved point that was taken.
pub struct SavedPoint {
    pub id: String,
    /// Set the first time a saved point of the thread leaves files out: what to tell the
    /// person, once, on the timeline.
    pub notice: Option<String>,
}

fn some_if_any(list: &[String]) -> Option<Vec<String>> {
    (!list.is_empty()).then(|| list.to_vec())
}

impl Engine {
    /// Save the workspace and record it for the thread.
    pub async fn take_saved_point(
        &self,
        thread_id: &str,
        turn_id: Option<&str>,
        workspace: &Path,
        label: &str,
    ) -> Result<SavedPoint, ApiError> {
        let saved = self.checkpoints.take(workspace, label).await?;
        self.record_saved_point(thread_id, turn_id, label, saved)
            .await
    }

    /// Save the workspace (`undo_label`) and restore `id` in one step (see
    /// `pp_checkpoints::Checkpoints::restore_with_undo`); the undo point is recorded for the
    /// thread.
    pub async fn restore_with_undo(
        &self,
        thread_id: &str,
        workspace: &Path,
        id: &str,
        paths: Option<&[String]>,
        undo_label: &str,
    ) -> Result<(SavedPoint, pp_checkpoints::Restored), ApiError> {
        let (saved, restored) = self
            .checkpoints
            .restore_with_undo(workspace, id, paths, undo_label)
            .await?;
        let undo = self
            .record_saved_point(thread_id, None, undo_label, saved)
            .await?;
        let restored = restored.map_err(|mut e| {
            e.message.push_str(&format!(
                " Some files may have been put back already: \"{undo_label}\" in the list of saved points holds the folder as it was."
            ));
            e
        })?;
        Ok((undo, restored))
    }

    async fn record_saved_point(
        &self,
        thread_id: &str,
        turn_id: Option<&str>,
        label: &str,
        saved: Saved,
    ) -> Result<SavedPoint, ApiError> {
        let leaves_out = !saved.too_large.is_empty() || !saved.unreadable.is_empty();
        let first = leaves_out && !self.store.left_out_before(thread_id).await?;
        self.store
            .insert_checkpoint(&CheckpointRow {
                checkpoint: Checkpoint {
                    id: saved.id.clone(),
                    thread_id: thread_id.to_owned(),
                    turn_id: turn_id.map(str::to_owned),
                    label: label.to_owned(),
                    created_at: now_ms(),
                    too_large: some_if_any(&saved.too_large),
                    unreadable: some_if_any(&saved.unreadable),
                },
                tree: saved.tree.clone(),
            })
            .await?;
        Ok(SavedPoint {
            notice: first.then(|| left_out_notice(&saved)),
            id: saved.id,
        })
    }

    /// [`Self::take_saved_point`] for a turn: a failure is logged, and the turn goes on (a
    /// turn must not fail because a saved point could not be taken); the caller decides
    /// whether to tell the person.
    pub async fn try_saved_point(
        &self,
        thread_id: &str,
        turn_id: &str,
        workspace: &Path,
        label: &str,
    ) -> Result<SavedPoint, ApiError> {
        let r = self
            .take_saved_point(thread_id, Some(turn_id), workspace, label)
            .await;
        if let Err(e) = &r {
            self.saved_point_failed(e);
        }
        r
    }
}

/// What the timeline says when no saved point could be taken before a turn.
pub fn no_saved_point_notice(why: &ApiError) -> String {
    let why = why.message.trim().trim_end_matches('.');
    format!(
        "No saved point could be taken before this turn, so going back to before it won't be \
         possible. {why}."
    )
}

/// What the timeline says the first time saved points leave files out.
pub fn left_out_notice(saved: &Saved) -> String {
    let mut named: Vec<String> = saved
        .too_large
        .iter()
        .map(|p| format!("{p} (larger than 50 MB)"))
        .chain(
            saved
                .unreadable
                .iter()
                .map(|p| format!("{p} (could not be read)")),
        )
        .collect();
    let total = named.len();
    named.truncate(NAMED_IN_NOTICE);
    let mut text = format!(
        "Some files are not kept in this thread's saved points, so going back to an earlier \
         point leaves them as they are: {}",
        named.join(", ")
    );
    if total > NAMED_IN_NOTICE {
        text.push_str(&format!(", and {} more", total - NAMED_IN_NOTICE));
    }
    text.push('.');
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_notice_names_a_few_and_counts_the_rest() {
        let saved = Saved {
            too_large: vec!["big.bin".into()],
            unreadable: (0..7).map(|i| format!("locked{i}.txt")).collect(),
            ..Saved::default()
        };
        let text = left_out_notice(&saved);
        assert!(text.contains("big.bin (larger than 50 MB)"), "{text}");
        assert!(text.contains("locked0.txt (could not be read)"), "{text}");
        assert!(!text.contains("locked4.txt"), "{text}");
        assert!(text.ends_with(", and 3 more."), "{text}");
    }
}
