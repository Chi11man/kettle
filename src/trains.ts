import type { TrainProgress } from "./rail";
import { DEFAULT_LAST_LEG } from "./places";
import { trainWindow } from "./tripMath";
import type { Trip, TripStatus } from "./types";

/** A train this late (minutes) marks the trip late. */
export const LATE_THRESHOLD_MIN = 3;
/** If RTT never reports arrival, assume the traveller is off the train this long after expected arrival. */
export const NO_REPORT_GRACE = 10 * 60;
/** Without other changes, cron still writes this often so `live` stays true. */
const TRAIN_HEARTBEAT = 5 * 60;

export function lastLegSeconds(trip: Trip): number {
  return trip.lastLegSeconds ?? DEFAULT_LAST_LEG[trip.lastLegMode ?? "walk"];
}

/** Applies live train data to a train trip (window, phase, late/cancelled). */
export function applyTrainProgress(trip: Trip, p: TrainProgress, now: number): Trip {
  const phase = p.arrived || now > p.expectedArrival + NO_REPORT_GRACE ? "lastLeg" : p.departed ? "onTrain" : "waiting";
  const delayMin = Math.max(0, Math.round((p.expectedArrival - p.scheduledArrival) / 60));
  const w = trainWindow(p.expectedArrival, lastLegSeconds(trip), p.cancelled);
  const status: TripStatus = p.cancelled
    ? "cancelled"
    : delayMin >= LATE_THRESHOLD_MIN && phase !== "lastLeg"
      ? "late"
      : "enRoute";
  return {
    ...trip,
    trainState: {
      phase,
      scheduledDeparture: p.scheduledDeparture,
      scheduledArrival: p.scheduledArrival,
      expectedArrival: p.expectedArrival,
      delayMin,
      polledAt: now,
    },
    etaEarly: w?.etaEarly ?? null,
    etaLate: w?.etaLate ?? null,
    status,
    updatedAt: now,
    lastLiveAt: now,
  };
}

/** Whether a cron update is worth a KV write. */
export function trainUpdateChanged(before: Trip, after: Trip, now: number): boolean {
  const a = before.trainState;
  const b = after.trainState;
  return (
    !a || !b ||
    a.phase !== b.phase ||
    a.delayMin !== b.delayMin ||
    before.status !== after.status ||
    before.etaEarly !== after.etaEarly ||
    before.etaLate !== after.etaLate ||
    before.lastLiveAt == null || now - before.lastLiveAt >= TRAIN_HEARTBEAT
  );
}
