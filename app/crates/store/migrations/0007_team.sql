ALTER TABLE projects ADD COLUMN team_json TEXT;
ALTER TABLE threads ADD COLUMN helper_of TEXT;
ALTER TABLE threads ADD COLUMN helper_json TEXT;
CREATE INDEX threads_helper_of ON threads (helper_of);
