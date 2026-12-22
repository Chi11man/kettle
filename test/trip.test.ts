import { describe, expect, it } from "vitest";
import { bearer, driveHome, post, setup, T0 } from "./helpers";

const MIN = 60;

describe("POST /trip", () => {
  it("starts a trip and returns window, message and public trip", async () => {
    const { call, kv } = setup();
    const res = await call("/trip", post(driveHome()));
    expect(res.status).toBe(200);
    const body = await res.json();
    // eta 18:24 → 18:22–18:27 (10% of 24 min = 2.4 min < 3 min floor)
    expect(body.window).toBe("18:22–18:27");
    expect(body.message).toBe("Heading home 🚗 Home between 18:22 and 18:27");
    expect(body.trip).toMatchObject({
      traveller: "Sam",
      destinationName: "Home",
      mode: "drive",
      leftAt: T0,
      etaEarly: T0 + 22 * MIN,
      etaLate: T0 + 27 * MIN,
      leftText: "left 18:00",
      status: "enRoute",
      statusText: "On the way",
      live: false,
    });
    expect(JSON.stringify(body)).not.toMatch(/lat|lon|51\.33/);
    expect(kv.raw("trip:sam").destination).toEqual({ lat: 51.46, lon: -0.97 });
    expect(kv.ttls.get("trip:sam")).toBe(4 * 3600);
  });

  it("requires the bearer token", async () => {
    const { call, kv } = setup();
    expect((await call("/trip", post(driveHome(), bearer("wrong")))).status).toBe(401);
    expect((await call("/trip", post(driveHome(), { "content-type": "application/json" }))).status).toBe(401);
    expect(kv.data.size).toBe(0);
  });

  it.each([
    ["unknown traveller", { traveller: "bob" }],
    ["long destinationName", { destinationName: "x".repeat(31) }],
    ["empty destinationName", { destinationName: "  " }],
    ["latitude out of range", { destination: { lat: 91, lon: 0 } }],
    ["longitude out of range", { destination: { lat: 0, lon: -181 } }],
    ["missing destination", { destination: undefined }],
    ["bad mode", { mode: "fly" }],
    ["travel time over 6 h", { travelSeconds: 6 * 3600 + 1 }],
    ["zero travel time", { travelSeconds: 0 }],
    ["string travel time", { travelSeconds: "1440" }],
    ["train without train details", { mode: "train" }],
    ["train with bad CRS", { mode: "train", train: { serviceId: "X", runDate: "2026-12-20", fromCrs: "W1", toCrs: "RDG" } }],
  ])("rejects %s", async (_name, overrides) => {
    const { call, kv } = setup();
    const res = await call("/trip", post(driveHome(overrides)));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBeTruthy();
    expect(kv.data.size).toBe(0);
  });

  it("rejects non-JSON", async () => {
    const { call } = setup();
    expect((await call("/trip", post("not json"))).status).toBe(400);
  });

  it("accepts exactly 30 characters and a 6 h trip", async () => {
    const { call } = setup();
    const res = await call("/trip", post(driveHome({ destinationName: "x".repeat(30), travelSeconds: 6 * 3600 })));
    expect(res.status).toBe(200);
  });

  it("stretches the KV TTL for trips longer than 4 h", async () => {
    const { call, kv } = setup();
    await call("/trip", post(driveHome({ travelSeconds: 6 * 3600 })));
    expect(kv.ttls.get("trip:sam")!).toBeGreaterThan(6 * 3600 + 45 * MIN);
  });

  it("changing a trip keeps the original departure time", async () => {
    const { call, clock } = setup();
    await call("/trip", post(driveHome()));
    clock.t = T0 + 10 * MIN;
    const body = await (await call("/trip", post(driveHome({ destinationName: "Office", travelSeconds: 600 })))).json();
    expect(body.trip.leftAt).toBe(T0);
    expect(body.trip.destinationName).toBe("Office");
    expect(body.message).toBe("Heading to Office 🚗 Office between 18:18 and 18:23");
  });

  it("lets both travellers have independent trips", async () => {
    const { call } = setup();
    await call("/trip", post(driveHome()));
    await call("/trip", post(driveHome({ traveller: "alex", destinationName: "Gym", mode: "walk", travelSeconds: 900 })));
    const status = await (await call("/status")).json();
    expect(status.trips.map((t: { traveller: string }) => t.traveller)).toEqual(["Alex", "Sam"]);
  });
});

describe("POST /trip/cancel", () => {
  it("deletes the trip entirely", async () => {
    const { call, kv } = setup();
    await call("/trip", post(driveHome()));
    const res = await call("/trip/cancel", post({ traveller: "sam" }));
    expect(res.status).toBe(200);
    expect(kv.data.has("trip:sam")).toBe(false);
    expect((await (await call("/status")).json()).trips).toEqual([]);
  });
  it("is fine with no trip, and needs auth", async () => {
    const { call } = setup();
    expect((await call("/trip/cancel", post({ traveller: "sam" }))).status).toBe(200);
    expect((await call("/trip/cancel", post({ traveller: "sam" }, bearer("x")))).status).toBe(401);
    expect((await call("/trip/cancel", post({ traveller: "bob" }))).status).toBe(400);
  });
});

describe("POST /trip/arrived", () => {
  it("marks arrived, wipes coordinates, shows for 10 min", async () => {
    const { call, kv, clock } = setup();
    await call("/trip", post(driveHome()));
    clock.t = T0 + 25 * MIN;
    const body = await (await call("/trip/arrived", post({ traveller: "sam" }))).json();
    expect(body.trip.status).toBe("arrived");
    expect(body.trip.statusText).toBe("Arrived 18:25");
    const stored = kv.raw("trip:sam");
    expect(stored.destination).toBeUndefined();
    expect(stored.lastLocation).toBeUndefined();
    expect(kv.ttls.get("trip:sam")).toBe(10 * MIN);

    clock.t = T0 + 34 * MIN;
    expect((await (await call("/status")).json()).trips).toHaveLength(1);
    clock.t = T0 + 35 * MIN;
    expect((await (await call("/status")).json()).trips).toHaveLength(0);
    expect(kv.data.has("trip:sam")).toBe(false);
  });
  it("is a no-op without a trip", async () => {
    const { call } = setup();
    const res = await call("/trip/arrived", post({ traveller: "sam" }));
    expect(res.status).toBe(200);
    expect((await res.json()).trip).toBeNull();
  });
});

describe("routing", () => {
  it("404s unknown paths and 405s wrong methods", async () => {
    const { call } = setup();
    expect((await call("/nope")).status).toBe(404);
    expect((await call("/trip")).status).toBe(405);
    expect((await call("/status", { method: "POST" })).status).toBe(405);
  });
});
