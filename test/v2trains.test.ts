import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import cancelledJson from "../fixtures/rtt/cancelled.json";
import delayedJson from "../fixtures/rtt/delayed.json";
import onTimeJson from "../fixtures/rtt/on-time.json";
import overdueJson from "../fixtures/rtt/overdue.json";
import partCancelledJson from "../fixtures/rtt/part-cancelled.json";
import platformJson from "../fixtures/rtt/platform-change.json";
import { everyMinute } from "../src/index";
import { RttClient } from "../src/rtt";
import type { PushRequest } from "../src/v2/apns";
import { REPLAYS, replayBody, type ReplayFixture } from "../src/v2/replay";
import { MAX_SERVICES_PER_POLL, pollV2Trips } from "../src/v2/tripCron";
import { parseBoard, parseCalls, parseRide, parseStations } from "../src/v2/trainParse";
import { liveTrainWindow, rideState, rideStatusText } from "../src/v2/trainRide";
import { MemoryKV, setup } from "./helpers";
import { household, v2, type Setup } from "./v2helpers";

const MIN = 60;
/** The fixtures' midday: Millbrook Road 12:06 → Eastmere 12:30. */
const NOON = Date.parse("2026-01-05T12:00:00Z") / 1000;
const at = (m: number) => NOON + m * MIN;
/** The fixture's answer at a train minute. */
const frame = (f: ReplayFixture, minute: number) => f.frames.filter((x) => x.minute <= minute).pop()!.body;
const ride = (f: ReplayFixture, minute: number) => parseRide(frame(f, minute), "ZMB", "ZEM")!;
const TRAIN = { serviceId: "X10002", runDate: "2026-01-05", fromCrs: "ZMB", toCrs: "ZEM" };

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("following a ride (fixtures/rtt)", () => {
  it("on time: waiting, on the way, arrived", () => {
    expect(ride(onTimeJson, 0)).toMatchObject({ toName: "Eastmere", departed: false, arrived: false, expectedArrival: at(30), platform: "3", cancelledText: null });
    expect(ride(onTimeJson, 15)).toMatchObject({ departed: true, arrived: false });
    expect(ride(onTimeJson, 30)).toMatchObject({ arrived: true, expectedArrival: at(30) });
  });
  it("delayed: the expected arrival moves out, and back in", () => {
    expect([4, 12, 20, 34, 39].map((m) => (ride(delayedJson, m).expectedArrival - at(30)) / MIN)).toEqual([2, 5, 12, 9, 9]);
    expect(ride(delayedJson, 39).arrived).toBe(true);
  });
  it("platform change: the actual platform beats the planned one, as text or a number", () => {
    expect(ride(platformJson, 15).platform).toBe("3");
    expect(ride(platformJson, 18).platform).toBe("5");
    const body = structuredClone(frame(platformJson, 0)) as any;
    body.service.locations[3].locationMetadata.platform = { planned: 7 };
    expect(parseRide(body, "ZMB", "ZEM")!.platform).toBe("7");
  });
  it("cancelled, and cut short before my station", () => {
    expect(ride(cancelledJson, 4).cancelledText).toBeNull();
    expect(ride(cancelledJson, 9).cancelledText).toBe("Cancelled");
    expect(ride(partCancelledJson, 18).cancelledText).toBe("Train now ends at Weston Junction");
    // Someone getting off before the cut isn't affected.
    expect(parseRide(frame(partCancelledJson, 18), "ZMB", "ZWJ")!.cancelledText).toBeNull();
  });
  it("skips my station but carries on; or drops the station I'm waiting at", () => {
    const body = structuredClone(frame(onTimeJson, 0)) as any;
    body.service.locations[2].temporalData.displayAs = "CANCELLED";
    expect(parseRide(body, "ZMB", "ZWJ")!.cancelledText).toBe("Not stopping at Weston Junction");
    const late = structuredClone(frame(onTimeJson, 0)) as any;
    late.service.locations[0].temporalData.displayAs = "CANCELLED";
    expect(parseRide(late, "ZMB", "ZEM")!.cancelledText).toBe("Not stopping at Millbrook Road");
  });
  it("carries the last known lateness forward when there's no forecast at my station", () => {
    const body = structuredClone(frame(delayedJson, 20)) as any;
    delete body.service.locations[3].temporalData.arrival.realtimeForecast;
    expect(parseRide(body, "ZMB", "ZEM")!.expectedArrival).toBe(at(35)); // last report: 5 late
  });
  it("is null for a train that doesn't call at both, in order", () => {
    expect(parseRide(frame(onTimeJson, 0), "ZEM", "ZMB")).toBeNull();
    expect(parseRide(frame(onTimeJson, 0), "ZMB", "ZQQ")).toBeNull();
    expect(parseRide({}, "ZMB", "ZEM")).toBeNull();
  });
});

describe("the live window and its wording", () => {
  const window = (exp: number, delay: number, leg = 0) => {
    const w = liveTrainWindow(at(exp), delay * MIN, leg * MIN);
    return [(w.etaEarly - NOON) / MIN, (w.etaLate - NOON) / MIN];
  };
  it("starts at the expected arrival; the margin grows with the delay, up to 10 minutes", () => {
    expect(window(30, 0)).toEqual([30, 32]);
    expect(window(35, 5)).toEqual([35, 38]);
    expect(window(50, 20)).toEqual([50, 56]);
    expect(window(150, 120)).toEqual([150, 160]);
    expect(window(28, -2)).toEqual([28, 30]); // early
  });
  it("moves both ends by the final leg", () => {
    expect(window(30, 0, 10)).toEqual([40, 42]);
  });
  it("says it plainly", () => {
    expect(rideStatusText(0, null)).toBe("On time");
    expect(rideStatusText(5, null)).toBe("5 min late");
    expect(rideStatusText(-1, "3")).toBe("On time · Platform 3");
    expect(rideStatusText(5, "3")).toBe("5 min late · Platform 3");
  });
  it("arrives with the train, or carries on to the final leg", () => {
    expect(rideState(ride(delayedJson, 39), 0, at(40))).toMatchObject({ status: "arrived", arrivedAt: at(39) });
    expect(rideState(ride(delayedJson, 39), 600, at(40))).toMatchObject({
      status: "enRoute", offTrain: true, statusText: "Train in at Eastmere", etaEarly: at(49), etaLate: at(51),
    });
  });
  it("counts a train that left as in, if its arrival is never reported", () => {
    expect(rideState(ride(onTimeJson, 22), 0, at(40)).status).toBe("enRoute");
    expect(rideState(ride(onTimeJson, 22), 0, at(41)).status).toBe("arrived");
    expect(rideState(ride(onTimeJson, 0), 0, at(41)).status).toBe("enRoute"); // never left
  });
});

describe("station lists, boards and calling points", () => {
  it("keeps one National Rail station per code", () => {
    const stops = [
      { namespace: "gb-nr", description: "Millbrook Road", shortCode: "ZMB" },
      { namespace: "gb-nr", description: "Eastmere", shortCode: "ZEM" },
      { namespace: "gb-nr", description: "Eastmere (Bus)", shortCode: "ZEM" },
      { namespace: "tram", description: "Town Hall", shortCode: "ZTH" },
      { namespace: "gb-nr", description: "A depot", shortCode: "ABCDE" },
    ];
    expect(parseStations({ stops })).toEqual([{ crs: "ZEM", name: "Eastmere" }, { crs: "ZMB", name: "Millbrook Road" }]);
  });

  const iso = (m: number) => new Date(at(m) * 1000).toISOString();
  const row = (identity: string, dep: Record<string, unknown>, o: { displayAs?: string; modeType?: string } = {}) => ({
    scheduleMetadata: { identity, departureDate: "2026-01-05", modeType: o.modeType ?? "TRAIN", inPassengerService: true },
    temporalData: { departure: dep, displayAs: o.displayAs ?? "CALL" },
    locationMetadata: { platform: { planned: "2" } },
    destination: [{ location: { description: "Eastmere" } }],
  });
  it("lists trains still to leave: late ones stay, departed ones go, cancelled ones are marked", () => {
    const board = parseBoard({ services: [
      row("GONE", { scheduleAdvertised: iso(-5), realtimeActual: iso(-4) }),
      row("LATE", { scheduleAdvertised: iso(-10), realtimeForecast: iso(5) }),
      row("NEXT", { scheduleAdvertised: iso(3) }),
      row("CANC", { scheduleAdvertised: iso(8), isCancelled: true }, { displayAs: "CANCELLED" }),
      row("BUS", { scheduleAdvertised: iso(9) }, { modeType: "REPLACEMENT_BUS" }),
      row("PASS", { scheduleAdvertised: iso(9) }, { displayAs: "PASS" }),
      row("ENDS", { scheduleAdvertised: iso(9) }, { displayAs: "TERMINATES" }),
    ] }, NOON);
    expect(board.map((t) => [t.serviceId, t.statusText, t.cancelled])).toEqual([
      ["NEXT", "On time", false], ["LATE", "Exp 12:05", false], ["CANC", "Cancelled", true],
    ]);
    expect(board[0]).toEqual({
      serviceId: "NEXT", runDate: "2026-01-05", destination: "Eastmere", scheduled: at(3), expected: at(3),
      platform: "2", cancelled: false, statusText: "On time",
    });
  });
  it("lists the stops after the boarding station", () => {
    expect(parseCalls(frame(partCancelledJson, 18), "ZHV")!.map((c) => [c.crs, c.cancelled])).toEqual([["ZWJ", false], ["ZEM", true]]);
    expect(parseCalls(frame(onTimeJson, 0), "ZQQ")).toBeNull();
  });
});

describe("the Realtime Trains client: caching and backing off", () => {
  function client(answers: Response[], kv = new MemoryKV(), clock = { t: NOON }) {
    const urls: URL[] = [];
    const make = () => new RttClient({
      token: "secret", kv, now: () => clock.t,
      fetch: async (u) => { urls.push(new URL(u)); return answers.shift() ?? Response.json({ services: [] }); },
    });
    return { rtt: make(), make, urls, clock };
  }
  it("caches a board for 60 s, and asks from half an hour back for late trains", async () => {
    const { rtt, urls, clock } = client([]);
    await rtt.board("ZMB");
    clock.t += 59;
    await rtt.board("ZMB");
    expect(urls).toHaveLength(1);
    expect(Object.fromEntries(urls[0].searchParams)).toEqual({ code: "ZMB", timeFrom: "2026-01-05T11:30:00Z", timeWindow: "150" });
    clock.t += 1;
    await rtt.board("ZMB");
    expect(urls).toHaveLength(2);
  });
  it("stops asking for Retry-After seconds on a 429, in every isolate", async () => {
    const { rtt, make, urls, clock } = client([new Response("", { status: 429, headers: { "retry-after": "300" } })]);
    await expect(rtt.board("ZMB")).rejects.toThrow("429");
    clock.t += 299;
    await expect(rtt.service("X1", "2026-01-05")).rejects.toThrow("429");
    await expect(make().board("ZEM")).rejects.toThrow("429"); // a new isolate reads the pause from KV
    expect(urls).toHaveLength(1);
    clock.t += 1;
    await rtt.board("ZMB");
    expect(urls).toHaveLength(2);
  });
});

/** Alex (watching, with a phone) and Sam (travelling), at the fixtures' midday. */
async function pair(env = {}) {
  const s = setup(env);
  s.clock.t = NOON;
  const sent: PushRequest[] = [];
  s.deps.push = { send: async (r) => { sent.push(r); return { status: 200 }; } };
  const [alex, sam] = await household(s, "Home", [["apple-alex", "Alex"], ["apple-sam", "Sam"]]);
  const samId = (await v2(s, sam, "/v2/me")).body.user.id as string;
  const register = (o: object) => v2(s, alex, "/v2/push/register", { deviceId: "alex-phone-1", env: "production", ...o });
  await register({ kind: "start", token: "a".repeat(64) });
  const phoneReportsToken = async () =>
    register({ kind: "activity", token: "b".repeat(64), travellerId: samId, leftAt: (await seen()).leftAt });
  const seen = async () => (await v2(s, alex, "/v2/trips")).body.trips[0];
  const take = () => sent.splice(0).map((r) => ({ priority: r.priority, ...(r.payload.aps as any) }));
  return { s, alex, sam, samId, sent, seen, take, phoneReportsToken };
}
const service = (s: Setup, f: ReplayFixture, minute: number, id = TRAIN.serviceId) => {
  s.clock.t = at(minute);
  s.rail.services.set(`${id}:2026-01-05`, frame(f, minute));
};
const start = (s: Setup, token: string, o: object = {}) =>
  v2(s, token, "/v2/trip", { destinationName: "Eastmere", mode: "train", train: TRAIN, start: true, ...o });

describe("a train trip, from start to arrival", () => {
  it("follows the delay with nothing sent by the phone, then arrives with the train", async () => {
    const { s, sam, seen, take, phoneReportsToken } = await pair();
    service(s, delayedJson, 0);
    const { status, body } = await start(s, sam);
    expect(status).toBe(200);
    expect(body.trip).toMatchObject({ mode: "train", window: "12:30–12:32", statusText: "On time · Platform 3", status: "enRoute" });
    expect(take()[0]).toMatchObject({ event: "start", "content-state": { statusText: "On time · Platform 3" } });
    await phoneReportsToken();

    const poll = async (minute: number) => {
      service(s, delayedJson, minute);
      await pollV2Trips(s.env, s.deps);
      return take();
    };
    expect(await poll(1)).toEqual([]); // nothing changed: no push
    expect(await poll(4)).toMatchObject([{ event: "update", priority: 5, "content-state": { statusText: "2 min late · Platform 3" } }]);
    const [late] = await poll(12);
    expect(late).toMatchObject({ event: "update", priority: 10, "content-state": { late: true, statusText: "5 min late · Platform 3", etaEarly: at(35), etaLate: at(38) } });
    expect(await seen()).toMatchObject({ status: "late", window: "12:35–12:38" });
    await poll(20);
    expect(await seen()).toMatchObject({ window: "12:42–12:47", statusText: "12 min late · Platform 3" });
    await poll(34);
    const [end] = await poll(39);
    expect(end).not.toHaveProperty("alert");
    expect(end).toMatchObject({ event: "end", "dismissal-date": at(44), "content-state": { state: "arrived", statusText: "Arrived 12:39" } });
    expect(await poll(40)).toEqual([]);
  });

  it("past its window with no arrival: one Running late update at priority 5, not repeated unless the window changes", async () => {
    const { s, sam, seen, take, phoneReportsToken } = await pair();
    service(s, overdueJson, 0);
    await start(s, sam);
    await phoneReportsToken();
    take();
    const poll = async (minute: number, f: ReplayFixture = overdueJson) => {
      service(s, f, minute);
      await pollV2Trips(s.env, s.deps);
      return take();
    };
    expect(await poll(32)).toEqual([]); // the window's last minute
    const told = await poll(33);
    expect(told).toMatchObject([{ event: "update", priority: 5, "content-state": { statusText: "Running late", late: true, etaLate: at(32) } }]);
    expect(told[0]).not.toHaveProperty("alert");
    expect(await seen()).toMatchObject({ status: "late", statusText: "Running late", window: "12:30–12:32" });
    expect(await poll(34)).toEqual([]);
    expect(await poll(35)).toEqual([]);
    // A new window is news as usual, and gets its own "Running late" if that passes too.
    expect(await poll(36, delayedJson)).toMatchObject([{ "content-state": { statusText: "9 min late · Platform 3", etaEarly: at(39) } }]);
    const late = (await seen()).etaLate;
    s.rail.services.clear(); // and Realtime Trains has nothing more to say
    s.clock.t = late + 1;
    await pollV2Trips(s.env, s.deps);
    expect(take()).toMatchObject([{ event: "update", priority: 5, "content-state": { statusText: "Running late", late: true } }]);
    s.clock.t = late + MIN;
    await pollV2Trips(s.env, s.deps);
    expect(take()).toEqual([]);
  });

  it("says Running late once on the final leg too, and when Realtime Trains can't be reached", async () => {
    const { s, sam, take, phoneReportsToken } = await pair();
    service(s, onTimeJson, 0);
    await start(s, sam, { lastLegSeconds: 600 });
    await phoneReportsToken();
    service(s, onTimeJson, 30);
    await pollV2Trips(s.env, s.deps); // "Train in at Eastmere", window to 12:42
    take();
    for (const [minute, sent] of [[42, 0], [43, 1], [44, 0]]) {
      s.clock.t = at(minute);
      await pollV2Trips(s.env, s.deps);
      expect(take()).toHaveLength(sent);
    }

    const other = await pair();
    service(other.s, onTimeJson, 0);
    await start(other.s, other.sam);
    await other.phoneReportsToken();
    other.take();
    other.s.rail.fail = 429;
    for (const [minute, sent] of [[33, 1], [34, 0]]) {
      other.s.clock.t = at(minute);
      await pollV2Trips(other.s.env, other.s.deps);
      expect(other.take()).toHaveLength(sent);
    }
  });

  it("sends a platform change at high priority", async () => {
    const { s, sam, take, phoneReportsToken } = await pair();
    service(s, platformJson, 0);
    await start(s, sam);
    await phoneReportsToken();
    take();
    service(s, platformJson, 18);
    await pollV2Trips(s.env, s.deps);
    expect(take()).toMatchObject([{ event: "update", priority: 10, "content-state": { statusText: "On time · Platform 5" } }]);
  });

  it("ends with a clear message when cancelled or cut short, with an alert, left on the Lock Screen for 5 minutes", async () => {
    for (const [f, minute, text, headline, title, body] of [
      [cancelledJson, 9, "Cancelled", "Train cancelled", "Sam's train is cancelled", "The trip to Eastmere has ended."],
      [partCancelledJson, 18, "Train now ends at Weston Junction", "Train changed", "Sam's train has changed", "Train now ends at Weston Junction. The trip to Eastmere has ended."],
    ] as const) {
      const { s, sam, seen, take, phoneReportsToken } = await pair();
      service(s, f, 0);
      await start(s, sam);
      await phoneReportsToken();
      take();
      service(s, f, minute);
      await pollV2Trips(s.env, s.deps);
      expect(take()).toMatchObject([{ event: "end", priority: 10, alert: { title, body, sound: "default" }, "dismissal-date": at(minute + 5), "content-state": { state: "cancelled", headline, statusText: "Trip ended" } }]);
      expect(await seen()).toMatchObject({ status: "cancelled", statusText: text, window: null });
    }
  });

  it("clears a cancelled train still on the Lock Screen when the traveller sets off again", async () => {
    const { s, sam, alex, samId, sent, take, phoneReportsToken } = await pair();
    service(s, cancelledJson, 0);
    await start(s, sam);
    await phoneReportsToken();
    service(s, cancelledJson, 9);
    await pollV2Trips(s.env, s.deps);
    take();
    // The app reporting the same token again doesn't repeat the alert.
    await v2(s, alex, "/v2/push/register", { deviceId: "alex-phone-1", env: "production", kind: "activity", token: "b".repeat(64), travellerId: samId, leftAt: NOON });
    expect(take()).toEqual([]);

    service(s, onTimeJson, 0, "X10001");
    s.clock.t = at(11);
    expect((await start(s, sam, { train: { ...TRAIN, serviceId: "X10001" } })).status).toBe(200);
    expect(sent.map((r) => r.token[0])).toEqual(["b", "a"]); // the old activity, then the start token
    const [end, begin, ...rest] = take();
    expect(rest).toEqual([]);
    expect(end).toMatchObject({ event: "end", "dismissal-date": at(11) - 1 });
    expect(end).not.toHaveProperty("alert");
    expect(begin).toMatchObject({ event: "start", attributes: { leftAt: at(11) } });
  });

  it("with a final leg: adds it, stops asking once the train is in, and the phone says when it's home", async () => {
    const { s, sam, seen } = await pair();
    service(s, onTimeJson, 0);
    await start(s, sam, { destinationName: "Home", lastLegSeconds: 600 });
    expect(await seen()).toMatchObject({ destinationName: "Home", window: "12:40–12:42" });
    service(s, onTimeJson, 30);
    await pollV2Trips(s.env, s.deps);
    expect(await seen()).toMatchObject({ status: "enRoute", statusText: "Train in at Eastmere", window: "12:40–12:42" });
    s.rail.asked = [];
    s.clock.t = at(35);
    await pollV2Trips(s.env, s.deps);
    expect(s.rail.asked).toEqual([]);
    await v2(s, sam, "/v2/trip/arrived", {});
    expect((await seen()).status).toBe("arrived");
  });

  it("a train the cron ends is marked as over first, or left for the next minute if it can't be", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [f, minute, how] of [[cancelledJson, 9, "cancelled"], [delayedJson, 39, "arrived"]] as [ReplayFixture, number, string][]) {
      const { s, sam, samId, seen, take, phoneReportsToken } = await pair();
      service(s, f, 0);
      await start(s, sam);
      await phoneReportsToken();
      take();
      const { id, leftAt } = s.kv.raw(`v2:trip:${samId}`);
      service(s, f, minute);
      const prepare = s.db.prepare.bind(s.db);
      s.db.prepare = (sql) => { if (sql.includes("INTO ended_trips")) s.db.down = true; return prepare(sql); };
      await pollV2Trips(s.env, s.deps);
      expect(take()).toEqual([]);
      s.db.prepare = prepare;
      s.db.down = false;
      expect((await seen()).status).not.toBe(how);
      await pollV2Trips(s.env, s.deps);
      expect(take().map((p) => p.event)).toEqual(["end"]);
      expect((await seen()).status).toBe(how);
      expect(s.db.rows("SELECT trip_id FROM ended_trips")).toEqual([{ trip_id: id }]);
      expect(s.db.rows("SELECT * FROM under_way")).toEqual([]);
      s.kv.data.delete(`v2:train:${samId}`); // a KV location that hasn't seen how it ended
      const update = { destinationName: "Eastmere", mode: "drive", leftAt, etaEarly: at(60), etaLate: at(65) };
      expect((await v2(s, sam, "/v2/trip", update)).status).toBe(410);
      expect(await seen()).toBeUndefined();
    }
  });

  it("a poll never brings back a trip cancelled while Realtime Trains was answering", async () => {
    const { s, sam, seen, take, phoneReportsToken } = await pair();
    service(s, delayedJson, 0);
    await start(s, sam);
    await phoneReportsToken();
    service(s, delayedJson, 12);
    const ask = s.rail.service.bind(s.rail);
    s.rail.service = async (id, date) => {
      const body = await ask(id, date);
      await v2(s, sam, "/v2/trip/cancel", {});
      return body;
    };
    take();
    await pollV2Trips(s.env, s.deps);
    expect(take().map((p) => p.event)).toEqual(["end"]); // the cancel's own
    expect((await seen()).status).toBe("cancelled");
    s.rail.asked = [];
    await pollV2Trips(s.env, s.deps);
    expect(s.rail.asked).toEqual([]);
  });

  it("times out a trip nobody finished", async () => {
    const { s, sam, take, phoneReportsToken } = await pair();
    service(s, onTimeJson, 0);
    await start(s, sam, { lastLegSeconds: 600 });
    await phoneReportsToken();
    take();
    s.clock.t = at(42 + 45);
    await pollV2Trips(s.env, s.deps);
    const pushes = take();
    expect(pushes).toMatchObject([{ event: "end", "content-state": { headline: "Trip ended" } }]);
    expect(pushes[0]).not.toHaveProperty("alert");
  });

  it("Yes, still going keeps a train trip's last leg open, without storing live train data in the trip", async () => {
    const { s, sam, take, phoneReportsToken } = await pair();
    service(s, onTimeJson, 0);
    await start(s, sam, { lastLegSeconds: 600, start: true });
    await phoneReportsToken();
    s.clock.t = at(43);
    await pollV2Trips(s.env, s.deps);
    take();
    expect((await v2(s, sam, "/v2/trip/extend", { leftAt: NOON, until: at(200) })).status).toBe(200);
    const stored = s.kv.raw([...s.kv.data.keys()].find((k) => k.includes(":trip:"))!);
    expect(stored).toMatchObject({ extendedUntil: at(200) });
    expect(stored).not.toHaveProperty("lateToldFor");
    s.clock.t = at(199);
    await pollV2Trips(s.env, s.deps);
    expect(take().map((p) => p.event)).not.toContain("end");
    s.clock.t = at(200);
    await pollV2Trips(s.env, s.deps);
    expect(take().map((p) => p.event)).toEqual(["end"]);
  });

  it("says why a train can't be followed", async () => {
    const { s, sam } = await pair();
    expect((await start(s, sam)).status).toBe(404);
    service(s, cancelledJson, 9);
    expect(await start(s, sam)).toMatchObject({ status: 409, body: { error: "You can't follow that train. Cancelled." } });
    service(s, onTimeJson, 30);
    expect((await start(s, sam)).status).toBe(409);
    service(s, onTimeJson, 0);
    expect((await start(s, sam, { train: { ...TRAIN, toCrs: "ZQQ" } })).status).toBe(400);
    expect((await start(s, sam, { train: { ...TRAIN, serviceId: "replay:delayed:1" } })).status).toBe(400);
    expect((await start(s, sam, { lastLegSeconds: 9999 })).status).toBe(400);
    s.rail.fail = 429;
    expect((await start(s, sam)).status).toBe(503);
  });
});

describe("polling stays inside the Realtime Trains limits", () => {
  it("asks once per service, however many people are on it or watching", async () => {
    const s = setup();
    s.clock.t = NOON;
    const home = await household(s, "Home", [["a1", "Alex"], ["a2", "Sam"], ["a3", "Kim"]]);
    const other = await household(s, "Elsewhere", [["b1", "Zed"]]);
    service(s, delayedJson, 0);
    for (const t of [...home, ...other]) expect((await start(s, t)).status).toBe(200);
    s.rail.asked = [];
    service(s, delayedJson, 12);
    await pollV2Trips(s.env, s.deps);
    expect(s.rail.asked).toEqual(["X10002:2026-01-05"]);
    const trips = (await v2(s, home[0], "/v2/trips")).body.trips;
    expect(trips.map((t: any) => t.window)).toEqual(Array(3).fill("12:35–12:38"));
  });

  it("takes turns above the cap, and stops at the first 429", async () => {
    const s = setup();
    s.clock.t = NOON;
    const n = MAX_SERVICES_PER_POLL + 3;
    for (let i = 0; i < n; i++) {
      const [t] = await household(s, `H${i}`, [[`p${i}`, "Alex"]]);
      service(s, onTimeJson, 0, `S${i}`);
      await start(s, t, { train: { ...TRAIN, serviceId: `S${i}` } });
    }
    s.rail.asked = [];
    await pollV2Trips(s.env, s.deps);
    expect(s.rail.asked).toHaveLength(MAX_SERVICES_PER_POLL);
    s.clock.t += MIN;
    await pollV2Trips(s.env, s.deps);
    expect(new Set(s.rail.asked).size).toBe(n);
    s.rail.asked = [];
    s.rail.fail = 429;
    await pollV2Trips(s.env, s.deps);
    expect(s.rail.asked).toHaveLength(1);
  });

  it("needs a session for every look-up, and limits each person", async () => {
    const { s, alex } = await pair({ TRAIN_LIMITER: { limit: async () => ({ success: false }) } });
    for (const path of ["/v2/trains/stations", "/v2/trains/departures?from=ZMB", "/v2/trains/calls?serviceId=X1&runDate=2026-01-05&from=ZMB"]) {
      expect((await v2(s, "kt2_nope", path)).status).toBe(401);
      expect((await v2(s, alex, path)).status).toBe(429);
    }
    expect(s.rail.asked).toEqual([]);
  });

  it("answers the picker: stations (kept), departures, calls", async () => {
    const { s, alex } = await pair();
    s.rail.stopsBody = { stops: [{ namespace: "gb-nr", description: "Eastmere", shortCode: "ZEM" }] };
    for (let i = 0; i < 2; i++) expect((await v2(s, alex, "/v2/trains/stations")).body).toEqual({ stations: [{ crs: "ZEM", name: "Eastmere" }] });
    expect(s.rail.asked).toEqual(["stops"]);
    expect((await v2(s, alex, "/v2/trains/departures?from=zmb")).body).toEqual({ departures: [] });
    expect((await v2(s, alex, "/v2/trains/departures?from=ZZ")).status).toBe(400);
    service(s, onTimeJson, 0);
    const calls = await v2(s, alex, "/v2/trains/calls?serviceId=X10002&runDate=2026-01-05&from=ZMB");
    expect(calls.body.calls.map((c: any) => c.name)).toEqual(["Harlow Vale", "Weston Junction", "Eastmere"]);
  });
});

describe("replay mode (testing only)", () => {
  const replay = (s: Setup, token: string, scenario: string) => v2(s, token, "/v2/debug/replay", { scenario });

  it("is off by default, for starting and for following", async () => {
    const { s, sam, seen } = await pair();
    expect((await replay(s, sam, "delayed")).status).toBe(404);
    s.env.TRAIN_REPLAY = "true";
    expect((await replay(s, sam, "delayed")).status).toBe(200);
    s.env.TRAIN_REPLAY = "false";
    s.clock.t = NOON + 120;
    await pollV2Trips(s.env, s.deps);
    expect((await seen()).statusText).toBe("On time · Platform 3");
    expect((await replay(s, "kt2_nope", "delayed")).status).toBe(401);
  });

  it("moves the fixture's times to now and runs 6 times faster", () => {
    const startedAt = NOON + 86400 * 100 + 15;
    const r = { scenario: "delayed", startedAt };
    const early = parseRide(replayBody(r, startedAt), "ZMB", "ZEM")!;
    expect(early.scheduledArrival).toBe(startedAt - 15 + 30 * MIN);
    expect(early.expectedArrival).toBe(early.scheduledArrival);
    // 2 real minutes = 12 train minutes: 5 minutes late.
    expect(parseRide(replayBody(r, startedAt + 120), "ZMB", "ZEM")!.expectedArrival).toBe(early.scheduledArrival + 5 * MIN);
  });

  const expected: Record<string, string[]> = {
    "on-time": ["Arrived 12:30"],
    delayed: ["2 min late · Platform 3", "5 min late · Platform 3", "12 min late · Platform 3", "9 min late · Platform 3", "Arrived 12:39"],
    "platform-change": ["On time · Platform 5", "Arrived 12:30"],
    cancelled: ["4 min late · Platform 3", "Trip ended"],
    "part-cancelled": ["3 min late · Platform 3", "Trip ended"],
    overdue: ["Running late", "Arrived 12:37"],
  };
  it.each(Object.keys(REPLAYS))("plays %s through a real trip in under 7 minutes, asking Realtime Trains nothing", async (scenario) => {
    const { s, sam, seen, take, phoneReportsToken } = await pair({ TRAIN_REPLAY: "true" });
    expect((await replay(s, sam, scenario)).status).toBe(200);
    expect(take()).toHaveLength(1); // the start
    await phoneReportsToken();
    expect((await replay(s, sam, scenario)).status).toBe(409); // one at a time
    const pushes: any[] = [];
    for (let minute = 1; minute < 7; minute++) {
      s.clock.t = NOON + minute * 60;
      await everyMinute(s.env, s.deps, async (ms) => { s.clock.t += ms / 1000; });
      pushes.push(...take());
    }
    expect(pushes.map((p) => p["content-state"].statusText)).toEqual(expected[scenario]);
    expect(pushes.map((p) => p.event)).toEqual([...Array(pushes.length - 1).fill("update"), "end"]);
    expect(s.rail.asked).toEqual([]);
    expect(["arrived", "cancelled"]).toContain((await seen())?.status ?? "arrived");
  });
});
