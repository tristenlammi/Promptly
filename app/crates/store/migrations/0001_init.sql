-- The engine's database: one SQLite file, <data_dir>/app.db.
--
-- Times are milliseconds since 1970 UTC. Ids are UUID v7 text. Shapes that the protocol
-- already defines and that are only ever read whole (an item's kind, a turn's usage) are
-- kept as their JSON, exactly as pp-protocol serialises them.
--
-- A migration is never edited after it has shipped: add the next numbered file.

CREATE TABLE settings (
    id      INTEGER PRIMARY KEY CHECK (id = 1),
    json    TEXT NOT NULL                 -- pp_protocol::api::settings::Settings
);

CREATE TABLE projects (
    id                TEXT PRIMARY KEY,
    name              TEXT NOT NULL,
    path              TEXT NOT NULL UNIQUE,   -- absolute, as the system spells it
    created_at        INTEGER NOT NULL,
    last_opened_at    INTEGER NOT NULL,
    default_provider  TEXT,
    default_model     TEXT,
    setup_command     TEXT,
    scripts_json      TEXT NOT NULL DEFAULT '[]'   -- Vec<ProjectScript>
);

CREATE TABLE threads (
    id              TEXT PRIMARY KEY,
    project_id      TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title           TEXT NOT NULL,
    status          TEXT NOT NULL,            -- ThreadStatus
    provider_id     TEXT NOT NULL,
    model           TEXT,
    effort          TEXT,                     -- Effort
    mode            TEXT NOT NULL,            -- Mode
    access          TEXT NOT NULL,            -- Access
    workspace_kind  TEXT NOT NULL,            -- WorkspaceKind
    workspace_path  TEXT NOT NULL,
    branch          TEXT,
    base_branch     TEXT,
    created_at      INTEGER NOT NULL,
    updated_at      INTEGER NOT NULL,
    archived        INTEGER NOT NULL DEFAULT 0,
    unread          INTEGER NOT NULL DEFAULT 0,
    usage_json      TEXT,                     -- Usage
    preview         TEXT,
    -- What the provider gave to continue this conversation after a restart. Never sent to the UI.
    resume_token    TEXT,
    -- The next items.seq to hand out.
    next_seq        INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX threads_by_project ON threads(project_id, updated_at DESC);

CREATE TABLE turns (
    id                 TEXT PRIMARY KEY,
    thread_id          TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    status             TEXT NOT NULL,         -- TurnStatus
    started_at         INTEGER NOT NULL,
    completed_at       INTEGER,
    checkpoint_before  TEXT,
    checkpoint_after   TEXT,
    usage_json         TEXT,
    error              TEXT
);
CREATE INDEX turns_by_thread ON turns(thread_id, started_at);

CREATE TABLE items (
    id            TEXT PRIMARY KEY,
    thread_id     TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    turn_id       TEXT NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
    seq           INTEGER NOT NULL,
    status        TEXT NOT NULL,              -- ItemStatus
    created_at    INTEGER NOT NULL,
    completed_at  INTEGER,
    parent_id     TEXT,
    kind_json     TEXT NOT NULL,              -- ItemKind
    UNIQUE (thread_id, seq)
);

-- Messages sent while a turn was running, waiting their turn, oldest first.
CREATE TABLE queued_turns (
    turn_id     TEXT PRIMARY KEY,
    thread_id   TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    created_at  INTEGER NOT NULL,
    input_json  TEXT NOT NULL                 -- Vec<InputPart>
);

CREATE TABLE checkpoints (
    id          TEXT PRIMARY KEY,             -- the id pp-checkpoints gave
    thread_id   TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    turn_id     TEXT,
    label       TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    tree        TEXT NOT NULL
);
CREATE INDEX checkpoints_by_thread ON checkpoints(thread_id, created_at);
