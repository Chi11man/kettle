import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { T0 } from "./helpers";
import { MIN, world, type World } from "./world";

// A phone that registers while a trip is under way is sent that trip, if its owner could already see it.

beforeEach(() => void vi.spyOn(console, "log").mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

const newPhone = (w: World, who: string, token = "e", o: object = {}) =>
  w.register(who, { deviceId: `${who.toLowerCase()}-phone-2`, kind: "start", token: token.repeat(64), ...o });
const events = (w: World) => w.push.take().map((p) => [p.to, p.event]);
const sentTo = async (w: World) => (await w.get("Sam", "/v2/trips")).body.trips.find((t: { mine: boolean }) => t.mine).sentTo;

/** Sam is on their way home, 10 minutes in: Alex and Kim have been sent it. */
async function underWay() {
  const all = await world();
  await all.w.go("Sam", [all.home]);
  all.push.take();
  all.s.clock.t = T0 + 10 * MIN;
  return all;
}

describe("a phone that registers during a trip", () => {
  it("is sent it straight away, as it is now; the person's other phone isn't", async () => {
    const { w } = await underWay();
    await w.post("Sam", "/v2/groups/trip", { destinationName: "Home", mode: "drive", leftAt: T0, etaEarly: T0 + 40 * MIN, etaLate: T0 + 45 * MIN });
    w.push.take();
    expect((await newPhone(w, "Alex")).status).toBe(200);
    const sent = w.push.take();
    expect(sent.map((p) => [p.to, p.event])).toEqual([["e", "start"]]);
    expect(sent[0].payload.aps).toMatchObject({ attributes: { travellerId: w.ids.Sam, leftAt: T0 }, "content-state": { etaEarly: T0 + 40 * MIN, state: "enRoute" } });
  });

  it("is sent it once, however often it registers, and even all at once", async () => {
    const { w } = await underWay();
    await Promise.all([newPhone(w, "Alex"), newPhone(w, "Alex"), newPhone(w, "Alex")]);
    expect(events(w)).toEqual([["e", "start"]]);
    await newPhone(w, "Alex");
    await newPhone(w, "Alex", "f"); // iOS changed its token
    expect(events(w)).toEqual([]);
  });

  it("is sent it once, even with a changed token, before KV shows that it was sent", async () => {
    const { w, s } = await underWay();
    const get = s.kv.get.bind(s.kv);
    s.kv.get = async (key) => (key.startsWith("v2:activity") ? null : get(key));
    await newPhone(w, "Alex");
    await newPhone(w, "Alex", "f");
    expect(events(w)).toEqual([["e", "start"]]);
  });

  it("the phone that had it already gets nothing by registering again, even where KV doesn't show that it was sent", async () => {
    const { w, s } = await underWay();
    const get = s.kv.get.bind(s.kv);
    s.kv.get = async (key) => (key.startsWith("v2:activity:") ? null : get(key));
    await w.register("Alex", { kind: "start", token: "a".repeat(64) });
    expect(events(w)).toEqual([]);
  });

  it("then gets the updates and the end like any other", async () => {
    const { w } = await underWay();
    await newPhone(w, "Alex");
    await w.register("Alex", { deviceId: "alex-phone-2", kind: "activity", token: "7".repeat(64), travellerId: w.ids.Sam, leftAt: T0 });
    w.push.take();
    await w.post("Sam", "/v2/trip/arrived", { leftAt: T0 });
    expect(events(w)).toContainEqual(["7", "end"]);
  });

  it("the traveller is told it was sent, if that person had no phone before", async () => {
    const { w, s, push, home } = await world();
    s.kv.data.delete(`v2:push:${w.ids.Alex}`);
    await w.go("Sam", [home]);
    expect(await sentTo(w)).toContainEqual({ id: w.ids.Alex, sent: false, reason: "noDevice" });
    push.take();
    s.clock.t = T0 + 10 * MIN;
    await newPhone(w, "Alex");
    expect(events(w)).toEqual([["e", "start"]]);
    expect(await sentTo(w)).toContainEqual({ id: w.ids.Alex, sent: true });
  });

  it("is sent every trip its owner can see, and never their own", async () => {
    const { w, home, work } = await underWay();
    await w.go("Robin", [work]);
    await w.go("Kim", [home]);
    w.push.take();
    await newPhone(w, "Kim");
    const travellers = w.push.take().map((p) => (p.payload.aps as { attributes: { travellerId: string } }).attributes.travellerId);
    expect(travellers.sort()).toEqual([w.ids.Sam, w.ids.Robin].sort());
  });
});

describe("a phone that isn't sent it", () => {
  it("someone who joined after it started, or left and rejoined", async () => {
    const { w, home } = await underWay();
    await w.join("Robin", "Sam", home);
    await w.post("Alex", "/v2/groups/leave", { groupId: home });
    await w.join("Alex", "Sam", home);
    w.push.take();
    for (const who of ["Robin", "Alex"]) await newPhone(w, who);
    expect(events(w)).toEqual([]);
    expect(await sentTo(w)).not.toContainEqual(expect.objectContaining({ id: w.ids.Robin }));
  });

  it("someone in another of the traveller's groups, or in none of them", async () => {
    const { w } = await underWay();
    await w.person("Jo");
    w.push.take();
    await newPhone(w, "Robin");
    await newPhone(w, "Jo");
    expect(events(w)).toEqual([]);
  });

  it("anyone, once the trip has ended or run out", async () => {
    const ended = await underWay();
    await ended.w.post("Sam", "/v2/trip/cancel", { leftAt: T0 });
    ended.push.take();
    await newPhone(ended.w, "Alex");
    expect(events(ended.w)).toEqual([]);
    const over = await underWay();
    over.s.clock.t = T0 + 71 * MIN;
    await newPhone(over.w, "Alex");
    expect(events(over.w)).toEqual([]);
  });

  it("one with Live Activities off", async () => {
    const { w } = await underWay();
    await w.register("Alex", { deviceId: "alex-phone-2", kind: "start", token: null });
    expect(events(w)).toEqual([]);
  });

  it("any, while the database can't be reached: the phone is still registered, for the next change of window", async () => {
    const { w, s } = await underWay();
    vi.spyOn(console, "error").mockImplementation(() => {});
    s.db.down = true;
    expect((await newPhone(w, "Alex")).status).toBe(200);
    s.db.down = false;
    expect(events(w)).toEqual([]);
    await w.post("Sam", "/v2/groups/trip", { destinationName: "Home", mode: "drive", leftAt: T0, etaEarly: T0 + 40 * MIN, etaLate: T0 + 45 * MIN });
    expect(events(w)).toContainEqual(["e", "start"]);
  });

  it("someone taken out of the group while Apple is being asked: what was started is ended", async () => {
    const { w, push, home } = await underWay();
    const send = push.send.bind(push);
    push.send = async (request) => {
      push.send = send;
      const result = await send(request);
      await w.post("Sam", "/v2/groups/remove", { groupId: home, personId: w.ids.Alex });
      return result;
    };
    await newPhone(w, "Alex");
    push.take();
    expect((await w.register("Alex", { deviceId: "alex-phone-2", kind: "activity", token: "7".repeat(64), travellerId: w.ids.Sam, leftAt: T0 })).status).toBe(200);
    expect(events(w)).toEqual([["7", "end"]]);
  });
});
