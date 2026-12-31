import { afterEach, beforeEach, expect, it, vi } from "vitest";
import template from "../wrangler.template.toml?raw";
import { errorWord, HttpError } from "../src/http";
import { everyMinute } from "../src/index";
import { ApnsClient } from "../src/v2/apns";
import { T0 } from "./helpers";
import { MIN, world } from "./world";

// Logs hold random ids, status codes and result words. Not names, places, times, links or any part of a token, errors included.
// The train code's own lines are left until after the move to Darwin.

let lines: string[];
beforeEach(() => {
  lines = [];
  for (const how of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, how).mockImplementation((...args) => void lines.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : String(a))).join(" ")));
  }
});
afterEach(() => vi.restoreAllMocks());

const PRIVATE = [
  /Alex|Sam|Robin|Kim/i, /Quayside|Elsewhere|Home|Work/i, // people, destinations and groups
  /\d{6,}/, /\d\d:\d\d/, // Unix times, and times as shown
  /(.)\1\1\1/, // the made-up tokens are one character, repeated
  /https?:|\/v2\/|\/join/, /kt2_/, /[{}]/, // links, sessions, bodies
];
const check = () => { for (const line of lines) for (const no of PRIVATE) expect(line.replace(/\b[tu]_[\w-]{16}|device [\w-]{8}/g, "<id>")).not.toMatch(no); };

it("a busy hour of trips logs nothing private", async () => {
  const { w, s, push, home, work } = await world();
  const go = { destinationName: "Quayside" };
  const move = (leftAt: number, early: number) => w.post("Sam", "/v2/groups/trip", { ...go, mode: "drive", leftAt, etaEarly: T0 + early * MIN, etaLate: T0 + (early + 5) * MIN });
  await w.go("Sam", [home, work], go);
  await w.showing("Alex", "Sam", T0);
  s.clock.t = T0 + 5 * MIN;
  await move(T0, 30);
  await move(T0, 30); // unchanged
  await w.register("Alex", { deviceId: "alex-phone-2", kind: "start", token: "e".repeat(64) });
  await w.register("Kim", { kind: "start", token: null });
  await w.post("Robin", "/v2/push/test");
  const send = push.send.bind(push);
  push.send = async () => ({ status: 410, reason: `Gone for Sam ${T0}`, apnsId: "Sam's phone" });
  await move(T0, 40);
  push.send = send;
  s.clock.t = T0 + 46 * MIN;
  await everyMinute(s.env, s.deps); // running late
  s.clock.t = T0 + 91 * MIN;
  await everyMinute(s.env, s.deps); // its hard end
  await w.go("Sam", [home], go);
  await w.post("Sam", "/v2/groups/leave", { groupId: home });
  expect(lines.some((l) => l.includes("past its window"))).toBe(true);
  expect(lines.some((l) => l.includes("expired, ended"))).toBe(true);
  expect(lines.some((l) => /APNs update → device \S+: 410 unknown apns-id=none/.test(l))).toBe(true);
  check();
});

it("nor when things go wrong", async () => {
  const { w, s, home } = await world();
  await w.go("Sam", [home], { destinationName: "Quayside" });
  s.clock.t = T0 + 30 * MIN;
  const failure = () => Object.assign(new Error(`Sam going to Quayside at ${T0}: https://example.com/join/ABCD`), { name: "Quayside error for Sam" });
  const { put, get } = s.kv;
  const { batch } = s.db;
  const update = () => w.post("Sam", "/v2/groups/trip", { destinationName: "Quayside", mode: "drive", leftAt: T0, etaEarly: T0 + 50 * MIN, etaLate: T0 + 55 * MIN });
  s.kv.put = async () => { throw failure(); };
  expect((await update()).status).toBe(500);
  await everyMinute(s.env, s.deps);
  s.kv.put = put;
  s.kv.get = async (key) => { if (key.startsWith("v2:trip")) throw failure(); return get.call(s.kv, key); };
  await update();
  await everyMinute(s.env, s.deps);
  s.kv.get = get;
  s.db.batch = async () => { throw failure(); };
  expect((await update()).status).toBe(503);
  await everyMinute(s.env, s.deps);
  s.db.batch = batch;
  s.deps.push = { send: async () => { throw failure(); } };
  await update();
  await w.register("Alex", { deviceId: "alex-phone-2", kind: "start", token: "e".repeat(64) });
  s.deps.identity = { verify: async () => { throw failure(); } };
  await s.call("/v2/auth/apple", { method: "POST", body: JSON.stringify({ identityToken: "x", nonce: "Sam" }) });
  expect(lines.length).toBeGreaterThan(6);
  check();
});

it("an error is logged by its kind only", async () => {
  expect(errorWord(new TypeError("Sam"))).toBe("TypeError");
  expect(errorWord(new HttpError(503, "Sam"))).toBe("HTTP 503");
  expect(errorWord(Object.assign(new Error("x"), { name: "Sam's error" }))).toBe("unknown");
  expect(errorWord("Sam")).toBe("unknown");
  const apns = new ApnsClient({ keyP8: "", keyId: "", teamId: "", bundleId: "", fetch: async () => { throw new Error("Sam"); } });
  expect((await apns.send({ token: "a", env: "production", priority: 5, expiration: 0, payload: { aps: {} } })).reason).not.toContain("Sam");
});

it("Cloudflare is told not to keep logs, nor each request's address if they're ever turned on", () => {
  expect(template).toMatch(/\[observability\.logs\]\nenabled = false\ninvocation_logs = false/);
});
