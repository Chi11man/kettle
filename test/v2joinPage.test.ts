import { describe, expect, it } from "vitest";
import { APP_NAME } from "../src/v2/joinPage";
import { setup } from "./helpers";
import { household, signIn, v2 } from "./v2helpers";

async function homeWithInvite(s: ReturnType<typeof setup>) {
  const [alex] = await household(s, "Home", [["apple-alex", "Alex"]]);
  const { body } = await v2(s, alex, "/v2/households/invites", {});
  return body.code as string;
}

describe("GET /join/<code>: the invite link's page", () => {
  const withApp = { APPLE_CLIENT_IDS: "com.example.kettle" };

  it("shows the code and opens the app through its URL scheme (the bundle id)", async () => {
    const s = setup(withApp);
    const res = await s.call("/join/k7pq-m2xd");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/html/);
    const html = await res.text();
    expect(html).toContain("K7PQ-M2XD");
    expect(html).toContain('href="com.example.kettle://join?code=K7PQ-M2XD"');
    expect(html).toContain("<title>Road Home invite</title>");
    expect(html).toContain("You're invited to a group on Road Home");
    expect(html).toContain("Open in Road Home");
  });

  it("is locked down: no scripts, not cached, not indexed, no referrer", async () => {
    const res = await setup(withApp).call("/join/K7PQ-M2XD");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(res.headers.get("content-security-policy")).not.toContain("script-src");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await res.text()).not.toContain("<script");
  });

  it("says nothing about the household, and answers the same for real and made-up codes", async () => {
    const s = setup(withApp);
    const invite = await homeWithInvite(s);
    const real = await (await s.call(`/join/${invite}`)).text();
    const madeUp = await (await s.call("/join/2222-2222")).text();
    expect(real.replaceAll(invite, "CODE")).toBe(madeUp.replaceAll("2222-2222", "CODE"));
    expect(real.replaceAll(APP_NAME, "")).not.toContain("Home"); // the group's name; the app's has the word in it
    expect(real).not.toContain("Alex");
  });

  it("doesn't use up the invite", async () => {
    const s = setup(withApp);
    const invite = await homeWithInvite(s);
    await s.call(`/join/${invite}`);
    const { token } = await signIn(s, "apple-robin", "Robin");
    expect((await v2(s, token, "/v2/households/join", { code: invite })).status).toBe(200);
  });

  it("refuses codes that can't be invite codes, without echoing them", async () => {
    const s = setup(withApp);
    for (const bad of ["ABCD-EFG1", "%3Cscript%3E", "TOO-SHORT", "%E0%A4%A"]) {
      const res = await s.call(`/join/${bad}`);
      expect(res.status).toBe(404);
      const html = await res.text();
      expect(html).toContain("isn't valid");
      expect(html).not.toContain("<script>");
    }
  });

  it("still shows the code when sign-in isn't configured, without a broken button", async () => {
    const res = await setup({ APPLE_CLIENT_IDS: "" }).call("/join/K7PQ-M2XD");
    const html = await res.text();
    expect(html).toContain("K7PQ-M2XD");
    expect(html).not.toContain("://join");
  });

  it("only answers GET", async () => {
    expect((await setup(withApp).call("/join/K7PQ-M2XD", { method: "POST" })).status).toBe(405);
  });
});
