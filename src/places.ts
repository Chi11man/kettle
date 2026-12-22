import type { EtaEngine } from "./eta";
import type { LastLegMode, LatLon } from "./types";

export type GeocodeResult = { ok: true; point: LatLon } | { ok: false; reason: "notFound" | "unavailable" };

/** Geocoding: saved-place addresses, and railway stations (RTT gives no coordinates). */
export interface PlaceFinder {
  /** null if not found or not plausibly near `near`. Never throws. */
  findStation(name: string, near: LatLon): Promise<LatLon | null>;
  /** A UK postal address → coordinates. Never throws. */
  geocode(address: string): Promise<GeocodeResult>;
}

export const noPlaces: PlaceFinder = {
  async findStation() {
    return null;
  },
  async geocode() {
    return { ok: false, reason: "unavailable" };
  },
};

/** Used when the station can't be found or the ETA engine has no answer. */
export const DEFAULT_LAST_LEG: Record<LastLegMode, number> = { walk: 10 * 60, drive: 10 * 60 };

/** Station → destination travel time for a train trip's last leg, in seconds. */
export async function estimateLastLeg(
  places: PlaceFinder,
  engine: EtaEngine,
  stationName: string,
  destination: LatLon,
  mode: LastLegMode,
  now: number,
): Promise<number> {
  const station = await places.findStation(stationName, destination);
  if (!station) return DEFAULT_LAST_LEG[mode];
  const s = await engine.travelSeconds({ origin: station, destination, mode, now });
  return s ?? DEFAULT_LAST_LEG[mode];
}
