-- A side chat is a thread that branched off another one: it is kept like any thread, and
-- goes when the thread it belongs to goes.
ALTER TABLE threads ADD COLUMN side_of TEXT REFERENCES threads(id) ON DELETE CASCADE;
CREATE INDEX threads_by_side_of ON threads(side_of);
