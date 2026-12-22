import type { KV, LastLegMode, Mode } from "./types";

export const MAX_PLACES = 20;
const KEY = "places";

/** A saved destination. Coordinates come from geocoding the address and never leave the Worker. */
export interface SavedPlace {
  id: string;
  name: string;
  address: string;
  lat: number;
  lon: number;
  /** Usual way of getting there. */
  mode: Mode;
  /** CRS code of the station nearest this place (for trains). */
  station?: string;
  /** Station → place, for trains. */
  lastLeg?: LastLegMode;
}

export type PublicPlace = Omit<SavedPlace, "lat" | "lon">;

export function publicPlace({ lat: _lat, lon: _lon, ...rest }: SavedPlace): PublicPlace {
  return rest;
}

/** All places in one KV key (no expiry): a household has a handful. */
export class PlaceStore {
  constructor(private kv: KV) {}

  async list(): Promise<SavedPlace[]> {
    const raw = await this.kv.get(KEY);
    if (!raw) return [];
    try {
      const v = JSON.parse(raw);
      return Array.isArray(v) ? (v as SavedPlace[]) : [];
    } catch {
      return [];
    }
  }

  async find(id: string): Promise<SavedPlace | null> {
    return (await this.list()).find((p) => p.id === id) ?? null;
  }

  async save(places: SavedPlace[]): Promise<void> {
    await this.kv.put(KEY, JSON.stringify(places));
  }
}
