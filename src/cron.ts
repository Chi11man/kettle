import type { Deps } from "./handlers";
import { RttError } from "./rtt";
import { isActive, TripStore } from "./store";
import { applyTrainProgress, trainUpdateChanged } from "./trains";
import { travellers } from "./travellers";
import type { Env } from "./types";

/**
 * Every minute: follow each train trip that hasn't reached its destination station.
 * After that, location reports drive the last leg.
 */
export async function pollTrains(env: Env, deps: Deps): Promise<void> {
  const now = deps.now();
  const store = new TripStore(env.KETTLE);
  for (const traveller of travellers(env)) {
    const trip = await store.get(traveller, now);
    if (!trip || !isActive(trip) || trip.mode !== "train" || !trip.train) continue;
    if (trip.trainState?.phase === "lastLeg") continue;
    try {
      const progress = await deps.rail.progress(trip.train);
      if (!progress) continue; // service vanished from RTT: keep the last known window
      const next = applyTrainProgress(trip, progress, now);
      if (trainUpdateChanged(trip, next, now)) await store.put(next);
    } catch (e) {
      console.warn(e instanceof RttError ? e.message : `Train poll failed: ${e instanceof Error ? e.name : "unknown"}`);
    }
  }
}
