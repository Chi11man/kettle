import type { EtaEngine, EtaQuery } from "../src/eta";
import type { GeocodeResult, PlaceFinder } from "../src/places";
import type { RailSource, TrainOption, TrainProgress } from "../src/rail";
import { RttError } from "../src/rtt";
import type { Deps } from "../src/handlers";
import { handle } from "../src/index";
import type { Env, KV } from "../src/types";
import { AppleIdVerifier } from "../src/v2/appleId";
import { FakeD1 } from "./fakeD1";
import { TEST_CLIENT_ID, testKeys } from "./appleTestKeys";

export const TOKEN = "test-household-token";
// 2026-12-20 18:00:00 Europe/London (GMT in winter)
export const T0 = Date.UTC(2026, 11, 20, 18, 0, 0) / 1000;
export const HOME = { lat: 51.46, lon: -0.97 };

export class MemoryKV implements KV {
  data = new Map<string, string>();
  ttls = new Map<string, number | undefined>();
  writes = 0;
  async get(key: string) {
    return this.data.get(key) ?? null;
  }
  async put(key: string, value: string, options?: { expirationTtl?: number }) {
    this.writes++;
    this.data.set(key, value);
    this.ttls.set(key, options?.expirationTtl);
  }
  async delete(key: string) {
    this.data.delete(key);
    this.ttls.delete(key);
  }
  raw(key: string) {
    const v = this.data.get(key);
    return v ? JSON.parse(v) : null;
  }
}

export class FakeEta implements EtaEngine {
  calls: EtaQuery[] = [];
  constructor(public answer: number | null = null) {}
  async travelSeconds(q: EtaQuery) {
    this.calls.push(q);
    return this.answer;
  }
}

/** Fake RTT: set `progressValue` / `options`, or `fail` to make calls throw. */
export class FakeRail implements RailSource {
  progressValue: TrainProgress | null = null;
  options: TrainOption[] = [];
  fail: number | null = null;
  progressCalls = 0;
  async departures() {
    if (this.fail) throw new RttError(this.fail, "data");
    return this.options;
  }
  /** v2: raw answers. `services` by "id:date"; every call is recorded. */
  services = new Map<string, unknown>();
  boards = new Map<string, unknown>();
  stopsBody: unknown = null;
  asked: string[] = [];
  private raw(what: string, body: unknown) {
    this.asked.push(what);
    if (this.fail) throw new RttError(this.fail, "data");
    return body ?? null;
  }
  async service(serviceId: string, runDate: string) {
    return this.raw(`${serviceId}:${runDate}`, this.services.get(`${serviceId}:${runDate}`));
  }
  async board(crs: string) {
    return this.raw(`board:${crs}`, this.boards.get(crs));
  }
  async stops() {
    return this.raw("stops", this.stopsBody);
  }
  async progress() {
    this.progressCalls++;
    if (this.fail) throw new RttError(this.fail, "data");
    return this.progressValue;
  }
}

export class FakePlaces implements PlaceFinder {
  station: { lat: number; lon: number } | null = null;
  names: string[] = [];
  /** Address → result for geocode(); unknown addresses are "notFound". */
  addresses = new Map<string, GeocodeResult>();
  geocoded: string[] = [];
  async findStation(name: string) {
    this.names.push(name);
    return this.station;
  }
  async geocode(address: string): Promise<GeocodeResult> {
    this.geocoded.push(address);
    return this.addresses.get(address) ?? { ok: false, reason: "notFound" };
  }
}

export function setup(envOverrides: Partial<Env> = {}) {
  const kv = new MemoryKV();
  const db = new FakeD1();
  const env: Env = { KETTLE: kv, GROUPS: db, HOUSEHOLD_TOKEN: TOKEN, TRAVELLERS: "alex,sam", STATUS_PUBLIC: "true", ...envOverrides };
  const clock = { t: T0 };
  const engine = new FakeEta();
  const rail = new FakeRail();
  const places = new FakePlaces();
  const identity = new AppleIdVerifier([TEST_CLIENT_ID], async () => [(await testKeys()).apple.jwk], () => clock.t);
  const deps: Deps = { engine, rail, places, now: () => clock.t, identity };
  const call = (path: string, init: RequestInit = {}) =>
    handle(new Request(`https://kettle.test${path}`, init), env, deps);
  return { kv, db, env, clock, engine, rail, places, deps, call, identity };
}

export const bearer = (token = TOKEN) => ({ authorization: `Bearer ${token}`, "content-type": "application/json" });
export const basic = (user: string, pass = TOKEN) => ({
  authorization: `Basic ${btoa(`${user}:${pass}`)}`,
  "content-type": "application/json",
});

export const post = (body: unknown, headers: Record<string, string> = bearer()): RequestInit => ({
  method: "POST",
  headers,
  body: typeof body === "string" ? body : JSON.stringify(body),
});

export const driveHome = (overrides: Record<string, unknown> = {}) => ({
  traveller: "sam",
  destinationName: "Home",
  destination: HOME,
  mode: "drive",
  travelSeconds: 1440,
  ...overrides,
});

export const location = (lat: number, lon: number, tst: number, extra: Record<string, unknown> = {}) => ({
  _type: "location",
  lat,
  lon,
  tst,
  acc: 10,
  ...extra,
});
