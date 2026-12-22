import type { KV, Trip, Traveller } from "./types";

export const ACTIVE_TTL = 4 * 3600;
/** Arrived trips stay visible on /status for 10 minutes. */
export const ARRIVED_VISIBLE = 10 * 60;
/** Unarrived trips expire 45 minutes after etaLate. */
export const EXPIRE_AFTER_LATE = 45 * 60;

const key = (t: Traveller) => `trip:${t}`;

export function isActive(trip: Trip): boolean {
  return trip.status === "enRoute" || trip.status === "late" || trip.status === "cancelled";
}

/** True when a trip should no longer exist. */
export function isExpired(trip: Trip, now: number): boolean {
  if (trip.status === "arrived") return now >= (trip.arrivedAt ?? trip.updatedAt) + ARRIVED_VISIBLE;
  return now >= expiresAt(trip);
}

/** When an unarrived trip expires: 45 min after etaLate. */
export function expiresAt(trip: Trip): number {
  return (trip.etaLate ?? trip.leftAt + trip.travelSeconds) + EXPIRE_AFTER_LATE;
}

export class TripStore {
  constructor(private kv: KV) {}

  /** Reads a trip, deleting it (and returning null) if it has expired. */
  async get(traveller: Traveller, now: number): Promise<Trip | null> {
    const raw = await this.kv.get(key(traveller));
    if (!raw) return null;
    let trip: Trip;
    try {
      trip = JSON.parse(raw) as Trip;
    } catch {
      await this.kv.delete(key(traveller));
      return null;
    }
    if (isExpired(trip, now)) {
      await this.kv.delete(key(traveller));
      return null;
    }
    return trip;
  }

  async put(trip: Trip): Promise<void> {
    // 4 h, stretched for long trips so KV never drops one before its own expiry.
    const ttl = trip.status === "arrived"
      ? ARRIVED_VISIBLE
      : Math.max(ACTIVE_TTL, expiresAt(trip) - trip.updatedAt + 60);
    await this.kv.put(key(trip.traveller), JSON.stringify(trip), { expirationTtl: ttl });
  }

  async delete(traveller: Traveller): Promise<void> {
    await this.kv.delete(key(traveller));
  }
}

/** Ends a trip as arrived, wiping all private location data. */
export function markArrived(trip: Trip, now: number): Trip {
  const { destination: _d, lastLocation: _l, ...rest } = trip;
  return { ...rest, status: "arrived", arrivedAt: now, updatedAt: now };
}
