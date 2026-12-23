import { formatTime, formatWindow } from "../tripMath";
import type { User, V2Trip } from "./store";

// How a trip is shown to the household: GET /v2/trips, POST /v2/trip and the Live Activity pushes.
// No coordinates: the Worker never has any.

export const ARRIVED_VISIBLE = 10 * 60;
export const EXPIRE_AFTER_LATE = 45 * 60;

export function isGone(trip: V2Trip, now: number): boolean {
  if (trip.status === "arrived") return now >= trip.updatedAt + ARRIVED_VISIBLE;
  if (trip.status === "cancelled") return now >= trip.updatedAt + ARRIVED_VISIBLE;
  return trip.etaLate != null && now >= trip.etaLate + EXPIRE_AFTER_LATE;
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

