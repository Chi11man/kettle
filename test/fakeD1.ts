import groups from "../migrations/0001_groups.sql?raw";
import trips from "../migrations/0002_trips.sql?raw";
import type { Db, DbStatement } from "../src/types";

// Cloudflare's D1 is SQLite, so the tests run the real migration and queries on Node's own SQLite.
interface Sqlite {
  exec(sql: string): void;
  prepare(sql: string): { all(...values: unknown[]): Record<string, unknown>[] };
}
declare const process: { getBuiltinModule(name: "node:sqlite"): { DatabaseSync: new (path: string) => Sqlite } };

class Statement implements DbStatement {
  constructor(readonly sql: string, readonly values: unknown[] = []) {}
  bind(...values: (string | number | null)[]) {
    return new Statement(this.sql, values);
  }
}

export class FakeD1 implements Db {
  private sqlite = new (process.getBuiltinModule("node:sqlite").DatabaseSync)(":memory:");
  /** True: the database can't be reached. */
  down = false;
  batches = 0;

  constructor() {
    this.sqlite.exec(`PRAGMA foreign_keys = ON; ${groups} ${trips}`);
  }

  prepare(sql: string) {
    return new Statement(sql);
  }

  /** One transaction, as D1 runs it. */
  async batch(statements: DbStatement[]) {
    this.batches++;
    if (this.down) throw new Error("D1_ERROR: Network connection lost.");
    this.sqlite.exec("BEGIN");
    try {
      const out = (statements as Statement[]).map((s) => ({ results: this.sqlite.prepare(s.sql).all(...s.values) }));
      this.sqlite.exec("COMMIT");
      return out;
    } catch (e) {
      this.sqlite.exec("ROLLBACK");
      throw new Error(`D1_ERROR: ${(e as Error).message}: SQLITE_CONSTRAINT`);
    }
  }

  /** For tests to look, or to run a script such as the move. */
  rows(sql: string) {
    return this.sqlite.prepare(sql).all().map((r) => ({ ...r }));
  }
  run(sql: string) {
    this.sqlite.exec(sql);
  }
}
