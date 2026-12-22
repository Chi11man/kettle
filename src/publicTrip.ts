import { displayName } from "./travellers";
import { formatTime, formatWindow } from "./tripMath";
import type { Mode, Trip, TripStatus } from "./types";

export const LIVE_WINDOW = 10 * 60;

/** The only shape a trip ever leaves the Worker in. No coordinates. */
export interface PublicTrip {
  traveller: string;
  destinationName: string;
  mode: Mode;
  leftAt: number;
  etaEarly: number | null;
  etaLate: number | null;
  window: string | null;
  leftText: string;
  status: TripStatus;
  statusText: string;
  updatedAt: number;
  live: boolean;
}


/** enRoute trips past their etaLate show as late. */
export function effectiveStatus(trip: Trip, now: number): TripStatus {
  if (trip.status === "enRoute" && trip.etaLate != null && now > trip.etaLate) return "late";
  return trip.status;
}

function trainText(trip: Trip): string | null {
  const ts = trip.trainState;
  if (trip.mode !== "train" || !ts) return null;
  if (ts.phase === "lastLeg") return trip.lastLegMode === "drive" ? "Driving from the station" : "Walking from the station";
  const delay = ts.delayMin >= 1 ? `${ts.delayMin} min late` : "on time";
  if (ts.phase === "onTrain") return `On the train · ${delay}`;
  return ts.scheduledDeparture != null ? `${formatTime(ts.scheduledDeparture)} train · ${delay}` : `Train ${delay}`;
}

function statusText(trip: Trip, status: TripStatus): string {
  switch (status) {
    case "enRoute":
      return trainText(trip) ?? "On the way";
    case "late":
      // Train trips: late because the train is late (until past etaLate, then plainly late).
      return trip.status === "late" ? (trainText(trip) ?? "Running late") : "Running late";
    case "cancelled":
      return "Train cancelled";
    case "arrived":
      return `Arrived ${formatTime(trip.arrivedAt ?? trip.updatedAt)}`;
  }
}

export function publicTrip(trip: Trip, now: number): PublicTrip {
  const status = effectiveStatus(trip, now);
  return {
    traveller: displayName(trip.traveller),
    destinationName: trip.destinationName,
    mode: trip.mode,
    leftAt: trip.leftAt,
    etaEarly: trip.etaEarly,
    etaLate: trip.etaLate,
    window: formatWindow(trip),
    leftText: `left ${formatTime(trip.leftAt)}`,
    status,
    statusText: statusText(trip, status),
    updatedAt: trip.updatedAt,
    live: trip.lastLiveAt != null && now - trip.lastLiveAt <= LIVE_WINDOW,
  };
}
