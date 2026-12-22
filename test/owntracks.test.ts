import { describe, expect, it } from "vitest";
import { basic, driveHome, HOME, location, post, setup, T0 } from "./helpers";

const MIN = 60;

describe("POST /owntracks", () => {
  it("needs Basic auth with a known traveller and the household token", async () => {
    const { call } = setup();
    const body = location(51.53, -0.9, T0);
    expect((await call("/owntracks", post(body, basic("sam", "wrong")))).status).toBe(401);
    expect((await call("/owntracks", post(body, basic("bob")))).status).toBe(401);
  });

  it("drops reports when there is no active trip, storing nothing", async () => {
    const { call, kv } = setup();
    const res = await call("/owntracks", post(location(51.53, -0.9, T0), basic("sam")));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
    expect(kv.data.size).toBe(0);
    expect(kv.writes).toBe(0);
  });

  it("drops reports after arrival", async () => {
    const { call, kv } = setup();
    await call("/trip", post(driveHome()));
    await call("/trip/arrived", post({ traveller: "sam" }));
    await call("/owntracks", post(location(51.53, -0.9, T0), basic("sam")));
    expect(kv.raw("trip:sam").lastLocation).toBeUndefined();
  });

  it("does not attach one traveller's location to the other's trip", async () => {
    const { call, kv } = setup();
    await call("/trip", post(driveHome()));
    await call("/owntracks", post(location(51.53, -0.9, T0), basic("alex")));
    expect(kv.raw("trip:sam").lastLocation).toBeUndefined();
    expect(kv.data.has("trip:alex")).toBe(false);
  });

  it("keeps only the latest point, overwritten each time", async () => {
    const { call, kv, clock } = setup();
    await call("/trip", post(driveHome()));
    clock.t = T0 + 5 * MIN;
    await call("/owntracks", post(location(51.53, -0.9, T0 + 5 * MIN), basic("sam")));
    clock.t = T0 + 10 * MIN;
    await call("/owntracks", post(location(51.51, -0.92, T0 + 10 * MIN), basic("sam")));
    const stored = kv.raw("trip:sam");
    expect(stored.lastLocation).toEqual({ lat: 51.51, lon: -0.92, tst: T0 + 10 * MIN, acc: 10 });
    expect(JSON.stringify(stored)).not.toContain("51.53");
    expect([...kv.data.keys()]).toEqual(["trip:sam"]);
  });

  it("ignores an older, out-of-order point", async () => {
    const { call, kv, clock } = setup();
    await call("/trip", post(driveHome()));
    clock.t = T0 + 10 * MIN;
    await call("/owntracks", post(location(51.51, -0.92, T0 + 10 * MIN), basic("sam")));
    await call("/owntracks", post(location(51.53, -0.9, T0 + 5 * MIN), basic("sam")));
    expect(kv.raw("trip:sam").lastLocation.lat).toBe(51.51);
  });

  it("ignores non-location messages and bad coordinates, always replying []", async () => {
    const { call, kv } = setup();
    await call("/trip", post(driveHome()));
    for (const body of [
      { _type: "transition", event: "leave" },
      { _type: "location", lat: 200, lon: 0, tst: T0 },
      { _type: "location", lat: "51", lon: "0", tst: T0 },
      "not json",
    ]) {
      const res = await call("/owntracks", post(body, basic("sam")));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual([]);
    }
    expect(kv.raw("trip:sam").lastLocation).toBeUndefined();
  });

  it("asks the ETA engine and narrows the window from a live answer", async () => {
    const { call, kv, clock, engine } = setup();
    await call("/trip", post(driveHome({ travelSeconds: 3600 })));
    clock.t = T0 + 30 * MIN;
    engine.answer = 10 * MIN; // live: 10 min to go → eta 18:40
    await call("/owntracks", post(location(51.48, -0.96, T0 + 30 * MIN), basic("sam")));
    expect(engine.calls[0]).toEqual({
      origin: { lat: 51.48, lon: -0.96 },
      destination: HOME,
      mode: "drive",
      now: T0 + 30 * MIN,
    });
    const stored = kv.raw("trip:sam");
    expect(stored.etaEarly).toBe(T0 + 38 * MIN);
    expect(stored.etaLate).toBe(T0 + 43 * MIN);
    const status = await (await call("/status")).json();
    expect(status.trips[0]).toMatchObject({ window: "18:38–18:43", live: true });
  });

  it("falls back to the Shortcut estimate with elapsed-time adjustment", async () => {
    const { call, kv, clock } = setup(); // engine answers null
    await call("/trip", post(driveHome({ travelSeconds: 3600 })));
    expect(kv.raw("trip:sam").etaLate).toBe(T0 + 66 * MIN); // 10% of 60 min
    clock.t = T0 + 40 * MIN;
    await call("/owntracks", post(location(51.48, -0.96, T0 + 40 * MIN), basic("sam")));
    const stored = kv.raw("trip:sam");
    expect(stored.etaEarly).toBe(T0 + 58 * MIN);
    expect(stored.etaLate).toBe(T0 + 63 * MIN); // 20 min left → 3 min floor
  });

  it("live goes false after 10 min without reports", async () => {
    const { call, clock } = setup();
    await call("/trip", post(driveHome()));
    await call("/owntracks", post(location(51.48, -0.96, T0), basic("sam")));
    clock.t = T0 + 10 * MIN;
    expect((await (await call("/status")).json()).trips[0].live).toBe(true);
    clock.t = T0 + 10 * MIN + 1;
    expect((await (await call("/status")).json()).trips[0].live).toBe(false);
  });
});
