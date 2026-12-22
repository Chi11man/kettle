import { describe, expect, it } from "vitest";
import { pollTrains } from "../src/cron";
import type { TrainProgress } from "../src/rail";
import { basic, bearer, driveHome, HOME, location, post, setup, T0 } from "./helpers";

const MIN = 60;
const STATION = { lat: HOME.lat + 0.01, lon: HOME.lon }; // ~1.1 km from home

const trainTrip = (overrides: Record<string, unknown> = {}) =>
  driveHome({
    mode: "train",
    travelSeconds: 3600,
    train: { serviceId: "W12345", runDate: "2026-12-20", fromCrs: "PAD", toCrs: "RDG" },
    lastLegMode: "walk",
    ...overrides,
  });

/** The 18:12 Paddington → Reading, due 18:44. */
const onTime = (o: Partial<TrainProgress> = {}): TrainProgress => ({
  toName: "Reading",
  scheduledDeparture: T0 + 12 * MIN,
  expectedDeparture: T0 + 12 * MIN,
  departed: false,
  scheduledArrival: T0 + 44 * MIN,
  expectedArrival: T0 + 44 * MIN,
  arrived: false,
  cancelled: false,
  ...o,
});

async function startedTrain() {
  const s = setup();
  s.rail.progressValue = onTime();
  s.places.station = STATION;
  s.engine.answer = 12 * MIN; // station → home walk
  const res = await s.call("/trip", post(trainTrip()));
  const body = await res.json();
  s.engine.calls.length = 0;
  const statusTrip = async () => (await (await s.call("/status")).json()).trips[0];
  const poll = () => pollTrains(s.env, s.deps);
  return { ...s, res, body, statusTrip, poll };
}

describe("GET /trains", () => {
  it("returns the options for Choose from List", async () => {
    const { call, rail } = setup();
    rail.options = [{ label: "18:12 → 18:44 · Plat 9 · On time", serviceId: "W1", runDate: "2026-12-20", fromCrs: "PAD", toCrs: "RDG" }];
    const res = await call("/trains?from=pad&to=RDG", { headers: bearer() });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(rail.options);
  });
  it("needs the token (protects the RTT quota) and valid CRS codes", async () => {
    const { call } = setup();
    expect((await call("/trains?from=PAD&to=RDG")).status).toBe(401);
    expect((await call("/trains?from=WA&to=RDG", { headers: bearer() })).status).toBe(400);
    expect((await call("/trains?from=PAD&to=PAD", { headers: bearer() })).status).toBe(400);
    expect((await call("/trains?to=RDG", { headers: bearer() })).status).toBe(400);
  });
  it("says so when RTT is down or not configured", async () => {
    const { call, rail } = setup();
    rail.fail = 500;
    expect((await call("/trains?from=PAD&to=RDG", { headers: bearer() })).status).toBe(502);
    rail.fail = 503;
    expect((await (await call("/trains?from=PAD&to=RDG", { headers: bearer() })).json()).error).toBe("Train data not configured");
  });
});

describe("starting a train trip", () => {
  it("uses the live train plus a last-leg estimate from the destination station", async () => {
    const { res, body, places, kv } = await startedTrain();
    expect(res.status).toBe(200);
    expect(places.names).toEqual(["Reading"]);
    // arrive = 18:44 + 12 min walk = 18:56 → 18:55–18:59 (3 min floor; 20% of 12 = 2.4)
    expect(body.window).toBe("18:55–18:59");
    expect(body.message).toBe("Heading home 🚆 Home between 18:55 and 18:59");
    expect(body.trip.statusText).toBe("18:12 train · on time");
    expect(kv.raw("trip:sam").lastLegSeconds).toBe(12 * MIN);
  });

  it("asks the ETA engine for the last leg from the station, in the last-leg mode", async () => {
    const s = setup();
    s.rail.progressValue = onTime();
    s.places.station = STATION;
    s.engine.answer = 6 * MIN;
    await s.call("/trip", post(trainTrip({ lastLegMode: "drive" })));
    expect(s.engine.calls[0]).toMatchObject({ origin: STATION, destination: HOME, mode: "drive" });
  });

  it("falls back to a 10 min last leg when the station can't be found", async () => {
    const s = setup();
    s.rail.progressValue = onTime();
    const body = await (await s.call("/trip", post(trainTrip()))).json();
    expect(body.window).toBe("18:53–18:57"); // 18:44 + 10 = 18:54
  });

  it("rejects a train that doesn't call at both stations", async () => {
    const s = setup();
    s.rail.progressValue = null;
    const res = await s.call("/trip", post(trainTrip()));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("That train doesn't call at PAD then RDG on 2026-12-20");
  });

  it("still starts with the Shortcut's estimate if RTT is down, and cron catches up", async () => {
    const s = setup();
    s.rail.fail = 500;
    const body = await (await s.call("/trip", post(trainTrip()))).json();
    expect(body.window).toBe("18:59–19:03"); // now + 60 min, train margins
    s.rail.fail = null;
    s.rail.progressValue = onTime();
    await pollTrains(s.env, s.deps);
    expect((await (await s.call("/status")).json()).trips[0].window).toBe("18:53–18:57");
  });
});

describe("cron follows the train", () => {
  it("moves the window and marks late when the train is delayed", async () => {
    const { rail, clock, poll, statusTrip } = await startedTrain();
    clock.t = T0 + 20 * MIN;
    rail.progressValue = onTime({ departed: true, expectedDeparture: T0 + 13 * MIN, expectedArrival: T0 + 51 * MIN });
    await poll();
    expect(await statusTrip()).toMatchObject({
      window: "19:02–19:06",
      status: "late",
      statusText: "On the train · 7 min late",
      live: true,
    });
  });

  it("a small delay (under 3 min) updates the window but isn't 'late'", async () => {
    const { rail, clock, poll, statusTrip } = await startedTrain();
    clock.t = T0 + 20 * MIN;
    rail.progressValue = onTime({ departed: true, expectedArrival: T0 + 46 * MIN });
    await poll();
    expect(await statusTrip()).toMatchObject({ window: "18:57–19:01", status: "enRoute", statusText: "On the train · 2 min late" });
  });

  it("handles a cancellation: no window, 'Train cancelled'", async () => {
    const { rail, clock, poll, statusTrip } = await startedTrain();
    clock.t = T0 + 5 * MIN;
    rail.progressValue = onTime({ cancelled: true });
    await poll();
    expect(await statusTrip()).toMatchObject({ window: null, etaEarly: null, status: "cancelled", statusText: "Train cancelled" });
  });

  it("doesn't write to KV when nothing changed, but heartbeats every 5 min", async () => {
    const { kv, clock, poll } = await startedTrain();
    const writes = kv.writes;
    clock.t = T0 + 1 * MIN;
    await poll();
    expect(kv.writes).toBe(writes);
    clock.t = T0 + 5 * MIN;
    await poll();
    expect(kv.writes).toBe(writes + 1);
  });

  it("survives RTT errors without losing the trip", async () => {
    const { rail, poll, statusTrip } = await startedTrain();
    rail.fail = 429;
    await poll();
    expect((await statusTrip()).window).toBe("18:55–18:59");
  });

  it("ignores non-train and finished trips", async () => {
    const s = setup();
    await s.call("/trip", post(driveHome()));
    await pollTrains(s.env, s.deps);
    expect(s.rail.progressCalls).toBe(0);
  });
});

describe("last leg", () => {
  it("before arrival, location reports only keep `live` fresh and store no point", async () => {
    const { call, clock, kv, engine } = await startedTrain();
    clock.t = T0 + 30 * MIN;
    await call("/owntracks", post(location(51.58, -0.9, clock.t), basic("sam")));
    expect(kv.raw("trip:sam").lastLocation).toBeUndefined();
    expect(engine.calls).toHaveLength(0);
  });

  it("after the train arrives, location reports drive the walk home, then auto-arrive", async () => {
    const { rail, clock, poll, call, engine, statusTrip } = await startedTrain();
    clock.t = T0 + 47 * MIN;
    rail.progressValue = onTime({ departed: true, arrived: true, expectedArrival: T0 + 46 * MIN });
    await poll();
    expect(await statusTrip()).toMatchObject({ window: "18:57–19:01", status: "enRoute", statusText: "Walking from the station" });

    // Off the train: polling stops, location drives it
    rail.progressCalls = 0;
    clock.t = T0 + 48 * MIN;
    engine.answer = 8 * MIN; // 18:56
    await call("/owntracks", post(location(STATION.lat, STATION.lon, clock.t), basic("sam")));
    expect(engine.calls[0]).toMatchObject({ mode: "walk", destination: HOME });
    expect((await statusTrip()).window).toBe("18:55–18:59");
    await poll();
    expect(rail.progressCalls).toBe(0);

    clock.t = T0 + 56 * MIN;
    await call("/owntracks", post(location(HOME.lat + 0.0005, HOME.lon, clock.t), basic("sam")));
    expect(await statusTrip()).toMatchObject({ status: "arrived", statusText: "Arrived 18:56" });
  });

  it("assumes the traveller is off the train if RTT never reports arrival", async () => {
    const { rail, clock, poll, statusTrip } = await startedTrain();
    clock.t = T0 + 55 * MIN; // 11 min after expected arrival, no report
    rail.progressValue = onTime({ departed: true });
    await poll();
    expect((await statusTrip()).statusText).toBe("Walking from the station");
  });
});
