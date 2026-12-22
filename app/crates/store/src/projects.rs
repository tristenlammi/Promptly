//! Projects. `exists` and `is_git` are not kept: they are read back as `false` and the engine
//! fills them in from the folder itself.

use pp_protocol::api::projects::Project;
use rusqlite::{params, OptionalExtension, Row};

use crate::codec::{from_json, json};
use crate::{Result, Store};

const COLUMNS: &str = "id, name, path, created_at, last_opened_at, default_provider, \
                       default_model, setup_command, scripts_json, rules_json, team_json, hooks_json, \
                       setup_json";

type Raw = (
    Project,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

fn read(row: &Row<'_>) -> rusqlite::Result<Raw> {
    Ok((
        Project {
            id: row.get(0)?,
            name: row.get(1)?,
            path: row.get(2)?,
            exists: false,
            is_git: false,
            created_at: row.get(3)?,
            last_opened_at: row.get(4)?,
            default_provider: row.get(5)?,
            default_model: row.get(6)?,
            scripts: Vec::new(),
            setup_command: row.get(7)?,
            permission_rules: Default::default(),
            team: Vec::new(),
            hooks: Vec::new(),
            setup: Default::default(),
            icon: None,
        },
        row.get(8)?,
        row.get(9)?,
        row.get(10)?,
        row.get(11)?,
        row.get(12)?,
    ))
}

fn finish((mut project, scripts, rules, team, hooks, setup): Raw) -> Result<Project> {
    project.scripts = from_json(&scripts)?;
    if let Some(rules) = rules {
        project.permission_rules = from_json(&rules)?;
    }
    if let Some(team) = team {
        project.team = from_json(&team)?;
    }
    if let Some(hooks) = hooks {
        project.hooks = from_json(&hooks)?;
    }
    if let Some(setup) = setup {
        project.setup = from_json(&setup)?;
    }
    Ok(project)
}

impl Store {
    /// Adds a project. Fails if its id or its path is already there.
    pub async fn insert_project(&self, project: &Project) -> Result<()> {
        let p = project.clone();
        let scripts = json(&p.scripts)?;
        let rules = json(&p.permission_rules)?;
        let team = json(&p.team)?;
        let hooks = json(&p.hooks)?;
        let setup = json(&p.setup)?;
        self.call(move |c| {
            c.execute(
                &format!(
                    "INSERT INTO projects ({COLUMNS}) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)"
                ),
                params![
                    p.id,
                    p.name,
                    p.path,
                    p.created_at,
                    p.last_opened_at,
                    p.default_provider,
                    p.default_model,
                    p.setup_command,
                    scripts,
                    rules,
                    team,
                    hooks,
                    setup
                ],
            )?;
            Ok(())
        })
        .await
    }

    pub async fn project(&self, id: &str) -> Result<Option<Project>> {
        let id = id.to_owned();
        self.call(move |c| {
            c.query_row(
                &format!("SELECT {COLUMNS} FROM projects WHERE id = ?1"),
                [id],
                read,
            )
            .optional()?
            .map(finish)
            .transpose()
        })
        .await
    }

    /// The project at exactly this path, as it was stored.
    pub async fn project_by_path(&self, path: &str) -> Result<Option<Project>> {
        let path = path.to_owned();
        self.call(move |c| {
            c.query_row(
                &format!("SELECT {COLUMNS} FROM projects WHERE path = ?1"),
                [path],
                read,
            )
            .optional()?
            .map(finish)
            .transpose()
        })
        .await
    }

    /// Every project, the one opened most recently first.
    pub async fn projects(&self) -> Result<Vec<Project>> {
        self.call(|c| {
            let mut stmt = c.prepare(&format!(
                "SELECT {COLUMNS} FROM projects ORDER BY last_opened_at DESC, rowid DESC"
            ))?;
            let rows = stmt.query_map([], read)?;
            let mut out = Vec::new();
            for row in rows {
                out.push(finish(row?)?);
            }
            Ok(out)
        })
        .await
    }

    /// Change a project in one step: `change` gets the stored project and what it leaves is
    /// written back. `None` if there is no such project.
    pub async fn update_project<F>(&self, id: &str, change: F) -> Result<Option<Project>>
    where
        F: FnOnce(&mut Project) + Send + 'static,
    {
        let id = id.to_owned();
        self.call(move |c| {
            let tx = c.transaction()?;
            let found = tx
                .query_row(
                    &format!("SELECT {COLUMNS} FROM projects WHERE id = ?1"),
                    [&id],
                    read,
                )
                .optional()?;
            let Some(found) = found else {
                return Ok(None);
            };
            let mut p = finish(found)?;
            change(&mut p);
            tx.execute(
                "UPDATE projects SET name = ?2, path = ?3, last_opened_at = ?4,
                    default_provider = ?5, default_model = ?6, setup_command = ?7,
                    scripts_json = ?8, rules_json = ?9, team_json = ?10, hooks_json = ?11,
                    setup_json = ?12 WHERE id = ?1",
                params![
                    id,
                    p.name,
                    p.path,
                    p.last_opened_at,
                    p.default_provider,
                    p.default_model,
                    p.setup_command,
                    json(&p.scripts)?,
                    json(&p.permission_rules)?,
                    json(&p.team)?,
                    json(&p.hooks)?,
                    json(&p.setup)?
                ],
            )?;
            tx.commit()?;
            Ok(Some(p))
        })
        .await
    }

    /// Forget a project, and with it its threads and everything in them. True if it was there.
    pub async fn delete_project(&self, id: &str) -> Result<bool> {
        let id = id.to_owned();
        self.call(move |c| Ok(c.execute("DELETE FROM projects WHERE id = ?1", [id])? > 0))
            .await
    }
}

#[cfg(test)]
mod tests {
    use crate::testutil::{project, thread};
    use crate::Store;
    use pp_protocol::api::projects::ProjectScript;

    #[tokio::test]
    async fn crud_and_unique_path() {
        let store = Store::in_memory().unwrap();
        let a = project("a", "/w/a", 1);
        let b = project("b", "/w/b", 2);
        store.insert_project(&a).await.unwrap();
        store.insert_project(&b).await.unwrap();
        assert!(store
            .insert_project(&project("c", "/w/a", 3))
            .await
            .is_err());

        let list = store.projects().await.unwrap();
        assert_eq!(
            list.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            ["b", "a"]
        );
        assert_eq!(
            store.project_by_path("/w/a").await.unwrap().unwrap().id,
            "a"
        );

        let changed = store
            .update_project("a", |p| {
                p.name = "Renamed".into();
                p.default_model = Some("m".into());
                p.scripts = vec![ProjectScript {
                    name: "test".into(),
                    command: "cargo test".into(),
                }];
            })
            .await
            .unwrap()
            .unwrap();
        assert_eq!(changed.name, "Renamed");
        assert_eq!(store.project("a").await.unwrap().unwrap(), changed);
        assert!(store.update_project("zz", |_| {}).await.unwrap().is_none());

        store.insert_thread(&thread("t", "a")).await.unwrap();
        assert!(store.delete_project("a").await.unwrap());
        assert!(!store.delete_project("a").await.unwrap());
        assert!(store.thread("t").await.unwrap().is_none(), "threads go too");
    }
}
