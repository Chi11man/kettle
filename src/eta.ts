import type { LatLon, Mode } from "./types";

export interface EtaQuery {
  origin: LatLon;
  destination: LatLon;
  mode: Exclude<Mode, "train">;
  /** Unix seconds; departure time for the estimate. */
  now: number;
}

/**
 * Live travel-time source. Returns remaining travel seconds from origin to destination,
 * or null if it has no answer (then the trip falls back to the Shortcut's own estimate).
 */
export interface EtaEngine {
  travelSeconds(query: EtaQuery): Promise<number | null>;
}

/** W1 production engine: no live source yet (Apple Maps arrives in W2). */
export const noLiveEta: EtaEngine = {
  async travelSeconds() {
    return null;
  },
};
