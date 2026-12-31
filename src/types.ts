/** A traveller id from the TRAVELLERS var, e.g. "alex" (see src/travellers.ts). */
export type Traveller = string;

export const MODES = ["drive", "walk", "transit", "train"] as const;
export type Mode = (typeof MODES)[number];

/** v2 only: the iPhone app can cycle, v1 can't. Builds that don't know a mode need to have gone before one is added here. */
export const V2_MODES = [...MODES, "cycle"] as const;
export type V2Mode = (typeof V2_MODES)[number];

export type LastLegMode = "walk" | "drive";

export type TripStatus = "enRoute" | "late" | "cancelled" | "arrived";

export interface LatLon {
  lat: number;
  lon: number;
}

export interface TrainRef {
  serviceId: string;
  runDate: string;
  fromCrs: string;
  toCrs: string;
}

export interface TrainState {
  /** waiting: not yet departed; onTrain; lastLeg: off the train, location reports drive the ETA. */
  phase: "waiting" | "onTrain" | "lastLeg";
  scheduledDeparture: number | null;
  scheduledArrival: number;
  /** Expected (or actual) arrival at the destination station. */
  expectedArrival: number;
  delayMin: number;
  polledAt: number;
}

/** Stored in KV under `trip:<traveller>`. Never returned as-is: see publicTrip(). */
export interface Trip {
  traveller: Traveller;
  destinationName: string;
  /** Private. Deleted when the trip ends. */
  destination?: LatLon;
  mode: Mode;
  /** The Shortcut's own estimate at the start, in seconds. */
  travelSeconds: number;
  train?: TrainRef;
  lastLegMode?: LastLegMode;
  leftAt: number;
  etaEarly: number | null;
  etaLate: number | null;
  status: TripStatus;
  updatedAt: number;
  arrivedAt?: number;
  /** Last time a location or train update arrived. */
  lastLiveAt?: number;
  /** When the ETA was last recomputed from a location (throttle). */
  lastEtaAt?: number;
  /** Train trips: station → destination estimate, seconds. */
  lastLegSeconds?: number;
  /** Train trips: latest live train data. */
  trainState?: TrainState;
  /** Private. The one stored point (the one the current ETA came from), overwritten, deleted when the trip ends. */
  lastLocation?: { lat: number; lon: number; tst: number; acc?: number };
}

/** Minimal KV surface we use; matches Cloudflare's KVNamespace. */
export interface KV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

/** The part of Cloudflare's D1Database we use. A batch is one transaction. */
export interface Db {
  prepare(sql: string): DbStatement;
  batch(statements: DbStatement[]): Promise<{ results: Record<string, unknown>[] }[]>;
}
export interface DbStatement {
  bind(...values: (string | number | null)[]): DbStatement;
}

export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  KETTLE: KV;
  /** v2: who is in which group (src/v2/groups.ts). */
  GROUPS?: Db;
  HOUSEHOLD_TOKEN?: string;
  /** Comma-separated traveller ids, e.g. "alex,sam". Set from config.local.json. */
  TRAVELLERS?: string;
  STATUS_PUBLIC?: string;
  STATUS_LIMITER?: RateLimiter;
  /** v2: Sign in with Apple audiences (the app's bundle id), comma-separated. Set from config.local.json. */
  APPLE_CLIENT_IDS?: string;
  /** v2: per-IP sign-in and per-person invite-code attempts. */
  AUTH_LIMITER?: RateLimiter;
  /** v2: per-person limit on train look-ups, to protect the Realtime Trains quota. */
  TRAIN_LIMITER?: RateLimiter;
  /** "true" lets signed-in people replay made-up trains (testing only). Off unless config.local.json says so. */
  TRAIN_REPLAY?: string;
  RTT_TOKEN?: string;
  APPLE_MAPS_KEY_P8?: string;
  APPLE_MAPS_KEY_ID?: string;
  APPLE_TEAM_ID?: string;
  /** v2: APNs auth key (.p8) and its key id, for Live Activity pushes. Team id is APPLE_TEAM_ID. */
  APNS_KEY_P8?: string;
  APNS_KEY_ID?: string;
  /** v2: Sign in with Apple key (.p8) and its key id, used only to disconnect deleted accounts. Team id is APPLE_TEAM_ID. */
  APPLE_SIGN_IN_KEY_P8?: string;
  APPLE_SIGN_IN_KEY_ID?: string;
}
