import { HttpError } from "./http";
import { MODES, V2_MODES, type LastLegMode, type LatLon, type Mode, type TrainRef, type Traveller, type V2Mode } from "./types";

export const MAX_TRAVEL_SECONDS = 6 * 3600;
export const MAX_DESTINATION_NAME = 30;

export function bad(message: string): never {
  throw new HttpError(400, message);
}

export function obj(v: unknown, what: string): Record<string, unknown> {
  if (typeof v !== "object" || v === null || Array.isArray(v)) bad(`${what} must be an object`);
  return v as Record<string, unknown>;
}

export function parseTraveller(v: unknown, known: readonly Traveller[]): Traveller {
  const t = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (!known.includes(t)) bad("Unknown traveller");
  return t as Traveller;
}

export function isLatLon(lat: unknown, lon: unknown): boolean {
  return (
    typeof lat === "number" && Number.isFinite(lat) && lat >= -90 && lat <= 90 &&
    typeof lon === "number" && Number.isFinite(lon) && lon >= -180 && lon <= 180
  );
}

function parseLatLon(v: unknown, name: string): LatLon {
  const o = obj(v, name);
  if (!isLatLon(o.lat, o.lon)) bad(`${name} must have lat (-90..90) and lon (-180..180)`);
  return { lat: o.lat as number, lon: o.lon as number };
}

export function parseName(v: unknown, field: string): string {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) bad(`${field} is required`);
  if ([...s].length > MAX_DESTINATION_NAME) bad(`${field} must be at most ${MAX_DESTINATION_NAME} characters`);
  return s;
}

export function parseMode(v: unknown): Mode {
  return oneOf(MODES, v);
}

export function parseV2Mode(v: unknown): V2Mode {
  return oneOf(V2_MODES, v);
}

/** The app knows this message (KettleAPI.swift, sendTrip): it means the Worker is older than the app. */
function oneOf<T extends string>(modes: readonly T[], v: unknown): T {
  if (!(modes as readonly unknown[]).includes(v)) bad(`mode must be one of ${modes.join(", ")}`);
  return v as T;
}

function parseLastLeg(v: unknown): LastLegMode | undefined {
  if (v == null || v === "") return undefined;
  if (v !== "walk" && v !== "drive") bad("lastLegMode must be walk or drive");
  return v;
}

export function parseCrs(v: unknown, name: string): string {
  const s = typeof v === "string" ? v.trim().toUpperCase() : "";
  if (!/^[A-Z]{3}$/.test(s)) bad(`${name} must be a 3-letter CRS code`);
  return s;
}

function parseTrain(v: unknown): TrainRef {
  const o = obj(v, "train");
  const serviceId = typeof o.serviceId === "string" ? o.serviceId.trim() : "";
  if (!serviceId || serviceId.length > 64) bad("train.serviceId is required");
  const runDate = typeof o.runDate === "string" ? o.runDate : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(runDate)) bad("train.runDate must be YYYY-MM-DD");
  const fromCrs = parseCrs(o.fromCrs, "train.fromCrs");
  const toCrs = parseCrs(o.toCrs, "train.toCrs");
  if (fromCrs === toCrs) bad("train.fromCrs and train.toCrs must differ");
  return { serviceId, runDate, fromCrs, toCrs };
}

/**
 * POST /trip body. The destination comes either from a saved place (`placeId`) or inline
 * (`destinationName` + `destination`). The first ETA comes from `origin` (Apple Maps) or
 * from the client's own `travelSeconds`; trains can rely on live train data instead.
 */
export interface TripRequest {
  traveller: Traveller;
  mode: Mode;
  placeId?: string;
  destinationName?: string;
  destination?: LatLon;
  travelSeconds?: number;
  origin?: LatLon;
  train?: TrainRef;
  lastLegMode?: LastLegMode;
}

export function parseTripRequest(body: unknown, known: readonly Traveller[]): TripRequest {
  const o = obj(body, "body");
  const req: TripRequest = { traveller: parseTraveller(o.traveller, known), mode: parseMode(o.mode) };

  if (o.placeId != null) {
    if (typeof o.placeId !== "string" || !o.placeId || o.placeId.length > 64) bad("placeId must be a place id");
    req.placeId = o.placeId;
  } else {
    req.destinationName = parseName(o.destinationName, "destinationName");
    req.destination = parseLatLon(o.destination, "destination");
  }

  if (o.travelSeconds != null) {
    const ts = o.travelSeconds;
    if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0 || ts > MAX_TRAVEL_SECONDS) {
      bad(`travelSeconds must be between 1 and ${MAX_TRAVEL_SECONDS}`);
    }
    req.travelSeconds = Math.round(ts);
  }
  if (o.origin != null) req.origin = parseLatLon(o.origin, "origin");
  if (req.mode !== "train" && req.travelSeconds == null && req.origin == null) {
    bad("Send travelSeconds or origin");
  }

  if (req.mode === "train") {
    req.train = parseTrain(o.train);
    req.lastLegMode = parseLastLeg(o.lastLegMode);
  }
  return req;
}

export const MAX_ADDRESS = 200;

export interface PlaceInput {
  id?: string;
  name: string;
  address: string;
  mode: Mode;
  station?: string;
  lastLeg?: LastLegMode;
}

/** POST /places body. */
export function parsePlaceInput(body: unknown): PlaceInput {
  const o = obj(body, "body");
  const address = typeof o.address === "string" ? o.address.trim() : "";
  if (!address) bad("address is required");
  if (address.length > MAX_ADDRESS) bad(`address must be at most ${MAX_ADDRESS} characters`);
  const input: PlaceInput = { name: parseName(o.name, "name"), address, mode: parseMode(o.mode) };
  if (o.id != null) {
    if (typeof o.id !== "string" || !o.id || o.id.length > 64) bad("id must be a place id");
    input.id = o.id;
  }
  if (o.station != null && o.station !== "") input.station = parseCrs(o.station, "station");
  const leg = parseLastLeg(o.lastLeg);
  if (leg) input.lastLeg = leg;
  return input;
}

export function parseTravellerBody(body: unknown, known: readonly Traveller[]): Traveller {
  return parseTraveller(obj(body, "body").traveller, known);
}
