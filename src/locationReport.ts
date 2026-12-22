import type { EtaEngine } from "./eta";
import { distanceMeters } from "./geo";
import { recompute } from "./recompute";
import { markArrived } from "./store";
import type { Trip } from "./types";

/** Recompute at most this often per trip… */
export const RECOMPUTE_MIN_INTERVAL = 2 * 60;
/** …and only after moving more than this since the last ETA. */
export const RECOMPUTE_MIN_MOVE_M = 200;
/** A report this close to the destination ends the trip. */
export const ARRIVE_RADIUS_M = 150;
/** Without a window change, still write this often so `live` stays true (it lapses after 10 min). */
export const LIVE_HEARTBEAT = 5 * 60;
/** OwnTracks can deliver buffered points late; older ones are ignored. */
export const MAX_POINT_AGE = 15 * 60;
/** Points vaguer than this (e.g. cell-tower fixes) are ignored. */
export const MAX_ACCURACY_M = 1000;

export interface Point {
  lat: number;
  lon: number;
  tst: number;
  acc?: number;
}

function windowChanged(a: Trip, b: Trip): boolean {
  const diff = (x: number | null, y: number | null) => x == null || y == null ? x !== y : Math.abs(x - y) >= 60;
  return diff(a.etaEarly, b.etaEarly) || diff(a.etaLate, b.etaLate);
}

/**
 * Applies one location report to an active trip.
 * Returns the trip to write to KV, or null when nothing needs writing.
 *
 * KV only ever holds one point: `lastLocation`, the point the current ETA was computed from.
 * Writes happen when the trip arrives, the window moves by ≥1 min, it's the first point,
 * or the live heartbeat is due.
 */
export async function applyLocation(trip: Trip, p: Point, engine: EtaEngine, now: number): Promise<Trip | null> {
  if (now - p.tst > MAX_POINT_AGE || p.tst > now + 5 * 60) return null;
  if (p.acc != null && p.acc > MAX_ACCURACY_M) return null;
  if (trip.lastLocation && p.tst <= trip.lastLocation.tst) return null; // duplicate or out of order

  if (trip.destination && distanceMeters(p, trip.destination) <= ARRIVE_RADIUS_M) {
    return markArrived(trip, now);
  }

  const heartbeatDue = trip.lastLiveAt == null || now - trip.lastLiveAt >= LIVE_HEARTBEAT;

  // On a train (or waiting for one) the live train drives the ETA; store no point.
  if (trip.mode === "train" && trip.trainState?.phase !== "lastLeg") {
    return heartbeatDue ? { ...trip, lastLiveAt: now } : null;
  }
  const recomputeDue =
    trip.lastEtaAt == null ||
    !trip.lastLocation ||
    (now - trip.lastEtaAt >= RECOMPUTE_MIN_INTERVAL && distanceMeters(p, trip.lastLocation) > RECOMPUTE_MIN_MOVE_M);

  if (!recomputeDue) return heartbeatDue ? { ...trip, lastLiveAt: now } : null;

  const point = { lat: p.lat, lon: p.lon, tst: p.tst, ...(p.acc != null ? { acc: p.acc } : {}) };
  const next = await recompute({ ...trip, lastLocation: point, lastEtaAt: now, lastLiveAt: now }, engine, now);
  const firstEta = trip.lastEtaAt == null;
  return firstEta || heartbeatDue || windowChanged(trip, next) ? next : null;
}
