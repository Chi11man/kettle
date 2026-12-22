import { beforeAll, describe, expect, it, vi } from "vitest";
import { AppleMapsClient, appleMapsEngine, pemToDer } from "../src/appleMaps";
import { noLiveEta } from "../src/eta";
import { MemoryKV, T0 } from "./helpers";

const KEY_ID = "ABC123DEFG";
const TEAM_ID = "DEF123GHIJ";
let pem: string;
let publicKey: CryptoKey;

function toPem(der: ArrayBuffer): string {
  const b64 = btoa(String.fromCharCode(...new Uint8Array(der)));
  return `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`;
}

const b64urlDecode = (s: string) => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const decodePart = (s: string) => JSON.parse(new TextDecoder().decode(b64urlDecode(s)));

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  pem = toPem(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  publicKey = pair.publicKey;
});

interface Call {
  url: URL;
  auth: string | null;
}

/** Fake Apple: /v1/token hands out acc-1, acc-2…; /v1/etas answers from `eta`. */
function fakeApple(opts: { eta?: number; etasStatus?: number[]; tokenStatus?: number; expiresIn?: number; etasBody?: unknown } = {}) {
  const calls: Call[] = [];
  let tokens = 0;
  const etasStatus = [...(opts.etasStatus ?? [])];
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const auth = new Headers(init?.headers).get("authorization");
    calls.push({ url, auth });
    if (url.pathname === "/v1/token") {
      if (opts.tokenStatus) return new Response(JSON.stringify({ message: "no" }), { status: opts.tokenStatus });
      tokens++;
      return Response.json({ accessToken: `acc-${tokens}`, expiresInSeconds: opts.expiresIn ?? 1800 });
    }
    if (url.pathname === "/v1/etas") {
      const status = etasStatus.shift() ?? 200;
      if (status !== 200) return new Response(JSON.stringify({ message: "err", details: [] }), { status });
      return Response.json(
        opts.etasBody ?? {
          etas: [{
            destination: { latitude: 51.46, longitude: -0.97 },
            transportType: "AUTOMOBILE",
            distanceMeters: 9550,
            expectedTravelTimeSeconds: opts.eta ?? 975,
            staticTravelTimeSeconds: 540,
          }],
        },
      );
    }
    return new Response("not found", { status: 404 });
  });
  return { fetch, calls };
}

function client(fake: ReturnType<typeof fakeApple>, clock = { t: T0 }) {
  return {
    clock,
    c: new AppleMapsClient({ keyP8: pem, keyId: KEY_ID, teamId: TEAM_ID, fetch: fake.fetch, now: () => clock.t }),
  };
}

const query = { origin: { lat: 51.53, lon: -0.9 }, destination: { lat: 51.46, lon: -0.97 }, mode: "drive" as const, now: T0 };

describe("auth JWT", () => {
  it("has the header and claims Apple requires and a valid ES256 signature", async () => {
    const { c } = client(fakeApple());
    const jwt = await c.authToken();
    const [h, p, s] = jwt.split(".");
    expect(decodePart(h)).toEqual({ alg: "ES256", kid: KEY_ID, typ: "JWT" });
    expect(decodePart(p)).toEqual({ iss: TEAM_ID, iat: T0, exp: T0 + 1800, scope: "server_api" });
    const sig = b64urlDecode(s);
    expect(sig.length).toBe(64); // raw r||s
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      sig,
      new TextEncoder().encode(`${h}.${p}`),
    );
    expect(ok).toBe(true);
  });

  it("accepts a .p8 pasted with literal \\n sequences", () => {
    expect(pemToDer(pem.replace(/\n/g, "\\n"))).toEqual(pemToDer(pem));
  });
});

describe("token exchange", () => {
  it("exchanges the JWT at /v1/token and caches the access token until shortly before expiry", async () => {
    const fake = fakeApple();
    const { c, clock } = client(fake);
    expect(await c.accessToken()).toBe("acc-1");
    expect(fake.calls[0].url.href).toBe("https://maps-api.apple.com/v1/token");
    expect(fake.calls[0].auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);

    clock.t = T0 + 1800 - 61;
    expect(await c.accessToken()).toBe("acc-1");
    clock.t = T0 + 1800 - 60;
    expect(await c.accessToken()).toBe("acc-2");
    expect(fake.calls.filter((x) => x.url.pathname === "/v1/token")).toHaveLength(2);
  });
});

describe("/v1/etas", () => {
  it("sends origin, destination and transport type with the access token", async () => {
    const fake = fakeApple({ eta: 975 });
    const { c } = client(fake);
    expect(await c.travelSeconds(query)).toBe(975);
    const etas = fake.calls.find((x) => x.url.pathname === "/v1/etas")!;
    expect(etas.url.searchParams.get("origin")).toBe("51.53,-0.9");
    expect(etas.url.searchParams.get("destinations")).toBe("51.46,-0.97");
    expect(etas.url.searchParams.get("transportType")).toBe("Automobile");
    expect(etas.auth).toBe("Bearer acc-1");
  });

  it.each([
    ["walk", "Walking"],
    ["transit", "Transit"],
  ] as const)("maps %s to %s", async (mode, type) => {
    const fake = fakeApple();
    const { c } = client(fake);
    await c.travelSeconds({ ...query, mode });
    expect(fake.calls.at(-1)!.url.searchParams.get("transportType")).toBe(type);
  });

  it("reuses one access token across ETA calls", async () => {
    const fake = fakeApple();
    const { c } = client(fake);
    await c.travelSeconds(query);
    await c.travelSeconds(query);
    expect(fake.calls.map((x) => x.url.pathname)).toEqual(["/v1/token", "/v1/etas", "/v1/etas"]);
  });

  it("gets a fresh token and retries once on 401", async () => {
    const fake = fakeApple({ etasStatus: [401] });
    const { c } = client(fake);
    expect(await c.travelSeconds(query)).toBe(975);
    expect(fake.calls.map((x) => `${x.url.pathname} ${x.auth?.startsWith("Bearer acc") ? x.auth : ""}`)).toEqual([
      "/v1/token ",
      "/v1/etas Bearer acc-1",
      "/v1/token ",
      "/v1/etas Bearer acc-2",
    ]);
  });

  it.each([
    ["over quota (429)", { etasStatus: [429] }],
    ["server error", { etasStatus: [500] }],
    ["401 twice", { etasStatus: [401, 401] }],
    ["token refused", { tokenStatus: 401 }],
    ["empty etas", { etasBody: { etas: [] } }],
    ["malformed time", { etasBody: { etas: [{ expectedTravelTimeSeconds: "soon" }] } }],
  ])("returns null (fallback) when %s, logging no coordinates", async (_n, opts) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { c } = client(fakeApple(opts));
    expect(await c.travelSeconds(query)).toBeNull();
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).not.toMatch(/51\.|-0\.|acc-|Bearer/);
    warn.mockRestore();
  });

  it("returns null if fetch itself throws (timeout, network)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const c = new AppleMapsClient({
      keyP8: pem, keyId: KEY_ID, teamId: TEAM_ID, now: () => T0,
      fetch: async () => { throw new DOMException("timed out", "TimeoutError"); },
    });
    expect(await c.travelSeconds(query)).toBeNull();
    expect(warn.mock.calls.flat().join(" ")).toContain("TimeoutError");
    warn.mockRestore();
  });
});

describe("appleMapsEngine", () => {
  it("falls back to no live ETAs when a secret is missing", () => {
    expect(appleMapsEngine({ KETTLE: new MemoryKV(), APPLE_MAPS_KEY_P8: pem, APPLE_MAPS_KEY_ID: KEY_ID })).toBe(noLiveEta);
  });
  it("uses Apple Maps when all secrets are set", () => {
    const e = appleMapsEngine({ KETTLE: new MemoryKV(), APPLE_MAPS_KEY_P8: pem, APPLE_MAPS_KEY_ID: KEY_ID, APPLE_TEAM_ID: TEAM_ID });
    expect(e).toBeInstanceOf(AppleMapsClient);
  });
});
