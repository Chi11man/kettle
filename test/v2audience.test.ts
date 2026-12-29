import { describe, expect, it } from "vitest";
import { pollV2Trips } from "../src/v2/tripCron";
import { T0 } from "./helpers";
import { trip } from "./v2helpers";
import { MIN, world, type World } from "./world";

// Who sees a trip is settled when it starts: people can drop out of it, but nobody can be added.

const update = (w: World, who: string, leftAt: number, early: number, o: Record<string, unknown> = {}) =>
  w.post(who, "/v2/groups/trip", { destinationName: "Home", mode: "drive", leftAt, etaEarly: T0 + early * MIN, etaLate: T0 + (early + 5) * MIN, ...o });
const events = (w: World) => w.push.take().map((p) => [p.to, p.event]);
const mine = async (w: World, who: string) => (await w.get(who, "/v2/trips")).body.trips.find((t: { mine: boolean }) => t.mine);

/** Sam sets off sharing with Home (Alex and Kim); then Robin, who was in Work all along, joins Home. */
async function robinJoinsLate() {
  const all = await world();
  await all.w.go("Sam", [all.home]);
  await all.w.showing("Alex", "Sam", T0);
  all.s.clock.t = T0 + MIN;
  expect((await all.w.join("Robin", "Alex", all.home)).status).toBe(200);
  all.push.take();
  return all;
}

describe("someone who joins while a trip is under way", () => {
  it("never sees it: not in the list, by push, from the cron, or by asking for its activity", async () => {
    const { w, s } = await robinJoinsLate();
    expect(await w.sees("Robin")).toEqual([]);
    await update(w, "Sam", T0, 40);
    expect(events(w).filter(([to]) => to === "c" || to === "3")).toEqual([]);
    const before = w.push.sent.length;
    expect((await w.showing("Robin", "Sam", T0)).status).toBe(200); // the same answer as for no trip at all
    expect(w.push.sent.length).toBe(before);
    s.clock.t = T0 + 46 * MIN; // past the window: the cron says so
    await pollV2Trips(s.env, s.deps);
    expect(events(w)).toEqual([["1", "update"]]);
    await w.post("Sam", "/v2/trip/arrived", { leftAt: T0 });
    expect(events(w)).toEqual([["1", "end"]]);
    expect(await w.sees("Robin")).toEqual([]);
    expect(await w.sees("Alex")).toEqual(["Sam"]);
  });

  it("isn't in the traveller's own list of who it's for, and gets the next one", async () => {
    const { w, s, home } = await robinJoinsLate();
    const now = await mine(w, "Sam");
    expect(now.watchers.sort()).toEqual([w.ids.Alex, w.ids.Kim].sort());
    expect(now.sentTo.map((t: { id: string }) => t.id)).not.toContain(w.ids.Robin);
    await w.post("Sam", "/v2/trip/cancel", { leftAt: T0 });
    w.push.take();
    s.clock.t = T0 + 5 * MIN;
    const { body } = await w.go("Sam", [home]);
    expect(body.trip.watchers.sort()).toEqual([w.ids.Alex, w.ids.Kim, w.ids.Robin].sort());
    expect(events(w)).toContainEqual(["c", "start"]);
    expect(await w.sees("Robin")).toEqual(["Sam"]);
  });

  it("can't be let in by an update, whatever it says", async () => {
    const { w, home, work } = await robinJoinsLate();
    await update(w, "Sam", T0, 40, { groupIds: [home, work], audience: 999, watchers: [w.ids.Robin] });
    expect(await w.sees("Robin")).toEqual([]);
    await w.post("Sam", "/v2/trip/extend", { leftAt: T0, until: T0 + 3 * 3600 });
    expect(await w.sees("Robin")).toEqual([]);
  });

  it("goes for trains too", async () => {
    const all = await world();
    const { w, s, home } = all;
    s.env.TRAIN_REPLAY = "true";
    expect((await w.post("Sam", "/v2/debug/replay", { scenario: "delayed" })).status).toBe(200);
    await w.join("Robin", "Alex", home);
    w.push.take();
    for (let i = 1; i <= 5; i++) {
      s.clock.t = T0 + i * MIN;
      await pollV2Trips(s.env, s.deps);
    }
    expect(events(w).filter(([to]) => to === "c")).toEqual([]);
    expect(await w.sees("Robin")).toEqual([]);
  });
});

describe("someone who leaves and joins again", () => {
  it("waits for the next trip, though they were in it when this one started", async () => {
    const { w, home } = await robinJoinsLate();
    await w.showing("Kim", "Sam", T0);
    w.push.take();
    await w.post("Kim", "/v2/groups/leave", { groupId: home });
    expect(events(w)).toEqual([["4", "end"]]);
    await w.join("Kim", "Alex", home);
    await update(w, "Sam", T0, 40);
    expect(events(w).map(([to]) => to)).toEqual(["1"]);
    expect(await w.sees("Kim")).toEqual([]);
    expect((await mine(w, "Sam")).watchers).toEqual([w.ids.Alex]);
  });

  it("the traveller: rejoining doesn't show that group the trip again", async () => {
    const { w, home, work } = await world();
    await w.go("Sam", [home, work]);
    await w.post("Sam", "/v2/groups/leave", { groupId: home });
    await w.join("Sam", "Alex", home);
    await update(w, "Sam", T0, 40);
    expect(await w.sees("Alex")).toEqual([]);
    expect(await w.sees("Robin")).toEqual(["Sam"]);
  });
});

describe("someone it's for already", () => {
  it("gets it on a new phone", async () => {
    const { w, s } = await robinJoinsLate();
    await w.register("Alex", { deviceId: "alex-phone-2", kind: "start", token: "e".repeat(64) });
    s.clock.t = T0 + 2 * MIN;
    await update(w, "Sam", T0, 40);
    expect(events(w)).toContainEqual(["e", "start"]);
  });

  it("still sees it if they joined another of its groups later, or leave one of two", async () => {
    const { w, home, work } = await world();
    await w.go("Sam", [home, work]);
    await w.join("Alex", "Robin", work);
    expect(await w.sees("Alex")).toEqual(["Sam"]);
    await w.post("Kim", "/v2/groups/leave", { groupId: home });
    expect(await w.sees("Kim")).toEqual(["Sam"]); // through Work
    await w.post("Alex", "/v2/groups/leave", { groupId: home });
    expect(await w.sees("Alex")).toEqual([]); // they were too late into Work
  });
});

describe("what's kept, and who's told", () => {
  it("one number, only in the trip, and never told to anyone", async () => {
    const { w, s, home } = await world();
    const latest = Math.max(...s.db.rows("SELECT seq FROM memberships WHERE group_id = '" + home + "'").map((r) => r.seq as number));
    const { body } = await w.go("Sam", [home]);
    expect(s.kv.raw(`v2:trip:${w.ids.Sam}`).audience).toBe(latest);
    expect(body.trip).not.toHaveProperty("audience");
    for (const who of ["Sam", "Alex"]) expect(JSON.stringify((await w.get(who, "/v2/trips")).body)).not.toContain("audience");
    const [seen] = (await w.get("Alex", "/v2/trips")).body.trips;
    for (const field of ["watchers", "groupIds", "sentTo"]) expect(seen).not.toHaveProperty(field);
  });

  it("a trip from before this was kept goes on as it was", async () => {
    const { w, s } = await robinJoinsLate();
    const { audience: _, ...old } = s.kv.raw(`v2:trip:${w.ids.Sam}`);
    await s.kv.put(`v2:trip:${w.ids.Sam}`, JSON.stringify(old));
    expect(await w.sees("Robin")).toEqual(["Sam"]);
    expect((await update(w, "Sam", T0, 40)).status).toBe(200);
    expect(await w.sees("Robin")).toEqual(["Sam"]);
  });

  it("an app build from before groups gets the same", async () => {
    const { w, s, home } = await world();
    s.db.run(`UPDATE people SET original_group_id = '${home}' WHERE id = '${w.ids.Sam}'`);
    expect((await w.post("Sam", "/v2/trip", trip({ etaEarly: T0 + 20 * MIN, etaLate: T0 + 25 * MIN }))).status).toBe(200);
    await w.join("Robin", "Alex", home);
    expect(await w.sees("Robin")).toEqual([]);
    expect((await w.post("Sam", "/v2/trip", trip({ leftAt: T0, etaEarly: T0 + 40 * MIN, etaLate: T0 + 45 * MIN }))).status).toBe(200);
    expect(await w.sees("Robin")).toEqual([]);
  });
});
