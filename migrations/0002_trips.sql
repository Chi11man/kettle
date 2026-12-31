-- What has to be right the moment it's written, which KV can't promise: it can be a minute behind, and two people writing
-- the same key lose one of the writes. See src/v2/ledger.ts.
--
-- D1's recovery copies keep what these tables held for weeks. So they hold random trip ids and an expiry rounded up to the
-- hour, and nothing else: no person, group or departure time. What leads from an id to a person is in KV, and expires with
-- the trip. Never add a column that would link them. (WITHOUT ROWID: SQLite would otherwise number the rows in the order
-- the trips started.)

-- The trips the cron looks at. A row each, so that two people setting off at the same moment can't lose one.
CREATE TABLE under_way (
  trip_id TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL CHECK (expires_at % 3600 = 0)
) WITHOUT ROWID;

-- Trips that are over, whatever KV or a late request says. Deleted once no update to them could still arrive.
CREATE TABLE ended_trips (
  trip_id TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL CHECK (expires_at % 3600 = 0)
) WITHOUT ROWID;
