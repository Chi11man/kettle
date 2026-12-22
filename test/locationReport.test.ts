import { describe, expect, it } from "vitest";
import { distanceMeters } from "../src/geo";
import { basic, driveHome, HOME, location, post, setup, T0 } from "./helpers";

const MIN = 60;
// ~111 m per 0.001° of latitude
const north = (metres: number) => ({ lat: HOME.lat + metres / 111_195, lon: HOME.lon });

async function started(travelSeconds = 3600) {
  const s = setup();
  await s.call("/trip", post(driveHome({ travelSeconds })));
  const report = async (p: { lat: number; lon: number }, extra: Record<string, unknown> = {}) => {
    const res = await s.call("/owntracks", post(location(p.lat, p.lon, s.clock.t, extra), basic("sam")));
    expect(await res.json()).toEqual([]);
  };
  return { ...s, report };
}

describe("geo", () => {
  it("measures distance", () => {
    expect(distanceMeters(HOME, north(1000))).toBeCloseTo(1000, -1);
    expect(distanceMeters(HOME, HOME)).toBe(0);
  });
});

describe("auto-arrive", () => {
  it("arrives within 150 m of the destination and wipes coordinates", async () => {
    const { report, clock, kv, call } = await started();
    clock.t = T0 + 50 * MIN;
    await report(north(140));
    const stored = kv.raw("trip:sam");
    expect(stored.status).toBe("arrived");
    expect(stored.destination).toBeUndefined();
    expect(stored.lastLocation).toBeUndefined();
    const s = await (await call("/status")).json();
    expect(s.trips[0]).toMatchObject({ status: "arrived", statusText: "Arrived 18:50" });
  });

  it("does not arrive at 200 m", async () => {
    const { report, kv } = await started();
    await report(north(200));
    expect(kv.raw("trip:sam").status).toBe("enRoute");
  });

  it("arrives even inside the recompute throttle", async () => {
    const { report, clock, kv, engine } = await started();
    engine.answer = 10 * MIN;
    await report(north(5000));
    clock.t = T0 + 30; // 30 s later: throttled for ETAs, but arrival still counts
    await report(north(50));
    expect(kv.raw("trip:sam").status).toBe("arrived");
    expect(engine.calls).toHaveLength(1);
  });
});

describe("recompute throttle", () => {
  it("recomputes at most once per 2 min", async () => {
    const { report, clock, engine } = await started();
    engine.answer = 30 * MIN;
    await report(north(20_000));
    clock.t = T0 + 1 * MIN;
    await report(north(18_000)); // moved 2 km, but only 1 min later
    expect(engine.calls).toHaveLength(1);
    clock.t = T0 + 2 * MIN;
    await report(north(16_000));
    expect(engine.calls).toHaveLength(2);
  });

  it("only recomputes after moving more than 200 m", async () => {
    const { report, clock, engine } = await started();
    engine.answer = 30 * MIN;
    await report(north(20_000));
    clock.t = T0 + 4 * MIN;
    await report(north(19_850)); // 150 m
    expect(engine.calls).toHaveLength(1);
    clock.t = T0 + 8 * MIN;
    await report(north(19_700)); // 300 m from the last ETA point
    expect(engine.calls).toHaveLength(2);
  });
});

describe("KV write rules", () => {
  it("skips the write when the window moves by under 1 min", async () => {
    const { report, clock, engine, kv } = await started();
    engine.answer = 30 * MIN; // eta 18:30
    await report(north(20_000));
    const writes = kv.writes;
    clock.t = T0 + 3 * MIN;
    engine.answer = 27 * MIN; // still eta 18:30
    await report(north(18_000));
    expect(engine.calls).toHaveLength(2);
    expect(kv.writes).toBe(writes);
  });

  it("writes when the window moves by a minute or more", async () => {
    const { report, clock, engine, kv } = await started();
    engine.answer = 30 * MIN;
    await report(north(20_000));
    const before = kv.raw("trip:sam");
    clock.t = T0 + 3 * MIN;
    engine.answer = 35 * MIN; // traffic: eta 18:38
    await report(north(19_500));
    const after = kv.raw("trip:sam");
    expect(after.etaEarly - before.etaEarly).toBe(8 * MIN);
    expect(after.lastLocation.lat).toBeCloseTo(north(19_500).lat, 6);
  });

  it("writes a heartbeat every 5 min so `live` stays true when standing still", async () => {
    const { report, clock, engine, kv, call } = await started();
    engine.answer = 30 * MIN;
    await report(north(20_000));
    const firstPoint = kv.raw("trip:sam").lastLocation;
    for (const m of [3, 6, 9, 12]) {
      clock.t = T0 + m * MIN;
      await report(north(20_050)); // stuck in traffic, 50 m
    }
    expect(engine.calls).toHaveLength(1);
    const stored = kv.raw("trip:sam");
    expect(stored.lastLiveAt).toBe(T0 + 12 * MIN);
    expect(stored.lastLocation).toEqual(firstPoint); // still only one point stored
    expect((await (await call("/status")).json()).trips[0].live).toBe(true);
  });
});

describe("report filtering", () => {
  it("ignores points over 15 min old (buffered) and vague fixes", async () => {
    const { call, clock, kv, engine } = await started();
    clock.t = T0 + 20 * MIN;
    await call("/owntracks", post(location(51.53, -0.9, T0), basic("sam")));
    await call("/owntracks", post(location(51.53, -0.9, clock.t, { acc: 1500 }), basic("sam")));
    expect(engine.calls).toHaveLength(0);
    expect(kv.raw("trip:sam").lastLocation).toBeUndefined();
  });
});

describe("fake drive", () => {
  it("narrows the window as the traveller approaches, then arrives", async () => {
    const { report, clock, engine, call } = await started(3600);
    const windows: string[] = [];
    const legs = [
      { m: 0, dist: 40_000, eta: 50 * MIN },
      { m: 15, dist: 25_000, eta: 33 * MIN },
      { m: 30, dist: 12_000, eta: 19 * MIN },
      { m: 42, dist: 3_000, eta: 6 * MIN },
    ];
    for (const leg of legs) {
      clock.t = T0 + leg.m * MIN;
      engine.answer = leg.eta;
      await report(north(leg.dist));
      windows.push((await (await call("/status")).json()).trips[0].window);
    }
    expect(windows).toEqual(["18:48–18:55", "18:46–18:52", "18:47–18:52", "18:46–18:51"]);
    clock.t = T0 + 48 * MIN;
    await report(north(30));
    const s = await (await call("/status")).json();
    expect(s.trips[0]).toMatchObject({ status: "arrived", statusText: "Arrived 18:48" });
  });
});
