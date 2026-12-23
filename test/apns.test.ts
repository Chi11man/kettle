import { beforeAll, describe, expect, it, vi } from "vitest";
import { ApnsClient, apnsFromEnv, tokenIsDead, type PushRequest } from "../src/v2/apns";
import { T0 } from "./helpers";

const KEY_ID = "ABC123DEFG";
const TEAM_ID = "DEF123GHIJ";
const BUNDLE = "com.example.kettle";
const TOKEN = "ab".repeat(32);
let pem: string;
let publicKey: CryptoKey;

const b64urlDecode = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const decodePart = (s: string) => JSON.parse(new TextDecoder().decode(b64urlDecode(s)));

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const b64 = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey))));
  pem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`;
  publicKey = pair.publicKey;
});

const request = (o: Partial<PushRequest> = {}): PushRequest => ({
  token: TOKEN,
  env: "production",
  priority: 10,
  expiration: T0 + 900,
  payload: { aps: { timestamp: T0, event: "update", "content-state": { destinationName: "Home" } } },
  ...o,
});

function client(answers: Array<{ status: number; body?: unknown } | Error> = []) {
  const clock = { t: T0 };
  const calls: { url: string; headers: Headers; body: string }[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: new Headers(init?.headers), body: String(init?.body) });
    const next = answers.shift() ?? { status: 200 };
    if (next instanceof Error) throw next;
    return new Response(next.body === undefined ? null : JSON.stringify(next.body), { status: next.status });
  });
  const apns = new ApnsClient({ keyP8: pem, keyId: KEY_ID, teamId: TEAM_ID, bundleId: BUNDLE, fetch, now: () => clock.t });
  return { apns, calls, clock };
}

describe("APNs client", () => {
  it("signs an ES256 provider token Apple can verify: kid in the header, team and iat in the claims", async () => {
    const { apns } = client();
    const jwt = await apns.providerToken();
    const [h, p, sig] = jwt.split(".");
    expect(decodePart(h)).toEqual({ alg: "ES256", kid: KEY_ID });
    expect(decodePart(p)).toEqual({ iss: TEAM_ID, iat: T0 });
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, b64urlDecode(sig), new TextEncoder().encode(`${h}.${p}`));
    expect(ok).toBe(true);
  });

  it("reuses the provider token for 50 minutes (Apple refuses new ones more often than every 20)", async () => {
    const { apns, clock } = client();
    const first = await apns.providerToken();
    clock.t = T0 + 49 * 60;
    expect(await apns.providerToken()).toBe(first);
    clock.t = T0 + 50 * 60;
    expect(await apns.providerToken()).not.toBe(first);
  });

  it("posts a liveactivity push to the right host with Apple's headers", async () => {
    const { apns, calls } = client();
    expect(await apns.send(request({ priority: 5 }))).toEqual({ status: 200 });
    expect(await apns.send(request({ env: "development" }))).toEqual({ status: 200 });
    expect(calls[0].url).toBe(`https://api.push.apple.com/3/device/${TOKEN}`);
    expect(calls[1].url).toBe(`https://api.sandbox.push.apple.com/3/device/${TOKEN}`);
    const h = calls[0].headers;
    expect(h.get("apns-push-type")).toBe("liveactivity");
    expect(h.get("apns-topic")).toBe(`${BUNDLE}.push-type.liveactivity`);
    expect(h.get("apns-priority")).toBe("5");
    expect(h.get("apns-expiration")).toBe(String(T0 + 900));
    expect(h.get("authorization")).toMatch(/^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    expect(JSON.parse(calls[0].body)).toEqual(request().payload);
  });

  it("returns Apple's status and reason, and makes a new provider token after ExpiredProviderToken", async () => {
    const { apns, calls, clock } = client([{ status: 410, body: { reason: "Unregistered" } }, { status: 403, body: { reason: "ExpiredProviderToken" } }]);
    expect(await apns.send(request())).toEqual({ status: 410, reason: "Unregistered" });
    expect(await apns.send(request())).toEqual({ status: 403, reason: "ExpiredProviderToken" });
    clock.t = T0 + 1; // a new token has a new iat
    await apns.send(request());
    expect(calls[2].headers.get("authorization")).not.toBe(calls[1].headers.get("authorization"));
  });

  it("reports a network failure as status 0 instead of throwing", async () => {
    const { apns } = client([new TypeError("network down")]);
    expect(await apns.send(request())).toEqual({ status: 0, reason: "TypeError" });
  });

  it("knows which failures mean the token is gone for good", () => {
    expect(tokenIsDead({ status: 410, reason: "Unregistered" })).toBe(true);
    expect(tokenIsDead({ status: 400, reason: "BadDeviceToken" })).toBe(true);
    expect(tokenIsDead({ status: 400, reason: "DeviceTokenNotForTopic" })).toBe(true);
    expect(tokenIsDead({ status: 400, reason: "BadPriority" })).toBe(false);
    expect(tokenIsDead({ status: 429, reason: "TooManyRequests" })).toBe(false);
    expect(tokenIsDead({ status: 0 })).toBe(false);
  });

  it("is only set up when the key, key id, team id and bundle id are all there", () => {
    const full = { APNS_KEY_P8: "x", APNS_KEY_ID: KEY_ID, APPLE_TEAM_ID: TEAM_ID, APPLE_CLIENT_IDS: ` ${BUNDLE}, other` };
    expect(apnsFromEnv(full)).toBeInstanceOf(ApnsClient);
    expect(apnsFromEnv({ ...full, APNS_KEY_P8: undefined })).toBeUndefined();
    expect(apnsFromEnv({ ...full, APNS_KEY_ID: undefined })).toBeUndefined();
    expect(apnsFromEnv({ ...full, APPLE_TEAM_ID: undefined })).toBeUndefined();
    expect(apnsFromEnv({ ...full, APPLE_CLIENT_IDS: "" })).toBeUndefined();
  });
});
