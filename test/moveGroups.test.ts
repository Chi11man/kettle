import { describe, expect, it, vi } from "vitest";
// @ts-expect-error a plain script, shared with scripts/move-groups.mjs
import { moveSql } from "../scripts/moveSql.mjs";
import { setup, T0 } from "./helpers";
import { signIn, trip, v2 } from "./v2helpers";

/** Accounts as they were before groups: a household in KV, and nothing in the database. */
async function before() {
  const s = setup();
  const tokens: Record<string, string> = {};
  const users: Record<string, any> = {};
  for (const name of ["Alex", "Sam", "Robin", "Jo"]) {
    const { token, body } = await signIn(s, `apple-${name}`, name);
    tokens[name] = token;
    users[name] = s.kv.raw(`v2:user:${body.user.id}`);
  }
  const households = [
    { id: "h_one", name: "Alex & Sam's; home", members: [users.Sam.id, users.Alex.id, "u_deleted"], createdBy: users.Sam.id, createdAt: T0 },
    { id: "h_two", name: "Robin", members: [users.Robin.id], createdBy: "u_deleted", createdAt: T0 },
  ];
  for (const [name, householdId] of [["Alex", "h_one"], ["Sam", "h_one"], ["Robin", "h_two"], ["Jo", null]] as const) {
    users[name].householdId = householdId;
    await s.kv.put(`v2:user:${users[name].id}`, JSON.stringify(users[name]));
  }
  for (const h of households) await s.kv.put(`v2:household:${h.id}`, JSON.stringify(h));
  const move = () => s.db.run(moveSql(Object.values(users), households));
  const me = async (name: string) => (await v2(s, tokens[name], "/v2/me")).body;
  const tables = () => JSON.stringify(["people", "groups", "memberships"].map((t) => s.db.rows(`SELECT * FROM ${t}`)));
  return { s, tokens, users, move, me, tables };
}

describe("moving households to the groups database", () => {
  it("makes each household its members' first and main group, with the same id, name and people", async () => {
    const { s, users, move, me } = await before();
    const kv = JSON.stringify([...s.kv.data]);
    move();
    const alex = await me("Alex");
    expect(alex.groups).toEqual([{ id: "h_one", name: "Alex & Sam's; home", isMain: true, isCreator: false, members: [
      { id: users.Sam.id, displayName: "Sam" }, { id: users.Alex.id, displayName: "Alex" },
    ] }]);
    expect(alex.household).toEqual({ id: "h_one", name: "Alex & Sam's; home", members: alex.groups[0].members });
    expect((await me("Jo")).groups).toEqual([]);
    expect(s.db.rows("SELECT id, creator_id FROM groups ORDER BY id")).toEqual([
      { id: "h_one", creator_id: users.Sam.id }, { id: "h_two", creator_id: users.Robin.id }, // its creator is gone
    ]);
    expect(JSON.stringify([...s.kv.data])).toBe(kv);
  });

  it("changes nothing when it's run again", async () => {
    const { move, tables } = await before();
    move();
    const once = tables();
    move();
    expect(tables()).toBe(once);
  });

  it("run again later, never puts back someone who has left, a deleted group or an old name", async () => {
    const { s, tokens, move, me, tables } = await before();
    move();
    await v2(s, tokens.Alex, "/v2/groups/leave", { groupId: "h_one" });
    await v2(s, tokens.Sam, "/v2/groups/rename", { groupId: "h_one", name: "New" });
    await v2(s, tokens.Robin, "/v2/groups/leave", { groupId: "h_two" });
    const now = tables();
    move();
    expect(tables()).toBe(now);
    expect((await me("Alex")).groups).toEqual([]); // and never their KV household instead
  });

  it("finishes the job after stopping half way", async () => {
    const { s, users, move, tables } = await before();
    const other = await before();
    other.move();
    const statements = moveSql(Object.values(users), [s.kv.raw("v2:household:h_one"), s.kv.raw("v2:household:h_two")]).split(";\n");
    for (let n = 1; n < statements.length; n++) {
      const run = await before();
      run.s.db.run(moveSql(Object.values(run.users), [run.s.kv.raw("v2:household:h_one"), run.s.kv.raw("v2:household:h_two")]).split(";\n").slice(0, n).join(";\n"));
      run.move();
      expect(run.s.db.rows("SELECT group_id, is_main FROM memberships ORDER BY seq")).toEqual(other.s.db.rows("SELECT group_id, is_main FROM memberships ORDER BY seq"));
      expect(run.s.db.rows("SELECT id FROM people")).toHaveLength(3);
    }
    move();
    expect(tables()).toContain("h_two");
  });

  it("until someone has been moved, answers “not right now” rather than “no groups”", async () => {
    const { s, tokens } = await before();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await v2(s, tokens.Alex, "/v2/me")).status).toBe(503);
    expect((await v2(s, tokens.Alex, "/v2/groups", { name: "New" })).status).toBe(503);
    expect((await v2(s, tokens.Alex, "/v2/trip", trip({ etaEarly: T0 + 60, etaLate: T0 + 120 }))).status).toBe(503);
    expect((await v2(s, tokens.Jo, "/v2/me")).status).toBe(200); // had none
    error.mockRestore();
  });

  it("refuses ids it doesn't recognise", () => {
    expect(() => moveSql([{ id: "x'; DROP TABLE people; --", householdId: "h_one" }], [])).toThrow(/unexpected id/);
  });
});
