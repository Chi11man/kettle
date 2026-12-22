import { HttpError } from "./http";
import type { Env, Traveller } from "./types";

/** Traveller ids: lower case, start with a letter, up to 20 characters. */
const ID = /^[a-z][a-z0-9-]{0,19}$/;
export const MAX_TRAVELLERS = 10;

let cached: { raw: string; list: Traveller[] } | undefined;

/**
 * The household's travellers, from the TRAVELLERS var (comma-separated ids, set from
 * config.local.json by `npm run configure`). Throws a 500 if it's missing or malformed.
 */
export function travellers(env: Env): Traveller[] {
  const raw = env.TRAVELLERS ?? "";
  if (cached?.raw === raw) return cached.list;
  const list = raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!list.length || list.length > MAX_TRAVELLERS || !list.every((id) => ID.test(id)) || new Set(list).size !== list.length) {
    throw new HttpError(500, "TRAVELLERS is not configured: run npm run configure");
  }
  cached = { raw, list };
  return list;
}

/** "alex" → "Alex" */
export const displayName = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);
