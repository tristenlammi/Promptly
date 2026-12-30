//! The page while it is booked at, for the person who looks on from their chat: one picture each
//! time the server asks, which it does only while somebody looks. It goes to nobody but them.

use std::hash::{DefaultHasher, Hash, Hasher};
use std::time::{Duration, Instant};

use pp_feed::hands::IMAGE_MAX;
use tauri::{AppHandle, Manager};

use super::super::agent;
use super::{window, with, Shell};

/// Between two pictures.
const PACE: Duration = Duration::from_millis(700);
/// How long a page may stand still before that is said.
const STILL: Duration = Duration::from_secs(5);

pub(super) async fn view(app: &AppHandle, fresh: bool) -> Option<String> {
    let until = Instant::now() + STILL;
    loop {
        let last = with(app, |n| n.view);
        if let Some((_, at)) = last {
            tokio::time::sleep(PACE.saturating_sub(at.elapsed())).await;
        }
        if let Some(image) = glimpse(app).await {
            let mut hash = DefaultHasher::new();
            image.hash(&mut hash);
            let hash = hash.finish();
            let same = last.is_some_and(|(before, _)| before == hash);
            with(app, |n| n.view = Some((hash, Instant::now())));
            if fresh || !same {
                return Some(image);
            }
        } else {
            tokio::time::sleep(PACE / 2).await;
        }
        if Instant::now() > until {
            return None;
        }
    }
}

/// None while the page is the person's own, or a password is on its way into it.
fn may(app: &AppHandle) -> bool {
    let held = *app.state::<Shell>().web.booking.held.borrow();
    !held && with(app, |n| !n.veiled)
}

async fn glimpse(app: &AppHandle) -> Option<String> {
    let front = with(app, |n| n.tab(n.front?).cloned())?;
    if front.trouble.is_some() || front.url == "about:blank" || !may(app) {
        return None;
    }
    let v = window::page(app, front.id)?;
    for quality in [45, 25] {
        let image = agent::glimpse(&v, quality).await?;
        if image.len() <= IMAGE_MAX {
            // It may have become theirs while it was taken.
            return may(app).then_some(image);
        }
    }
    None
}
