import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { everyMinute } from "../src/index";
import { pollV2Trips } from "../src/v2/tripCron";
import { T0 } from "./helpers";
import { MIN, world, type World } from "./world";

// Requests that overlap, and KV that's behind. Every ending has to stay ended whichever way round things land.

/** Runs `then` once, just before or after KV is next given a value that `matches`. */
function onPut(w: World, when: "before" | "after", matches: (key: string, value: string) => boolean, then: () => Promise<unknown>) {
  const put = w.s.kv.put.bind(w.s.kv);
  let done = false;
  w.s.kv.put = async (key, value, options) => {
    const now = !done && matches(key, value);
    if (now) done = true;
    if (now && when === "before") await then();
    await put(key, value, options);
    if (now && when === "after") await then();
  };
}

/** From now until the answer's called, this KV location goes on seeing the trips as they are now. */
function staleTrips(w: World) {
  const seen = new Map([...w.s.kv.data].filter(([k]) => k.startsWith("v2:trip:")));
  const get = w.s.kv.get.bind(w.s.kv);
  w.s.kv.get = async (key) => (key.startsWith("v2:trip:") ? (seen.get(key) ?? null) : get(key));
  return () => { w.s.kv.get = get; };
}

const underWayRecord = (w: World, who: string) => (key: string, value: string) =>
  key === `v2:trip:${w.ids[who]}` && value.includes('"enRoute"');
const window = (early: number) => ({ etaEarly: T0 + early * MIN, etaLate: T0 + (early + 5) * MIN });
const update = (w: World, who: string, leftAt: number, early = 30) =>
  w.post(who, "/v2/groups/trip", { destinationName: "Home", mode: "drive", leftAt, ...window(early) });
const record = (w: World, who: string) => w.s.kv.raw(`v2:trip:${w.ids[who]}`);
const events = (w: World) => w.push.take().map((p) => [p.to, p.event]);

/** Sam is on their way home, and Alex's and Kim's phones have been sent it. */
async function samSetOff() {
  const all = await world();
  await all.w.go("Sam", [all.home]);
  all.push.take();
  all.s.clock.t = T0 + 2 * MIN;
  return all;
}

describe("an update that overlaps the end of its trip", () => {
  for (const how of ["cancel", "arrived"]) {
    for (const when of ["before", "after"] as const) {
      it(`${how} lands just ${when} the update is saved: the trip stays over, and nobody is sent it again`, async () => {
        const { w } = await samSetOff();
        onPut(w, when, underWayRecord(w, "Sam"), () => w.post("Sam", `/v2/trip/${how}`, { leftAt: T0 }));
        expect((await update(w, "Sam", T0)).status).toBe(410);
        expect(record(w, "Sam")?.status).not.toBe("enRoute");
        expect(events(w).filter(([, event]) => event !== "end")).toEqual([]);
        expect((await update(w, "Sam", T0, 40)).status).toBe(410);
        expect(await w.sees("Alex")).toEqual(when === "after" ? ["Sam"] : []); // how it ended, or nothing: never under way
      });
    }
  }

  it("is refused where KV still says the trip is under way", async () => {
    const { w } = await samSetOff();
    const fresh = staleTrips(w);
    await w.post("Sam", "/v2/trip/arrived", { leftAt: T0 });
    w.push.take();
    expect((await update(w, "Sam", T0)).status).toBe(410);
    expect((await w.post("Sam", "/v2/trip/extend", { leftAt: T0, until: T0 + 3 * 3600 })).status).toBe(410);
    expect(await w.sees("Alex")).toEqual([]); // not shown as on their way
    fresh();
    expect(record(w, "Sam").status).toBe("arrived");
    expect(events(w)).toEqual([]);
  });

  it("an extension that overlaps it doesn't bring it back", async () => {
    const { w } = await samSetOff();
    onPut(w, "before", underWayRecord(w, "Sam"), () => w.post("Sam", "/v2/trip/cancel", { leftAt: T0 }));
    await w.post("Sam", "/v2/trip/extend", { leftAt: T0, until: T0 + 3 * 3600 });
    expect(record(w, "Sam")?.status).not.toBe("enRoute");
  });

  it("stops sending part-way, once the trip has ended", async () => {
    const { w, push, s, home } = await world();
    const send = push.send.bind(push);
    push.send = async (request) => {
      push.send = send;
      const result = await send(request);
      await w.post("Sam", "/v2/trip/cancel", { leftAt: T0 });
      return result;
    };
    await w.go("Sam", [home]);
    expect(events(w).filter(([, event]) => event === "start")).toHaveLength(1); // the second phone isn't sent it
    expect([...s.kv.data.keys()].filter((k) => k.includes(":sent:"))).toEqual([]);
    // The one that was: its activity ends as soon as the phone reports it.
    expect((await w.showing("Alex", "Sam", T0)).status).toBe(200);
    expect((await w.showing("Kim", "Sam", T0)).status).toBe(200);
    expect(new Set(events(w).map(([, event]) => event))).toEqual(new Set(["end"]));
  });

  it("tells the others even if saving how it ended fails, and trying again does no harm", async () => {
    const { w, s } = await samSetOff();
    await w.showing("Alex", "Sam", T0);
    w.push.take();
    const put = s.kv.put.bind(s.kv);
    s.kv.put = async (key, value, options) => { if (value.includes('"arrived"')) throw new Error("KV down"); return put(key, value, options); };
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await w.post("Sam", "/v2/trip/arrived", { leftAt: T0 })).status).toBe(200);
    expect(events(w)).toEqual([["1", "end"]]);
    s.kv.put = put;
    expect((await w.post("Sam", "/v2/trip/arrived", { leftAt: T0 })).status).toBe(200);
    expect((await update(w, "Sam", T0)).status).toBe(410);
    expect(events(w)).toEqual([]);
    expect(await w.sees("Alex")).toEqual([]);
    vi.restoreAllMocks();
  });

  it("keeps the mark only until the trip's cap", async () => {
    const { w, s } = await samSetOff();
    await w.post("Sam", "/v2/trip/cancel", { leftAt: T0 });
    expect(s.db.rows("SELECT * FROM ended_trips")).toEqual([{ trip_id: expect.stringMatching(/^t_/), expires_at: T0 + 4 * 3600 }]);
    s.clock.t = T0 + 4 * 3600;
    await everyMinute(s.env, s.deps);
    expect(s.db.rows("SELECT * FROM ended_trips")).toEqual([]);
    expect(s.db.rows("SELECT * FROM under_way")).toEqual([]);
  });

  it("setting off again in the same second is a new trip", async () => {
    const { w, home } = await world();
    await w.go("Sam", [home]);
    await w.post("Sam", "/v2/trip/cancel", { leftAt: T0 });
    const { status, body } = await w.go("Sam", [home]);
    expect([status, body.trip.status, body.trip.leftAt]).toEqual([200, "enRoute", T0 + 1]);
  });
});

describe("two phones signed in as the same person", () => {
  it("the first's old trip can't take the place of the second's new one, even where KV is behind", async () => {
    const { w, s, home } = await samSetOff();
    const fresh = staleTrips(w);
    await w.go("Sam", [home], { destinationName: "Work" });
    expect((await update(w, "Sam", T0)).status).toBe(410);
    await w.post("Sam", "/v2/trip/cancel", { leftAt: T0 }); // nor end it
    fresh();
    expect(record(w, "Sam")).toMatchObject({ destinationName: "Work", status: "enRoute", leftAt: s.clock.t });
    expect((await update(w, "Sam", s.clock.t, 40)).status).toBe(200);
  });
});

describe("where KV shows nothing of a trip", () => {
  /** This KV location hasn't been shown Sam's trip record. */
  function unseen(w: World) {
    const get = w.s.kv.get.bind(w.s.kv);
    w.s.kv.get = async (key) => (key === `v2:trip:${w.ids.Sam}` ? null : get(key));
    return () => { w.s.kv.get = get; };
  }

  it("an update never makes one, whether the trip is over or not", async () => {
    for (const over of [true, false]) {
      const { w } = await samSetOff();
      if (over) await w.post("Sam", "/v2/trip/cancel", { leftAt: T0 });
      const before = record(w, "Sam");
      const seen = unseen(w);
      expect((await update(w, "Sam", T0)).status).toBe(503);
      seen();
      expect(record(w, "Sam")).toEqual(before);
      expect((await update(w, "Sam", T0)).status).toBe(over ? 410 : 200);
    }
  });

  it("a new trip still ends the one before it, so that one can't come back", async () => {
    const { w, s, home } = await samSetOff();
    const old = record(w, "Sam");
    const seen = unseen(w);
    await w.go("Sam", [home], { destinationName: "Work" });
    seen();
    s.kv.data.set(`v2:trip:${w.ids.Sam}`, JSON.stringify(old)); // another location still has the old one
    expect((await update(w, "Sam", T0)).status).toBe(410);
    expect(await w.sees("Alex")).toEqual([]);
  });

  it("deleting the account ends it all the same", async () => {
    const { w, s } = await samSetOff();
    const old = record(w, "Sam");
    const seen = unseen(w);
    expect((await w.post("Sam", "/v2/me/delete")).status).toBe(200);
    seen();
    expect(record(w, "Sam")).toBeNull();
    expect(s.db.rows("SELECT trip_id FROM ended_trips")).toEqual([{ trip_id: old.id }]);
  });
});

describe("an account deleted while its update is under way", () => {
  const steps: [string, (w: World, then: () => Promise<unknown>) => void][] = [
    ["just before the trip is saved", (w, then) => onPut(w, "before", underWayRecord(w, "Sam"), then)],
    ["just after the trip is saved", (w, then) => onPut(w, "after", underWayRecord(w, "Sam"), then)],
    ["while Apple is being asked", (w, then) => {
      const send = w.push.send.bind(w.push);
      w.push.send = async (request) => { w.push.send = send; const result = await send(request); await then(); return result; };
    }],
  ];
  for (const [when, at] of steps) {
    for (const kind of ["a start", "an update"]) {
      it(`${kind}, deleted ${when}: no trip is left, and no activity that nothing will end`, async () => {
        const { w, s, home } = await world();
        if (kind === "an update") {
          await w.go("Sam", [home]);
          await w.showing("Alex", "Sam", T0);
          s.clock.t = T0 + 2 * MIN;
        }
        w.push.take();
        const leftAt = T0;
        at(w, () => w.post("Sam", "/v2/me/delete"));
        await (kind === "a start" ? w.go("Sam", [home]) : update(w, "Sam", leftAt));
        expect(record(w, "Sam")).toBeNull();
        expect(await w.sees("Alex")).toEqual([]);
        const started = w.push.take().filter((p) => p.event === "start").map((p) => p.to);
        for (const [who, phone] of [["Alex", "a"], ["Kim", "d"]]) {
          if (!started.includes(phone)) continue;
          expect((await w.showing(who, "Sam", leftAt)).status).toBe(200);
          expect(events(w).map(([, event]) => event)).toEqual(["end"]);
        }
        expect([...s.kv.data.keys()].filter((k) => k.includes(w.ids.Sam) && !k.startsWith("v2:activity"))).toEqual([]);
      });
    }
  }
});

describe("someone taken out of the group while a trip is being sent", () => {
  it("a watcher: whatever was started on their phone is ended", async () => {
    const { w, push, home } = await world();
    const send = push.send.bind(push);
    push.send = async (request) => {
      const result = await send(request);
      if (request.token[0] === "d") { push.send = send; await w.post("Sam", "/v2/groups/remove", { groupId: home, personId: w.ids.Kim }); }
      return result;
    };
    const { body } = await w.go("Sam", [home]);
    expect(body.trip.sentTo.map((t: { id: string }) => t.id)).toEqual([w.ids.Alex]);
    push.take();
    expect((await w.showing("Kim", "Sam", T0)).status).toBe(200);
    expect(events(w)).toEqual([["4", "end"]]);
    expect(await w.sees("Kim")).toEqual([]);
  });

  for (const when of ["before", "after"] as const) {
    it(`the traveller, just ${when} their update is saved: that group stops seeing it, and the other goes on`, async () => {
      const { w, push, s, home, work } = await world();
      await w.go("Alex", [home]); // someone else's, left alone
      await w.post("Kim", "/v2/groups/leave", { groupId: home });
      await w.go("Sam", [home, work]);
      await w.showing("Alex", "Sam", T0);
      await w.showing("Robin", "Sam", T0);
      push.take();
      s.clock.t = T0 + 2 * MIN;
      onPut(w, when, underWayRecord(w, "Sam"), () => w.post("Sam", "/v2/groups/leave", { groupId: home }));
      expect((await update(w, "Sam", T0)).status).toBe(200);
      expect(record(w, "Sam").groupIds).toEqual([work]);
      expect(events(w).filter(([to]) => to === "1")).toEqual([["1", "end"]]); // Alex
      expect(await w.sees("Alex")).toEqual(["Alex"]);
      expect(await w.sees("Robin")).toEqual(["Sam"]);
    });
  }
});

describe("a watcher who deletes their account while an update is being sent", () => {
  it("leaves nothing of theirs behind, and the trip goes on for the others", async () => {
    const { w, s } = await samSetOff();
    await w.showing("Alex", "Sam", T0);
    await w.showing("Kim", "Sam", T0);
    onPut(w, "after", underWayRecord(w, "Sam"), () => w.post("Kim", "/v2/me/delete"));
    expect((await update(w, "Sam", T0)).status).toBe(200);
    expect(events(w)).toContainEqual(["1", "update"]);
    expect([...s.kv.data.keys()].filter((k) => k.includes(w.ids.Kim))).toEqual([]);
    const [mine] = (await w.get("Sam", "/v2/trips")).body.trips;
    expect(mine.watchers).toEqual([w.ids.Alex]);
  });
});

describe("the database going away during a trip", () => {
  beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => {}));
  afterEach(() => void vi.restoreAllMocks());

  it("everything is to be tried again, never told the trip is over, and nobody is sent anything", async () => {
    const { w, s, home } = await samSetOff();
    await w.showing("Alex", "Sam", T0);
    w.push.take();
    const before = record(w, "Sam");
    s.db.down = true;
    expect((await update(w, "Sam", T0)).status).toBe(503);
    expect((await w.post("Sam", "/v2/trip/arrived", { leftAt: T0 })).status).toBe(503);
    expect((await w.post("Sam", "/v2/trip/cancel", { leftAt: T0 })).status).toBe(503);
    expect((await w.post("Sam", "/v2/trip/extend", { leftAt: T0, until: T0 + 3 * 3600 })).status).toBe(503);
    expect((await w.go("Sam", [home])).status).toBe(503);
    expect((await w.get("Alex", "/v2/trips")).status).toBe(503);
    s.clock.t = T0 + 26 * MIN; // past its window
    await pollV2Trips(s.env, s.deps);
    expect(record(w, "Sam")).toEqual(before);
    expect(events(w)).toEqual([]);
    s.db.down = false;
    expect((await update(w, "Sam", T0, 40)).status).toBe(200);
    expect(events(w)).toEqual([["1", "update"]]);
    expect((await w.post("Sam", "/v2/trip/arrived", { leftAt: T0 })).status).toBe(200);
    expect(events(w)).toEqual([["1", "end"]]);
  });

  for (const when of ["before", "after"] as const) {
    it(`just ${when} an update is saved: it's put back as it was, and trying again sends it`, async () => {
      const { w, s } = await samSetOff();
      await w.showing("Alex", "Sam", T0);
      w.push.take();
      const before = record(w, "Sam");
      onPut(w, when, underWayRecord(w, "Sam"), async () => { s.db.down = true; });
      expect((await update(w, "Sam", T0)).status).toBe(503);
      expect(events(w)).toEqual([]);
      expect(record(w, "Sam")).toEqual(before);
      s.db.down = false;
      expect((await update(w, "Sam", T0)).status).toBe(200);
      expect(events(w)).toEqual([["1", "update"]]);
    });

    it(`just ${when} a start is saved: there's no trip, and trying again starts one`, async () => {
      const { w, s, home } = await world();
      onPut(w, when, underWayRecord(w, "Sam"), async () => { s.db.down = true; });
      expect((await w.go("Sam", [home])).status).toBe(503);
      expect(record(w, "Sam")).toBeNull();
      expect(events(w)).toEqual([]);
      s.db.down = false;
      expect((await w.go("Sam", [home])).status).toBe(200);
      expect(await w.sees("Alex")).toEqual(["Sam"]);
      expect(s.db.rows("SELECT trip_id FROM under_way")).toEqual([{ trip_id: record(w, "Sam").id }]);
    });
  }

  for (const how of ["cancel", "arrived"]) {
    it(`just as ${how} is to be marked: it isn't said to have ended, and trying again ends it`, async () => {
      const { w, s } = await samSetOff();
      await w.showing("Alex", "Sam", T0);
      w.push.take();
      const prepare = s.db.prepare.bind(s.db);
      s.db.prepare = (sql) => { if (sql.includes("INTO ended_trips")) s.db.down = true; return prepare(sql); };
      expect((await w.post("Sam", `/v2/trip/${how}`, { leftAt: T0 })).status).toBe(503);
      expect(record(w, "Sam").status).toBe("enRoute");
      expect(events(w)).toEqual([]);
      s.db.prepare = prepare;
      s.db.down = false;
      expect((await w.post("Sam", `/v2/trip/${how}`, { leftAt: T0 })).status).toBe(200);
      expect(events(w)).toEqual([["1", "end"]]);
      expect((await update(w, "Sam", T0)).status).toBe(410);
    });
  }
});

describe("the cron's list", () => {
  it("keeps everyone who sets off at the same moment, and ends each of their trips", async () => {
    const { w, s, home } = await world();
    await Promise.all(["Alex", "Sam", "Kim"].map((who) => w.go(who, [home])));
    expect(s.db.rows("SELECT trip_id FROM under_way").map((r) => r.trip_id).sort()).toEqual(["Alex", "Sam", "Kim"].map((who) => record(w, who).id).sort());
    await w.showing("Alex", "Sam", T0);
    await w.showing("Sam", "Alex", T0);
    await w.register("Alex", { kind: "activity", token: "9".repeat(64), travellerId: w.ids.Kim, leftAt: T0 });
    w.push.take();
    s.clock.t = T0 + (25 + 45) * MIN;
    await pollV2Trips(s.env, s.deps);
    expect(events(w).sort()).toEqual([["1", "end"], ["2", "end"], ["9", "end"]]);
  });

  it("sends nothing about a trip that's over where KV still says it's under way", async () => {
    const { w, s } = await samSetOff();
    await w.showing("Alex", "Sam", T0);
    const fresh = staleTrips(w);
    await w.post("Sam", "/v2/trip/arrived", { leftAt: T0 });
    w.push.take();
    for (const minute of [26, 71]) { // past its window, then past its hard end
      s.clock.t = T0 + minute * MIN;
      await pollV2Trips(s.env, s.deps);
      expect(events(w)).toEqual([]);
    }
    fresh();
  });
});

describe("an update naming someone else's trip", () => {
  it("changes nothing of theirs, and starts nothing", async () => {
    const { w, s, home } = await samSetOff();
    const before = record(w, "Sam");
    expect((await update(w, "Alex", T0)).status).toBe(503); // as for a start this KV location hasn't seen yet
    s.clock.t = T0 + 10 * MIN;
    expect((await update(w, "Alex", T0)).status).toBe(410);
    await w.go("Alex", [home]);
    expect((await update(w, "Alex", T0, 50)).status).toBe(410);
    expect(record(w, "Sam")).toEqual(before);
    expect(record(w, "Alex")).toMatchObject({ leftAt: T0 + 10 * MIN, etaEarly: T0 + 30 * MIN });
  });

  it("can't act as them by saying so, nor end or extend theirs", async () => {
    const { w, s, home } = await samSetOff();
    const before = record(w, "Sam");
    s.clock.t = T0 + 10 * MIN;
    const forged = { destinationName: "Elsewhere", mode: "drive", leftAt: T0, ...window(50), travellerId: w.ids.Sam, userId: w.ids.Sam, groupIds: [home] };
    expect((await w.post("Alex", "/v2/groups/trip", forged)).status).toBe(410);
    expect((await w.post("Alex", "/v2/trip/extend", { leftAt: T0, until: T0 + 3 * 3600, travellerId: w.ids.Sam })).status).toBe(410);
    expect((await w.post("Alex", "/v2/trip/arrived", { leftAt: T0, travellerId: w.ids.Sam })).status).toBe(404);
    await w.post("Alex", "/v2/trip/cancel", { leftAt: T0, travellerId: w.ids.Sam });
    expect(record(w, "Sam")).toEqual(before);
    expect(record(w, "Alex")).toBeNull();
    expect(events(w)).toEqual([]);
    expect(s.db.rows("SELECT * FROM ended_trips")).toEqual([]);
  });
});
