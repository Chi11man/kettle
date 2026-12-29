import { expiryTime, formatTime, formatWindow, tripCap } from "../tripMath";
import type { User, V2Store, V2Trip } from "./store";

// How a trip is shown to the others: GET /v2/trips, POST /v2/trip and the Live Activity pushes.
// No coordinates: the Worker never has any.

export const ARRIVED_VISIBLE = 10 * 60;
/** The end text of a trip nobody finished: not news worth an alert. */
export const TIMED_OUT = "Trip ended";

export const capOf = (trip: V2Trip): number => trip.capAt ?? tripCap(trip.mode, trip.leftAt, null);
export const expiresAt = (trip: V2Trip): number => expiryTime(capOf(trip), trip.etaLate, trip.extendedUntil);

export function isGone(trip: V2Trip, now: number): boolean {
  if (trip.status === "arrived") return now >= trip.updatedAt + ARRIVED_VISIBLE;
  if (trip.status === "cancelled") return now >= trip.updatedAt + ARRIVED_VISIBLE;
  return now >= expiresAt(trip);
}

/** A trip still marked as under way after its hard end has ended, whatever KV says. */
export function endedIfExpired(trip: V2Trip, now: number): V2Trip {
  if (trip.status !== "enRoute" || !isGone(trip, now)) return trip;
  const at = expiresAt(trip);
  return { ...trip, status: "cancelled", endText: TIMED_OUT, cancelledAt: at, updatedAt: at };
}

/** The stored trip as it stands now. Everything that acts on a trip reads it this way. */
export async function currentTrip(store: V2Store, userId: string, now: number): Promise<V2Trip | null> {
  const recorded = await store.recordedTrip(userId);
  const trip = recorded && endedIfExpired(recorded, now); // first: one that ran out of time says so for a while
  return trip && store.unlessOver(trip);
}

export function publicTrip(trip: V2Trip, traveller: User, now: number) {
  // Told late: the cron has said so. In a replay its clock runs ahead of `now`.
  const overdue = trip.status === "enRoute" && trip.etaLate != null && (now > trip.etaLate || trip.lateToldFor === trip.etaLate);
  const late = overdue || (trip.status === "enRoute" && trip.late === true);
  const status = trip.status === "enRoute" ? (late ? "late" : "enRoute") : trip.status;
  const statusText =
    status === "arrived" ? `Arrived ${formatTime(trip.arrivedAt ?? trip.updatedAt)}`
    : status === "cancelled" ? (trip.endText ?? "Cancelled")
    : overdue ? "Running late" // whatever it said before ("On time", "5 min late") has stopped being true
    : (trip.statusText ?? (late ? "Running late" : "On the way"));
  return {
    travellerId: traveller.id,
    traveller: traveller.displayName,
    destinationName: trip.destinationName,
    mode: trip.mode,
    leftAt: trip.leftAt,
    etaEarly: trip.etaEarly,
    etaLate: trip.etaLate,
    window: formatWindow(trip),
    leftText: `left ${formatTime(trip.leftAt)}`,
    status,
    statusText,
    updatedAt: trip.updatedAt,
  };
}

