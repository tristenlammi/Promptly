//! The person's settings: one row, kept as JSON.

use pp_protocol::api::settings::Settings;
use rusqlite::OptionalExtension;

use crate::codec::{from_json, json};
use crate::{Result, Store};

impl Store {
    /// The settings; the defaults when none were ever saved. A saved document that can no
    /// longer be read (written by a newer app) also gives the defaults, and says so in the log.
    pub async fn settings(&self) -> Result<Settings> {
        self.call(|c| {
            let text: Option<String> = c
                .query_row("SELECT json FROM settings WHERE id = 1", [], |r| r.get(0))
                .optional()?;
            Ok(match text {
                None => Settings::default(),
                Some(text) => from_json(&text).unwrap_or_else(|e| {
                    tracing::warn!("the saved settings could not be read, using defaults: {e}");
                    Settings::default()
                }),
            })
        })
        .await
    }

    pub async fn put_settings(&self, settings: &Settings) -> Result<()> {
        let text = json(settings)?;
        self.call(move |c| {
            c.execute(
                "INSERT INTO settings (id, json) VALUES (1, ?1)
                 ON CONFLICT(id) DO UPDATE SET json = excluded.json",
                [text],
            )?;
            Ok(())
        })
        .await
    }
}

#[cfg(test)]
mod tests {
    use crate::Store;

    #[tokio::test]
    async fn defaults_then_saved() {
        let store = Store::in_memory().unwrap();
        let mut s = store.settings().await.unwrap();
        assert_eq!(s.theme, "system");
        s.theme = "dark".into();
        store.put_settings(&s).await.unwrap();
        store.put_settings(&s).await.unwrap();
        assert_eq!(store.settings().await.unwrap().theme, "dark");
    }
}
