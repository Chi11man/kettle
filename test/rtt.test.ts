import { describe, expect, it, vi } from "vitest";
import { RTT_API_VERSION, RttClient, RttError, rttSource, noRail } from "../src/rtt";
import { parseDepartures, parseRttTime, parseService } from "../src/rttParse";
import { MemoryKV, T0 } from "./helpers";
import { lineUpBody, serviceBody } from "./rttFixtures";

const MIN = 60;

describe("parseRttTime", () => {
  it("parses UTC and offset times", () => {
    expect(parseRttTime("2026-12-20T18:00:00Z")).toBe(T0);
    expect(parseRttTime("2026-07-01T19:00:00+01:00")).toBe(Date.UTC(2026, 6, 1, 18) / 1000);
  });
  it("treats offset-less times as Europe/London", () => {
    expect(parseRttTime("2026-12-20T18:00:00")).toBe(T0); // GMT
    expect(parseRttTime("2026-07-01T19:00:00")).toBe(Date.UTC(2026, 6, 1, 18) / 1000); // BST
  });
  it("returns null for junk", () => {
    expect(parseRttTime(undefined)).toBeNull();
    expect(parseRttTime("soon")).toBeNull();
  });
});

const PAD_RDG = (o: Partial<Record<"arrF" | "arrA" | "depA", number>> & { status?: string; toDisplay?: string } = {}) =>
  serviceBody([
    { crs: "PAD", name: "London Paddington", dep: T0 + 12 * MIN, depActual: o.depA },
    { crs: "SLO", name: "Slough", arr: T0 + 18 * MIN, dep: T0 + 19 * MIN },
    { crs: "RDG", name: "Reading", arr: T0 + 44 * MIN, arrForecast: o.arrF, arrActual: o.arrA, status: o.status, displayAs: o.toDisplay },
    { crs: "DID", name: "Didcot Parkway", arr: T0 + 70 * MIN },
  ]);

describe("parseService", () => {
  it("reads scheduled and expected times between the two stations", () => {
    expect(parseService(PAD_RDG(), "PAD", "RDG")).toEqual({
      toName: "Reading",
      scheduledDeparture: T0 + 12 * MIN,
      expectedDeparture: T0 + 12 * MIN,
      departed: false,
      scheduledArrival: T0 + 44 * MIN,
      expectedArrival: T0 + 44 * MIN,
      arrived: false,
      cancelled: false,
    });
  });
  it("uses the live forecast (a delay)", () => {
    const p = parseService(PAD_RDG({ depA: T0 + 13 * MIN, arrF: T0 + 51 * MIN }), "PAD", "RDG")!;
    expect(p).toMatchObject({ departed: true, expectedArrival: T0 + 51 * MIN, arrived: false });
  });
  it("knows when the train has arrived", () => {
    expect(parseService(PAD_RDG({ arrA: T0 + 46 * MIN }), "PAD", "RDG")).toMatchObject({ arrived: true, expectedArrival: T0 + 46 * MIN });
    expect(parseService(PAD_RDG({ status: "AT_PLATFORM" }), "PAD", "RDG")!.arrived).toBe(true);
  });
  it("flags cancellation at the destination", () => {
    expect(parseService(PAD_RDG({ toDisplay: "CANCELLED" }), "PAD", "RDG")!.cancelled).toBe(true);
  });
  it("is null when the train doesn't call at both stations in order", () => {
    expect(parseService(PAD_RDG(), "RDG", "PAD")).toBeNull();
    expect(parseService(PAD_RDG(), "PAD", "SUR")).toBeNull();
    expect(parseService({}, "PAD", "RDG")).toBeNull();
  });
});

describe("parseDepartures", () => {
  const deps = lineUpBody([
    { identity: "W2", dep: T0 + 25 * MIN, platform: { planned: "10" } },
    { identity: "W1", dep: T0 + 12 * MIN, platform: { planned: "8", actual: "9" } },
    { identity: "W3", dep: T0 + 30 * MIN, forecast: T0 + 37 * MIN },
    { identity: "XC", dep: T0 + 31 * MIN, cancelled: true },
    { identity: "PS", dep: T0 + 32 * MIN, displayAs: "PASS" },
    { identity: "BUS", dep: T0 + 33 * MIN, modeType: "REPLACEMENT_BUS" },
    { identity: "GONE", dep: T0 + 34 * MIN },
  ]);
  const arrs = lineUpBody([
    { identity: "W1", arr: T0 + 44 * MIN },
    { identity: "W3", arr: T0 + 60 * MIN, forecast: T0 + 67 * MIN },
    { identity: "GONE", arr: T0 + 70 * MIN, displayAs: "CANCELLED" },
  ]);

  it("builds labelled options in departure order, dropping cancelled, passing, buses and cut-short trains", () => {
    expect(parseDepartures(deps, arrs, "PAD", "RDG")).toEqual([
      { label: "18:12 → 18:44 · Plat 9 · On time", serviceId: "W1", runDate: "2026-12-20", fromCrs: "PAD", toCrs: "RDG" },
      { label: "18:25 · Plat 10 · On time", serviceId: "W2", runDate: "2026-12-20", fromCrs: "PAD", toCrs: "RDG" },
      { label: "18:30 → 19:07 · Exp 18:37", serviceId: "W3", runDate: "2026-12-20", fromCrs: "PAD", toCrs: "RDG" },
    ]);
  });
  it("works without arrival data and limits to 6", () => {
    const many = lineUpBody(Array.from({ length: 9 }, (_, i) => ({ identity: `S${i}`, dep: T0 + i * MIN })));
    const out = parseDepartures(many, null, "PAD", "RDG");
    expect(out).toHaveLength(6);
    expect(out[0].label).toBe("18:00 · On time");
  });
});

/** Fake data.rtt.io. `direct` = RTT_TOKEN works as an access token; otherwise it's a refresh token. */
function fakeRtt(opts: { direct?: boolean; status?: number; body?: unknown } = {}) {
  const calls: { path: string; auth: string; version: string | null; url: URL }[] = [];
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const h = new Headers(init?.headers);
    const auth = h.get("authorization") ?? "";
    calls.push({ path: url.pathname, auth, version: h.get("version"), url });
    if (url.pathname === "/api/get_access_token") {
      if (auth !== "Bearer the-secret") return new Response("", { status: 401 });
      return Response.json({ token: "short-lived", validUntil: "2026-12-20T19:00:00Z", entitlements: [] });
    }
    const ok = opts.direct ? auth === "Bearer the-secret" : auth === "Bearer short-lived";
    if (!ok) return new Response("", { status: 401 });
    if (opts.status) return new Response(opts.status === 204 ? null : "", { status: opts.status });
    return Response.json(opts.body ?? PAD_RDG());
  });
  return { fetch, calls };
}

const train = { serviceId: "W12345", runDate: "2026-12-20", fromCrs: "PAD", toCrs: "RDG" };

describe("RttClient", () => {
  it("uses a long-life access token directly, with the pinned API version", async () => {
    const f = fakeRtt({ direct: true });
    const c = new RttClient({ token: "the-secret", fetch: f.fetch, now: () => T0 });
    expect((await c.progress(train))!.toName).toBe("Reading");
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].path).toBe("/gb-nr/service");
    expect(f.calls[0].url.searchParams.get("identity")).toBe("W12345");
    expect(f.calls[0].url.searchParams.get("departureDate")).toBe("2026-12-20");
    expect(f.calls[0].version).toBe(RTT_API_VERSION);
  });

  it("exchanges a refresh token for an access token when the token is refused", async () => {
    const f = fakeRtt({ direct: false });
    const c = new RttClient({ token: "the-secret", fetch: f.fetch, now: () => T0 });
    await c.progress(train);
    expect(f.calls.map((x) => x.path)).toEqual(["/gb-nr/service", "/api/get_access_token", "/gb-nr/service"]);
    // Later calls reuse the access token until validUntil
    await c.departures("PAD", "RDG");
    expect(f.calls.filter((x) => x.path === "/api/get_access_token")).toHaveLength(1);
  });

  it("caches a service for 50 s", async () => {
    const f = fakeRtt({ direct: true });
    const clock = { t: T0 };
    const c = new RttClient({ token: "the-secret", fetch: f.fetch, now: () => clock.t });
    await c.progress(train);
    clock.t = T0 + 49;
    await c.progress(train);
    expect(f.calls).toHaveLength(1);
    clock.t = T0 + 50;
    await c.progress(train);
    expect(f.calls).toHaveLength(2);
  });

  it("returns null for 404/204 and throws RttError (no token in the message) otherwise", async () => {
    const c404 = new RttClient({ token: "the-secret", fetch: fakeRtt({ direct: true, status: 404 }).fetch, now: () => T0 });
    expect(await c404.progress(train)).toBeNull();
    const c204 = new RttClient({ token: "the-secret", fetch: fakeRtt({ direct: true, status: 204 }).fetch, now: () => T0 });
    expect(await c204.departures("PAD", "RDG")).toEqual([]);
    const c429 = new RttClient({ token: "the-secret", fetch: fakeRtt({ direct: true, status: 429 }).fetch, now: () => T0 });
    const err = await c429.progress(train).catch((e) => e);
    expect(err).toBeInstanceOf(RttError);
    expect(err.message).toBe("RTT data failed: HTTP 429");
  });

  it("reports a bad token as a token failure", async () => {
    const c = new RttClient({ token: "wrong", fetch: fakeRtt({ direct: false }).fetch, now: () => T0 });
    const err = await c.progress(train).catch((e) => e);
    expect(err.message).toBe("RTT token failed: HTTP 401");
    expect(err.message).not.toContain("wrong");
  });

  it("asks for departures filtered to the destination and arrivals from the origin", async () => {
    const f = fakeRtt({ direct: true, body: lineUpBody([{ identity: "W1", dep: T0 + 12 * MIN }]) });
    const c = new RttClient({ token: "the-secret", fetch: f.fetch, now: () => T0 });
    await c.departures("PAD", "RDG");
    const [dep, arr] = f.calls.map((x) => Object.fromEntries(x.url.searchParams));
    expect(dep).toEqual({ code: "PAD", filterTo: "RDG" });
    expect(arr).toEqual({ code: "RDG", filterFrom: "PAD", timeWindow: "180" });
  });
});

describe("rttSource", () => {
  it("is unconfigured without RTT_TOKEN", () => {
    expect(rttSource({ KETTLE: new MemoryKV() })).toBe(noRail);
    expect(rttSource({ KETTLE: new MemoryKV(), RTT_TOKEN: "x" })).toBeInstanceOf(RttClient);
  });
});
