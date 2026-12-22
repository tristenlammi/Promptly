-- Waiting messages that were waiting when the app stopped are held: they start only when the
-- person sends them again (turns.send_queued).
ALTER TABLE queued_turns ADD COLUMN held INTEGER NOT NULL DEFAULT 0;

-- Saved points are kept per thread. Two threads working in one folder share that folder's
-- saved points, and a point taken when nothing changed is the earlier one again: the same id
-- belongs to both threads. What a saved point left out (pp_checkpoints::Saved::too_large /
-- unreadable) is kept as JSON lists of relative paths, NULL when nothing was.
CREATE TABLE checkpoints_new (
    id               TEXT NOT NULL,           -- the id pp-checkpoints gave
    thread_id        TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
    turn_id          TEXT,
    label            TEXT NOT NULL,
    created_at       INTEGER NOT NULL,
    tree             TEXT NOT NULL,
    too_large_json   TEXT,
    unreadable_json  TEXT,
    PRIMARY KEY (thread_id, id)
);
INSERT INTO checkpoints_new (id, thread_id, turn_id, label, created_at, tree)
    SELECT id, thread_id, turn_id, label, created_at, tree FROM checkpoints;
DROP TABLE checkpoints;
ALTER TABLE checkpoints_new RENAME TO checkpoints;
CREATE INDEX checkpoints_by_thread ON checkpoints(thread_id, created_at);
