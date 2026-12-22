-- Work done in a project by itself at set times, and what came of each time.
CREATE TABLE jobs (
    id         TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    json       TEXT NOT NULL
);

-- A run outlives its job: what it proposed still waits for the person.
CREATE TABLE job_runs (
    id         TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    json       TEXT NOT NULL
);

CREATE INDEX job_runs_by_project ON job_runs(project_id);
