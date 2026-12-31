import { describe, expect, it, vi } from "vitest";
import fixture from "../fixtures/live-activity.json";
import type { PushRequest, PushResult, PushSender } from "../src/v2/apns";
import { attributes, contentState, headingText } from "../src/v2/push";
import { TIMED_OUT } from "../src/v2/tripView";
import type { User, V2Trip } from "../src/v2/store";
import { pollV2Trips } from "../src/v2/tripCron";
import { START_WAIT_MS } from "../src/v2/handlers";
import { MemoryKV, setup, T0 } from "./helpers";
import { household, signIn, trip, v2, type Setup } from "./v2helpers";

const MIN = 60;
const hex = (c: string) => c.repeat(64);
const ALEX_PHONE = { deviceId: "alex-phone-1", env: "production" };

class FakePush implements PushSender {
  sent: PushRequest[] = [];
  /** Answers by token; anything not listed gets 200. */
  answers = new Map<string, PushResult>();
  async send(request: PushRequest): Promise<PushResult> {
    this.sent.push(request);
    return this.answers.get(request.token) ?? { status: 200 };
  }
  take() {
    const out = this.sent;
    this.sent = [];
    return out;
  }
}

async function pair() {
  const s = setup();
  const push = new FakePush();
  s.deps.push = push;
  const [alex, sam] = await household(s, "Home", [["apple-alex", "Alex"], ["apple-sam", "Sam"]]);
  const samId = (await v2(s, sam, "/v2/me")).body.user.id as string;
  const alexId = (await v2(s, alex, "/v2/me")).body.user.id as string;
  return { s, push, alex, sam, samId, alexId };
}

const register = (s: Setup, token: string, body: Record<string, unknown>) => v2(s, token, "/v2/push/register", body);
const startToken = (s: Setup, token: string, value = hex("a"), device = ALEX_PHONE) =>
  register(s, token, { ...device, kind: "start", token: value });
const activityToken = (s: Setup, token: string, travellerId: string, leftAt: number, value = hex("b"), device = ALEX_PHONE) =>
  register(s, token, { ...device, kind: "activity", token: value, travellerId, leftAt });
/** Go, or with `leftAt` an update to the trip that left then. */
const drive = (early: number, late: number, leftAt?: number) =>
  trip({ etaEarly: T0 + early * MIN, etaLate: T0 + late * MIN, ...(leftAt === undefined ? {} : { leftAt }) });

describe("v2 Live Activity pushes", () => {
  it("starts a Live Activity on the other member's phone, with an alert, by push-to-start", async () => {
    const { s, push, alex, sam, samId } = await pair();
    await startToken(s, alex);
    await startToken(s, sam, hex("c"), { deviceId: "sam-phone-1", env: "production" });
    expect((await v2(s, sam, "/v2/trip", drive(40, 55))).status).toBe(200);

    const [start, ...rest] = push.take();
    expect(rest).toEqual([]); // nothing to Sam's own phone
    expect(start).toMatchObject({ token: hex("a"), env: "production", priority: 10 });
    expect(start.payload.aps).toEqual({
      timestamp: T0,
      event: "start",
      "input-push-token": 1,
      "attributes-type": "KettleTripAttributes",
      attributes: { travellerId: samId, travellerName: "Sam", mode: "drive", leftAt: T0 },
      "content-state": {
        destinationName: "Home", etaEarly: T0 + 40 * MIN, etaLate: T0 + 55 * MIN,
        state: "enRoute", statusText: "On the way", updatedAt: T0,
      },
      "stale-date": T0 + 48 * MIN,
      alert: { title: "Sam's heading home", body: "18:40–18:55" },
    });
  });

  it("starts once per trip, then updates through the activity's own token", async () => {
    const { s, push, alex, sam, samId } = await pair();
    await startToken(s, alex);
    await v2(s, sam, "/v2/trip", drive(40, 55));
    push.take();

    // Before the phone has reported the activity's token: no second start (that would make a second activity).
    s.clock.t = T0 + 2 * MIN;
    await v2(s, sam, "/v2/trip", drive(41, 54, T0));
    expect(push.take()).toEqual([]);

    // The token arrives: the missed change goes at once.
    expect((await activityToken(s, alex, samId, T0)).status).toBe(200);
    expect(push.take().map((r) => r.payload.aps.event)).toEqual(["update"]);
    s.clock.t = T0 + 4 * MIN;
    await v2(s, sam, "/v2/trip", drive(42, 53, T0));
    const [small] = push.take();
    expect(small).toMatchObject({ token: hex("b"), priority: 5 });
    expect(small.payload.aps).toMatchObject({ event: "update", timestamp: T0 + 4 * MIN, "stale-date": T0 + 48 * MIN });
    expect(small.payload.aps["content-state"]).toMatchObject({ etaEarly: T0 + 42 * MIN, etaLate: T0 + 53 * MIN, updatedAt: T0 + 4 * MIN });
    expect(small.payload.aps).not.toHaveProperty("alert");

    // A move of 5 minutes or more goes at high priority.
    s.clock.t = T0 + 6 * MIN;
    await v2(s, sam, "/v2/trip", drive(48, 58, T0));
    expect(push.take()[0]).toMatchObject({ token: hex("b"), priority: 10 });
  });

  it("ends on arrival, staying 5 minutes; the next trip starts a new activity", async () => {
    const { s, push, alex, sam, samId } = await pair();
    await startToken(s, alex);
    await v2(s, sam, "/v2/trip", drive(20, 25));
    await activityToken(s, alex, samId, T0);
    push.take();

    s.clock.t = T0 + 22 * MIN;
    await v2(s, sam, "/v2/trip/arrived", {});
    const [end] = push.take();
    expect(end).toMatchObject({ token: hex("b"), priority: 10 });
    expect(end.payload.aps).toMatchObject({ event: "end", "dismissal-date": T0 + 27 * MIN });
    expect(end.payload.aps["content-state"]).toMatchObject({ state: "arrived", statusText: "Arrived 18:22" });

    s.clock.t = T0 + 60 * MIN;
    await v2(s, sam, "/v2/trip", drive(80, 85));
    const [next] = push.take();
    expect(next).toMatchObject({ token: hex("a") });
    expect(next.payload.aps).toMatchObject({ event: "start", attributes: { leftAt: T0 + 60 * MIN } });
  });

  it("ends at once on cancel", async () => {
    const { s, push, alex, sam, samId } = await pair();
    await startToken(s, alex);
    await v2(s, sam, "/v2/trip", drive(20, 25));
    await activityToken(s, alex, samId, T0);
    push.take();
    s.clock.t = T0 + 5 * MIN;
    await v2(s, sam, "/v2/trip/cancel", {});
    const [end] = push.take();
    expect(end.payload.aps).toMatchObject({ event: "end", "dismissal-date": T0 + 5 * MIN - 1 });
    expect(end.payload.aps["content-state"]).toMatchObject({ state: "cancelled", headline: "Trip cancelled", statusText: "Trip ended" });
  });

  it("reaches every phone of every other member", async () => {
    const s = setup();
    const push = new FakePush();
    s.deps.push = push;
    const [alex, sam, kim] = await household(s, "Home", [["apple-alex", "Alex"], ["apple-sam", "Sam"], ["apple-kim", "Kim"]]);
    await startToken(s, alex, hex("1"), { deviceId: "alex-phone-1", env: "production" });
    await startToken(s, alex, hex("2"), { deviceId: "alex-ipad-01", env: "development" });
    await startToken(s, kim, hex("3"), { deviceId: "kim-phone-1", env: "production" });
    await v2(s, sam, "/v2/trip", drive(20, 25));
    const sent = push.take().map((r) => [r.token, r.env]);
    expect(sent).toEqual([[hex("1"), "production"], [hex("2"), "development"], [hex("3"), "production"]]);
  });

  it("never pushes to another household", async () => {
    const { s, push, sam } = await pair();
    const [other] = await household(s, "Elsewhere", [["apple-zed", "Zed"]]);
    await startToken(s, other, hex("e"), { deviceId: "zed-phone-1", env: "production" });
    await v2(s, sam, "/v2/trip", drive(20, 25));
    expect(push.take()).toEqual([]);
    // …and a phone can't sign up for someone outside its household, or for its own trips.
    const zedId = (await v2(s, other, "/v2/me")).body.user.id;
    const samId = (await v2(s, sam, "/v2/me")).body.user.id;
    expect((await activityToken(s, sam, zedId, T0)).status).toBe(403);
    expect((await activityToken(s, sam, samId, T0)).status).toBe(403);
  });

  it("replaces an activity left over from an earlier trip: ends it, then starts the new one", async () => {
    const { s, push, alex, sam, samId } = await pair();
    await startToken(s, alex);
    await v2(s, sam, "/v2/trip", drive(20, 25));
    await activityToken(s, alex, samId, T0);
    push.take();
    // The trip expires unseen (no arrival), and a new one starts hours later.
    s.clock.t = T0 + 3 * 3600;
    await v2(s, sam, "/v2/trip", drive(3 * 60 + 20, 3 * 60 + 25));
    const [end, start] = push.take();
    expect(end).toMatchObject({ token: hex("b") });
    expect(end.payload.aps).toMatchObject({ event: "end", "dismissal-date": s.clock.t - 1 });
    expect(start).toMatchObject({ token: hex("a") });
    expect(start.payload.aps.event).toBe("start");
  });

  it("ignores a late token from an older trip", async () => {
    const { s, push, alex, sam, samId } = await pair();
    await startToken(s, alex);
    s.clock.t = T0 + 60 * MIN;
    await v2(s, sam, "/v2/trip", drive(80, 85));
    await activityToken(s, alex, samId, T0 + 60 * MIN, hex("b"));
    await activityToken(s, alex, samId, T0, hex("d")); // from an earlier trip, reported late
    push.take();
    s.clock.t = T0 + 62 * MIN;
    await v2(s, sam, "/v2/trip", drive(81, 84, T0 + 60 * MIN));
    expect(push.take().map((r) => r.token)).toEqual([hex("b")]);
  });

  it("forgets tokens Apple says are gone, and a failed push never fails the trip", async () => {
    const { s, push, alex, sam, samId } = await pair();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await startToken(s, alex);
    push.answers.set(hex("a"), { status: 410, reason: "Unregistered" });
    expect((await v2(s, sam, "/v2/trip", drive(20, 25))).status).toBe(200);
    expect(push.take()).toHaveLength(1);
    s.clock.t = T0 + 2 * MIN;
    await v2(s, sam, "/v2/trip", drive(21, 26, T0));
    expect(push.take()).toEqual([]); // the dead start token was dropped

    await activityToken(s, alex, samId, T0);
    push.answers.set(hex("b"), { status: 500, reason: "InternalServerError" });
    s.clock.t = T0 + 4 * MIN;
    expect((await v2(s, sam, "/v2/trip", drive(22, 27, T0))).status).toBe(200);
    // Logged by status and reason only, never the token.
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toContain("410 Unregistered");
    expect(logged).not.toContain(hex("a"));
    expect(logged).not.toContain(hex("b"));
    warn.mockRestore();
  });

  it("stops after sign-out (unregister), account deletion, or leaving the household", async () => {
    const { s, push, alex, sam, samId, alexId } = await pair();
    await startToken(s, alex);
    expect((await v2(s, alex, "/v2/push/unregister", { deviceId: ALEX_PHONE.deviceId })).status).toBe(200);
    await v2(s, sam, "/v2/trip", drive(20, 25));
    expect(push.take()).toEqual([]);

    await startToken(s, alex); // back again: sent the trip under way
    expect(push.take().map((r) => r.payload.aps.event)).toEqual(["start"]);
    await activityToken(s, alex, samId, T0);
    expect(s.kv.raw(`v2:push:${alexId}`)).not.toBeNull();
    // Sam leaves mid-trip: Alex's activity for the trip ends at once.
    await v2(s, sam, "/v2/households/leave", {});
    const [end] = push.take();
    expect(end).toMatchObject({ token: hex("b") });
    expect(end.payload.aps).toMatchObject({ event: "end", "dismissal-date": T0 - 1 });

    await v2(s, alex, "/v2/me/delete", {});
    expect(s.kv.raw(`v2:push:${alexId}`)).toBeNull();
  });

  it("checks what it registers, and needs a session", async () => {
    const { s, alex, samId } = await pair();
    expect((await startToken(s, alex, "not-hex")).status).toBe(400);
    expect((await startToken(s, alex, "ab".repeat(10))).status).toBe(400);
    expect((await startToken(s, alex, hex("a"), { deviceId: "../x", env: "production" })).status).toBe(400);
    expect((await startToken(s, alex, hex("a"), { deviceId: "alex-phone-1", env: "sandbox" })).status).toBe(400);
    expect((await register(s, alex, { ...ALEX_PHONE, kind: "other", token: hex("a") })).status).toBe(400);
    expect((await register(s, alex, { ...ALEX_PHONE, kind: "activity", token: hex("a"), travellerId: samId })).status).toBe(400);
    expect((await startToken(s, "kt2_nope")).status).toBe(401);
    // Upper-case hex is fine (stored lower-case).
    expect((await startToken(s, alex, "AB".repeat(32))).status).toBe(200);
  });

  it("works without APNs configured: trips carry on, nothing is sent", async () => {
    const { s, alex, sam } = await pair();
    s.deps.push = undefined;
    await startToken(s, alex);
    expect((await v2(s, sam, "/v2/trip", drive(20, 25))).status).toBe(200);
  });
});

describe("Live Activity push logs and the test push", () => {
  it("logs the decision and each send with the token's last 4 characters, the status and apns-id, never the token", async () => {
    const { s, push, alex, sam } = await pair();
    await startToken(s, alex, "0123456789abcdef".repeat(4));
    push.answers.set("0123456789abcdef".repeat(4), { status: 200, apnsId: "A1B2-C3" });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await v2(s, sam, "/v2/trip", drive(40, 55));
    const lines = log.mock.calls.map((c) => c.join(" "));
    log.mockRestore();
    expect(lines).toContainEqual(expect.stringContaining("push decision: trip enRoute"));
    expect(lines).toContainEqual(expect.stringContaining("1 watcher(s), 1 device(s), 1 start token(s)"));
    const sent = lines.find((l) => l.startsWith("APNs start"))!;
    expect(sent).toContain("token …cdef");
    expect(sent).toContain(": 200 apns-id=A1B2-C3");
    expect(lines.join("\n")).not.toContain("0123456789abcdef0123");
  });

  it("says why nothing was sent when APNs isn't configured, naming only the missing settings", async () => {
    const { s, alex, sam } = await pair();
    s.deps.push = undefined;
    s.deps.pushMissing = ["APNS_KEY_P8"];
    await startToken(s, alex);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await v2(s, sam, "/v2/trip", drive(20, 25));
    expect(warn.mock.calls.map((c) => c.join(" "))).toContainEqual(expect.stringContaining("missing APNS_KEY_P8"));
    const test = await v2(s, sam, "/v2/push/test", {});
    warn.mockRestore();
    expect(test.status).toBe(503);
    expect(test.body.error).toContain("APNS_KEY_P8");
  });

  it("sends a test push-to-start to the caller's own phones only, recording nothing", async () => {
    const { s, push, alex, sam } = await pair();
    await startToken(s, alex);
    await startToken(s, sam, hex("c"), { deviceId: "sam-phone-1", env: "production" });
    vi.spyOn(console, "log").mockImplementation(() => {});
    const res = await v2(s, alex, "/v2/push/test", {});
    vi.restoreAllMocks();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sent: 1, results: [{ device: "alex-pho", token: "…aaaa", env: "production", status: 200 }] });
    const [only, ...rest] = push.take();
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ token: hex("a"), priority: 10, env: "production" });
    expect(only.payload.aps).toMatchObject({
      event: "start",
      "attributes-type": "KettleTripAttributes",
      attributes: { travellerId: "test", travellerName: "Alex", mode: "walk", leftAt: T0 },
      "content-state": { destinationName: "Test", state: "enRoute", statusText: "Test Live Activity", updatedAt: T0 },
    });
    // A real trip afterwards still starts normally on Alex's phone.
    await v2(s, sam, "/v2/trip", drive(40, 55));
    expect(push.take().map((r) => r.payload.aps.event)).toEqual(["start"]);
    expect((await v2(s, "kt2_nope", "/v2/push/test", {})).status).toBe(401);
  });
});

describe("Live Activity payload contract (fixtures/live-activity.json, also decoded by the iOS tests)", () => {
  const f = fixture as unknown as {
    trip: { travellerId: string; travellerName: string; destinationName: string; mode: "drive"; leftAt: number; etaEarly: number; etaLate: number; now: number };
    attributes: unknown;
    "content-state": unknown;
    "late-train-content-state": unknown;
    "arrived-content-state": { updatedAt: number };
    "no-window-content-state": { updatedAt: number };
    "train-cancelled-content-state": unknown;
    "train-changed-content-state": unknown;
    "expired-content-state": unknown;
  };
  const user: User = { id: f.trip.travellerId, displayName: f.trip.travellerName, sessions: [], appleKey: "k", createdAt: 0 };
  const base: V2Trip = {
    groupIds: ["h_1"], travellerId: f.trip.travellerId, destinationName: f.trip.destinationName, mode: f.trip.mode,
    status: "enRoute", leftAt: f.trip.leftAt, updatedAt: f.trip.now, etaEarly: f.trip.etaEarly, etaLate: f.trip.etaLate,
  };

  it("builds exactly the attributes and content state the app decodes", () => {
    expect(attributes(base, user)).toEqual(f.attributes);
    expect(contentState(base, user, f.trip.now)).toEqual(f["content-state"]);
    expect(contentState({ ...base, late: true, statusText: "5 min late · Platform 3" }, user, f.trip.now)).toEqual(f["late-train-content-state"]);
    const at = f["arrived-content-state"].updatedAt;
    expect(contentState({ ...base, status: "arrived", arrivedAt: at, updatedAt: at }, user, at)).toEqual(f["arrived-content-state"]);
    const c = f["no-window-content-state"].updatedAt;
    const ended: V2Trip = { ...base, status: "cancelled", etaEarly: null, etaLate: null, cancelledAt: c, updatedAt: c };
    expect(contentState(ended, user, c)).toEqual(f["no-window-content-state"]);
    expect(contentState({ ...ended, endText: "Cancelled" }, user, c)).toEqual(f["train-cancelled-content-state"]);
    expect(contentState({ ...ended, endText: "Train now ends at Weston Junction" }, user, c)).toEqual(f["train-changed-content-state"]);
    expect(contentState({ ...ended, endText: "Not stopping at Weston Junction" }, user, c)).toEqual(f["train-changed-content-state"]);
    expect(contentState({ ...ended, endText: TIMED_OUT }, user, c)).toEqual(f["expired-content-state"]);
  });

  it("words the start alert plainly", () => {
    expect(headingText("Sam", "Home")).toBe("Sam's heading home");
    expect(headingText("Sam", "home")).toBe("Sam's heading home");
    expect(headingText("Alex", "Mum's")).toBe("Alex's heading to Mum's");
  });
});

describe("Live Activity pushes and KV", () => {
  it("doesn't rewrite a member's tokens on an update that changes nothing in them", async () => {
    const s = setup();
    s.deps.push = { send: async () => ({ status: 200 }) };
    const [alex, sam] = await household(s, "Home", [["apple-alex", "Alex"], ["apple-sam", "Sam"]]);
    const samId = (await v2(s, sam, "/v2/me")).body.user.id;
    await register(s, alex, { ...ALEX_PHONE, kind: "start", token: hex("a") });
    await v2(s, sam, "/v2/trip", drive(20, 25));
    await register(s, alex, { ...ALEX_PHONE, kind: "activity", token: hex("b"), travellerId: samId, leftAt: T0 });
    const writes = s.kv.writes;
    s.clock.t = T0 + 2 * MIN;
    await v2(s, sam, "/v2/trip", drive(21, 26, T0));
    expect(s.kv.writes - writes).toBe(1); // the trip itself, nothing else
  });
});

describe("Live Activity updates reach the phone mid-trip", () => {
  const events = (push: FakePush) => push.take().map((r) => [r.token, r.payload.aps.event]);

  it("keeps the activity's token when the phone re-sends its start token at the same moment", async () => {
    // A push-to-start wakes the app, which sends both tokens at once.
    const { s, push, alex, sam, samId, alexId } = await pair();
    await startToken(s, alex);
    await v2(s, sam, "/v2/trip", drive(40, 55));
    push.take();
    // Whichever write to the phones' record lands last wins: make it the start token's (a new one, so it's written).
    const put = s.kv.put.bind(s.kv);
    s.kv.put = async (key, value, options) => {
      if (key === `v2:push:${alexId}` && value.includes(hex("9"))) await new Promise((r) => setTimeout(r, 20));
      return put(key, value, options);
    };
    await Promise.all([startToken(s, alex, hex("9")), activityToken(s, alex, samId, T0)]);
    s.clock.t = T0 + 2 * MIN;
    await v2(s, sam, "/v2/trip", drive(42, 55, T0));
    expect(events(push)).toEqual([[hex("b"), "update"]]);
  });

  it("keeps the activity's token when it arrives before the Worker has finished the start", async () => {
    const { s, push, alex, sam, samId } = await pair();
    await startToken(s, alex);
    const send = push.send.bind(push);
    push.send = async (request) => {
      const result = await send(request);
      if (request.payload.aps.event === "start") await activityToken(s, alex, samId, T0);
      return result;
    };
    await v2(s, sam, "/v2/trip", drive(40, 55));
    push.take();
    s.clock.t = T0 + 2 * MIN;
    await v2(s, sam, "/v2/trip", drive(42, 55, T0));
    expect(events(push)).toEqual([[hex("b"), "update"]]);
  });

  it("catches up when the window moved before the token arrived, once", async () => {
    const { s, push, alex, sam, samId } = await pair();
    await startToken(s, alex);
    await v2(s, sam, "/v2/trip", drive(40, 55));
    s.clock.t = T0 + 2 * MIN;
    await v2(s, sam, "/v2/trip", drive(45, 58, T0));
    push.take();
    s.clock.t = T0 + 3 * MIN;
    await activityToken(s, alex, samId, T0);
    const [update, ...rest] = push.take();
    expect(rest).toEqual([]);
    expect(update).toMatchObject({ token: hex("b") });
    expect(update.payload.aps).toMatchObject({ event: "update", timestamp: T0 + 3 * MIN });
    expect(update.payload.aps["content-state"]).toMatchObject({ etaEarly: T0 + 45 * MIN, etaLate: T0 + 58 * MIN });
    // The same token again (the app was reopened) sends nothing.
    await activityToken(s, alex, samId, T0);
    expect(push.take()).toEqual([]);
  });

  it("sends nothing on registration when the start push already showed the latest window", async () => {
    const { s, push, alex, sam, samId } = await pair();
    await startToken(s, alex);
    await v2(s, sam, "/v2/trip", drive(40, 55));
    push.take();
    await activityToken(s, alex, samId, T0);
    expect(push.take()).toEqual([]);
  });

  it("ends the activity when the trip finished before its token arrived", async () => {
    for (const how of ["arrived", "cancel"]) {
      const { s, push, alex, sam, samId } = await pair();
      await startToken(s, alex);
      await v2(s, sam, "/v2/trip", drive(1, 2));
      s.clock.t = T0 + MIN;
      await v2(s, sam, `/v2/trip/${how}`, {});
      push.take();
      await activityToken(s, alex, samId, T0);
      const [end, ...rest] = push.take();
      expect(rest).toEqual([]);
      expect(end).toMatchObject({ token: hex("b"), priority: 10 });
      expect(end.payload.aps).toMatchObject({ event: "end", "dismissal-date": how === "arrived" ? T0 + 6 * MIN : T0 + MIN - 1 });
    }
  });

  it("spends no push on a window that hasn't moved by a minute", async () => {
    const { s, push, alex, sam, samId } = await pair();
    await startToken(s, alex);
    await v2(s, sam, "/v2/trip", drive(40, 55));
    await activityToken(s, alex, samId, T0);
    push.take();
    s.clock.t = T0 + 2 * MIN;
    await v2(s, sam, "/v2/trip", drive(40, 55, T0));
    await v2(s, sam, "/v2/trip", trip({ leftAt: T0, etaEarly: T0 + 40 * MIN + 20, etaLate: T0 + 55 * MIN + 20 }));
    expect(push.take()).toEqual([]);
    // Slow drift still adds up to a push.
    await v2(s, sam, "/v2/trip", trip({ leftAt: T0, etaEarly: T0 + 41 * MIN, etaLate: T0 + 55 * MIN + 40 }));
    expect(push.take()).toHaveLength(1);
    // A new status line or destination goes at once, at high priority.
    await v2(s, sam, "/v2/trip", trip({ leftAt: T0, etaEarly: T0 + 41 * MIN, etaLate: T0 + 55 * MIN + 40, statusText: "5 min late" }));
    expect(push.take()[0]).toMatchObject({ priority: 10 });
    await v2(s, sam, "/v2/trip", trip({ leftAt: T0, destinationName: "Office", etaEarly: T0 + 41 * MIN, etaLate: T0 + 55 * MIN + 40, statusText: "5 min late" }));
    expect(push.take()[0]).toMatchObject({ priority: 10 });
  });

  it("tries an end once more when Apple can't be reached, so the activity isn't left behind", async () => {
    const { s, push, alex, sam, samId } = await pair();
    await startToken(s, alex);
    await v2(s, sam, "/v2/trip", drive(20, 25));
    await activityToken(s, alex, samId, T0);
    push.take();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    push.answers.set(hex("b"), { status: 503, reason: "ServiceUnavailable" });
    await v2(s, sam, "/v2/trip/arrived", {});
    vi.restoreAllMocks();
    expect(events(push)).toEqual([[hex("b"), "end"], [hex("b"), "end"]]);
  });

  it("logs updates and ends like starts, never the whole token", async () => {
    const { s, push, alex, sam, samId } = await pair();
    const token = "0123456789abcdef".repeat(4);
    push.answers.set(token, { status: 200, apnsId: "ID-9" });
    await startToken(s, alex);
    await v2(s, sam, "/v2/trip", drive(20, 25));
    await activityToken(s, alex, samId, T0, token);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await v2(s, sam, "/v2/trip", drive(21, 26, T0));
    await v2(s, sam, "/v2/trip/cancel", {});
    const lines = log.mock.calls.map((c) => c.join(" "));
    log.mockRestore();
    expect(lines).toContain("APNs update → device alex-pho token …cdef (production, priority 5): 200 apns-id=ID-9");
    expect(lines).toContain("APNs end → device alex-pho token …cdef (production, priority 10): 200 apns-id=ID-9");
    expect(lines.join("\n")).not.toContain("0123456789abcdef0123");
  });
});

describe("Running late, for trips without a train", () => {
  /** Sam sets off (window 18:20–18:25) and Alex's phone has the activity's token. */
  async function underWay(mode = "drive") {
    const p = await pair();
    await startToken(p.s, p.alex);
    await v2(p.s, p.sam, "/v2/trip", { ...drive(20, 25), mode });
    await activityToken(p.s, p.alex, p.samId, T0);
    p.push.take();
    const poll = async (minute: number) => {
      p.s.clock.t = T0 + minute * MIN;
      await pollV2Trips(p.s.env, p.s.deps);
      return p.push.take();
    };
    return { ...p, poll };
  }

  it.each(["drive", "walk", "transit"])("%s: one update at priority 5 once the window has passed, not repeated", async (mode) => {
    const { s, alex, poll } = await underWay(mode);
    expect(await poll(10)).toEqual([]);
    expect(await poll(25)).toEqual([]); // the window's last minute
    const [late, ...rest] = await poll(26);
    expect(rest).toEqual([]);
    expect(late).toMatchObject({ token: hex("b"), priority: 5 });
    expect(late.payload.aps).toMatchObject({ event: "update", "content-state": { statusText: "Running late", late: true, state: "enRoute", etaLate: T0 + 25 * MIN } });
    expect(late.payload.aps).not.toHaveProperty("alert");
    expect((await v2(s, alex, "/v2/trips")).body.trips[0]).toMatchObject({ status: "late", statusText: "Running late" });
    for (const minute of [27, 28, 40, 69]) expect(await poll(minute)).toEqual([]);
  });

  it("says so again only if a new window passes too", async () => {
    const { s, push, sam, poll } = await underWay();
    expect(await poll(26)).toHaveLength(1);
    s.clock.t = T0 + 27 * MIN;
    await v2(s, sam, "/v2/trip", drive(35, 38, T0));
    const [update] = push.take();
    expect(update.payload.aps["content-state"]).toMatchObject({ statusText: "On the way", etaLate: T0 + 38 * MIN });
    expect(update.payload.aps["content-state"]).not.toHaveProperty("late");
    expect(await poll(30)).toEqual([]);
    expect(await poll(39)).toHaveLength(1);
    expect(await poll(40)).toEqual([]);
  });

  it("says nothing after an arrival or a cancel, even one that lands during the poll", async () => {
    for (const how of ["arrived", "cancel"]) {
      const { s, push, sam, poll } = await underWay();
      await v2(s, sam, `/v2/trip/${how}`, {});
      push.take();
      expect(await poll(26)).toEqual([]);
    }
    const { s, sam, poll } = await underWay();
    const put = s.kv.put.bind(s.kv);
    s.kv.put = async (key, value, options) => {
      await put(key, value, options);
      if (key.includes(":late:")) await v2(s, sam, "/v2/trip/cancel", {});
    };
    expect((await poll(26)).map((r) => r.payload.aps.event)).toEqual(["end"]); // the cancel's own
  });

  it("stores only ids, an expiry and the window's end, and both expire by themselves", async () => {
    const { s, samId, poll } = await underWay();
    const puts: [string, string, number | undefined][] = [];
    const put = s.kv.put.bind(s.kv);
    s.kv.put = async (key, value, options) => {
      puts.push([key, value, options?.expirationTtl]);
      return put(key, value, options);
    };
    expect(s.db.rows("SELECT * FROM under_way")).toEqual([{ trip_id: expect.stringMatching(/^t_/), expires_at: T0 + 2 * 3600 }]); // 1 h 55, rounded up
    await poll(26);
    expect(puts).toEqual([[`v2:late:${samId}`, String(T0 + 25 * MIN), (240 - 26) * MIN]]);
  });
});

describe("Still here: the same window again", () => {
  it("is noted, and sent to nobody, however often it comes", async () => {
    const { s, push, alex, sam, samId } = await pair();
    await startToken(s, alex);
    await v2(s, sam, "/v2/trip", drive(40, 45));
    await activityToken(s, alex, samId, T0);
    push.take();
    for (const minute of [10, 20, 30]) {
      s.clock.t = T0 + minute * MIN;
      expect((await v2(s, sam, "/v2/trip", drive(40, 45, T0))).status).toBe(200);
      expect(push.take()).toEqual([]);
      expect((await v2(s, alex, "/v2/trips")).body.trips[0]).toMatchObject({ updatedAt: s.clock.t, status: "enRoute", window: "18:40–18:45" });
    }
  });
});

describe("A trip nobody ended", () => {
  async function underWay() {
    const p = await pair();
    await startToken(p.s, p.alex);
    await v2(p.s, p.sam, "/v2/trip", drive(20, 25));
    await activityToken(p.s, p.alex, p.samId, T0);
    p.push.take();
    const poll = async (minute: number) => {
      p.s.clock.t = T0 + minute * MIN;
      await pollV2Trips(p.s.env, p.s.deps);
      return p.push.take();
    };
    return { ...p, poll };
  }

  it("ends on the others' phones 45 minutes after its window: once, saying Trip ended, with no alert", async () => {
    const { s, alex, poll } = await underWay();
    expect(await poll(26)).toHaveLength(1); // running late
    expect(await poll(69)).toEqual([]);
    const [end, ...rest] = await poll(70);
    expect(rest).toEqual([]);
    expect(end).toMatchObject({ token: hex("b") });
    expect(end.payload.aps).toMatchObject({ event: "end", "content-state": { state: "cancelled", headline: "Trip ended" }, "dismissal-date": T0 + 75 * MIN });
    expect(end.payload.aps).not.toHaveProperty("alert");
    expect((await v2(s, alex, "/v2/trips")).body.trips[0]).toMatchObject({ status: "cancelled", statusText: "Trip ended" });
    for (const minute of [71, 72, 75, 90, 200]) expect(await poll(minute)).toEqual([]);
    expect((await v2(s, alex, "/v2/trips")).body.trips).toEqual([]);
  });

  it("still ends if the cron misses a few minutes", async () => {
    const { poll } = await underWay();
    await poll(26);
    expect((await poll(80)).map((r) => r.payload.aps.event)).toEqual(["end"]);
  });

  it("ends at its safety cap (4 hours for a short trip), however far its window has slid", async () => {
    const { s, push, sam, poll } = await underWay();
    for (let m = 20; m < 240; m += 20) {
      s.clock.t = T0 + m * MIN;
      expect((await v2(s, sam, "/v2/trip", drive(m + 20, m + 25, T0))).status).toBe(200);
    }
    push.take();
    expect(await poll(239)).toEqual([]);
    expect((await poll(240)).map((r) => r.payload.aps.event)).toEqual(["end"]);
    expect((await v2(s, sam, "/v2/trip", drive(260, 265, T0))).status).toBe(410);
  });

  it("a long drive isn't cut off at 4 hours: its cap is twice the first ETA plus an hour", async () => {
    const { s, push, alex, sam, samId } = await pair();
    await startToken(s, alex);
    await v2(s, sam, "/v2/trip", drive(290, 310)); // 5 h: the cap is 11 h
    await activityToken(s, alex, samId, T0);
    for (let m = 60; m <= 640; m += 20) {
      s.clock.t = T0 + m * MIN;
      expect((await v2(s, sam, "/v2/trip", drive(m + 20, m + 25, T0))).status).toBe(200);
    }
    push.take();
    s.clock.t = T0 + 659 * MIN;
    await pollV2Trips(s.env, s.deps);
    expect(push.take()).toEqual([]);
    s.clock.t = T0 + 660 * MIN;
    await pollV2Trips(s.env, s.deps);
    expect(push.take().map((r) => r.payload.aps.event)).toEqual(["end"]);
  });

  const extend = (s: Setup, sam: string, until: number, leftAt = T0) => v2(s, sam, "/v2/trip/extend", { leftAt, until: T0 + until * MIN });

  it("Yes, still going: stays open until then, telling the others nothing new, and an update keeps it", async () => {
    const { s, push, alex, sam, poll } = await underWay();
    expect(await poll(26)).toHaveLength(1); // running late
    expect((await extend(s, sam, 150)).status).toBe(200);
    expect(push.take()).toEqual([]);
    for (const minute of [70, 100, 149]) expect(await poll(minute)).toEqual([]);
    expect((await v2(s, alex, "/v2/trips")).body.trips[0]).toMatchObject({ status: "late", window: "18:20–18:25" });
    // An hour and more past its window, an update is still accepted, and doesn't undo the extension.
    expect((await v2(s, sam, "/v2/trip", drive(19, 24, T0))).status).toBe(200);
    push.take();
    expect((await poll(149)).map((r) => r.payload.aps.event)).not.toContain("end");
    expect((await poll(150)).map((r) => r.payload.aps.event)).toEqual(["end"]);
  });

  it("can be extended again, never shortened, and never past the cap", async () => {
    const { s, sam, poll } = await underWay();
    await poll(26);
    await extend(s, sam, 120);
    await extend(s, sam, 80);
    expect(await poll(119)).toEqual([]);
    expect((await extend(s, sam, 9999)).status).toBe(200);
    expect(await poll(239)).toEqual([]);
    expect((await poll(240)).map((r) => r.payload.aps.event)).toEqual(["end"]);
  });

  it("can't extend a trip that has ended, or another one", async () => {
    const { s, sam } = await underWay();
    expect((await extend(s, sam, 100, T0 - 60)).status).toBe(410);
    expect((await v2(s, sam, "/v2/trip/extend", { leftAt: T0, until: "later" })).status).toBe(400);
    s.clock.t = T0 + 70 * MIN;
    expect((await extend(s, sam, 100)).status).toBe(410);
    const other = await underWay();
    await v2(other.s, other.sam, "/v2/trip/arrived", {});
    expect((await extend(other.s, other.sam, 100)).status).toBe(410);
  });

  it("GHOST: never comes back when the traveller's phone recalculates the next day", async () => {
    const { s, push, alex, sam, poll } = await underWay();
    for (let m = 26; m < 120; m++) await poll(m);
    for (const minute of [71, 125, 20 * 60]) {
      s.clock.t = T0 + minute * MIN;
      expect((await v2(s, sam, "/v2/trip", drive(minute + 15, minute + 20, T0))).status).toBe(410);
    }
    expect(push.take()).toEqual([]);
    expect((await v2(s, alex, "/v2/trips")).body.trips).toEqual([]);
  });

  it("an update that lands after the arrival or cancel doesn't restart the trip", async () => {
    for (const how of ["arrived", "cancel"]) {
      const { s, push, sam } = await underWay();
      s.clock.t = T0 + 20 * MIN;
      await v2(s, sam, `/v2/trip/${how}`, {});
      push.take();
      expect((await v2(s, sam, "/v2/trip", drive(21, 24, T0))).status).toBe(410);
      expect(push.take()).toEqual([]);
    }
  });

  it("is ended when its activity's token is only reported after the expiry", async () => {
    const { s, push, alex, sam, samId } = await pair();
    await startToken(s, alex);
    await v2(s, sam, "/v2/trip", drive(20, 25));
    push.take();
    s.clock.t = T0 + 71 * MIN;
    await activityToken(s, alex, samId, T0);
    expect(push.take().map((r) => r.payload.aps.event)).toEqual(["end"]);
  });
});

describe("Who has been sent the trip (sentTo, for the traveller only)", () => {
  const seen = async (s: Setup, token: string) => (await v2(s, token, "/v2/trips")).body.trips[0];
  const go = drive(20, 25);

  it("sent: Apple accepted it for at least one of their phones", async () => {
    const { s, push, alex, sam, alexId } = await pair();
    await startToken(s, alex, hex("a"));
    await startToken(s, alex, hex("d"), { deviceId: "alex-ipad-01", env: "production" });
    push.answers.set(hex("a"), { status: 500 });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await v2(s, sam, "/v2/trip", go);
    vi.restoreAllMocks();
    expect((await seen(s, sam)).sentTo).toEqual([{ id: alexId, sent: true }]);
    expect(await seen(s, alex)).not.toHaveProperty("sentTo"); // the traveller's business only
  });

  it("not sent, and why: no phone, Live Activities off, refused by Apple, or no APNs on the server", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const reason = async (prepare: (p: Awaited<ReturnType<typeof pair>>) => unknown) => {
      const p = await pair();
      await prepare(p);
      await v2(p.s, p.sam, "/v2/trip", go);
      return (await seen(p.s, p.sam)).sentTo;
    };
    const failed = (r: string) => [{ id: expect.any(String), sent: false, reason: r }];
    expect(await reason(() => {})).toEqual(failed("noDevice"));
    expect(await reason(async ({ s, alex }) => {
      await startToken(s, alex);
      expect((await register(s, alex, { ...ALEX_PHONE, kind: "start", token: null })).status).toBe(200);
    })).toEqual(failed("off"));
    expect(await reason(async ({ s, push, alex }) => {
      await startToken(s, alex);
      push.answers.set(hex("a"), { status: 410, reason: "Unregistered" });
    })).toEqual(failed("refused"));
    expect(await reason(({ s }) => { s.deps.push = undefined; })).toEqual(failed("unavailable"));
    vi.restoreAllMocks();
  });

  it("a refusal stays a refusal, until a later try gets through", async () => {
    const { s, push, alex, sam } = await pair();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await startToken(s, alex);
    push.answers.set(hex("a"), { status: 410 });
    await v2(s, sam, "/v2/trip", go);
    s.clock.t = T0 + 2 * MIN;
    await v2(s, sam, "/v2/trip", drive(22, 27, T0));
    expect((await seen(s, sam)).sentTo[0]).toMatchObject({ sent: false, reason: "refused" });
    await startToken(s, alex, hex("e"));
    s.clock.t = T0 + 4 * MIN;
    await v2(s, sam, "/v2/trip", drive(24, 29, T0));
    vi.restoreAllMocks();
    expect((await seen(s, sam)).sentTo[0]).toMatchObject({ sent: true });
  });

  it("keeps only the outcome, and forgets it when the trip ends", async () => {
    for (const how of ["arrived", "cancel", "expired"]) {
      const { s, alex, sam, alexId } = await pair();
      await startToken(s, alex);
      await v2(s, sam, "/v2/trip", go);
      const key = [...s.kv.data.keys()].find((k) => k.includes(":sent:"))!;
      expect(s.kv.raw(key)).toEqual({ leftAt: T0, outcome: "sent" });
      expect(key.endsWith(`:${alexId}`)).toBe(true);
      expect(s.kv.ttls.get(key)).toBe(4 * 3600);
      if (how === "expired") {
        s.clock.t = T0 + 70 * MIN;
        await pollV2Trips(s.env, s.deps);
      } else await v2(s, sam, `/v2/trip/${how}`, {});
      expect(s.kv.raw(key)).toBeNull();
    }
  });

  it("someone who joins mid-trip isn't one of those it's for: not listed, not sent it, whatever phone they have", async () => {
    const { s, push, alex, sam, alexId } = await pair();
    await startToken(s, alex);
    await v2(s, sam, "/v2/trip", go);
    const { body: invite } = await v2(s, sam, "/v2/households/invites", {});
    const { token: kim } = await signIn(s, "apple-kim", "Kim");
    await v2(s, kim, "/v2/households/join", { code: invite.code });
    push.take();
    const onlyAlex = { watchers: [alexId], sentTo: [{ id: alexId, sent: true }] };
    expect(await seen(s, sam)).toMatchObject(onlyAlex);
    await startToken(s, kim, hex("c"), { deviceId: "kim-phone-1", env: "production" });
    s.clock.t = T0 + 2 * MIN;
    await v2(s, sam, "/v2/trip", drive(30, 35, T0));
    expect(push.take()).toEqual([]);
    expect(await seen(s, sam)).toMatchObject(onlyAlex);
    expect((await v2(s, kim, "/v2/trips")).body.trips).toEqual([]);
  });

  it("someone it's for with no phone yet: said at once, not saved; then sent as soon as they have one", async () => {
    const { s, push, alex, sam, alexId } = await pair();
    await v2(s, sam, "/v2/trip", go);
    s.kv.data.delete(`v2:sent:${(await seen(s, sam)).travellerId}:${alexId}`); // not known here yet
    expect((await seen(s, sam)).sentTo).toEqual([{ id: alexId, sent: false, reason: "noDevice" }]);
    expect([...s.kv.data.keys()].some((k) => k.includes(":sent:"))).toBe(false); // worked out, not saved
    await startToken(s, alex);
    expect(push.take().map((r) => r.payload.aps.event)).toEqual(["start"]);
    expect((await seen(s, sam)).sentTo).toEqual([{ id: alexId, sent: true }]);
    s.clock.t = T0 + 2 * MIN;
    await v2(s, sam, "/v2/trip", drive(30, 35, T0));
    expect(push.take()).toEqual([]); // not started again
  });

  it("answers a start only once the pushes are sent, with each watcher's result", async () => {
    const s = setup();
    const push = new FakePush();
    s.deps.push = push;
    const later: Promise<unknown>[] = [];
    s.deps.background = (task) => void later.push(task); // as in production: ctx.waitUntil
    const [alex, sam, kim] = await household(s, "Home", [["apple-alex", "Alex"], ["apple-sam", "Sam"], ["apple-kim", "Kim"]]);
    const [alexId, kimId] = await Promise.all([alex, kim].map(async (t) => (await v2(s, t, "/v2/me")).body.user.id as string));
    await startToken(s, alex);
    const { body } = await v2(s, sam, "/v2/trip", go);
    expect(push.take()).toHaveLength(1);
    expect(body.trip.sentTo).toEqual([{ id: alexId, sent: true }, { id: kimId, sent: false, reason: "noDevice" }]);
    // The same tap again (its answer got lost) says the same, and sends nothing.
    s.clock.t = T0 + 5;
    expect((await v2(s, sam, "/v2/trip", go)).body.trip).toMatchObject({ leftAt: T0, sentTo: expect.arrayContaining(body.trip.sentTo) });
    expect(push.take()).toEqual([]);
    // An update doesn't wait.
    s.clock.t = T0 + 2 * MIN;
    expect((await v2(s, sam, "/v2/trip", drive(30, 35, T0))).body.trip).not.toHaveProperty("sentTo");
    await Promise.all(later);
  });

  it("answers anyway if Apple is very slow, and saves the status when it's known", async () => {
    const { s, push, alex, sam, alexId } = await pair();
    await startToken(s, alex);
    const later: Promise<unknown>[] = [];
    s.deps.background = (task) => void later.push(task);
    let answerPush!: (r: PushResult) => void;
    const asked = new Promise<void>((sending) => {
      push.send = () => { sending(); return new Promise((resolve) => { answerPush = resolve; }); };
    });
    vi.useFakeTimers();
    try {
      const starting = v2(s, sam, "/v2/trip", go);
      await asked;
      await vi.advanceTimersByTimeAsync(START_WAIT_MS);
      const { status, body } = await starting;
      expect(status).toBe(200);
      expect(body.trip).not.toHaveProperty("sentTo");
    } finally {
      vi.useRealTimers();
    }
    expect(await seen(s, sam)).not.toHaveProperty("sentTo"); // not known yet, rather than failed
    answerPush({ status: 200 });
    await Promise.all(later);
    expect((await seen(s, sam)).sentTo).toEqual([{ id: alexId, sent: true }]);
  });

  it("is there on the next GET /v2/trips even though KV remembers a miss", async () => {
    const { s, alex, sam, alexId } = await pair();
    await startToken(s, alex);
    const misses = new Set<string>();
    const get = s.kv.get.bind(s.kv);
    vi.spyOn(MemoryKV.prototype, "get").mockImplementation(async (key) => {
      if (!key.includes(":sent:")) return get(key);
      const value = misses.has(key) ? null : await get(key);
      if (value === null) misses.add(key);
      return value;
    });
    await v2(s, sam, "/v2/trip", go);
    const mine = await seen(s, sam);
    vi.restoreAllMocks();
    expect(misses.size).toBe(0); // never read before it was written
    expect(mine.sentTo).toEqual([{ id: alexId, sent: true }]);
  });

  it("still answers with the result if saving it fails", async () => {
    const { s, alex, sam, alexId } = await pair();
    await startToken(s, alex);
    const put = s.kv.put.bind(s.kv);
    vi.spyOn(s.kv, "put").mockImplementation(async (key, value, options) => {
      if (key.includes(":sent:")) throw new Error("KV put failed");
      return put(key, value, options);
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { status, body } = await v2(s, sam, "/v2/trip", go);
    const logged = error.mock.calls.flat().join(" ");
    vi.restoreAllMocks();
    expect(status).toBe(200);
    expect(body.trip.sentTo).toEqual([{ id: alexId, sent: true }]);
    expect(logged).toContain(`sent status not saved: ${alexId} sent`);
  });

  it("logs each save: the watcher's id and the result, nothing else", async () => {
    const { s, alex, sam, alexId } = await pair();
    await startToken(s, alex);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await v2(s, sam, "/v2/trip", go);
    const lines = log.mock.calls.flat().filter((l) => String(l).startsWith("sent status"));
    vi.restoreAllMocks();
    expect(lines).toEqual([`sent status saved: ${alexId} sent`]);
  });
});

describe("Tokens Apple says are gone are deleted", () => {
  const GONE: PushResult[] = [{ status: 410, reason: "Unregistered" }, { status: 400, reason: "BadDeviceToken" }];
  const quietly = async (run: () => Promise<unknown>) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    try { await run(); } finally { vi.restoreAllMocks(); }
  };
  const holds = (s: Setup, token: string) => [...s.kv.data.values()].some((v) => v.includes(token));

  it.each(GONE)("a start token, from a trip or a test push: $status $reason", async (answer) => {
    for (const path of ["/v2/trip", "/v2/push/test"]) {
      const { s, push, alex, sam } = await pair();
      await startToken(s, alex);
      push.answers.set(hex("a"), answer);
      await quietly(() => (path === "/v2/trip" ? v2(s, sam, path, drive(20, 25)) : v2(s, alex, path, {})));
      expect(push.take()).toHaveLength(1);
      expect(holds(s, hex("a"))).toBe(false);
    }
  });

  it.each(GONE)("an activity's token, from an update or a catch-up: $status $reason", async (answer) => {
    for (const how of ["update", "catch-up"]) {
      const { s, push, alex, sam, samId } = await pair();
      await startToken(s, alex);
      await v2(s, sam, "/v2/trip", drive(20, 25));
      push.answers.set(hex("b"), answer);
      s.clock.t = T0 + 2 * MIN;
      await quietly(async () => {
        if (how === "update") await activityToken(s, alex, samId, T0);
        await v2(s, sam, "/v2/trip", drive(30, 35, T0));
        if (how === "catch-up") await activityToken(s, alex, samId, T0);
      });
      expect(push.take().at(-1)).toMatchObject({ token: hex("b") });
      expect(holds(s, hex("b"))).toBe(false);
      expect(holds(s, hex("a"))).toBe(true); // the start token is fine
    }
  });

  it("but not for other failures", async () => {
    const { s, push, alex, sam } = await pair();
    await startToken(s, alex);
    push.answers.set(hex("a"), { status: 400, reason: "BadExpirationDate" });
    await quietly(() => v2(s, sam, "/v2/trip", drive(20, 25)));
    expect(holds(s, hex("a"))).toBe(true);
  });
});
