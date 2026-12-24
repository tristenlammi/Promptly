//! Rows for the unit tests.

use pp_protocol::api::projects::Project;
use pp_protocol::api::threads::{Thread, ThreadStatus, ThreadWorkspace, WorkspaceKind};
use pp_protocol::timeline::{Item, ItemKind, ItemStatus, Turn, TurnStatus};
use pp_protocol::{Access, Mode};

pub fn project(id: &str, path: &str, opened: i64) -> Project {
    Project {
        id: id.into(),
        name: id.into(),
        path: path.into(),
        exists: false,
        is_git: false,
        created_at: 1,
        last_opened_at: opened,
        default_provider: None,
        default_model: None,
        scripts: Vec::new(),
        setup_command: None,
        permission_rules: Default::default(),
        team: Vec::new(),
        hooks: Vec::new(),
        setup: Default::default(),
        icon: None,
    }
}

pub fn thread(id: &str, project_id: &str) -> Thread {
    Thread {
        id: id.into(),
        project_id: project_id.into(),
        title: "New thread".into(),
        status: ThreadStatus::Idle,
        provider_id: "fake".into(),
        model: None,
        effort: None,
        mode: Mode::Build,
        access: Access::AutoEdit,
        workspace: ThreadWorkspace {
            kind: WorkspaceKind::Local,
            path: "/p".into(),
            branch: Some("main".into()),
            base_branch: None,
        },
        created_at: 1,
        updated_at: 1,
        archived: false,
        unread: false,
        usage: None,
        preview: None,
        side_of: None,
        goal: None,
        helper: None,
        waits_for: None,
    }
}

pub fn turn_in(id: &str, thread_id: &str) -> Turn {
    Turn {
        id: id.into(),
        thread_id: thread_id.into(),
        status: TurnStatus::Running,
        started_at: 1,
        completed_at: None,
        checkpoint_before: None,
        checkpoint_after: None,
        usage: None,
        error: None,
    }
}

pub fn item_in(id: &str, thread_id: &str, turn_id: &str) -> Item {
    Item {
        id: id.into(),
        thread_id: thread_id.into(),
        turn_id: turn_id.into(),
        seq: 0,
        status: ItemStatus::InProgress,
        created_at: 1,
        completed_at: None,
        parent_id: None,
        kind: ItemKind::AssistantMessage { text: "hi".into() },
    }
}
