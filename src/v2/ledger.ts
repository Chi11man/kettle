import { Database } from "./db";

/** Entries outlive the trip's hard end by this much, so the cron always sees it expire and says so. */
export const ACTIVE_GRACE = 45 * 60;

/** The only precision with which a time goes into these tables. */
const hourAfter = (t: number): number => Math.ceil(t / 3600) * 3600;

/**
 * Which trips are under way, and which are over: kept in D1, where a write is seen by the very next read. D1's recovery
 * copies outlive every trip, so only random trip ids and an expiry to the hour go in, never anything that says whose trip
 * it was or when it left (migrations/0002_trips.sql).
 */
export class TripLedger extends Database {
  /** The ids of the trips the cron looks at. */
  async underWay(now: number): Promise<string[]> {
    if (!this.db) return []; // v1 only
    const [rows] = await this.read((db) => [db.prepare("SELECT trip_id FROM under_way WHERE expires_at > ? ORDER BY trip_id").bind(now)]);
    return rows.map((r) => r.trip_id as string);
  }

  /** Never sooner than it was. Most updates change nothing here. */
  async track(tripId: string, until: number): Promise<void> {
    await this.write((db) => [
      db.prepare(
        `INSERT INTO under_way (trip_id, expires_at) VALUES (?, ?)
         ON CONFLICT (trip_id) DO UPDATE SET expires_at = excluded.expires_at WHERE excluded.expires_at > under_way.expires_at`,
      ).bind(tripId, hourAfter(until)),
    ]);
  }

  async hasEnded(tripId: string): Promise<boolean> {
    const [rows] = await this.read((db) => [db.prepare("SELECT 1 FROM ended_trips WHERE trip_id = ?").bind(tripId)]);
    return rows.length > 0;
  }

  /** That trip is over, for good, and off the cron's list. False: it already was. */
  async markEnded(tripId: string, until: number): Promise<boolean> {
    const [rows] = await this.write((db) => [
      db.prepare("INSERT INTO ended_trips (trip_id, expires_at) VALUES (?, ?) ON CONFLICT (trip_id) DO NOTHING RETURNING trip_id")
        .bind(tripId, hourAfter(until)),
      db.prepare("DELETE FROM under_way WHERE trip_id = ?").bind(tripId),
    ]);
    return rows.length > 0;
  }

  /** Clears away what has expired. */
  async tidy(now: number): Promise<void> {
    await this.write((db) => [
      db.prepare("DELETE FROM under_way WHERE expires_at <= ?").bind(now),
      db.prepare("DELETE FROM ended_trips WHERE expires_at <= ?").bind(now),
    ]);
  }
}
