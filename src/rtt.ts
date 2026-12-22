import type { RailSource, TrainOption, TrainProgress } from "./rail";
import { parseDepartures, parseService } from "./rttParse";
import type { Env, TrainRef } from "./types";

/**
 * Realtime Trains next-generation API client (https://data.rtt.io).
 * Auth: Bearer. RTT_TOKEN may be a long-life access token or a refresh token; we try it
 * directly first and, if refused, exchange it at /api/get_access_token (→ { token, validUntil }).
 * Limits (per CLAUDE.md): 30/min, 750/hour. The cron makes ≤1 call per train trip per minute.
 */

const BASE = "https://data.rtt.io";
/** Pin the API version so response shapes don't change under us. */
export const RTT_API_VERSION = "2026-12-18";
const SERVICE_CACHE_SECONDS = 50;
const TIMEOUT_MS = 8000;

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** Carries only a status and stage: never the token. */
export class RttError extends Error {
  constructor(public status: number, public stage: "token" | "data") {
    super(`RTT ${stage} failed: HTTP ${status}`);
  }
}

export interface RttConfig {
  token: string;
  fetch?: FetchFn;
  now?: () => number;
}

export class RttClient implements RailSource {
  private mode: "direct" | "refresh" = "direct";
  private access?: { token: string; expiresAt: number };
  private cache = new Map<string, { at: number; body: unknown }>();
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;

  constructor(private readonly cfg: RttConfig) {
    this.fetchFn = cfg.fetch ?? ((input, init) => fetch(input, init));
    this.now = cfg.now ?? (() => Math.floor(Date.now() / 1000));
  }

  private headers(token: string): Record<string, string> {
    return { authorization: `Bearer ${token}`, accept: "application/json", version: RTT_API_VERSION };
  }

  private async bearer(): Promise<string> {
    const token = this.cfg.token.trim();
    if (this.mode === "direct") return token;
    const now = this.now();
    if (this.access && now < this.access.expiresAt - 60) return this.access.token;
    const res = await this.fetchFn(`${BASE}/api/get_access_token`, {
      headers: this.headers(token),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      this.mode = "direct"; // neither works: report it, try again fresh next time
      throw new RttError(res.status, "token");
    }
    const body = (await res.json()) as { token?: unknown; validUntil?: unknown };
    if (typeof body.token !== "string") throw new RttError(502, "token");
    const until = typeof body.validUntil === "string" ? Date.parse(body.validUntil) / 1000 : NaN;
    this.access = { token: body.token, expiresAt: Number.isFinite(until) ? until : now + 600 };
    return body.token;
  }

  /** GET a data path. null for 204 (nothing found) and 404. */
  async get(path: string, params: Record<string, string>, cacheSeconds = 0): Promise<unknown | null> {
    const url = new URL(path, BASE);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const key = url.toString();
    const now = this.now();
    const hit = this.cache.get(key);
    if (cacheSeconds > 0 && hit && now - hit.at < cacheSeconds) return hit.body;

    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchFn(key, { headers: this.headers(await this.bearer()), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if ((res.status === 401 || res.status === 403) && attempt === 0) {
        this.mode = "refresh"; // RTT_TOKEN is a refresh token, or our access token expired
        this.access = undefined;
        continue;
      }
      if (res.status === 204 || res.status === 404) return null;
      if (!res.ok) throw new RttError(res.status, "data");
      const body: unknown = await res.json();
      if (cacheSeconds > 0) {
        for (const [k, v] of this.cache) if (now - v.at >= cacheSeconds) this.cache.delete(k);
        this.cache.set(key, { at: now, body });
      }
      return body;
    }
  }

  async departures(fromCrs: string, toCrs: string): Promise<TrainOption[]> {
    const dep = await this.get("/gb-nr/location", { code: fromCrs, filterTo: toCrs });
    if (dep == null) return [];
    // Arrival times at the destination: best effort (window size may be limited by the token).
    let arr: unknown = null;
    try {
      arr = await this.get("/gb-nr/location", { code: toCrs, filterFrom: fromCrs, timeWindow: "180" });
    } catch (e) {
      console.warn(e instanceof RttError ? e.message : "RTT arrivals failed");
    }
    return parseDepartures(dep, arr, fromCrs, toCrs);
  }

  async progress(train: TrainRef): Promise<TrainProgress | null> {
    const body = await this.get(
      "/gb-nr/service",
      { identity: train.serviceId, departureDate: train.runDate },
      SERVICE_CACHE_SECONDS,
    );
    return body == null ? null : parseService(body, train.fromCrs, train.toCrs);
  }
}

/** Unconfigured: every call fails as "not available". */
export const noRail: RailSource = {
  async departures() {
    throw new RttError(503, "data");
  },
  async progress() {
    throw new RttError(503, "data");
  },
};

export function rttSource(env: Env, fetchFn?: FetchFn): RailSource {
  return env.RTT_TOKEN ? new RttClient({ token: env.RTT_TOKEN, fetch: fetchFn }) : noRail;
}
