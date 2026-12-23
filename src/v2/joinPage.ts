import type { Env } from "../types";
import { normaliseInviteCode } from "./crypto";

// GET /join/<code>: the page an invite link opens. A tap on "Open in Kettle" opens the app with the code
// (custom URL scheme = the app's bundle id, the first of APPLE_CLIENT_IDS). The page never looks the code up:
// it says nothing about any household and can't be used to test which codes exist.

const CSP = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy": CSP,
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "cache-control": "no-store",
  "x-robots-tag": "noindex",
};
/** The app's name, as on the Home Screen (Kettle/Shared/Config.swift). */
export const APP_NAME = "Two Sugars";
const SCHEME = /^[A-Za-z][A-Za-z0-9.+-]{0,154}$/;

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The app's URL scheme, or null when sign-in isn't configured. */
export function appScheme(env: Env): string | null {
  const first = (env.APPLE_CLIENT_IDS ?? "").split(",").map((s) => s.trim()).find(Boolean);
  return first && SCHEME.test(first) ? first : null;
}

function page(title: string, body: string, status: number): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{font:17px -apple-system,system-ui,sans-serif;margin:0;padding:48px 24px;text-align:center;background:#f6f7f7;color:#111}
h1{font-size:22px}.code{font:600 32px ui-monospace,Menlo,monospace;letter-spacing:2px;margin:16px 0}
a.button{display:inline-block;background:#0f766e;color:#fff;text-decoration:none;padding:14px 28px;border-radius:12px;font-weight:600}
p{color:#555;max-width:28em;margin:16px auto}</style></head><body>${body}</body></html>`;
  return new Response(html, { status, headers: HEADERS });
}

export function joinPage(rawCode: string, env: Env): Response {
  let decoded = rawCode;
  try {
    decoded = decodeURIComponent(rawCode);
  } catch {
    // keep it raw: it will fail the check below
  }
  const code = normaliseInviteCode(decoded);
  if (!code) {
    return page(`${APP_NAME} invite`, `<h1>This invite link isn't valid</h1><p>Ask for a new one.</p>`, 404);
  }
  const scheme = appScheme(env);
  const open = scheme
    ? `<p><a class="button" href="${escapeHtml(`${scheme}://join?code=${code}`)}">Open in ${APP_NAME}</a></p>`
    : "";
  return page(
    `${APP_NAME} invite`,
    `<h1>You're invited to a household on ${APP_NAME}</h1><div class="code">${escapeHtml(code)}</div>${open}
<p>Or open ${APP_NAME}, sign in, and enter this code. It works once, within 48 hours of being made.</p>`,
    200,
  );
}
