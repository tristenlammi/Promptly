-- Faults reported against a project, and what became of each.
CREATE TABLE issues (
    id          TEXT PRIMARY KEY,
    project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,
    json        TEXT NOT NULL,
    UNIQUE (project_id, fingerprint)
);
