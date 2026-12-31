import { describe, expect, it } from "vitest";
import { everyMinute } from "../src/index";
import { pollV2Trips } from "../src/v2/tripCron";
import { T0 } from "./helpers";
import { MIN, world, type World } from "./world";

// D1 keeps recovery copies for weeks. Whatever moment one is from, the two trip tables must not show who travelled or when.

const TABLES = ["under_way", "ended_trips"];

/** Looks at both tables after every change, as a recovery copy could be from any moment. Returns how many rows it saw. */
function watchTables(w: World) {
  const { db } = w.s;
  const seen = { under_way: 0, ended_trips: 0 } as Record<string, number>;
  const batch = db.batch.bind(db);
  db.batch = async (statements) => {
    const out = await batch(statements);
    for (const table of TABLES) {
      for (const row of db.rows(`SELECT * FROM ${table}`)) {
        seen[table]++;
        expect(Object.keys(row).sort()).toEqual(["expires_at", "trip_id"]);
        expect(row.trip_id).toMatch(/^t_[\w-]{16}$/);
        expect((row.expires_at as number) % 3600).toBe(0);
      }
    }
    return out;
  };
  return seen;
}

describe("the trip tables in D1", () => {
  it("have only an id and an expiry, and refuse an expiry that isn't on the hour", async () => {
    const { s } = await world();
    for (const table of TABLES) {
      expect(s.db.rows(`PRAGMA table_info(${table})`).map((c) => c.name)).toEqual(["trip_id", "expires_at"]);
      expect(() => s.db.run(`INSERT INTO ${table} VALUES ('t_x', ${T0 + 60})`)).toThrow(/CHECK/);
      expect(() => s.db.rows(`SELECT rowid FROM ${table}`)).toThrow(); // which would give the order they started in
    }
  });

  it("never hold more than that, whatever happens to a trip", async () => {
    const { w, s, home, work } = await world();
    const seen = watchTables(w);
    const off = (n: number) => { s.clock.t = T0 + n * MIN + 17; }; // never on the hour
    off(1);
    await w.go("Sam", [home, work]);
    const leftAt = s.clock.t;
    const id = w.s.kv.raw(`v2:trip:${w.ids.Sam}`).id as string;
    off(7);
    await w.post("Sam", "/v2/groups/trip", { destinationName: "Home", mode: "drive", leftAt, etaEarly: T0 + 50 * MIN, etaLate: T0 + 55 * MIN });
    await w.post("Sam", "/v2/trip/extend", { leftAt, until: T0 + 3 * 3600 });
    await w.post("Sam", "/v2/groups/leave", { groupId: home });
    await w.post("Sam", "/v2/trip/arrived", { leftAt });
    await w.go("Alex", [home]);
    await w.go("Kim", [home]);
    await w.go("Kim", [work]); // in place of the last
    await w.go("Robin", [work]);
    await w.post("Kim", "/v2/me/delete");
    await w.post("Alex", "/v2/groups/leave", { groupId: home });
    off(7 + 25 + 45); // Robin's hard end
    await pollV2Trips(s.env, s.deps);
    expect(seen.under_way).toBeGreaterThan(5);
    expect(seen.ended_trips).toBeGreaterThan(5);
    expect(s.db.rows("SELECT * FROM under_way")).toEqual([]);

    // Nothing else in D1 names a trip, and no table there has the times.
    const others = s.db.rows("SELECT name FROM sqlite_master WHERE type = 'table'").map((t) => t.name as string).filter((t) => !TABLES.includes(t));
    const rest = JSON.stringify(others.map((t) => s.db.rows(`SELECT * FROM ${t}`)));
    expect(others).toContain("memberships");
    expect(rest).not.toContain(id);
    expect(rest).not.toContain(String(leftAt));
  });

  it("what leads from an id to a person is only in KV, and expires", async () => {
    const { w, s, home } = await world();
    await w.go("Sam", [home]);
    const { id } = s.kv.raw(`v2:trip:${w.ids.Sam}`);
    const naming = () => [...s.kv.data.entries()].filter(([k, v]) => (k + v).includes(id)).map(([k]) => k).sort();
    expect(naming()).toEqual([`v2:latest-trip:${w.ids.Sam}`, `v2:trip-owner:${id}`, `v2:trip:${w.ids.Sam}`]);
    for (const key of naming()) expect(s.kv.ttls.get(key)).toBeLessThanOrEqual(5 * 3600);
    await w.post("Sam", "/v2/trip/arrived", { leftAt: T0 });
    expect(naming()).toEqual([`v2:trip:${w.ids.Sam}`]); // how it ended, for 11 minutes
    expect(s.kv.ttls.get(`v2:trip:${w.ids.Sam}`)).toBe(11 * MIN);
  });

  it("the id is random, and told to nobody", async () => {
    const { w, s, push, home } = await world();
    const go = await w.go("Sam", [home]);
    const { id } = s.kv.raw(`v2:trip:${w.ids.Sam}`);
    const told = JSON.stringify([go.body, (await w.get("Sam", "/v2/trips")).body, (await w.get("Alex", "/v2/trips")).body, push.take()]);
    expect(told).not.toContain(id);
    await w.go("Sam", [home], { destinationName: "Work" });
    expect(s.kv.raw(`v2:trip:${w.ids.Sam}`).id).not.toBe(id);
  });

  it("an account deleted mid-trip leaves nobody's id in either, and nothing in KV to say whose the trip was", async () => {
    const { w, s, home } = await world();
    await w.go("Sam", [home]);
    const { id } = s.kv.raw(`v2:trip:${w.ids.Sam}`);
    await w.post("Sam", "/v2/me/delete");
    expect(s.db.rows("SELECT * FROM under_way")).toEqual([]);
    expect(s.db.rows("SELECT * FROM ended_trips")).toEqual([{ trip_id: id, expires_at: T0 + 4 * 3600 }]);
    expect([...s.kv.data.entries()].filter(([k, v]) => (k + v).includes(id))).toEqual([]);
  });

  it("are cleared of what has expired at least once an hour", async () => {
    const { w, s, home } = await world();
    await w.go("Sam", [home]);
    await w.go("Alex", [home]);
    await w.post("Alex", "/v2/trip/cancel", { leftAt: T0 });
    s.db.run(`UPDATE under_way SET expires_at = ${T0 + 3600}`);
    s.db.run(`UPDATE ended_trips SET expires_at = ${T0 + 3600}`);
    const left = () => TABLES.map((t) => s.db.rows(`SELECT * FROM ${t}`).length);
    s.clock.t = T0 + 59 * MIN;
    await everyMinute(s.env, s.deps);
    expect(left()).toEqual([1, 1]);
    for (let m = 60; m < 120; m++) { s.clock.t = T0 + m * MIN + 5; await everyMinute(s.env, s.deps); }
    expect(left()).toEqual([0, 0]);
  });
});
