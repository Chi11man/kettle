import { ceilMin, floorMin, type Window } from "../tripMath";
import type { V2TrainState, V2Trip } from "./store";
import type { RideProgress } from "./trainParse";

// What the household is told about a train, from its live progress. Pure, so it's all unit tested.

const MIN = 60;
/** Minutes late from which the trip shows amber. */
export const LATE_FROM = 3;
/** If Realtime Trains never reports the arrival, a train that left counts as in this long after it was expected. */
export const NO_REPORT_GRACE = 10 * MIN;

/**
 * The live window: from the expected arrival, to a small margin after it. The margin starts at 2 minutes and
 * grows by a fifth of the delay (up to 10 minutes): late trains tend to get later. `lastLeg` moves both ends.
 */
export function liveTrainWindow(expected: number, delaySeconds: number, lastLeg: number): Window {
  const margin = Math.min(10 * MIN, 2 * MIN + 0.2 * Math.max(0, delaySeconds));
  return { etaEarly: floorMin(expected + lastLeg), etaLate: ceilMin(expected + lastLeg + margin) };
}

/** "On time", "5 min late", then the arrival platform once it's known: "5 min late · Platform 3". */
export function rideStatusText(delayMin: number, platform: string | null): string {
  return [delayMin >= 1 ? `${delayMin} min late` : "On time", ...(platform ? [`Platform ${platform}`] : [])].join(" · ");
}

type Live = Omit<V2TrainState, "leftAt" | "serviceId" | "runDate" | "toCrs">;

/** `now`: the real time. `trainNow`: the train's clock (the same, except in a replay). */
export function rideState(p: RideProgress, lastLeg: number, now: number, trainNow = now): Live {
  if (p.cancelledText) {
    return { status: "cancelled", etaEarly: null, etaLate: null, endText: p.cancelledText, cancelledAt: now, updatedAt: now };
  }
  const arrived = p.arrived || (p.departed && trainNow > p.expectedArrival + NO_REPORT_GRACE);
  const delay = p.expectedArrival - p.scheduledArrival;
  const window = liveTrainWindow(p.expectedArrival, arrived ? 0 : delay, lastLeg);
  if (arrived && lastLeg === 0) return { status: "arrived", ...window, arrivedAt: p.expectedArrival, updatedAt: now };
  // The final leg: no more live news. The phone (or "I've arrived") ends the trip.
  if (arrived) return { status: "enRoute", ...window, statusText: `Train in at ${p.toName}`, offTrain: true, updatedAt: now };
  const delayMin = Math.round(delay / MIN);
  return {
    status: "enRoute",
    ...window,
    statusText: rideStatusText(delayMin, p.platform),
    ...(delayMin >= LATE_FROM ? { late: true } : {}),
    ...(p.platform ? { platform: p.platform } : {}),
    updatedAt: now,
  };
}

/** Whether the household would see any difference. */
export function rideChanged(before: V2Trip, after: Live): boolean {
  return before.status !== after.status || before.etaEarly !== after.etaEarly || before.etaLate !== after.etaLate ||
    before.statusText !== after.statusText || !!before.late !== !!after.late || !!before.offTrain !== !!after.offTrain;
}
