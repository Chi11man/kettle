-- Who is in which group (src/v2/groups.ts). This database is the only truth about membership.
-- People appear as ids only: their names, sessions, push tokens and trips stay in KV.

-- Someone whose membership is kept here. No row, but an old household in KV: not moved over yet (scripts/move-groups.mjs).
CREATE TABLE people (
  id TEXT PRIMARY KEY,
  -- The household from before groups: where a trip from an app build that doesn't know about groups goes. Temporary.
  original_group_id TEXT
);

CREATE TABLE groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  creator_id TEXT NOT NULL
);

CREATE TABLE memberships (
  -- The order people joined in: a creator who leaves is followed by the longest-standing member.
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id TEXT NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  person_id TEXT NOT NULL,
  is_main INTEGER NOT NULL DEFAULT 0 CHECK (is_main IN (0, 1)),
  UNIQUE (group_id, person_id)
);
CREATE INDEX memberships_by_person ON memberships (person_id);
CREATE UNIQUE INDEX one_main_group ON memberships (person_id) WHERE is_main = 1;

CREATE TABLE invites (
  code TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
  created_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- The limits, inside the same transaction as the insert: 10 people in a group, 5 groups for a person.
CREATE TRIGGER membership_limits BEFORE INSERT ON memberships
BEGIN
  SELECT RAISE(ABORT, 'already_member') WHERE EXISTS (SELECT 1 FROM memberships WHERE group_id = NEW.group_id AND person_id = NEW.person_id);
  SELECT RAISE(ABORT, 'group_full') WHERE (SELECT COUNT(*) FROM memberships WHERE group_id = NEW.group_id) >= 10;
  SELECT RAISE(ABORT, 'too_many_groups') WHERE (SELECT COUNT(*) FROM memberships WHERE person_id = NEW.person_id) >= 5;
END;

-- Someone in any group always has a main one. Leaving it passes the mark to the group they've been in longest, unless
-- the same transaction then sets the one they chose.
CREATE TRIGGER keep_a_main_group AFTER DELETE ON memberships WHEN OLD.is_main = 1
BEGIN
  UPDATE memberships SET is_main = 1 WHERE seq = (SELECT MIN(seq) FROM memberships WHERE person_id = OLD.person_id);
END;
