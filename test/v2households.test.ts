import { describe, expect, it } from "vitest";
import { appleToken, newNonce } from "./appleTestKeys";
import { bearer, driveHome, post, setup, T0, TOKEN } from "./helpers";
import { auth, household, signIn, trip, v2 } from "./v2helpers";

const MIN = 60;

describe("v2 sign-in and per-person tokens", () => {
  it("creates an account on first sign-in and returns a per-person token", async () => {
    const s = setup();
    const { res, body } = await signIn(s, "apple-alex", "Alex");
    expect(res.status).toBe(200);
    expect(body.token).toMatch(/^kt2_[A-Za-z0-9_-]{43}$/);
    expect(body.user).toEqual({ id: expect.stringMatching(/^u_/), displayName: "Alex" });
    expect(body.household).toBeNull();
    expect((await v2(s, body.token, "/v2/me")).body.user.displayName).toBe("Alex");
  });

  it("needs a name for a new account, and lets the app retry with the same token", async () => {
    const s = setup();
    const nonce = newNonce();
    const identityToken = await appleToken("apple-new", nonce, T0);
    const plain = { "content-type": "application/json" };
    let res = await s.call("/v2/auth/apple", post({ identityToken, nonce }, plain));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "A new account needs a name.", reason: "nameNeeded" });
    res = await s.call("/v2/auth/apple", post({ identityToken, nonce, displayName: "Robin" }, plain));
    expect(res.status).toBe(200);
  });

  it("signs the same Apple user back in to the same account, with a new token each time", async () => {
    const s = setup();
    const first = await signIn(s, "apple-alex", "Alex");
    const again = await signIn(s, "apple-alex"); // no name the second time, as with Apple
    expect(again.res.status).toBe(200);
    expect(again.body.user.id).toBe(first.body.user.id);
    expect(again.token).not.toBe(first.token);
    expect((await v2(s, first.token, "/v2/me")).status).toBe(200); // both devices stay signed in
  });

  it("refuses a replayed identity token", async () => {
    const s = setup();
    const nonce = newNonce();
    const identityToken = await appleToken("apple-alex", nonce, T0);
    const body = { identityToken, nonce, displayName: "Alex" };
    expect((await s.call("/v2/auth/apple", post(body, {}))).status).toBe(200);
    const replay = await s.call("/v2/auth/apple", post(body, {}));
    expect(replay.status).toBe(401);
    expect(await replay.json()).toEqual({ error: "Sign in with Apple failed", reason: "replayed" });
  });

  it("refuses a forged or expired token with a reason", async () => {
    const s = setup();
    const nonce = newNonce();
    const expired = await appleToken("apple-alex", nonce, T0 - 3600);
    const res = await s.call("/v2/auth/apple", post({ identityToken: expired, nonce, displayName: "Alex" }, {}));
    expect(res.status).toBe(401);
    expect((await res.json()).reason).toBe("expired");
  });

  it("answers 503 when Sign in with Apple isn't configured", async () => {
    const s = setup();
    delete s.deps.identity;
    const nonce = newNonce();
    const res = await s.call("/v2/auth/apple", post({ identityToken: await appleToken("a", nonce, T0), nonce }, {}));
    expect(res.status).toBe(503);
  });

  it("rate-limits sign-in attempts per IP", async () => {
    const s = setup({ AUTH_LIMITER: { limit: async ({ key }) => ({ success: key !== "ip:203.0.113.9" }) } });
    const res = await s.call("/v2/auth/apple", { method: "POST", headers: { "cf-connecting-ip": "203.0.113.9" }, body: "{}" });
    expect(res.status).toBe(429);
  });

  it("signs out one device without touching the others", async () => {
    const s = setup();
    const phone = await signIn(s, "apple-alex", "Alex");
    const ipad = await signIn(s, "apple-alex");
    expect((await v2(s, phone.token, "/v2/auth/signout", {})).status).toBe(200);
    expect((await v2(s, phone.token, "/v2/me")).status).toBe(401);
    expect((await v2(s, ipad.token, "/v2/me")).status).toBe(200);
  });

  it("keeps v1 and v2 credentials apart", async () => {
    const s = setup();
    const { token } = await signIn(s, "apple-alex", "Alex");
    expect((await s.call("/v2/me", { headers: bearer(TOKEN) })).status).toBe(401); // household token on v2
    expect((await s.call("/trip", post(driveHome(), auth(token)))).status).toBe(401); // v2 token on v1
    expect((await s.call("/v2/me", { headers: auth("kt2_made-up") })).status).toBe(401);
    expect((await s.call("/v2/me")).status).toBe(401);
  });

  it("never stores Apple's user id or a session token in the clear", async () => {
    const s = setup();
    const { token } = await signIn(s, "apple-sub-secret", "Alex");
    const everything = [...s.kv.data.entries()].flat().join("\n");
    expect(everything).not.toContain("apple-sub-secret");
    expect(everything).not.toContain(token);
  });
});

describe("v2 households and invite codes", () => {
  it("creates a household and lets others join with a single-use code", async () => {
    const s = setup();
    const { token: alex } = await signIn(s, "apple-alex", "Alex");
    const created = await v2(s, alex, "/v2/households", { name: "Home" });
    expect(created.body.household).toMatchObject({ name: "Home", members: [{ displayName: "Alex" }] });

    const invite = await v2(s, alex, "/v2/households/invites", {});
    expect(invite.body.code).toMatch(/^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
    expect(invite.body.expiresAt).toBe(T0 + 48 * 3600);

    const { token: sam } = await signIn(s, "apple-sam", "Sam");
    // Typed sloppily: lower case, no dash.
    const joined = await v2(s, sam, "/v2/households/join", { code: invite.body.code.toLowerCase().replace("-", "") });
    expect(joined.status).toBe(200);
    expect(joined.body.household.members.map((m: { displayName: string }) => m.displayName)).toEqual(["Alex", "Sam"]);

    const { token: robin } = await signIn(s, "apple-robin", "Robin");
    expect((await v2(s, robin, "/v2/households/join", { code: invite.body.code })).status).toBe(404); // used up
  });

  it("refuses unknown, malformed and expired codes the same way", async () => {
    const s = setup();
    const [alex] = await household(s, "Home", [["apple-alex", "Alex"]]);
    const { body: invite } = await v2(s, alex, "/v2/households/invites", {});
    const { token: sam } = await signIn(s, "apple-sam", "Sam");
    for (const code of ["ABCD-EFGH", "nope", "", 12345]) {
      const r = await v2(s, sam, "/v2/households/join", { code });
      expect(r.status).toBe(404);
      expect(r.body.error).toBe("That invite code isn't valid. Ask for a new one.");
    }
    s.clock.t = T0 + 48 * 3600 + 1;
    expect((await v2(s, sam, "/v2/households/join", { code: invite.code })).status).toBe(404);
  });

  it("rate-limits join attempts per person", async () => {
    const s = setup({ AUTH_LIMITER: { limit: async ({ key }) => ({ success: !key.startsWith("join:") }) } });
    const { token } = await signIn(s, "apple-sam", "Sam");
    expect((await v2(s, token, "/v2/households/join", { code: "ABCD-EFGH" })).status).toBe(429);
  });

  it("allows one household per person", async () => {
    const s = setup();
    const [alex] = await household(s, "Home", [["apple-alex", "Alex"]]);
    expect((await v2(s, alex, "/v2/households", { name: "Second" })).status).toBe(409);
    const [robin] = await household(s, "Other", [["apple-robin", "Robin"]]);
    const { body: invite } = await v2(s, robin, "/v2/households/invites", {});
    expect((await v2(s, alex, "/v2/households/join", { code: invite.code })).status).toBe(409);
  });

  it("caps a household at 10 people", async () => {
    const s = setup();
    const people = Array.from({ length: 10 }, (_, i) => [`apple-${i}`, `P${i}`] as [string, string]);
    const [first] = await household(s, "Big", people);
    expect((await v2(s, first, "/v2/households/invites", {})).status).toBe(409);
  });

  it("removes a leaver and their trip, and deletes an empty household", async () => {
    const s = setup();
    const [alex, sam] = await household(s, "Home", [["apple-alex", "Alex"], ["apple-sam", "Sam"]]);
    const hid = (await v2(s, alex, "/v2/me")).body.household.id;
    s.clock.t = T0;
    await v2(s, sam, "/v2/trip", trip({ etaEarly: T0 + 20 * MIN, etaLate: T0 + 25 * MIN }));
    expect((await v2(s, sam, "/v2/households/leave", {})).body.household).toBeNull();
    expect((await v2(s, alex, "/v2/trips")).body.trips).toEqual([]);
    expect((await v2(s, alex, "/v2/me")).body.household.members).toHaveLength(1);
    await v2(s, alex, "/v2/households/leave", {});
    expect(s.kv.data.has(`v2:household:${hid}`)).toBe(false);
  });

  it("deletes an account completely", async () => {
    const s = setup();
    const [alex, sam] = await household(s, "Home", [["apple-alex", "Alex"], ["apple-sam", "Sam"]]);
    await v2(s, sam, "/v2/trip", trip({ etaEarly: T0 + 20 * MIN, etaLate: T0 + 25 * MIN }));
    expect((await v2(s, sam, "/v2/me/delete", {})).status).toBe(200);
    expect((await v2(s, sam, "/v2/me")).status).toBe(401);
    expect((await v2(s, alex, "/v2/me")).body.household.members.map((m: { displayName: string }) => m.displayName)).toEqual(["Alex"]);
    expect((await v2(s, alex, "/v2/trips")).body.trips).toEqual([]);
    // Signing in again with the same Apple id starts afresh.
    const again = await signIn(s, "apple-sam", "Sam");
    expect(again.body.household).toBeNull();
  });
});

describe("v2 strict separation between households", () => {
  async function twoHouseholds() {
    const s = setup();
    const [alex, sam] = await household(s, "Alex & Sam", [["apple-alex", "Alex"], ["apple-sam", "Sam"]]);
    const [robin, kim] = await household(s, "Robin & Kim", [["apple-robin", "Robin"], ["apple-kim", "Kim"]]);
    return { s, alex, sam, robin, kim };
  }

  it("shows each household only its own trips", async () => {
    const { s, alex, sam, robin, kim } = await twoHouseholds();
    await v2(s, sam, "/v2/trip", trip({ destinationName: "Home", etaEarly: T0 + 20 * MIN, etaLate: T0 + 25 * MIN }));
    await v2(s, kim, "/v2/trip", trip({ destinationName: "Gym", etaEarly: T0 + 30 * MIN, etaLate: T0 + 35 * MIN }));

    const ours = (await v2(s, alex, "/v2/trips")).body.trips;
    const theirs = (await v2(s, robin, "/v2/trips")).body.trips;
    expect(ours.map((t: { traveller: string }) => t.traveller)).toEqual(["Sam"]);
    expect(theirs.map((t: { traveller: string }) => t.traveller)).toEqual(["Kim"]);
    expect(JSON.stringify(ours)).not.toMatch(/Kim|Robin|Gym/);
    expect(JSON.stringify(theirs)).not.toMatch(/Sam|Alex|Home"/);
  });

  it("ignores household or traveller ids in a request: they always come from the caller's account", async () => {
    const { s, alex, robin } = await twoHouseholds();
    const robinsHousehold = (await v2(s, robin, "/v2/me")).body.household;
    await v2(s, alex, "/v2/trip", trip({ etaEarly: T0 + 20 * MIN, etaLate: T0 + 25 * MIN, householdId: robinsHousehold.id, travellerId: robinsHousehold.members[0].id }));
    expect((await v2(s, robin, "/v2/trips")).body.trips).toEqual([]);
    expect((await v2(s, alex, "/v2/trips")).body.trips).toHaveLength(1);
  });

  it("doesn't let one household see the other's members", async () => {
    const { s, alex } = await twoHouseholds();
    const me = (await v2(s, alex, "/v2/me")).body;
    expect(me.household.members.map((m: { displayName: string }) => m.displayName)).toEqual(["Alex", "Sam"]);
  });

  it("keeps v2 trips out of v1 /status and v1 trips out of /v2/trips", async () => {
    const { s, sam, alex } = await twoHouseholds();
    await v2(s, sam, "/v2/trip", trip({ etaEarly: T0 + 20 * MIN, etaLate: T0 + 25 * MIN }));
    await s.call("/trip", post(driveHome()));
    const status = await (await s.call("/status")).json();
    expect(status.trips.map((t: { traveller: string }) => t.traveller)).toEqual(["Sam"]); // the v1 traveller "sam"
    expect(status.trips[0].destinationName).toBe("Home");
    const v2trips = (await v2(s, alex, "/v2/trips")).body.trips;
    expect(v2trips).toHaveLength(1);
    expect(v2trips[0].travellerId).toMatch(/^u_/);
    expect([...s.kv.data.keys()].filter((k) => !k.startsWith("v2:"))).toEqual(["trip:sam"]);
  });
});
