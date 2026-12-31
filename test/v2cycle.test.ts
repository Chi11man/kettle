import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { T0 } from "./helpers";
import { MIN, world } from "./world";

beforeEach(() => void vi.spyOn(console, "log").mockImplementation(() => {}));
afterEach(() => void vi.restoreAllMocks());

const attributesOf = (p: { payload: Record<string, unknown> }) => (p.payload.aps as { attributes: Record<string, unknown> }).attributes;

describe("a cycling trip", () => {
  it("is plain \"cycle\" in the mode field, stored, listed and pushed, with nothing beside it", async () => {
    const { w, s, push, home } = await world();
    const driving = await w.go("Sam", [home]);
    const [drive] = push.take();
    const stored = Object.keys((s.kv.raw(`v2:trip:${w.ids.Sam}`) as Record<string, unknown>));
    await w.post("Sam", "/v2/trip/cancel", {});
    s.clock.t += MIN;
    push.take();
    const cycling = await w.go("Sam", [home], { mode: "cycle" });
    expect(cycling.status).toBe(200);
    expect(cycling.body.trip.mode).toBe("cycle");
    expect(Object.keys(cycling.body.trip)).toEqual(Object.keys(driving.body.trip));
    const trip = (s.kv.raw(`v2:trip:${w.ids.Sam}`) as Record<string, unknown>);
    expect(trip.mode).toBe("cycle");
    expect(Object.keys(trip)).toEqual(stored);
    expect((await w.get("Alex", "/v2/trips")).body.trips[0].mode).toBe("cycle");
    const start = push.take().find((p) => p.event === "start")!;
    expect(attributesOf(start)).toEqual({ travellerId: w.ids.Sam, travellerName: "Sam", mode: "cycle", leftAt: T0 + MIN });
    expect(Object.keys(attributesOf(start))).toEqual(Object.keys(attributesOf(drive)));
  });

  it("updates, and ends, like the others", async () => {
    const { w, s, push, home } = await world();
    await w.go("Sam", [home], { mode: "cycle" });
    await w.showing("Alex", "Sam", T0);
    push.take();
    s.clock.t += 5 * MIN;
    expect((await w.post("Sam", "/v2/groups/trip", { destinationName: "Home", mode: "cycle", leftAt: T0, etaEarly: T0 + 30 * MIN, etaLate: T0 + 36 * MIN })).status).toBe(200);
    expect(push.take().map((p) => p.event)).toContain("update");
    await w.post("Sam", "/v2/trip/arrived", { leftAt: T0 });
    expect(push.take().map((p) => p.event)).toContain("end");
  });
});

describe("a mode the Worker doesn't know, as cycle was", () => {
  it("is refused by name, and starts, stores, ends and sends nothing", async () => {
    const { w, s, push, home } = await world();
    await w.go("Alex", [home]);
    push.take();
    const kept = JSON.stringify([...s.kv.data]);
    for (const who of ["Sam", "Alex"]) { // with no trip, and with one
      const { status, body } = await w.go(who, [home], { mode: "hoverboard" });
      expect(status).toBe(400);
      expect(body.error).toMatch(/^mode must be one of /); // what the app looks for (KettleAPI.swift)
    }
    expect(JSON.stringify([...s.kv.data])).toBe(kept);
    expect(push.take()).toEqual([]);
    expect(await w.sees("Kim")).toEqual(["Alex"]);
  });

  it("v1 still can't cycle", async () => {
    const { parseMode } = await import("../src/validate");
    expect(() => parseMode("cycle")).toThrow("mode must be one of drive, walk, transit, train");
  });
});
