import type { RailSource, TrainOption, TrainProgress } from "./rail";
import { parseDepartures, parseService } from "./rttParse";
import type { Env, KV, TrainRef } from "./types";

/**
 * Realtime Trains next-generation API client (https://data.rtt.io).
 * Auth: Bearer. RTT_TOKEN may be a long-life access token or a refresh token; we try it
 * directly first and, if refused, exchange it at /api/get_access_token (→ { token, validUntil }).
 * Limits: 30/min, 750/hour. The cron makes one call a minute per *service* followed (v2/trainCron.ts caps them).
 * A 429 pauses every call until Retry-After has passed. The pause is kept in KV, so a new isolate respects it.
 */

const BASE = "https://data.rtt.io";
/** Pin the API version so response shapes don't change under us. */
export const RTT_API_VERSION = "2026-12-18";
const SERVICE_CACHE_SECONDS = 50;
const BOARD_CACHE_SECONDS = 60;
/** The board looks this far back, for late trains that haven't left yet, and this far ahead. */
const BOARD_BACK = 30 * 60;
const BOARD_MINUTES = 150;
const PAUSE_KEY = "rtt:pausedUntil";
const MIN_PAUSE = 60;
const MAX_PAUSE = 3600;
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
  /** Where a 429's pause is remembered. */
  kv?: KV;
  fetch?: FetchFn;
  now?: () => number;
}

export class RttClient implements RailSource {
  private mode: "direct" | "refresh" = "direct";
  private access?: { token: string; expiresAt: number };
  private cache = new Map<string, { at: number; body: unknown }>();
  private pausedUntil = 0;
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

  /** Refuses (as a 429) while Realtime Trains has told us to wait. */
  private async checkPause(now: number): Promise<void> {
    if (now >= this.pausedUntil && this.cfg.kv) this.pausedUntil = Number((await this.cfg.kv.get(PAUSE_KEY)) ?? 0) || 0;
    if (now < this.pausedUntil) throw new RttError(429, "data");
  }

  private async pause(res: Response, now: number): Promise<void> {
    const asked = Number(res.headers.get("retry-after"));
    const seconds = Math.min(MAX_PAUSE, Math.max(MIN_PAUSE, Number.isFinite(asked) ? Math.ceil(asked) : 0));
    this.pausedUntil = now + seconds;
    await this.cfg.kv?.put(PAUSE_KEY, String(this.pausedUntil), { expirationTtl: seconds + 60 });
    console.warn(`RTT asked us to slow down: no requests for ${seconds} s`);
  }

  /** GET a data path. null for 204 (nothing found) and 404. `cacheKey`: when the URL itself changes with the time. */
  async get(path: string, params: Record<string, string>, cacheSeconds = 0, cacheKey?: string): Promise<unknown | null> {
    const url = new URL(path, BASE);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const key = cacheKey ?? url.toString();
    const now = this.now();
    const hit = this.cache.get(key);
    if (cacheSeconds > 0 && hit && now - hit.at < cacheSeconds) return hit.body;

    await this.checkPause(now);
    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchFn(url.toString(), { headers: this.headers(await this.bearer()), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if ((res.status === 401 || res.status === 403) && attempt === 0) {
        this.mode = "refresh"; // RTT_TOKEN is a refresh token, or our access token expired
        this.access = undefined;
        continue;
      }
      if (res.status === 204 || res.status === 404) return null;
      if (res.status === 429) await this.pause(res, now);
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
    const body = await this.service(train.serviceId, train.runDate);
    return body == null ? null : parseService(body, train.fromCrs, train.toCrs);
  }

  service(serviceId: string, runDate: string): Promise<unknown | null> {
    return this.get("/gb-nr/service", { identity: serviceId, departureDate: runDate }, SERVICE_CACHE_SECONDS);
  }

  board(crs: string): Promise<unknown | null> {
    const timeFrom = new Date((this.now() - BOARD_BACK) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
    return this.get("/gb-nr/location", { code: crs, timeFrom, timeWindow: String(BOARD_MINUTES) }, BOARD_CACHE_SECONDS, `board:${crs}`);
  }

  stops(): Promise<unknown | null> {
    return this.get("/data/stops", {});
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
  async service() {
    throw new RttError(503, "data");
  },
  async board() {
    throw new RttError(503, "data");
  },
  async stops() {
    throw new RttError(503, "data");
  },
};

export function rttSource(env: Env, fetchFn?: FetchFn): RailSource {
  return env.RTT_TOKEN ? new RttClient({ token: env.RTT_TOKEN, kv: env.KETTLE, fetch: fetchFn }) : noRail;
}
