import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppleAccountClient, appleAccountFromEnv } from "../src/v2/appleAccount";
import { base64urlDecode, base64urlEncode } from "../src/v2/crypto";
import { T0 } from "./helpers";
import { world, type World } from "./world";

// Deleting an account disconnects Sign in with Apple: a one-time code in, its token revoked at once, and nothing kept.

const CODE = "c0de-from-apple.0.abcd.efgh", REFRESH = "refresh-token-xyz", ACCESS = "access-token-xyz";
const b64 = (o: unknown) => base64urlEncode(new TextEncoder().encode(JSON.stringify(o)));
const decode = (part: string) => JSON.parse(new TextDecoder().decode(base64urlDecode(part)));

let lines: string[];
beforeEach(() => {
  lines = [];
  for (const how of ["log", "warn", "error"] as const) vi.spyOn(console, how).mockImplementation((...a) => void lines.push(a.join(" ")));
});
afterEach(() => vi.restoreAllMocks());

type Answer = () => Response | Promise<Response>;
const ok = (sub: string, o: object = {}): Answer => () => Response.json({ refresh_token: REFRESH, access_token: ACCESS, id_token: `${b64({})}.${b64({ sub })}.sig`, ...o });
const status = (code: number): Answer => () => Response.json({ error: "invalid_grant" }, { status: code });
const revoked: Answer = () => new Response(null, { status: 200 });
const down: Answer = () => { throw new TypeError(`fetch failed ${CODE}`); };

/** Apple's servers, answering in turn. */
async function apple(...answers: Answer[]) {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const der = new Uint8Array((await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer);
  const label = ["PRIVATE", "KEY"].join(" ");
  const keyP8 = `-----BEGIN ${label}-----\n${btoa(String.fromCharCode(...der))}\n-----END ${label}-----`;
  const asked: { url: string; form: URLSearchParams }[] = [];
  const client = new AppleAccountClient({
    keyP8, keyId: "KEY1234567", teamId: "TEAM123456", clientId: "com.example.kettle", now: () => T0,
    fetch: async (url, init) => { asked.push({ url, form: new URLSearchParams(init!.body as string) }); return answers.shift()!(); },
  });
  return { client, asked, publicKey: pair.publicKey };
}

const remove = (w: World, who: string, body?: unknown) => w.post(who, "/v2/me/delete", body);
/** Nothing of Sam's is left, but for records that expire by themselves within hours. */
function expectGone(w: World, id: string) {
  for (const table of ["people", "memberships", "groups", "invites"]) expect(JSON.stringify(w.s.db.rows(`SELECT * FROM ${table}`))).not.toContain(id);
  for (const [key, value] of w.s.kv.data) if ((key + value).includes(id)) expect(w.s.kv.ttls.get(key)).toBeTypeOf("number");
}

describe("deleting an account", () => {
  it("exchanges the code, revokes the token, and keeps and logs neither", async () => {
    const { w, s } = await world();
    const a = await apple(ok("apple-Sam"), revoked);
    s.deps.appleAccount = a.client;
    const { status, body } = await remove(w, "Sam", { authorizationCode: CODE });
    expect([status, body]).toEqual([200, { ok: true, appleDisconnected: true }]);
    expectGone(w, w.ids.Sam);
    expect(a.asked.map((r) => r.url)).toEqual(["https://appleid.apple.com/auth/token", "https://appleid.apple.com/auth/revoke"]);
    const [exchange, revoke] = a.asked.map((r) => Object.fromEntries(r.form));
    expect(exchange).toMatchObject({ client_id: "com.example.kettle", code: CODE, grant_type: "authorization_code" });
    expect(exchange).not.toHaveProperty("redirect_uri");
    expect(revoke).toMatchObject({ client_id: "com.example.kettle", token: REFRESH, token_type_hint: "refresh_token" });

    const [header, claims, signature] = exchange.client_secret.split(".");
    expect(decode(header)).toEqual({ alg: "ES256", kid: "KEY1234567" });
    expect(decode(claims)).toEqual({ iss: "TEAM123456", iat: T0, exp: T0 + 300, aud: "https://appleid.apple.com", sub: "com.example.kettle" });
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, a.publicKey, base64urlDecode(signature), new TextEncoder().encode(`${header}.${claims}`))).toBe(true);

    const kept = JSON.stringify([...s.kv.data]) + JSON.stringify(s.db.rows("SELECT * FROM people")) + lines.join("\n");
    for (const secret of [CODE, REFRESH, ACCESS, exchange.client_secret]) expect(kept).not.toContain(secret);
    expect(lines).toContain("Apple disconnect: done");
  });

  const failures: [string, Answer[], string][] = [
    ["Apple can't be reached", [down], "TypeError"],
    ["Apple refuses the code", [status(400)], "exchange HTTP 400"],
    ["Apple won't revoke", [ok("apple-Sam"), status(400)], "revoke HTTP 400"],
    ["Apple goes away before the revoke", [ok("apple-Sam"), down, down], "TypeError"],
    ["there's no token", [ok("apple-Sam", { refresh_token: undefined, access_token: undefined })], "no token"],
    ["the answer makes no sense", [ok("", { id_token: "junk" })], "another Apple Account"],
  ];
  for (const [why, answers, logged] of failures) {
    it(`goes ahead even if ${why}, and says so`, async () => {
      const { w, s } = await world();
      s.deps.appleAccount = (await apple(...answers)).client;
      const { status, body } = await remove(w, "Sam", { authorizationCode: CODE });
      expect([status, body]).toEqual([200, { ok: true, appleDisconnected: false }]);
      expectGone(w, w.ids.Sam);
      expect(lines).toContain(`Apple disconnect: ${logged}`);
      expect(lines.join("\n")).not.toContain(CODE);
      expect((await w.get("Sam", "/v2/me")).status).toBe(401);
    });
  }

  it("tries the revoke once more if Apple stumbles: the code can't be used again", async () => {
    for (const stumble of [down, status(503)]) {
      const { w, s } = await world();
      const a = await apple(ok("apple-Sam"), stumble, revoked);
      s.deps.appleAccount = a.client;
      expect((await remove(w, "Sam", { authorizationCode: CODE })).body.appleDisconnected).toBe(true);
      expect(a.asked).toHaveLength(3);
    }
  });

  it("never disconnects someone else, whose Apple Account it was confirmed with", async () => {
    const { w, s } = await world();
    const a = await apple(ok("apple-Alex"), revoked);
    s.deps.appleAccount = a.client;
    expect((await remove(w, "Sam", { authorizationCode: CODE })).body).toEqual({ ok: true, appleDisconnected: false });
    expect(a.asked).toHaveLength(1); // nothing revoked
    expectGone(w, w.ids.Sam);
    expect((await w.get("Alex", "/v2/me")).status).toBe(200);
  });

  it("works with no code, from an older build or without Apple, and with no key set", async () => {
    for (const body of [undefined, {}, { authorizationCode: CODE }]) {
      const { w, s } = await world();
      const a = await apple();
      if (!body || !("authorizationCode" in body)) s.deps.appleAccount = a.client;
      expect((await remove(w, "Sam", body)).body).toEqual({ ok: true, appleDisconnected: false });
      expect(a.asked).toEqual([]);
      expectGone(w, w.ids.Sam);
    }
  });

  it("deletes nothing, and doesn't ask Apple, without a session, with a bad code, or if our database is down", async () => {
    const { w, s } = await world();
    const a = await apple();
    s.deps.appleAccount = a.client;
    w.tokens.Nobody = "kt2_nope";
    expect((await remove(w, "Nobody", { authorizationCode: CODE })).status).toBe(401);
    for (const code of ["", "two words", 7, null, "x".repeat(2000)]) expect((await remove(w, "Sam", { authorizationCode: code })).status).toBe(400);
    s.db.down = true;
    expect((await remove(w, "Sam", { authorizationCode: CODE })).status).toBe(503);
    s.db.down = false;
    expect(a.asked).toEqual([]);
    expect((await w.get("Sam", "/v2/me")).body.user.id).toBe(w.ids.Sam);
  });

  it("needs all of its settings", () => {
    const all = { APPLE_SIGN_IN_KEY_P8: "x", APPLE_SIGN_IN_KEY_ID: "x", APPLE_TEAM_ID: "x", APPLE_CLIENT_IDS: "x" };
    expect(appleAccountFromEnv(all)).toBeDefined();
    for (const name of Object.keys(all)) expect(appleAccountFromEnv({ ...all, [name]: "" })).toBeUndefined();
  });
});
