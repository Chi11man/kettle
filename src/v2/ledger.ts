import { Database } from "./db";

/** One trip under way, for the cron. Ids and an expiry, nothing about the trip itself. */
export interface ActiveEntry {
  userId: string;
  until: number;
  replay?: boolean;
}

/** An entry on the cron's list may end this much sooner than ideal before it's rewritten. */
const ACTIVE_SLACK = 30 * 60;
/** Entries outlive the trip's hard end by more than the slack, so the cron always sees it expire and says so. */
export const ACTIVE_GRACE = ACTIVE_SLACK + 15 * 60;

/** Which trips are under way, and which are over: kept in D1, where a write is seen by the very next read (migrations/0002_trips.sql). */
export class TripLedger extends Database {
  /** Whose trips the cron looks at. */
  async underWay(): Promise<ActiveEntry[]> {
    if (!this.db) return []; // v1 only
    const [rows] = await this.read((db) => [db.prepare("SELECT person_id, until, replay FROM under_way ORDER BY person_id")]);
    return rows.map((r) => ({ userId: r.person_id as string, until: r.until as number, ...(r.replay === 1 ? { replay: true } : {}) }));
  }

  /** A trip whose window drifts a little keeps the entry it has, so most updates write nothing here. */
  async track({ userId, until, replay }: ActiveEntry): Promise<void> {
    await this.write((db) => [
      db.prepare(
        `INSERT INTO under_way (person_id, until, replay) VALUES (?, ?, ?)
         ON CONFLICT (person_id) DO UPDATE SET until = excluded.until, replay = excluded.replay
         WHERE under_way.until < excluded.until - ${ACTIVE_SLACK} OR under_way.replay <> excluded.replay`,
      ).bind(userId, until, replay ? 1 : 0),
    ]);
  }

  /** The `leftAt` of this person's latest ended trip. 0: none that matters any more. */
  async endedUpTo(personId: string): Promise<number> {
    const [rows] = await this.read((db) => [db.prepare("SELECT left_at FROM ended_trips WHERE person_id = ?").bind(personId)]);
    return (rows[0]?.left_at as number | undefined) ?? 0;
  }

  /** That trip is over, for good, and so is any before it. False: it already was. */
  async markEnded(personId: string, leftAt: number, expiresAt: number): Promise<boolean> {
    const [rows] = await this.write((db) => [
      db.prepare(
        `INSERT INTO ended_trips (person_id, left_at, expires_at) VALUES (?, ?, ?)
         ON CONFLICT (person_id) DO UPDATE SET left_at = excluded.left_at, expires_at = excluded.expires_at
         WHERE excluded.left_at > ended_trips.left_at RETURNING left_at`,
      ).bind(personId, leftAt, expiresAt),
    ]);
    return rows.length > 0;
  }

  /** Clears away what has expired. */
  async tidy(now: number): Promise<void> {
    await this.write((db) => [
      db.prepare("DELETE FROM under_way WHERE until <= ?").bind(now),
      db.prepare("DELETE FROM ended_trips WHERE expires_at <= ?").bind(now),
    ]);
  }
}
