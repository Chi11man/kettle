-- What has to be right the moment it's written, which KV can't promise: it can be a minute behind, and two people writing
-- the same key lose one of the writes. The trips themselves stay in KV. See src/v2/ledger.ts.

-- Whose trips the cron looks at: ids and an expiry, nothing about the trip. A row each, so that setting off at the same
-- moment as someone else can't take either of them off.
CREATE TABLE under_way (
  person_id TEXT PRIMARY KEY,
  until INTEGER NOT NULL,
  replay INTEGER NOT NULL DEFAULT 0 CHECK (replay IN (0, 1))
);

-- When this person's latest ended trip left, which is what identifies it: that trip, and any before it, is over, whatever
-- KV or a late request says. Deleted once no update to it could still arrive.
CREATE TABLE ended_trips (
  person_id TEXT PRIMARY KEY,
  left_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
