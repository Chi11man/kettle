import { describe, expect, it } from "vitest";
import type { RateLimiter } from "../src/types";
import { basic, bearer, driveHome, location, post, setup, T0 } from "./helpers";

const MIN = 60;

describe("GET /status", () => {
  it("is an empty list when no one is travelling", async () => {
    const { call } = setup();
    const res = await call("/status");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ now: T0, trips: [] });
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
  });

  it("returns exactly the documented fields and never coordinates", async () => {
    const { call } = setup();
    await call("/trip", post(driveHome()));
    await call("/owntracks", post(location(51.48, -0.96, T0), basic("sam")));
    const body = await (await call("/status")).json();
    expect(Object.keys(body.trips[0]).sort()).toEqual(
      ["traveller", "destinationName", "mode", "leftAt", "etaEarly", "etaLate", "window",
       "leftText", "status", "statusText", "updatedAt", "live"].sort(),
    );
    expect(JSON.stringify(body)).not.toMatch(/lat|lon|51\.3|-0\.2/);
  });

  it("shows late once past etaLate", async () => {
    const { call, clock } = setup();
    await call("/trip", post(driveHome()));
    clock.t = T0 + 28 * MIN; // etaLate 18:27
    expect((await (await call("/status")).json()).trips[0]).toMatchObject({ status: "late", statusText: "Running late" });
  });

  it("auto-expires 45 min after etaLate and deletes the trip", async () => {
    const { call, clock, kv } = setup();
    await call("/trip", post(driveHome()));
    clock.t = T0 + 27 * MIN + 45 * MIN - 1;
    expect((await (await call("/status")).json()).trips).toHaveLength(1);
    clock.t = T0 + 27 * MIN + 45 * MIN;
    expect((await (await call("/status")).json()).trips).toHaveLength(0);
    expect(kv.data.size).toBe(0);
  });

  it("drops location reports once a trip has expired", async () => {
    const { call, clock, kv } = setup();
    await call("/trip", post(driveHome()));
    clock.t = T0 + 3 * 3600;
    await call("/owntracks", post(location(51.48, -0.96, clock.t), basic("sam")));
    expect(kv.data.size).toBe(0);
  });

  it("needs the token when STATUS_PUBLIC=false", async () => {
    const { call } = setup({ STATUS_PUBLIC: "false" });
    expect((await call("/status")).status).toBe(401);
    const res = await call("/status", { headers: bearer() });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("is rate-limited per IP when public", async () => {
    const seen: string[] = [];
    const limiter: RateLimiter = {
      async limit({ key }) {
        seen.push(key);
        return { success: seen.length <= 2 };
      },
    };
    const { call } = setup({ STATUS_LIMITER: limiter });
    const h = { headers: { "cf-connecting-ip": "203.0.113.9" } };
    expect((await call("/status", h)).status).toBe(200);
    expect((await call("/status", h)).status).toBe(200);
    expect((await call("/status", h)).status).toBe(429);
    expect(seen[0]).toBe("203.0.113.9");
  });
});
