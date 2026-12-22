import { describe, expect, it } from "vitest";
import { basic, bearer, HOME, location, post, setup, T0 } from "./helpers";

const MIN = 60;
const HOME_ADDRESS = "12 Example Street, Reading RG1 1AA";

function withHome() {
  const s = setup();
  s.places.addresses.set(HOME_ADDRESS, { ok: true, point: HOME });
  const addHome = async (extra: Record<string, unknown> = {}) =>
    (await s.call("/places", post({ name: "Home", address: HOME_ADDRESS, mode: "drive", station: "rdg", lastLeg: "walk", ...extra })));
  const list = async () => (await (await s.call("/places", { headers: bearer() })).json()).places;
  return { ...s, addHome, list };
}

describe("saved places", () => {
  it("adds a place, geocoding the address in the Worker, and never returns coordinates", async () => {
    const { addHome, list, places, kv } = withHome();
    const res = await addHome();
    expect(res.status).toBe(200);
    const { place } = await res.json();
    expect(place).toEqual({ id: expect.any(String), name: "Home", address: HOME_ADDRESS, mode: "drive", station: "RDG", lastLeg: "walk" });
    expect(places.geocoded).toEqual([HOME_ADDRESS]);
    expect(JSON.parse(kv.data.get("places")!)[0]).toMatchObject({ lat: HOME.lat, lon: HOME.lon });
    const all = await list();
    expect(all).toEqual([place]);
    expect(JSON.stringify(all)).not.toMatch(/lat|lon/);
  });

  it("updates a place, re-geocoding only when the address changes", async () => {
    const { addHome, call, places } = withHome();
    const { place } = await (await addHome()).json();
    await call("/places", post({ ...place, name: "Home sweet home", mode: "walk" }));
    expect(places.geocoded).toHaveLength(1);
    places.addresses.set("1 New Road, Reading", { ok: true, point: { lat: 51.47, lon: -0.96 } });
    const res = await call("/places", post({ ...place, address: "1 New Road, Reading" }));
    expect(res.status).toBe(200);
    expect(places.geocoded).toEqual([HOME_ADDRESS, "1 New Road, Reading"]);
  });

  it("deletes a place", async () => {
    const { addHome, call, list } = withHome();
    const { place } = await (await addHome()).json();
    expect((await call("/places/delete", post({ id: place.id }))).status).toBe(200);
    expect(await list()).toEqual([]);
  });

  it("explains an address it can't find, or a lookup outage", async () => {
    const { call, places } = withHome();
    let res = await call("/places", post({ name: "Nowhere", address: "zzz", mode: "drive" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Couldn't find that address. Try adding the postcode.");
    places.addresses.set("down", { ok: false, reason: "unavailable" });
    res = await call("/places", post({ name: "X", address: "down", mode: "drive" }));
    expect(res.status).toBe(503);
  });

  it.each([
    ["no name", { name: "" }],
    ["long name", { name: "x".repeat(31) }],
    ["no address", { address: " " }],
    ["bad mode", { mode: "fly" }],
    ["bad station", { station: "EP" }],
    ["bad last leg", { lastLeg: "swim" }],
    ["unknown id", { id: "nope" }],
  ])("rejects %s", async (_n, extra) => {
    const { addHome } = withHome();
    expect((await addHome(extra)).status).toBe(400);
  });

  it("needs the token for every places call", async () => {
    const { call } = withHome();
    expect((await call("/places")).status).toBe(401);
    expect((await call("/places", post({ name: "Home", address: HOME_ADDRESS, mode: "drive" }, bearer("x")))).status).toBe(401);
    expect((await call("/places/delete", post({ id: "x" }, bearer("x")))).status).toBe(401);
  });
});

describe("POST /trip from the web app (placeId + origin)", () => {
  const ORIGIN = { lat: 51.4588, lon: -0.9718 };

  it("gets the first ETA from Apple Maps, starting at the phone's position", async () => {
    const { addHome, call, engine, kv } = withHome();
    const { place } = await (await addHome()).json();
    engine.answer = 30 * MIN;
    const res = await call("/trip", post({ traveller: "sam", placeId: place.id, mode: "drive", origin: ORIGIN }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(engine.calls[0]).toEqual({ origin: ORIGIN, destination: HOME, mode: "drive", now: T0 });
    // eta 18:30 → 18:28–18:33
    expect(body.window).toBe("18:28–18:33");
    expect(body.message).toBe("Heading home 🚗 Home between 18:28 and 18:33");
    expect(body.trip).toMatchObject({ destinationName: "Home", live: true });
    expect(JSON.stringify(body)).not.toMatch(/lat|lon|51\.46/);
    // The starting point is the trip's one stored point.
    expect(kv.raw("trip:sam").lastLocation).toEqual({ ...ORIGIN, tst: T0 });
  });

  it("the starting point counts for the recompute throttle", async () => {
    const { addHome, call, engine, clock } = withHome();
    const { place } = await (await addHome()).json();
    engine.answer = 30 * MIN;
    await call("/trip", post({ traveller: "sam", placeId: place.id, mode: "drive", origin: ORIGIN }));
    clock.t = T0 + 1 * MIN; // too soon to recompute
    await call("/owntracks", post(location(51.58, -0.88, clock.t), basic("sam")));
    expect(engine.calls).toHaveLength(1);
  });

  it("falls back to travelSeconds if Apple Maps has no answer", async () => {
    const { addHome, call } = withHome();
    const { place } = await (await addHome()).json();
    const body = await (await call("/trip", post({ traveller: "sam", placeId: place.id, mode: "walk", origin: ORIGIN, travelSeconds: 600 }))).json();
    expect(body.window).toBe("18:09–18:12");
  });

  it("says so when there's no way to estimate", async () => {
    const { addHome, call } = withHome();
    const { place } = await (await addHome()).json();
    const res = await call("/trip", post({ traveller: "sam", placeId: place.id, mode: "drive", origin: ORIGIN }));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("Couldn't get a travel time right now. Try again in a moment.");
  });

  it("needs origin or travelSeconds (except trains), and a known place", async () => {
    const { addHome, call } = withHome();
    const { place } = await (await addHome()).json();
    expect((await call("/trip", post({ traveller: "sam", placeId: place.id, mode: "drive" }))).status).toBe(400);
    const res = await call("/trip", post({ traveller: "sam", placeId: "nope", mode: "drive", travelSeconds: 600 }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("Unknown place");
  });

  it("rejects a destination more than 6 hours away", async () => {
    const { addHome, call, engine } = withHome();
    const { place } = await (await addHome()).json();
    engine.answer = 7 * 3600;
    expect((await call("/trip", post({ traveller: "sam", placeId: place.id, mode: "drive", origin: ORIGIN }))).status).toBe(400);
  });

  it("a train from a saved place uses its last-leg mode, and works without a location", async () => {
    const { addHome, call, rail, kv } = withHome();
    const { place } = await (await addHome({ lastLeg: "drive" })).json();
    rail.progressValue = {
      toName: "Reading", scheduledDeparture: T0 + 12 * MIN, expectedDeparture: T0 + 12 * MIN, departed: false,
      scheduledArrival: T0 + 44 * MIN, expectedArrival: T0 + 44 * MIN, arrived: false, cancelled: false,
    };
    const res = await call("/trip", post({
      traveller: "sam", placeId: place.id, mode: "train",
      train: { serviceId: "W12345", runDate: "2026-12-20", fromCrs: "PAD", toCrs: "RDG" },
    }));
    expect(res.status).toBe(200);
    expect((await res.json()).window).toBe("18:53–18:57"); // 18:44 + 10 min default last leg
    expect(kv.raw("trip:sam")).toMatchObject({ lastLegMode: "drive", travelSeconds: 54 * MIN });
    expect(kv.raw("trip:sam").lastLocation).toBeUndefined();
  });
});
