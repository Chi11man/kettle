import type { Mode, V2Mode } from "./types";

const MIN = 60;
export const TIME_ZONE = "Europe/London";

export function floorMin(t: number): number {
  return Math.floor(t / MIN) * MIN;
}

export function ceilMin(t: number): number {
  return Math.ceil(t / MIN) * MIN;
}

export interface Window {
  etaEarly: number;
  etaLate: number;
}

/**
 * Arrival window for drive / walk / cycle / transit.
 * @param eta central estimate (unix seconds)
 * @param remainingSeconds travel time still to go; the margin is a share of this, so the window narrows en route
 */
export function roadWindow(mode: Exclude<V2Mode, "train">, eta: number, remainingSeconds: number): Window {
  const remaining = Math.max(0, remainingSeconds);
  switch (mode) {
    case "drive":
      return { etaEarly: floorMin(eta - 2 * MIN), etaLate: ceilMin(eta + Math.max(3 * MIN, 0.1 * remaining)) };
    case "walk":
      return { etaEarly: floorMin(eta - 1 * MIN), etaLate: ceilMin(eta + 2 * MIN) };
    case "cycle": // riders differ more in speed than cars do, and it adds up with distance
      return { etaEarly: floorMin(eta - 2 * MIN), etaLate: ceilMin(eta + Math.max(3 * MIN, 0.15 * remaining)) };
    case "transit":
      return { etaEarly: floorMin(eta - 2 * MIN), etaLate: ceilMin(eta + Math.max(5 * MIN, 0.15 * remaining)) };
  }
}

/**
 * Arrival window for a train trip. Returns null when the train is cancelled.
 * @param expectedArrival live expected arrival at the destination station (unix seconds)
 * @param lastLegSeconds station → destination travel time
 */
export function trainWindow(expectedArrival: number, lastLegSeconds: number, cancelled = false): Window | null {
  if (cancelled) return null;
  const lastLeg = Math.max(0, lastLegSeconds);
  const arrive = expectedArrival + lastLeg;
  return { etaEarly: floorMin(arrive - 1 * MIN), etaLate: ceilMin(arrive + Math.max(3 * MIN, 0.2 * lastLeg)) };
}

/** The middle of a window, to the nearest minute (halves go later): what the countdown ring counts down to. */
export function windowMiddle(w: Window): number {
  return Math.floor((w.etaEarly + w.etaLate) / 2 / MIN + 0.5) * MIN;
}

/** A trip nobody ended is over this long after the end of its window. */
export const EXPIRE_AFTER_LATE = 45 * MIN;
/** The safety cap on any trip, and the least a trip without a train gets. */
export const MAX_TRIP = 12 * 60 * MIN;
export const MIN_CAP = 4 * 60 * MIN;

/**
 * The safety cap: when a trip ends however its window moves or often it's extended. Twice the first journey time plus
 * an hour, between 4 and 12 hours; 12 hours for a train.
 * @param firstEta the middle of the first window; null if unknown (the least)
 */
export function tripCap(mode: V2Mode, leftAt: number, firstEta: number | null): number {
  if (mode === "train") return leftAt + MAX_TRIP;
  const wanted = firstEta == null ? 0 : 2 * (firstEta - leftAt) + 60 * MIN;
  return leftAt + Math.min(MAX_TRIP, Math.max(MIN_CAP, wanted));
}

/**
 * The hard end of a trip: 45 min after its window, or as late as the traveller extended it ("Yes, still going"), but
 * never past the cap. The phone works out the same (TripMath.swift, fixtures/trip-math.json).
 */
export function expiryTime(capAt: number, etaLate: number | null, extendedUntil: number | null = null): number {
  if (etaLate == null) return capAt;
  return Math.min(capAt, Math.max(etaLate + EXPIRE_AFTER_LATE, extendedUntil ?? 0));
}

/** Window for any mode from a central ETA and remaining travel time. */
export function windowFor(mode: Mode, eta: number, remainingSeconds: number): Window {
  // Train without live data yet (RTT unreachable at start): whole-journey estimate, train margins.
  if (mode === "train") return trainWindow(eta, 0)!;
  return roadWindow(mode, eta, remainingSeconds);
}

const hhmm = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** "18:40" in Europe/London. */
export function formatTime(t: number): string {
  return hhmm.format(new Date(t * 1000));
}

/** "18:40–18:55" (en dash). */
export function formatWindow(w: { etaEarly: number | null; etaLate: number | null }): string | null {
  if (w.etaEarly == null || w.etaLate == null) return null;
  return `${formatTime(w.etaEarly)}–${formatTime(w.etaLate)}`;
}

export const MODE_EMOJI: Record<Mode, string> = { drive: "🚗", walk: "🚶", transit: "🚇", train: "🚆" };

/** "Heading home 🚗 Home between 18:40 and 18:55" */
export function startMessage(
  destinationName: string,
  mode: Mode,
  w: { etaEarly: number | null; etaLate: number | null },
): string {
  const heading = destinationName.trim().toLowerCase() === "home" ? "Heading home" : `Heading to ${destinationName}`;
  if (w.etaEarly == null || w.etaLate == null) return `${heading} ${MODE_EMOJI[mode]} (train cancelled, will update)`;
  return `${heading} ${MODE_EMOJI[mode]} ${destinationName} between ${formatTime(w.etaEarly)} and ${formatTime(w.etaLate)}`;
}
