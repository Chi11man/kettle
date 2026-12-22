import appIcon180 from "./apple-touch-icon.png";
import APP_JS from "./app.client.js";
import icon192 from "./icon-192.png";
import icon512 from "./icon-512.png";
import PAGE_HTML from "./index.html";
import { displayName, travellers } from "../travellers";
import type { Env } from "../types";

/** The /go web app: one page, one script, a manifest and icons. Public: none of it holds secrets. */

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'unsafe-inline'",
  "connect-src 'self'",
  "img-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const SECURITY_HEADERS = {
  "content-security-policy": CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

export const MANIFEST = {
  name: "Kettle",
  short_name: "Kettle",
  description: "Share when you'll arrive.",
  start_url: "/go",
  scope: "/go",
  display: "standalone",
  background_color: "#f6f7f7",
  theme_color: "#0f766e",
  icons: [
    { src: "/go/icon-192.png", sizes: "192x192", type: "image/png" },
    { src: "/go/icon-512.png", sizes: "512x512", type: "image/png" },
    { src: "/go/apple-touch-icon.png", sizes: "180x180", type: "image/png" },
  ],
};

function asset(body: BodyInit, type: string, cache: string): Response {
  return new Response(body, { headers: { "content-type": type, "cache-control": cache, ...SECURITY_HEADERS } });
}

// Page and script revalidate each time, so a deploy reaches phones straight away.
const FRESH = "no-cache";
const DAY = "public, max-age=86400";

export const goRoutes: Record<string, (env: Env) => Response> = {
  // Who can use the app (ids and display names): the setup screen's buttons. Public, like /status's names.
  "/go/config.json": (env) =>
    asset(JSON.stringify({ travellers: travellers(env).map((id) => ({ id, name: displayName(id) })) }), "application/json", FRESH),
  "/go": () => asset(PAGE_HTML, "text/html; charset=utf-8", FRESH),
  "/go/app.js": () => asset(APP_JS, "text/javascript; charset=utf-8", FRESH),
  "/go/manifest.webmanifest": () => asset(JSON.stringify(MANIFEST), "application/manifest+json", FRESH),
  "/go/apple-touch-icon.png": () => asset(appIcon180, "image/png", DAY),
  "/go/icon-192.png": () => asset(icon192, "image/png", DAY),
  "/go/icon-512.png": () => asset(icon512, "image/png", DAY),
};
