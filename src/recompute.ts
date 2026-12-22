import type { EtaEngine } from "./eta";
import { lastLegSeconds } from "./trains";
import { trainWindow, windowFor } from "./tripMath";
import type { Trip } from "./types";

/**
 * Recomputes a trip's window from its latest location.
 * Live engine answer if there is one; otherwise the Shortcut's starting estimate
 * with elapsed-time adjustment (the margin shrinks as remaining time shrinks).
 *
 * Throttling, write rules and auto-arrive live in locationReport.ts.
 */
export async function recompute(trip: Trip, engine: EtaEngine, now: number): Promise<Trip> {
  if (trip.mode === "train") return recomputeLastLeg(trip, engine, now);
  let eta = trip.leftAt + trip.travelSeconds;
  let remaining = Math.max(0, eta - now);

  if (trip.lastLocation && trip.destination) {
    const live = await engine.travelSeconds({
      origin: { lat: trip.lastLocation.lat, lon: trip.lastLocation.lon },
      destination: trip.destination,
      mode: trip.mode,
      now,
    });
    if (live != null && Number.isFinite(live) && live >= 0) {
      remaining = live;
      eta = now + live;
    }
  }

  const w = windowFor(trip.mode, eta, remaining);
  return { ...trip, etaEarly: w.etaEarly, etaLate: w.etaLate, updatedAt: now };
}

/** Train trips after the train has arrived: the walk/drive from the station, from location reports. */
async function recomputeLastLeg(trip: Trip, engine: EtaEngine, now: number): Promise<Trip> {
  const ts = trip.trainState;
  if (!ts || ts.phase !== "lastLeg" || trip.status === "cancelled") return trip;
  let w = trainWindow(ts.expectedArrival, lastLegSeconds(trip))!;
  if (trip.lastLocation && trip.destination) {
    const live = await engine.travelSeconds({
      origin: { lat: trip.lastLocation.lat, lon: trip.lastLocation.lon },
      destination: trip.destination,
      mode: trip.lastLegMode ?? "walk",
      now,
    });
    if (live != null && Number.isFinite(live) && live >= 0) w = trainWindow(now, live)!;
  }
  return { ...trip, etaEarly: w.etaEarly, etaLate: w.etaLate, updatedAt: now };
}
