import { errorWord, HttpError } from "../http";
import type { Db, DbStatement } from "../types";

const TIMEOUT_MS = 5000;

export type Row = Record<string, unknown>;

export const groupsUnavailable = () => new HttpError(503, "Can't check your groups right now. Try again in a moment.");

/**
 * The D1 database (migrations/). No read replication, so every read sees the last write. Each change is one batch, which D1
 * runs as a single transaction: all of it or none. If it can't be reached, everything throws a 503.
 */
export class Database {
  constructor(protected db: Db | undefined) {}

  /** An error the caller is to deal with itself, rather than a database that can't be reached. */
  protected expected(_e: unknown): boolean {
    return false;
  }

  protected async read(statements: (db: Db) => DbStatement[]): Promise<Row[][]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), TIMEOUT_MS); });
    try {
      return await Promise.race([this.write(statements), tooLong]);
    } catch (e) {
      throw e instanceof HttpError ? e : unavailable(e);
    } finally {
      clearTimeout(timer);
    }
  }

  protected async write(statements: (db: Db) => DbStatement[]): Promise<Row[][]> {
    if (!this.db) throw unavailable(new Error("no GROUPS binding"));
    try {
      return (await this.db.batch(statements(this.db))).map((r) => r.results);
    } catch (e) {
      if (this.expected(e)) throw e;
      throw unavailable(e);
    }
  }
}

function unavailable(e: unknown): HttpError {
  console.error("Groups database:", problem(e));
  return groupsUnavailable();
}

/** What went wrong, in words of ours: D1's own message can repeat the query. */
function problem(e: unknown): string {
  const text = e instanceof Error ? e.message : "";
  const known = ["no GROUPS binding", "timed out", "no such table", "no such column", "constraint", "Network connection lost", "overloaded"];
  return known.find((k) => text.toLowerCase().includes(k.toLowerCase())) ?? errorWord(e);
}
