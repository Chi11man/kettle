import { describe, expect, it } from "vitest";
import { setup, T0 } from "./helpers";
import { household, signIn, trip, v2 } from "./v2helpers";

const MIN = 60;

async function pair() {
  const s = setup();
  const [alex, sam] = await household(s, "Home", [["apple-alex", "Alex"], ["apple-sam", "Sam"]]);
  return { s, alex, sam };
}

describe("v2 trips", () => {
  it("starts a trip from times only and shows it to the household", async () => {
    const { s, alex, sam } = await pair();
    const start = await v2(s, sam, "/v2/trip", trip({ etaEarly: T0 + 40 * MIN, etaLate: T0 + 55 * MIN }));
    expect(start.status).toBe(200);
    expect(start.body.trip).toMatchObject({ traveller: "Sam", window: "18:40–18:55", leftText: "left 18:00", status: "enRoute", statusText: "On the way" });

    const { body } = await v2(s, alex, "/v2/trips");
    expect(body.now).toBe(T0);
    const { sentTo, groupIds, watchers, ...shared } = start.body.trip; // who it's for, who was sent it, and the groups, are only for the traveller
    expect(sentTo).toHaveLength(1);
    expect(groupIds).toHaveLength(1);
    expect(watchers).toHaveLength(1);
    expect(body.trips).toEqual([{ ...shared, mine: false }]);
    expect((await v2(s, sam, "/v2/trips")).body.trips[0].mine).toBe(true);
  });

  it("updates the window but keeps the departure time", async () => {
    const { s, alex, sam } = await pair();
    await v2(s, sam, "/v2/trip", trip({ etaEarly: T0 + 40 * MIN, etaLate: T0 + 55 * MIN }));
    s.clock.t = T0 + 10 * MIN;
    await v2(s, sam, "/v2/trip", trip({ leftAt: T0, etaEarly: T0 + 45 * MIN, etaLate: T0 + 52 * MIN, statusText: "Traffic on the M4" }));
    const [t] = (await v2(s, alex, "/v2/trips")).body.trips;
    expect(t).toMatchObject({ window: "18:45–18:52", leftAt: T0, updatedAt: T0 + 10 * MIN, statusText: "Traffic on the M4" });
  });

  it("goes late after the window, ends 45 minutes later, and is gone 10 minutes after that", async () => {
    const { s, alex, sam } = await pair();
    await v2(s, sam, "/v2/trip", trip({ etaEarly: T0 + 20 * MIN, etaLate: T0 + 25 * MIN }));
    s.clock.t = T0 + 26 * MIN;
    expect((await v2(s, alex, "/v2/trips")).body.trips[0]).toMatchObject({ status: "late", statusText: "Running late" });
    s.clock.t = T0 + 25 * MIN + 45 * MIN;
    expect((await v2(s, alex, "/v2/trips")).body.trips[0]).toMatchObject({ status: "cancelled", statusText: "Trip ended" });
    expect((await v2(s, sam, "/v2/trip/arrived", {})).status).toBe(404); // too late to arrive
    s.clock.t += 10 * MIN;
    expect((await v2(s, alex, "/v2/trips")).body.trips).toEqual([]);
  });

  it("shows an arrival for 10 minutes", async () => {
    const { s, alex, sam } = await pair();
    await v2(s, sam, "/v2/trip", trip({ etaEarly: T0 + 20 * MIN, etaLate: T0 + 25 * MIN }));
    s.clock.t = T0 + 22 * MIN;
    expect((await v2(s, sam, "/v2/trip/arrived", {})).status).toBe(200);
    expect((await v2(s, alex, "/v2/trips")).body.trips[0]).toMatchObject({ status: "arrived", statusText: "Arrived 18:22" });
    s.clock.t = T0 + 32 * MIN;
    expect((await v2(s, alex, "/v2/trips")).body.trips).toEqual([]);
  });

  it("shows a cancelled trip as Cancelled for 10 minutes, then drops it", async () => {
    const { s, alex, sam } = await pair();
    await v2(s, sam, "/v2/trip", trip({ etaEarly: T0 + 20 * MIN, etaLate: T0 + 25 * MIN }));
    s.clock.t = T0 + 5 * MIN;
    expect((await v2(s, sam, "/v2/trip/cancel", {})).status).toBe(200);
    expect((await v2(s, alex, "/v2/trips")).body.trips[0]).toMatchObject({ status: "cancelled", statusText: "Cancelled" });
    expect((await v2(s, sam, "/v2/trip/arrived", {})).status).toBe(404); // nothing left to finish
    s.clock.t = T0 + 15 * MIN;
    expect((await v2(s, alex, "/v2/trips")).body.trips).toEqual([]);
  });

  it("cancelling twice, or with no trip, is fine and changes nothing", async () => {
    const { s, alex, sam } = await pair();
    expect((await v2(s, sam, "/v2/trip/cancel", {})).status).toBe(200);
    expect((await v2(s, alex, "/v2/trips")).body.trips).toEqual([]);
  });

  it("a new trip after a cancelled one starts afresh", async () => {
    const { s, alex, sam } = await pair();
    await v2(s, sam, "/v2/trip", trip({ etaEarly: T0 + 20 * MIN, etaLate: T0 + 25 * MIN }));
    await v2(s, sam, "/v2/trip/cancel", {});
    s.clock.t = T0 + 3 * MIN;
    await v2(s, sam, "/v2/trip", trip({ etaEarly: T0 + 30 * MIN, etaLate: T0 + 35 * MIN }));
    expect((await v2(s, alex, "/v2/trips")).body.trips[0]).toMatchObject({ status: "enRoute", leftAt: T0 + 3 * MIN });
  });

  it("a new trip after one that expired unfinished starts afresh, even before KV drops the old one", async () => {
    const { s, alex, sam } = await pair();
    await v2(s, sam, "/v2/trip", trip({ etaEarly: T0 + 20 * MIN, etaLate: T0 + 25 * MIN }));
    s.clock.t = T0 + 25 * MIN + 45 * MIN; // gone from the household's view, still in KV
    await v2(s, sam, "/v2/trip", trip({ etaEarly: s.clock.t + 20 * MIN, etaLate: s.clock.t + 25 * MIN }));
    expect((await v2(s, alex, "/v2/trips")).body.trips[0]).toMatchObject({ leftAt: s.clock.t, leftText: "left 19:10" });
  });

  it("Go always starts a new trip, except when the same tap is sent twice", async () => {
    const { s, sam } = await pair();
    const go = (o = {}) => v2(s, sam, "/v2/trip", trip({ etaEarly: s.clock.t + 20 * MIN, etaLate: s.clock.t + 25 * MIN, start: true, ...o }));
    expect((await go()).body.trip.leftAt).toBe(T0);
    s.clock.t = T0 + 20;
    expect((await go()).body.trip.leftAt).toBe(T0); // the answer got lost, and Go was tapped again
    expect((await go({ destinationName: "Office" })).body.trip.leftAt).toBe(T0 + 20);
    s.clock.t = T0 + 30 * MIN;
    expect((await go({ destinationName: "Office" })).body.trip.leftAt).toBe(T0 + 30 * MIN);
  });

  it("refuses a request that neither starts a trip nor names one, from an old build of the app", async () => {
    const { s, alex, sam } = await pair();
    const old = { destinationName: "Home", mode: "drive", etaEarly: T0 + 20 * MIN, etaLate: T0 + 25 * MIN };
    const train = { destinationName: "Home", mode: "train", train: { serviceId: "X1", runDate: "2026-12-20", fromCrs: "AAA", toCrs: "BBB" } };
    for (const body of [old, { ...old, start: false }, train]) {
      const res = await v2(s, sam, "/v2/trip", body);
      expect([res.status, res.body.error]).toEqual([410, "Please update the app"]);
    }
    expect(s.rail.asked).toEqual([]);
    expect((await v2(s, alex, "/v2/trips")).body.trips).toEqual([]);

    // With a trip under way it's refused too, and the trip is left alone.
    await v2(s, sam, "/v2/trip", trip({ etaEarly: T0 + 40 * MIN, etaLate: T0 + 55 * MIN }));
    s.clock.t = T0 + 5 * MIN;
    expect((await v2(s, sam, "/v2/trip", old)).status).toBe(410);
    expect((await v2(s, alex, "/v2/trips")).body.trips[0]).toMatchObject({ leftAt: T0, updatedAt: T0, window: "18:40–18:55" });
  });

  it("asks for an update to be tried again if KV hasn't shown the trip yet, but only a brand-new one, and never makes a trip of it", async () => {
    const { s, sam } = await pair();
    const update = (leftAt: unknown) => v2(s, sam, "/v2/trip", trip({ etaEarly: s.clock.t + 20 * MIN, etaLate: s.clock.t + 25 * MIN, leftAt }));
    expect((await update(T0 - 6 * MIN)).status).toBe(410);
    expect((await update("yesterday")).status).toBe(400);
    expect((await update(T0 + 60)).status).toBe(410); // from the future
    expect((await update(T0 - 2 * MIN)).status).toBe(503);
    expect((await v2(s, sam, "/v2/trips")).body.trips).toEqual([]);
  });

  it.each([
    ["late before early", { etaEarly: T0 + 30 * MIN, etaLate: T0 + 20 * MIN }],
    ["more than 6 hours away", { etaEarly: T0 + 7 * 3600, etaLate: T0 + 7 * 3600 + 300 }],
    ["long past", { etaEarly: T0 - 3 * 3600, etaLate: T0 - 2 * 3600 }],
    ["times as strings", { etaEarly: "18:40", etaLate: "18:55" }],
    ["an unknown mode", { mode: "rocket", etaEarly: T0 + 600, etaLate: T0 + 900 }],
    ["a long destination name", { destinationName: "x".repeat(31), etaEarly: T0 + 600, etaLate: T0 + 900 }],
    ["a long status line", { statusText: "x".repeat(41), etaEarly: T0 + 600, etaLate: T0 + 900 }],
  ])("refuses %s", async (_name, body) => {
    const { s, sam } = await pair();
    expect((await v2(s, sam, "/v2/trip", trip(body))).status).toBe(400);
  });

  it("never stores or returns coordinates, even if the app sends some", async () => {
    const { s, alex, sam } = await pair();
    await v2(s, sam, "/v2/trip", trip({ etaEarly: T0 + 600, etaLate: T0 + 900, destination: { lat: 51.46, lon: -0.97 }, origin: { lat: 51.5, lon: -0.9 } }));
    expect([...s.kv.data.values()].join()).not.toMatch(/51\.46|-0\.97|"lat"|"lon"/);
    expect(JSON.stringify((await v2(s, alex, "/v2/trips")).body)).not.toMatch(/lat|lon/);
  });

  it("needs a household for trips", async () => {
    const s = setup();
    const { token } = await signIn(s, "apple-solo", "Solo");
    expect((await v2(s, token, "/v2/trip", trip({ etaEarly: T0 + 600, etaLate: T0 + 900 }))).status).toBe(409);
    expect((await v2(s, token, "/v2/trips")).status).toBe(409);
  });

  it("expires trip keys in KV, an hour after the trip's hard end", async () => {
    const { s, sam } = await pair();
    await v2(s, sam, "/v2/trip", trip({ etaEarly: T0 + 20 * MIN, etaLate: T0 + 25 * MIN }));
    const key = [...s.kv.data.keys()].find((k) => k.includes(":trip:"))!;
    expect(s.kv.ttls.get(key)).toBe((25 + 45 + 60) * MIN);
  });
});
