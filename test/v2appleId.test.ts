import { describe, expect, it, vi } from "vitest";
import { AppleAuthError, AppleIdVerifier, appleKeysFromNetwork, APPLE_KEYS_URL, type AppleJwk } from "../src/v2/appleId";
import { base64urlEncode, sha256Hex } from "../src/v2/crypto";
import { appleToken, newNonce, signToken, TEST_CLIENT_ID, TEST_KID, testKeys } from "./appleTestKeys";
import { T0 } from "./helpers";

async function verifier(now = T0, keys?: (refresh: boolean) => Promise<AppleJwk[]>) {
  const { apple } = await testKeys();
  return new AppleIdVerifier([TEST_CLIENT_ID], keys ?? (async () => [apple.jwk]), () => now);
}

async function reason(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "accepted";
  } catch (e) {
    if (e instanceof AppleAuthError) return e.reason;
    throw e;
  }
}

describe("Sign in with Apple token verification", () => {
  it("accepts a genuine token and returns Apple's user id", async () => {
    const nonce = newNonce();
    const id = await (await verifier()).verify(await appleToken("apple-sub-1", nonce, T0), nonce);
    expect(id).toEqual({ sub: "apple-sub-1", nonceHash: await sha256Hex(nonce), exp: T0 + 600 });
  });

  it("accepts aud as a list containing our client id", async () => {
    const nonce = newNonce();
    const token = await appleToken("s", nonce, T0, { aud: ["other.app", TEST_CLIENT_ID] });
    expect(await reason((await verifier()).verify(token, nonce))).toBe("accepted");
  });

  it("refuses a token signed with a key Apple never published", async () => {
    const nonce = newNonce();
    const { impostor } = await testKeys();
    const token = await appleToken("s", nonce, T0, {}, impostor.privateKey);
    expect(await reason((await verifier()).verify(token, nonce))).toBe("badSignature");
  });

  it("refuses a tampered payload", async () => {
    const nonce = newNonce();
    const [h, , s] = (await appleToken("s", nonce, T0)).split(".");
    const forged = base64urlEncode(new TextEncoder().encode(JSON.stringify({ iss: "https://appleid.apple.com", aud: TEST_CLIENT_ID, exp: T0 + 600, sub: "someone-else", nonce: await sha256Hex(nonce) })));
    expect(await reason((await verifier()).verify(`${h}.${forged}.${s}`, nonce))).toBe("badSignature");
  });

  it.each([
    ["alg none", { alg: "none", kid: TEST_KID }],
    ["HS256 (algorithm confusion)", { alg: "HS256", kid: TEST_KID }],
    ["no kid", { alg: "RS256" }],
  ])("refuses %s", async (_name, header) => {
    const nonce = newNonce();
    const token = await signToken(header, { iss: "https://appleid.apple.com", aud: TEST_CLIENT_ID, exp: T0 + 600, sub: "s", nonce: await sha256Hex(nonce) });
    expect(await reason((await verifier()).verify(token, nonce))).toBe("malformed");
  });

  it.each([
    ["wrong issuer", { iss: "https://evil.example" }, "wrongIssuer"],
    ["another app's audience", { aud: "com.someone.else" }, "wrongAudience"],
    ["expired", { exp: T0 - 120 }, "expired"],
    ["no expiry", { exp: undefined }, "expired"],
    ["issued in the future", { iat: T0 + 3600 }, "notYetValid"],
    ["no subject", { sub: "" }, "malformed"],
  ])("refuses a token with %s", async (_name, overrides, expected) => {
    const nonce = newNonce();
    const token = await appleToken("s", nonce, T0, overrides);
    expect(await reason((await verifier()).verify(token, nonce))).toBe(expected);
  });

  it("allows a minute of clock skew on expiry", async () => {
    const nonce = newNonce();
    const token = await appleToken("s", nonce, T0, { exp: T0 - 30 });
    expect(await reason((await verifier()).verify(token, nonce))).toBe("accepted");
  });

  it("binds the token to the app's nonce", async () => {
    const nonce = newNonce();
    const token = await appleToken("s", nonce, T0);
    const v = await verifier();
    expect(await reason(v.verify(token, newNonce()))).toBe("nonce"); // a different nonce
    expect(await reason(v.verify(token, "short"))).toBe("nonce"); // too short to be random
    const noNonce = await appleToken("s", nonce, T0, { nonce: undefined });
    expect(await reason(v.verify(noNonce, nonce))).toBe("nonce");
  });

  it.each([["not a jwt"], ["a.b"], ["!!!.###.$$$"], ["x".repeat(9000)]])("refuses junk: %s", async (junk) => {
    expect(await reason((await verifier()).verify(junk, newNonce()))).toBe("malformed");
  });

  it("refetches Apple's keys once when it meets an unknown key id (key rotation)", async () => {
    const { apple } = await testKeys();
    const calls: boolean[] = [];
    const v = await verifier(T0, async (refresh) => {
      calls.push(refresh);
      return refresh ? [apple.jwk] : [{ ...apple.jwk, kid: "old-key" }];
    });
    const nonce = newNonce();
    expect(await reason(v.verify(await appleToken("s", nonce, T0), nonce))).toBe("accepted");
    expect(calls).toEqual([false, true]);
  });

  it("refuses a kid Apple doesn't publish, even after refreshing", async () => {
    const { apple } = await testKeys();
    const v = await verifier(T0, async () => [{ ...apple.jwk, kid: "other" }]);
    const nonce = newNonce();
    expect(await reason(v.verify(await appleToken("s", nonce, T0), nonce))).toBe("unknownKey");
  });
});

describe("Apple's public keys from the network", () => {
  it("fetches once, caches for 6 h, and refreshes on demand at most once a minute", async () => {
    let now = T0;
    const fetchFn = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe(APPLE_KEYS_URL);
      return new Response(JSON.stringify({ keys: [{ kty: "RSA", kid: `k${fetchFn.mock.calls.length}`, n: "x", e: "AQAB" }] }));
    });
    const keys = appleKeysFromNetwork(fetchFn as unknown as typeof fetch, () => now);
    expect((await keys(false))[0].kid).toBe("k1");
    expect((await keys(false))[0].kid).toBe("k1");
    expect((await keys(true))[0].kid).toBe("k1"); // refresh within a minute: cached
    now += 61;
    expect((await keys(true))[0].kid).toBe("k2");
    now += 6 * 3600;
    expect((await keys(false))[0].kid).toBe("k3");
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("keeps using cached keys if Apple is briefly unreachable", async () => {
    let now = T0;
    let up = true;
    const fetchFn = async () => (up ? new Response(JSON.stringify({ keys: [{ kty: "RSA", kid: "k", n: "x", e: "AQAB" }] })) : new Response("", { status: 503 }));
    const keys = appleKeysFromNetwork(fetchFn as unknown as typeof fetch, () => now);
    await keys(false);
    up = false;
    now += 7 * 3600;
    expect((await keys(false))[0].kid).toBe("k");
  });
});
