-- Where a conversation can be picked up again: after each turn, the agent's session and a
-- place in it. A fork, or going back to an earlier message, starts the agent from there, so
-- it remembers what came before and nothing after.
ALTER TABLE turns ADD COLUMN resume_session TEXT;
ALTER TABLE turns ADD COLUMN resume_mark TEXT;
-- The place in `resume_token`'s session the thread's next session starts from, when it is
-- not the session's end.
ALTER TABLE threads ADD COLUMN resume_at TEXT;
