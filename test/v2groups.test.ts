import { describe, expect, it, vi } from "vitest";
import delayed from "../fixtures/rtt/delayed.json";
import type { PushRequest, PushResult, PushSender } from "../src/v2/apns";
import type { ReplayFixture } from "../src/v2/replay";
import { pollV2Trips } from "../src/v2/tripCron";
import { setup, T0 } from "./helpers";
import { signIn, trip, v2, type Setup } from "./v2helpers";

const MIN = 60;
type Named = { id: string; name: string; isMain: boolean; members: { id: string; displayName: string }[] };

class FakePush implements PushSender {
  sent: PushRequest[] = [];
  async send(request: PushRequest): Promise<PushResult> {
    this.sent.push(request);
    return { status: 200 };
  }
  /** What's been sent since the last look: "event token's first letter". */
  take() {
    const out = this.sent;
    this.sent = [];
    return out.map((r) => ({ to: r.token[0], event: (r.payload.aps as { event: string }).event, payload: r.payload }));
  }
}

/** Letters stand for phones: Alex's start token is aaaa…, and the activity it shows gets the token AAAA → "1111…". */
const START: Record<string, string> = { Alex: "a", Sam: "b", Robin: "c", Kim: "d" };
const ACTIVITY: Record<string, string> = { Alex: "1", Sam: "2", Robin: "3", Kim: "4" };

class World {
  s: Setup = setup();
  push = new FakePush();
  tokens: Record<string, string> = {};
  ids: Record<string, string> = {};

  async person(name: string) {
    const { token, body } = await signIn(this.s, `apple-${name}`, name);
    this.tokens[name] = token;
    this.ids[name] = body.user.id;
    if (START[name]) await this.register(name, { kind: "start", token: START[name].repeat(64) });
  }
  post(who: string, path: string, body: unknown = {}) {
    return v2(this.s, this.tokens[who], path, body);
  }
  get(who: string, path: string) {
    return v2(this.s, this.tokens[who], path);
  }
  register(who: string, body: Record<string, unknown>) {
    return this.post(who, "/v2/push/register", { deviceId: `${who.toLowerCase()}-phone-1`, env: "production", ...body });
  }
  /** `who`'s phone reports the token of the activity showing `traveller`'s trip. */
  showing(who: string, traveller: string, leftAt = this.s.clock.t) {
    return this.register(who, { kind: "activity", token: ACTIVITY[who].repeat(64), travellerId: this.ids[traveller], leftAt });
  }
  async groups(who: string): Promise<Named[]> {
    return (await this.get(who, "/v2/me")).body.groups;
  }
  async group(name: string, [first, ...rest]: string[]): Promise<string> {
    const { body } = await this.post(first, "/v2/groups", { name });
    const id = (body.groups as Named[]).find((g) => g.name === name)!.id;
    for (const who of rest) await this.join(who, first, id);
    return id;
  }
  async invite(from: string, groupId: string): Promise<string> {
    return (await this.post(from, "/v2/groups/invites", { groupId })).body.code;
  }
  async join(who: string, from: string, groupId: string) {
    return this.post(who, "/v2/groups/join", { code: await this.invite(from, groupId) });
  }
  go(who: string, groupIds: string[], o: Record<string, unknown> = {}) {
    const t = this.s.clock.t;
    return this.post(who, "/v2/groups/trip", trip({ groupIds, etaEarly: t + 20 * MIN, etaLate: t + 25 * MIN, ...o }));
  }
  async sees(who: string): Promise<string[]> {
    return (await this.get(who, "/v2/trips")).body.trips.map((t: { traveller: string }) => t.traveller);
  }
}

/** Sam is in Home (their main one, with Alex) and Work (with Robin). Kim is in both. */
async function world() {
  const w = new World();
  w.s.deps.push = w.push;
  for (const name of ["Alex", "Sam", "Robin", "Kim"]) await w.person(name);
  const home = await w.group("Home", ["Sam", "Alex", "Kim"]);
  const work = await w.group("Work", ["Robin", "Sam", "Kim"]);
  return { w, s: w.s, push: w.push, home, work };
}

describe("groups: belonging to several", () => {
  it("makes the first one main, and lets the person change which", async () => {
    const { w, home, work } = await world();
    expect((await w.groups("Sam")).map((g) => [g.id, g.isMain])).toEqual([[home, true], [work, false]]);
    const { body } = await w.post("Sam", "/v2/groups/main", { groupId: work });
    expect(body.groups.map((g: Named) => g.isMain)).toEqual([false, true]);
    expect((await w.groups("Kim")).map((g) => g.isMain)).toEqual([true, false]); // nobody else's changes
  });

  it("refuses a sixth group, made or joined, and changes nothing", async () => {
    const { w, home } = await world();
    for (const name of ["Three", "Four", "Five"]) await w.group(name, ["Sam"]);
    expect((await w.post("Sam", "/v2/groups", { name: "Six" })).status).toBe(409);
    const other = await w.group("Other", ["Robin"]);
    const code = await w.invite("Robin", other);
    expect((await w.post("Sam", "/v2/groups/join", { code })).body.error).toBe("You can be in at most 5 groups. Leave one first.");
    expect(await w.groups("Sam")).toHaveLength(5);
    expect(w.s.db.rows("SELECT * FROM groups WHERE name = 'Six'")).toEqual([]);
    expect((await w.post("Alex", "/v2/groups/join", { code })).status).toBe(200); // the code wasn't used up
    expect(home).toBeTruthy();
  });

  it("keeps both groups when someone joins two at the same moment", async () => {
    const { w } = await world();
    const [one, two] = [await w.group("One", ["Alex"]), await w.group("Two", ["Robin"])];
    await w.person("Jo");
    const codes = [await w.invite("Alex", one), await w.invite("Robin", two)];
    const answers = await Promise.all(codes.map((code) => w.post("Jo", "/v2/groups/join", { code })));
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect((await w.groups("Jo")).map((g) => g.id).sort()).toEqual([one, two].sort());
    expect((await w.groups("Jo")).filter((g) => g.isMain)).toHaveLength(1);
    expect((await w.groups("Alex")).find((g) => g.id === one)!.members).toHaveLength(2);
  });

  it("lets only one of two people take the last place, or use the same code", async () => {
    const { w } = await world();
    const big = await w.group("Big", ["Alex"]);
    for (let i = 0; i < 8; i++) {
      await w.person(`P${i}`);
      await w.join(`P${i}`, "Alex", big);
    }
    const codes = [await w.invite("Alex", big), await w.invite("Alex", big)];
    const answers = await Promise.all([w.post("Robin", "/v2/groups/join", { code: codes[0] }), w.post("Kim", "/v2/groups/join", { code: codes[1] })]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);

    const small = await w.group("Small", ["Alex"]);
    const code = await w.invite("Alex", small);
    const same = await Promise.all([w.post("Robin", "/v2/groups/join", { code }), w.post("Kim", "/v2/groups/join", { code })]);
    expect(same.map((a) => a.status).sort()).toEqual([200, 404]);
  });

  it("shows a new name to everyone in the group", async () => {
    const { w, work } = await world();
    expect((await w.post("Sam", "/v2/groups/rename", { groupId: work, name: "Office" })).status).toBe(200);
    expect((await w.groups("Robin"))[0].name).toBe("Office");
  });

  it("asks for a new main group on leaving it, unless only one is left", async () => {
    const { w, home, work } = await world();
    const club = await w.group("Club", ["Sam"]);
    expect((await w.post("Sam", "/v2/groups/leave", { groupId: home })).status).toBe(409);
    expect(await w.groups("Sam")).toHaveLength(3);
    const { body } = await w.post("Sam", "/v2/groups/leave", { groupId: home, newMainId: club });
    expect(body.groups.map((g: Named) => [g.id, g.isMain])).toEqual([[work, false], [club, true]]);
    const last = await w.post("Sam", "/v2/groups/leave", { groupId: club });
    expect(last.body.groups.map((g: Named) => [g.id, g.isMain])).toEqual([[work, true]]);
  });

  it("stops an invite when whoever made it leaves, and passes the group on to the longest-standing member", async () => {
    const { w, work } = await world();
    const code = await w.invite("Robin", work);
    await w.post("Robin", "/v2/groups/leave", { groupId: work });
    expect((await w.post("Alex", "/v2/groups/join", { code })).status).toBe(404);
    expect(w.s.db.rows(`SELECT creator_id FROM groups WHERE id = '${work}'`)).toEqual([{ creator_id: w.ids.Sam }]);
  });

  it("refuses another group's id on every route, and changes nothing", async () => {
    const { w, home, work } = await world();
    const before = w.s.db.rows("SELECT * FROM memberships");
    for (const [path, body] of [
      ["/v2/groups/rename", { groupId: work, name: "Mine" }],
      ["/v2/groups/invites", { groupId: work }],
      ["/v2/groups/leave", { groupId: work }],
      ["/v2/groups/leave", { groupId: home, newMainId: work }],
      ["/v2/groups/main", { groupId: work }],
      ["/v2/groups/trip", trip({ groupIds: [home, work], etaEarly: T0 + 60, etaLate: T0 + 120 })],
      ["/v2/groups/trip", trip({ groupIds: ["h_unknown"], etaEarly: T0 + 60, etaLate: T0 + 120 })],
    ] as const) {
      const r = await w.post("Alex", path, body);
      expect([path, r.status, r.body.error]).toEqual([path, 403, "You're not in that group."]);
    }
    expect(w.s.db.rows("SELECT * FROM memberships")).toEqual(before);
    expect((await w.groups("Robin"))[0].name).toBe("Work");
    expect(await w.sees("Kim")).toEqual([]);
  });
});

describe("groups: who sees a trip", () => {
  it("shows a trip only to the groups chosen: list, pushes, a phone registering late, and the cron", async () => {
    const { w, s, push, home } = await world();
    push.take();
    await w.go("Sam", [home]);
    expect(push.take().map((p) => p.to).sort()).toEqual(["a", "d"]); // Alex and Kim, not Robin
    expect(await w.sees("Alex")).toEqual(["Sam"]);
    expect(await w.sees("Robin")).toEqual([]);

    // Robin shares Work with Sam, so may report an activity. The answer and the silence are the same as for no trip.
    expect((await w.showing("Robin", "Sam")).body).toEqual({ ok: true });
    await w.go("Sam", [home], { start: undefined, leftAt: T0, etaEarly: T0 + 40 * MIN, etaLate: T0 + 45 * MIN });
    s.clock.t = T0 + 46 * MIN; // running late
    await pollV2Trips(s.env, s.deps);
    s.clock.t = T0 + 239 * MIN; // expired
    await pollV2Trips(s.env, s.deps);
    expect(push.take().filter((p) => p.to === "3" || p.to === "c")).toEqual([]);
  });

  it("follows a train only for the groups chosen, every minute", async () => {
    const { w, s, push, home } = await world();
    const noon = Date.parse("2026-01-05T12:00:00Z") / 1000;
    const frame = (minute: number) => (delayed as ReplayFixture).frames.filter((x) => x.minute <= minute).pop()!.body;
    s.clock.t = noon;
    s.rail.services.set("X10002:2026-01-05", frame(0));
    push.take();
    const train = { serviceId: "X10002", runDate: "2026-01-05", fromCrs: "ZMB", toCrs: "ZEM" };
    const r = await w.post("Sam", "/v2/groups/trip", { groupIds: [home], destinationName: "Home", mode: "train", train, start: true });
    expect(r.status).toBe(200);
    expect(push.take().map((p) => p.to).sort()).toEqual(["a", "d"]);
    await w.showing("Alex", "Sam");
    await w.showing("Robin", "Sam");
    for (const minute of [12, 20]) {
      s.clock.t = noon + minute * MIN;
      s.rail.services.set("X10002:2026-01-05", frame(minute));
      await pollV2Trips(s.env, s.deps);
    }
    expect(new Set(push.take().map((p) => p.to))).toEqual(new Set(["1"]));
    expect(await w.sees("Robin")).toEqual([]);
  });

  it("tells watchers nothing about groups", async () => {
    const { w, push, home, work } = await world();
    push.take();
    await w.go("Sam", [home, work]);
    const told = JSON.stringify([push.take(), (await w.get("Alex", "/v2/trips")).body, (await w.get("Robin", "/v2/trips")).body]);
    for (const secret of [home, work, "Work", "group", "sentTo", "Robin", "Kim"]) expect(told).not.toContain(secret);
    const mine = (await w.get("Sam", "/v2/trips")).body.trips[0];
    expect(mine.groupIds).toEqual([home, work]);
  });

  it("sends someone in two chosen groups one activity, and gives them one “Sent to” line", async () => {
    const { w, push, home, work } = await world();
    push.take();
    const { body } = await w.go("Sam", [home, work]);
    expect(push.take().map((p) => p.to).sort()).toEqual(["a", "c", "d"]); // Kim ("d") is in both
    expect(body.trip.sentTo.map((x: { id: string }) => x.id).sort()).toEqual([w.ids.Alex, w.ids.Robin, w.ids.Kim].sort());
    expect(await w.sees("Kim")).toEqual(["Sam"]);
  });

  it("ends the last trip's activity for people a new trip leaves out", async () => {
    const { w, s, push, home, work } = await world();
    await w.go("Sam", [home, work]);
    for (const who of ["Alex", "Robin", "Kim"]) await w.showing(who, "Sam");
    push.take();
    s.clock.t += 10 * MIN;
    await w.go("Sam", [work], { destinationName: "Gym" });
    const sent = push.take();
    const toAlex = sent.filter((p) => p.to === "1" || p.to === "a");
    expect(toAlex.map((p) => p.event)).toEqual(["end"]);
    expect(JSON.stringify(toAlex)).not.toContain("Gym");
    expect(sent.filter((p) => p.event === "start").map((p) => p.to).sort()).toEqual(["c", "d"]);
    expect(await w.sees("Alex")).toEqual([]);
  });

  it("ends an activity whose token arrives after the trip stopped being shared, saying nothing of the new trip", async () => {
    const { w, s, push, home, work } = await world();
    await w.go("Sam", [home]);
    s.clock.t += 3 * MIN;
    await w.go("Sam", [work], { destinationName: "Gym" });
    push.take();
    await w.showing("Alex", "Sam", T0);
    const sent = push.take();
    expect(sent.map((p) => [p.to, p.event])).toEqual([["1", "end"]]);
    expect(JSON.stringify(sent)).not.toContain("Gym");
  });

  it("answers a guess about someone's hidden trip exactly as if there were none", async () => {
    const { w, s, push, work } = await world();
    push.take();
    s.clock.t += 20 * MIN;
    const without = await w.showing("Alex", "Sam", T0);
    await w.go("Sam", [work]);
    push.take();
    const withOne = await w.register("Alex", { kind: "activity", token: "9".repeat(64), travellerId: w.ids.Sam, leftAt: T0 });
    expect([withOne.status, withOne.body]).toEqual([without.status, without.body]);
    expect(push.take()).toEqual([]);
    const stranger = await w.showing("Alex", "Robin");
    const nobody = await w.register("Alex", { kind: "activity", token: "9".repeat(64), travellerId: "u_nobody", leftAt: T0 });
    expect([stranger.status, stranger.body]).toEqual([nobody.status, nobody.body]);
  });

  it("follows several people at once, each for their own groups", async () => {
    const { w, s, push, home, work } = await world();
    await w.go("Sam", [home]);
    await w.go("Robin", [work], { mode: "walk" });
    await w.go("Alex", [home], { destinationName: "Shop" });
    expect((await w.sees("Kim")).sort()).toEqual(["Alex", "Robin", "Sam"]);
    expect((await w.sees("Sam")).sort()).toEqual(["Alex", "Robin", "Sam"]);
    expect((await w.sees("Alex")).sort()).toEqual(["Alex", "Sam"]);
    await w.showing("Robin", "Sam");
    push.take();
    await w.post("Sam", "/v2/trip/arrived");
    expect(await w.sees("Robin")).toEqual(["Robin"]);
    s.clock.t += 26 * MIN;
    await pollV2Trips(s.env, s.deps);
    expect(push.take().filter((p) => p.to === "3")).toEqual([]);
  });
});

describe("groups: several people driving and walking at once", () => {
  it("updates, runs late and ends each trip by itself, for its own group only", async () => {
    const { w, s, push, home, work } = await world();
    const minutes = (from: number, to: number) => ({ etaEarly: T0 + from * MIN, etaLate: T0 + to * MIN });
    await w.go("Alex", [home], { mode: "drive", ...minutes(20, 25) });
    await w.go("Sam", [home], { mode: "walk", ...minutes(50, 55) });
    await w.go("Robin", [work], { mode: "drive", ...minutes(80, 85) });
    // Kim watches all three, and so has three activities; these are the others' phones.
    await w.showing("Alex", "Sam");
    await w.showing("Sam", "Alex");
    push.take();

    s.clock.t = T0 + 10 * MIN;
    await w.go("Alex", [home], { start: undefined, leftAt: T0, mode: "drive", ...minutes(30, 35) });
    expect(push.take().map((p) => [p.to, p.event])).toEqual([["2", "update"]]); // Sam's phone; Robin's gets nothing

    s.clock.t = T0 + 36 * MIN; // Alex is late; Sam and Robin aren't
    await pollV2Trips(s.env, s.deps);
    expect(push.take().map((p) => [p.to, p.event])).toEqual([["2", "update"]]);
    const status = async (who: string) =>
      Object.fromEntries((await w.get(who, "/v2/trips")).body.trips.map((t: { traveller: string; status: string }) => [t.traveller, t.status]));
    expect(await status("Kim")).toEqual({ Alex: "late", Sam: "enRoute", Robin: "enRoute" });

    await w.post("Alex", "/v2/trip/arrived", { leftAt: T0 });
    expect(push.take().map((p) => [p.to, p.event])).toEqual([["2", "end"]]);
    s.clock.t = T0 + 101 * MIN; // past Sam's hard end (45 min after the window), not Robin's
    await pollV2Trips(s.env, s.deps);
    expect(push.take().filter((p) => p.event === "end").map((p) => p.to)).toEqual(["1"]);
    expect(await status("Robin")).toEqual({ Robin: "late" }); // Sam is in Work too, but that trip was for Home
  });
});

describe("groups: an update", () => {
  it("can't change who sees the trip, whatever it says", async () => {
    const { w, home, work } = await world();
    await w.go("Sam", [home]);
    const { status, body } = await w.go("Sam", [home, work], { start: undefined, leftAt: T0, etaEarly: T0 + 40 * MIN, etaLate: T0 + 45 * MIN });
    expect([status, body.trip.groupIds]).toEqual([200, [home]]);
    expect(await w.sees("Robin")).toEqual([]);
  });

  it("waits for the trip's start to be visible, and never guesses who it's for", async () => {
    const { w, s, push, home } = await world();
    push.take();
    s.clock.t += 60;
    const { status } = await w.go("Sam", [home], { start: undefined, leftAt: T0 });
    expect(status).toBe(503);
    expect(push.take()).toEqual([]);
    expect(await w.sees("Alex")).toEqual([]);
  });
});

describe("groups: leaving during a trip", () => {
  it("stops sharing with that group only, and rejoining doesn't bring it back", async () => {
    const { w, s, push, home, work } = await world();
    await w.go("Sam", [home, work]);
    for (const who of ["Alex", "Robin", "Kim"]) await w.showing(who, "Sam");
    push.take();
    await w.post("Sam", "/v2/groups/leave", { groupId: home });
    expect(push.take().map((p) => [p.to, p.event])).toEqual([["1", "end"]]); // Alex only: Kim still has it through Work
    expect(await w.sees("Alex")).toEqual([]);
    expect(await w.sees("Robin")).toEqual(["Sam"]);

    await w.join("Sam", "Alex", home);
    s.clock.t += 5 * MIN;
    await w.go("Sam", [home, work], { start: undefined, leftAt: T0, etaEarly: T0 + 40 * MIN, etaLate: T0 + 45 * MIN });
    expect(push.take().map((p) => p.to).sort()).toEqual(["3", "4"]);
    expect(await w.sees("Alex")).toEqual([]);
    expect((await w.get("Sam", "/v2/trips")).body.trips[0].groupIds).toEqual([work]);
  });

  it("ends the trip on leaving the only group it's shared with", async () => {
    const { w, push, home, work } = await world();
    await w.go("Sam", [home]);
    await w.showing("Alex", "Sam");
    push.take();
    await w.post("Sam", "/v2/groups/leave", { groupId: home });
    expect(push.take().map((p) => [p.to, p.event])).toEqual([["1", "end"]]);
    expect(await w.sees("Sam")).toEqual([]);
    expect((await w.go("Sam", [work], { start: undefined, leftAt: T0 - 600 })).status).toBe(410);
  });

  it("sends a watcher who leaves nothing on the very next push, and clears their phone", async () => {
    const { w, push, home, work } = await world();
    await w.go("Sam", [home, work]);
    await w.showing("Alex", "Sam");
    await w.showing("Kim", "Sam");
    push.take();
    await w.post("Alex", "/v2/groups/leave", { groupId: home });
    expect(push.take().map((p) => [p.to, p.event])).toEqual([["1", "end"]]);
    await w.go("Sam", [home, work], { start: undefined, leftAt: T0, etaEarly: T0 + 40 * MIN, etaLate: T0 + 45 * MIN });
    expect(push.take().map((p) => p.to)).toEqual(["4"]);
    expect((await w.get("Alex", "/v2/trips")).status).toBe(409); // in no group at all now
    expect((await w.showing("Alex", "Sam")).status).toBe(403);
  });

  it("clears a trip from a watcher's phone even if they still share another group with the traveller", async () => {
    const { w, push, home } = await world();
    await w.go("Sam", [home]);
    await w.showing("Kim", "Sam");
    push.take();
    await w.post("Kim", "/v2/groups/leave", { groupId: home });
    expect(push.take().map((p) => [p.to, p.event])).toEqual([["4", "end"]]);
    expect(await w.sees("Kim")).toEqual([]);
  });

  it("removes a deleted account from every group and phone", async () => {
    const { w, s, push, home, work } = await world();
    await w.go("Sam", [home, work]);
    await w.showing("Alex", "Sam");
    push.take();
    expect((await w.post("Sam", "/v2/me/delete")).status).toBe(200);
    expect(push.take().map((p) => [p.to, p.event])).toEqual([["1", "end"]]);
    // Only records that expire by themselves within hours may still name them.
    const left = [...s.kv.data.entries()].filter(([k, v]) => (k + v).includes(w.ids.Sam)).map(([k]) => [k.split(":")[1], typeof s.kv.ttls.get(k)]);
    expect(new Set(left.map(([kind]) => kind))).toEqual(new Set(["under-way", "activity"]));
    expect(left.every(([, ttl]) => ttl === "number")).toBe(true);
    for (const table of ["people", "groups", "memberships", "invites"]) {
      expect(JSON.stringify(s.db.rows(`SELECT * FROM ${table}`))).not.toContain(w.ids.Sam);
    }
  });
});

describe("groups: removing someone", () => {
  /** Sam made Home; Robin made Work. Kim is in both, with Home as main. */
  const remove = (w: World, by: string, groupId: string, who: string) => w.post(by, "/v2/groups/remove", { groupId, personId: w.ids[who] });

  it("is for the group's creator only: everyone else is refused the same way, and nothing changes", async () => {
    const { w, s, push, home, work } = await world();
    const code = await w.invite("Kim", home);
    const before = JSON.stringify(s.db.rows("SELECT * FROM memberships"));
    push.take();
    const answers = [
      await remove(w, "Alex", home, "Kim"), // a member
      await remove(w, "Robin", home, "Kim"), // creator of another group
      await remove(w, "Sam", work, "Kim"), // creator of another group, and a member of this one
      await remove(w, "Sam", home, "Robin"), // not in it
      await remove(w, "Sam", home, "Sam"), // themself: that's leaving
      await w.post("Sam", "/v2/groups/remove", { groupId: "h_nope", personId: w.ids.Kim }),
    ];
    expect(new Set(answers.map((a) => JSON.stringify([a.status, a.body])))).toEqual(
      new Set([JSON.stringify([403, { error: "Only the person who created a group can remove someone from it." }])]));
    expect(JSON.stringify(s.db.rows("SELECT * FROM memberships"))).toBe(before);
    expect(s.db.rows("SELECT code FROM invites")).toEqual([{ code }]);
    expect(push.take()).toEqual([]);
  });

  it("tells only the creator that they are", async () => {
    const { w } = await world();
    const mine = async (who: string) => (await w.get(who, "/v2/me")).body.groups.map((g: { isCreator: boolean }) => g.isCreator);
    expect(await mine("Sam")).toEqual([true, false]);
    expect(await mine("Alex")).toEqual([false]);
  });

  it("stops trips both ways and ends the activities on both sides, for that group only", async () => {
    const { w, s, push, home, work } = await world();
    await w.go("Kim", [home, work]);
    await w.go("Sam", [home]);
    await w.go("Alex", [home], { mode: "walk" });
    await w.go("Robin", [work]);
    for (const [who, whose] of [["Alex", "Kim"], ["Robin", "Kim"]]) await w.showing(who, whose);
    await w.showing("Kim", "Sam");
    push.take();

    expect((await remove(w, "Sam", home, "Kim")).body.groups[0].members.map((m: { displayName: string }) => m.displayName)).toEqual(["Sam", "Alex"]);
    const ended = push.take();
    // Alex's phone loses Kim's trip and Kim's loses Sam's. Robin still has Kim's, through Work.
    expect(ended.map((p) => [p.to, p.event]).sort()).toEqual([["1", "end"], ["4", "end"]]);
    expect((await w.sees("Kim")).sort()).toEqual(["Kim", "Robin"]);
    expect((await w.sees("Alex")).sort()).toEqual(["Alex", "Sam"]);
    expect((await w.sees("Robin")).sort()).toEqual(["Kim", "Robin"]);

    s.clock.t += 5 * MIN;
    for (const [who, groups] of [["Sam", [home]], ["Kim", [home, work]]] as const) {
      const r = await w.go(who, [...groups], { start: undefined, leftAt: T0, etaEarly: T0 + 40 * MIN, etaLate: T0 + 45 * MIN });
      expect(r.status).toBe(200);
    }
    const next = push.take().map((p) => p.to);
    expect(next).not.toContain("4");
    expect(next).not.toContain("d");
    expect(next).not.toContain("1"); // Kim's trip, on Alex's phone
    expect((await w.get("Kim", "/v2/trips")).body.trips.find((t: { mine: boolean }) => t.mine).groupIds).toEqual([work]);
    expect((await w.groups("Kim")).map((g) => [g.id, g.isMain])).toEqual([[work, true]]);
  });

  it("ends their trip if it was shared only with that group", async () => {
    const { w, push, home } = await world();
    await w.go("Kim", [home]);
    await w.showing("Alex", "Kim");
    push.take();
    await remove(w, "Sam", home, "Kim");
    expect(push.take().map((p) => [p.to, p.event])).toEqual([["1", "end"]]);
    expect(await w.sees("Kim")).toEqual([]);
    expect((await w.go("Kim", [home], { start: undefined, leftAt: T0 - 600 })).status).toBe(410);
  });

  it("gives them nothing on the very next request", async () => {
    const { w, push, home } = await world();
    await w.go("Sam", [home]);
    await remove(w, "Sam", home, "Kim");
    push.take();
    expect(await w.sees("Kim")).toEqual([]);
    expect((await w.groups("Kim")).map((g) => g.name)).toEqual(["Work"]);
    for (const [path, body] of [
      ["/v2/groups/rename", { groupId: home, name: "Mine" }],
      ["/v2/groups/invites", { groupId: home }],
      ["/v2/groups/main", { groupId: home }],
      ["/v2/groups/leave", { groupId: home }],
      ["/v2/groups/trip", trip({ groupIds: [home], etaEarly: T0 + 60, etaLate: T0 + 120 })],
    ] as const) expect([path, (await w.post("Kim", path, body)).status]).toEqual([path, 403]);
    expect(push.take()).toEqual([]);
    // With no group in common, not even a phone registering for a trip it was sent.
    await remove(w, "Sam", home, "Alex");
    push.take();
    expect((await w.showing("Alex", "Robin")).status).toBe(403);
    expect((await w.get("Alex", "/v2/trips")).status).toBe(409);
  });

  it("stops every unused code for that group, whoever made it, and no others", async () => {
    const { w, home, work } = await world();
    const used = await w.invite("Sam", home);
    await w.person("Jo");
    await w.post("Jo", "/v2/groups/join", { code: used });
    const [theirs, theirsToo, forWork, sams] = [await w.invite("Kim", home), await w.invite("Kim", home), await w.invite("Kim", work), await w.invite("Sam", home)];
    await remove(w, "Sam", home, "Kim");
    // Not the one that let someone in, nor their own, nor one they were given.
    for (const code of [used, theirs, theirsToo, sams]) expect((await w.post("Kim", "/v2/groups/join", { code })).status).toBe(404);
    expect((await w.post("Alex", "/v2/groups/join", { code: forWork })).status).toBe(200);
    expect((await w.get("Sam", `/v2/groups/invites?groupId=${home}`)).body.invites).toEqual([]);
    await w.person("Lee"); // a code made since works
    expect((await w.join("Lee", "Sam", home)).status).toBe(200);
  });

  it("changes nothing if the database can't be reached", async () => {
    const { w, s, push, home } = await world();
    await w.go("Kim", [home]);
    await w.showing("Alex", "Kim");
    push.take();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    s.db.down = true;
    expect((await remove(w, "Sam", home, "Kim")).status).toBe(503);
    s.db.down = false;
    error.mockRestore();
    expect(push.take()).toEqual([]);
    expect(await w.sees("Alex")).toEqual(["Kim"]);
  });

  it("passes to the new creator when the creator leaves", async () => {
    const { w, home } = await world();
    await w.post("Sam", "/v2/groups/leave", { groupId: home });
    expect((await remove(w, "Kim", home, "Alex")).status).toBe(403);
    expect((await remove(w, "Alex", home, "Kim")).status).toBe(200);
  });

  it("stops an old app build's trips too", async () => {
    const { w, s, home } = await world();
    s.db.run(`UPDATE people SET original_group_id = '${home}' WHERE id = '${w.ids.Alex}'`);
    await remove(w, "Sam", home, "Alex");
    expect((await w.get("Alex", "/v2/me")).body.household).toBeNull();
    expect((await w.post("Alex", "/v2/trip", trip({ etaEarly: T0 + 60, etaLate: T0 + 120 }))).status).toBe(409);
  });
});

describe("groups: cancelling an invite", () => {
  const cancel = (w: World, who: string, groupId: string, code: string) => w.post(who, "/v2/groups/invites/cancel", { groupId, code });
  const open = async (w: World, who: string, groupId: string) =>
    (await w.get(who, `/v2/groups/invites?groupId=${groupId}`)).body.invites?.map((i: { code: string }) => i.code).sort();

  it("is for whoever made the code, or the group's creator", async () => {
    const { w, home } = await world();
    const [kims, kimsToo, alexs] = [await w.invite("Kim", home), await w.invite("Kim", home), await w.invite("Alex", home)];
    expect((await cancel(w, "Kim", home, kims.toLowerCase().replace("-", " "))).status).toBe(200); // its maker, however it's typed
    expect((await cancel(w, "Sam", home, kimsToo)).status).toBe(200); // the creator
    await w.person("Jo");
    for (const code of [kims, kimsToo]) expect((await w.post("Jo", "/v2/groups/join", { code })).status).toBe(404);
    expect((await w.post("Jo", "/v2/groups/join", { code: alexs })).status).toBe(200);
  });

  it("answers another member as if there were no such code, and it still works", async () => {
    const { w, home, work } = await world();
    const code = await w.invite("Kim", home);
    const other = await cancel(w, "Alex", home, code);
    expect(other.status).toBe(404);
    expect(other.body).toEqual((await cancel(w, "Alex", home, "2222-2222")).body);
    expect((await cancel(w, "Kim", work, code)).status).toBe(404); // the wrong group for that code
    expect((await cancel(w, "Robin", home, code)).status).toBe(403); // not in the group
    expect((await w.get("Robin", `/v2/groups/invites?groupId=${home}`)).status).toBe(403);
    await w.person("Jo");
    expect((await w.post("Jo", "/v2/groups/join", { code })).status).toBe(200);
  });

  it("lists only what the person can cancel, and nothing used, cancelled or run out", async () => {
    const { w, s, home, work } = await world();
    const [kims, alexs] = [await w.invite("Kim", home), await w.invite("Alex", home)];
    await w.invite("Kim", work);
    expect(await open(w, "Sam", home)).toEqual([kims, alexs].sort());
    expect(await open(w, "Kim", home)).toEqual([kims]);
    expect((await w.get("Kim", `/v2/groups/invites?groupId=${home}`)).body.invites)
      .toEqual([{ code: kims, createdBy: w.ids.Kim, expiresAt: T0 + 48 * 3600 }]);
    await cancel(w, "Kim", home, kims);
    expect(await open(w, "Sam", home)).toEqual([alexs]);
    s.clock.t += 48 * 3600;
    expect(await open(w, "Sam", home)).toEqual([]);
  });
});

describe("groups: when the database can't be reached", () => {
  const quietly = async (run: () => Promise<void>) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try { await run(); } finally { error.mockRestore(); }
  };

  it("shares nothing, ends nothing, and carries on with the next update", () => quietly(async () => {
    const { w, s, push, home } = await world();
    await w.go("Sam", [home]);
    await w.showing("Alex", "Sam");
    push.take();
    const kv = JSON.stringify([...s.kv.data]);

    s.db.down = true;
    s.clock.t += 5 * MIN;
    const later = { start: undefined, leftAt: T0, etaEarly: T0 + 40 * MIN, etaLate: T0 + 45 * MIN };
    expect((await w.go("Sam", [home], later)).status).toBe(503);
    expect((await w.get("Alex", "/v2/trips")).status).toBe(503);
    expect((await w.get("Alex", "/v2/me")).status).toBe(503);
    expect((await w.showing("Alex", "Sam", T0)).status).toBe(503);
    expect((await w.post("Sam", "/v2/trip/arrived", { leftAt: T0 })).status).toBe(503);
    expect((await w.post("Alex", "/v2/groups/leave", { groupId: home })).status).toBe(503);
    expect(push.take()).toEqual([]);
    expect(JSON.stringify([...s.kv.data])).toBe(kv); // the trip is exactly as it was

    s.db.down = false;
    expect((await w.go("Sam", [home], later)).status).toBe(200);
    expect(push.take().map((p) => [p.to, p.event])).toEqual([["1", "update"]]);
    expect(await w.sees("Alex")).toEqual(["Sam"]);
  }));

  it("keeps “Running late” and the hard end for the minute after", () => quietly(async () => {
    const { w, s, push, home } = await world();
    await w.go("Sam", [home]);
    await w.showing("Alex", "Sam");
    push.take();
    for (const [minute, event] of [[26, "update"], [71, "end"]] as const) {
      s.clock.t = T0 + minute * MIN;
      s.db.down = true;
      await pollV2Trips(s.env, s.deps);
      expect(push.take()).toEqual([]);
      s.db.down = false;
      s.clock.t += MIN;
      await pollV2Trips(s.env, s.deps);
      expect(push.take().map((p) => [p.to, p.event])).toEqual([["1", event]]);
    }
  }));
});

describe("groups: arrived and cancel name their trip", () => {
  it("leaves the trip under way alone when they're about an earlier one", async () => {
    const { w, s, home } = await world();
    await w.go("Sam", [home]);
    s.clock.t += 30 * MIN;
    await w.go("Sam", [home], { destinationName: "Gym" });
    expect((await w.post("Sam", "/v2/trip/cancel", { leftAt: T0 })).status).toBe(200);
    expect((await w.post("Sam", "/v2/trip/arrived", { leftAt: T0 })).status).toBe(404);
    expect((await w.get("Alex", "/v2/trips")).body.trips[0]).toMatchObject({ destinationName: "Gym", status: "enRoute" });
    expect((await w.post("Sam", "/v2/trip/arrived", { leftAt: s.clock.t })).status).toBe(200);
    expect((await w.get("Alex", "/v2/trips")).body.trips[0].status).toBe("arrived");
  });

  it("reaches nobody in another group: arrived, cancel and extend", async () => {
    const { w, s, push, home, work } = await world();
    await w.go("Sam", [home]);
    await w.go("Robin", [work]);
    push.take();
    for (const path of ["/v2/trip/arrived", "/v2/trip/cancel"]) await w.post("Alex", path, { leftAt: T0 - 600 });
    expect((await w.post("Alex", "/v2/trip/extend", { leftAt: T0, until: T0 + 3600 })).status).toBe(410);
    expect(push.take()).toEqual([]);
    expect((await w.get("Kim", "/v2/trips")).body.trips.map((t: { status: string }) => t.status)).toEqual(["enRoute", "enRoute"]);
    s.clock.t += MIN;
  });

  it("acts on the caller's own trip only, even when another group's left at the same second", async () => {
    for (const [path, body, status] of [
      ["/v2/trip/arrived", { leftAt: T0 }, "arrived"],
      ["/v2/trip/cancel", { leftAt: T0 }, "cancelled"],
      ["/v2/trip/extend", { leftAt: T0, until: T0 + 2 * 3600 }, "enRoute"],
    ] as const) {
      const { w, s, push, home, work } = await world();
      await w.go("Alex", [home]);
      await w.go("Robin", [work]);
      const robins = () => JSON.stringify([...s.kv.data].filter(([key]) => key.includes(w.ids.Robin) && key.includes("trip")));
      const before = robins();
      expect(before).toContain("Home"); // the destination: the trip really is in there
      await w.showing("Sam", "Robin");
      push.take();
      // Naming someone else changes nothing: only the session says whose trip it is.
      const extra = { traveller: w.ids.Robin, travellerId: w.ids.Robin, groupId: work, groupIds: [work] };
      expect((await w.post("Alex", path, { ...body, ...extra })).status).toBe(200);
      expect(robins()).toBe(before);
      expect(push.take().filter((p) => p.to === "2" || p.to === "c")).toEqual([]);
      const seen = (await w.get("Kim", "/v2/trips")).body.trips;
      expect(Object.fromEntries(seen.map((t: { traveller: string; status: string }) => [t.traveller, t.status]))).toEqual({ Alex: status, Robin: "enRoute" });
      expect(await w.sees("Robin")).toEqual(["Robin"]);
    }
  });
});

describe("app builds from before groups", () => {
  /** Kim and Sam as an old build knows them: made and joined through /v2/households, then given a second group. */
  async function old() {
    const w = new World();
    w.s.deps.push = w.push;
    for (const name of ["Alex", "Sam", "Robin"]) await w.person(name);
    await w.post("Sam", "/v2/households", { name: "Home" });
    const { code } = (await w.post("Sam", "/v2/households/invites")).body;
    await w.post("Alex", "/v2/households/join", { code });
    const work = await w.group("Work", ["Robin", "Sam"]);
    w.push.take();
    return { w, work, home: (await w.get("Sam", "/v2/me")).body.household.id as string };
  }
  const oldTrip = trip({ etaEarly: T0 + 20 * MIN, etaLate: T0 + 25 * MIN });

  it("share with the original household only, even when another group is main", async () => {
    const { w, work, home } = await old();
    await w.post("Sam", "/v2/groups/main", { groupId: work });
    const { body } = await w.post("Sam", "/v2/trip", { ...oldTrip, groupIds: [work] }); // ids are ignored here
    expect(body.trip.groupIds).toEqual([home]);
    expect(w.push.take().map((p) => p.to)).toEqual(["a"]);
    expect(await w.sees("Robin")).toEqual([]);
  });

  it("are refused once the person has left it, rather than sharing with another group", async () => {
    const { w, home } = await old();
    await w.post("Sam", "/v2/groups/leave", { groupId: home });
    const me = (await w.get("Sam", "/v2/me")).body;
    expect(me.household).toBeNull();
    expect(me.groups).toHaveLength(1);
    expect((await w.post("Sam", "/v2/trip", oldTrip)).body.error).toBe("Please update the app");
    expect((await w.post("Sam", "/v2/households/invites")).status).toBe(409);
    expect(await w.sees("Robin")).toEqual([]);
    expect(w.push.take()).toEqual([]);
  });

  it("don't change the groups of a trip the new app started", async () => {
    const { w, work } = await old();
    await w.go("Sam", [work]);
    const { body } = await w.post("Sam", "/v2/trip", trip({ leftAt: T0, etaEarly: T0 + 30 * MIN, etaLate: T0 + 35 * MIN }));
    expect(body.trip.groupIds).toEqual([work]);
    expect(await w.sees("Alex")).toEqual([]);
  });
});
