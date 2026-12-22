import { noLiveEta, type EtaEngine, type EtaQuery } from "./eta";
import { distanceMeters } from "./geo";
import type { GeocodeResult, PlaceFinder } from "./places";
import type { Env, LatLon } from "./types";

/**
 * Apple Maps Server API client.
 * Docs: developer.apple.com/documentation/applemapsserverapi
 *   GET /v1/token  (Bearer: our ES256-signed JWT)  → { accessToken, expiresInSeconds }
 *   GET /v1/etas   (Bearer: accessToken)           → { etas: [{ expectedTravelTimeSeconds, … }] }
 * transportType: Automobile | Transit | Walking | Cycling.
 *   GET /v1/geocode?q=…&limitToCountries=GB&searchLocation=lat,lon → { results: [{ coordinate: { latitude, longitude } }] }
 * Quota: 25,000 calls/day per team (shared with MapKit JS); over quota → HTTP 429.
 */

/** A geocoded station further than this from the destination is probably the wrong one. */
const STATION_MAX_DISTANCE_M = 40_000;

const BASE = "https://maps-api.apple.com";
const TRANSPORT: Record<EtaQuery["mode"], string> = { drive: "Automobile", walk: "Walking", transit: "Transit" };
const AUTH_TOKEN_LIFETIME = 30 * 60;
/** Refresh the access token this long before Apple says it expires. */
const REFRESH_MARGIN = 60;
const TIMEOUT_MS = 5000;

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface AppleMapsConfig {
  keyP8: string;
  keyId: string;
  teamId: string;
  fetch?: FetchFn;
  now?: () => number;
}

/** Carries only an HTTP status and a stage name: never coordinates or tokens. */
export class AppleMapsError extends Error {
  constructor(public status: number, public stage: "token" | "etas" | "geocode") {
    super(`Apple Maps ${stage} failed: HTTP ${status}`);
  }
}

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const b64urlJson = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));

/** .p8 PEM (PKCS#8) → DER bytes. Tolerates literal "\n" sequences from pasted secrets. */
export function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
  const body = pem
    .replace(/\\n/g, "\n")
    .replace(/-----(BEGIN|END) [A-Z ]+-----/g, "")
    .replace(/\s+/g, "");
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class AppleMapsClient implements EtaEngine, PlaceFinder {
  private key?: Promise<CryptoKey>;
  private access?: { token: string; expiresAt: number };
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;

  constructor(private readonly cfg: AppleMapsConfig) {
    this.fetchFn = cfg.fetch ?? ((input, init) => fetch(input, init));
    this.now = cfg.now ?? (() => Math.floor(Date.now() / 1000));
  }

  private signingKey(): Promise<CryptoKey> {
    this.key ??= crypto.subtle
      .importKey("pkcs8", pemToDer(this.cfg.keyP8), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"])
      .catch((e) => {
        this.key = undefined;
        throw e;
      });
    return this.key;
  }

  /** The JWT we sign ourselves, exchanged at /v1/token. */
  async authToken(): Promise<string> {
    const iat = this.now();
    const header = b64urlJson({ alg: "ES256", kid: this.cfg.keyId.trim(), typ: "JWT" });
    const payload = b64urlJson({ iss: this.cfg.teamId.trim(), iat, exp: iat + AUTH_TOKEN_LIFETIME, scope: "server_api" });
    const input = `${header}.${payload}`;
    // WebCrypto ECDSA returns raw r||s (64 bytes), which is exactly JWS ES256 format.
    const sig = await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      await this.signingKey(),
      new TextEncoder().encode(input),
    );
    return `${input}.${b64url(new Uint8Array(sig))}`;
  }

  /** Cached until shortly before expiry (per Worker isolate). */
  async accessToken(): Promise<string> {
    const now = this.now();
    if (this.access && now < this.access.expiresAt - REFRESH_MARGIN) return this.access.token;
    const res = await this.fetchFn(`${BASE}/v1/token`, {
      headers: { authorization: `Bearer ${await this.authToken()}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new AppleMapsError(res.status, "token");
    const body = (await res.json()) as { accessToken?: unknown; expiresInSeconds?: unknown };
    if (typeof body.accessToken !== "string" || typeof body.expiresInSeconds !== "number") {
      throw new AppleMapsError(502, "token");
    }
    this.access = { token: body.accessToken, expiresAt: now + body.expiresInSeconds };
    return body.accessToken;
  }

  /** GET with the access token; on 401 gets a fresh token and retries once. */
  private async authedGet(url: URL, stage: "etas" | "geocode"): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const res = await this.fetchFn(url.toString(), {
        headers: { authorization: `Bearer ${await this.accessToken()}` },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 401 && attempt === 0) {
        this.access = undefined; // token rejected early: get a new one and retry once
        continue;
      }
      if (!res.ok) throw new AppleMapsError(res.status, stage);
      return res.json();
    }
  }

  /** Remaining travel seconds, including traffic. Throws AppleMapsError. */
  async etaSeconds(q: EtaQuery): Promise<number> {
    const url = new URL(`${BASE}/v1/etas`);
    url.searchParams.set("origin", `${q.origin.lat},${q.origin.lon}`);
    url.searchParams.set("destinations", `${q.destination.lat},${q.destination.lon}`);
    url.searchParams.set("transportType", TRANSPORT[q.mode]);
    const body = (await this.authedGet(url, "etas")) as { etas?: Array<{ expectedTravelTimeSeconds?: unknown }> } | null;
    const t = body?.etas?.[0]?.expectedTravelTimeSeconds;
    if (typeof t !== "number" || !Number.isFinite(t) || t < 0) throw new AppleMapsError(502, "etas");
    return t;
  }

  /** PlaceFinder: a UK address → coordinates. Never throws. */
  async geocode(address: string): Promise<GeocodeResult> {
    try {
      const url = new URL(`${BASE}/v1/geocode`);
      url.searchParams.set("q", address);
      url.searchParams.set("limitToCountries", "GB");
      const body = (await this.authedGet(url, "geocode")) as {
        results?: Array<{ coordinate?: { latitude?: unknown; longitude?: unknown } }>;
      } | null;
      const c = body?.results?.[0]?.coordinate;
      if (typeof c?.latitude !== "number" || typeof c?.longitude !== "number") return { ok: false, reason: "notFound" };
      return { ok: true, point: { lat: c.latitude, lon: c.longitude } };
    } catch (e) {
      console.warn(e instanceof AppleMapsError ? e.message : "Apple Maps geocode failed");
      return { ok: false, reason: "unavailable" };
    }
  }

  /** PlaceFinder: "<name> railway station" near the destination, in GB. Never throws. */
  async findStation(name: string, near: LatLon): Promise<LatLon | null> {
    try {
      const url = new URL(`${BASE}/v1/geocode`);
      url.searchParams.set("q", `${name} railway station`);
      url.searchParams.set("limitToCountries", "GB");
      url.searchParams.set("searchLocation", `${near.lat},${near.lon}`);
      const body = (await this.authedGet(url, "geocode")) as {
        results?: Array<{ coordinate?: { latitude?: unknown; longitude?: unknown } }>;
      } | null;
      const c = body?.results?.[0]?.coordinate;
      if (typeof c?.latitude !== "number" || typeof c?.longitude !== "number") return null;
      const station = { lat: c.latitude, lon: c.longitude };
      return distanceMeters(station, near) <= STATION_MAX_DISTANCE_M ? station : null;
    } catch (e) {
      console.warn(e instanceof AppleMapsError ? e.message : "Apple Maps geocode failed");
      return null;
    }
  }

  /** EtaEngine: never throws; null means "use the fallback estimate". */
  async travelSeconds(q: EtaQuery): Promise<number | null> {
    try {
      return await this.etaSeconds(q);
    } catch (e) {
      // Log only the status/stage or error type: never the URL (it holds coordinates).
      console.warn(e instanceof AppleMapsError ? e.message : `Apple Maps ETA failed: ${e instanceof Error ? e.name : "unknown"}`);
      return null;
    }
  }
}

/** Live engine when all Apple secrets are set; otherwise the no-live fallback. */
export function appleMapsEngine(env: Env, fetchFn?: FetchFn): EtaEngine {
  const { APPLE_MAPS_KEY_P8: keyP8, APPLE_MAPS_KEY_ID: keyId, APPLE_TEAM_ID: teamId } = env;
  if (!keyP8 || !keyId || !teamId) return noLiveEta;
  return new AppleMapsClient({ keyP8, keyId, teamId, fetch: fetchFn });
}
