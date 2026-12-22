import { travellers } from "./travellers";
import type { Env, Traveller } from "./types";

/** Constant-time string comparison (length leaks, content doesn't). */
export function safeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function tokenOk(env: Env, candidate: string | undefined): boolean {
  const token = env.HOUSEHOLD_TOKEN;
  if (!token || !candidate) return false; // no token configured → nothing is authorised
  return safeEqual(candidate, token);
}

/** `Authorization: Bearer <HOUSEHOLD_TOKEN>` */
export function hasBearer(request: Request, env: Env): boolean {
  const m = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "");
  return tokenOk(env, m?.[1]?.trim());
}

/**
 * OwnTracks HTTP Basic auth: username = traveller id, password = HOUSEHOLD_TOKEN.
 * Returns the traveller, or null if the credentials are wrong.
 */
export function basicTraveller(request: Request, env: Env): Traveller | null {
  const m = /^Basic\s+(.+)$/i.exec(request.headers.get("authorization") ?? "");
  if (!m) return null;
  let decoded: string;
  try {
    decoded = atob(m[1].trim());
  } catch {
    return null;
  }
  const i = decoded.indexOf(":");
  if (i < 0) return null;
  const user = decoded.slice(0, i).trim().toLowerCase();
  const pass = decoded.slice(i + 1);
  if (!tokenOk(env, pass)) return null;
  return travellers(env).includes(user) ? user : null;
}
