//! A count of how often something happened lately, so a page that has gone wrong cannot
//! flood the desktop with notifications or browser tabs. Pure.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

pub struct Limiter {
    max: usize,
    window: Duration,
    recent: VecDeque<Instant>,
}

impl Limiter {
    /// At most `max` in any `window`.
    pub fn new(max: usize, window: Duration) -> Self {
        Self {
            max,
            window,
            recent: VecDeque::with_capacity(max),
        }
    }

    /// Counts one more at `now` and says whether it may go ahead. A refused one is not
    /// counted.
    pub fn allow(&mut self, now: Instant) -> bool {
        while let Some(first) = self.recent.front() {
            if now.saturating_duration_since(*first) >= self.window {
                self.recent.pop_front();
            } else {
                break;
            }
        }
        if self.recent.len() >= self.max {
            return false;
        }
        self.recent.push_back(now);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_up_to_the_limit_then_waits_for_the_window() {
        let start = Instant::now();
        let mut l = Limiter::new(3, Duration::from_secs(10));
        assert!(l.allow(start));
        assert!(l.allow(start + Duration::from_secs(1)));
        assert!(l.allow(start + Duration::from_secs(2)));
        assert!(!l.allow(start + Duration::from_secs(3)));
        assert!(!l.allow(start + Duration::from_secs(9)));
        // The first one has aged out.
        assert!(l.allow(start + Duration::from_secs(10)));
        assert!(!l.allow(start + Duration::from_secs(10)));
        assert!(l.allow(start + Duration::from_secs(30)));
    }
}
