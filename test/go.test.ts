import { describe, expect, it } from "vitest";
import APP_JS from "../src/go/app.client.js";
import { setup, TOKEN } from "./helpers";

describe("GET /go (web app)", () => {
  it("serves the page with a manifest, icon and a strict CSP, without auth", async () => {
    const { call } = setup();
    const res = await call("/go");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    const html = await res.text();
    expect(html).toContain('<link rel="manifest" href="/go/manifest.webmanifest">');
    expect(html).toContain('<link rel="apple-touch-icon" href="/go/apple-touch-icon.png">');
    expect(html).toContain('<meta name="apple-mobile-web-app-title" content="Kettle">');
    expect(html).toContain('<script src="/go/app.js"></script>');
    expect(html).not.toContain(TOKEN);
  });

  it("also answers /go/ and HEAD, but not POST", async () => {
    const { call } = setup();
    expect((await call("/go/")).status).toBe(200);
    expect((await call("/go", { method: "HEAD" })).status).toBe(200);
    expect((await call("/go", { method: "POST" })).status).toBe(405);
  });

  it("serves a manifest that installs as 'Kettle' and opens /go full-screen", async () => {
    const { call } = setup();
    const res = await call("/go/manifest.webmanifest");
    expect(res.headers.get("content-type")).toBe("application/manifest+json");
    const m = await res.json();
    expect(m).toMatchObject({ name: "Kettle", short_name: "Kettle", start_url: "/go", display: "standalone" });
    expect(m.icons.map((i: { sizes: string }) => i.sizes)).toEqual(["192x192", "512x512", "180x180"]);
  });

  it.each([
    ["/go/apple-touch-icon.png", 180],
    ["/go/icon-192.png", 192],
    ["/go/icon-512.png", 512],
  ])("serves %s as a %ipx PNG", async (path, size) => {
    const { call } = setup();
    const res = await call(path);
    expect(res.headers.get("content-type")).toBe("image/png");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([size, size]); // IHDR width, height
  });

  it("serves the script", async () => {
    const { call } = setup();
    const res = await call("/go/app.js");
    expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await res.text()).toBe(APP_JS);
  });
});

describe("app script", () => {
  it("is valid JavaScript", () => {
    expect(() => new Function(APP_JS)).not.toThrow();
  });

  it("keeps the token out of URLs: it's only ever sent as a Bearer header", () => {
    expect(APP_JS).toContain('authorization: "Bearer " + (localStorage.getItem(LS.token)');
    // Every fetch goes through api(), whose URL is a fixed path plus place/station codes,
    // except the one unauthenticated load of /go/config.json at start-up.
    expect(APP_JS.match(/fetch\(/g)).toHaveLength(2);
    expect(APP_JS.match(/fetch\("\/go\/config\.json"/g)).toHaveLength(1);
    expect(APP_JS).not.toMatch(/[?&]token=/i);
    expect(APP_JS).not.toMatch(/LS\.token\)[^;]*\+\s*["'`]?[/?&]/);
  });

  it("never uses innerHTML (server text goes in as text)", () => {
    expect(APP_JS).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });

  it("calls only endpoints the Worker serves", () => {
    const paths = [...APP_JS.matchAll(/api\("(GET|POST)", "([^"?]+)/g)].map((m) => `${m[1]} ${m[2]}`);
    expect(new Set(paths)).toEqual(
      new Set(["GET /places", "GET /status", "GET /trains", "POST /trip", "POST /trip/cancel", "POST /places", "POST /places/delete"]),
    );
  });
});
