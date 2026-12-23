import { arr, isCallCancelled, obj, shortCodes, str, times, type Obj } from "../rttParse";
import { formatTime } from "../tripMath";

// Pure parsers for the app's train screens and for following a train (Realtime Trains, data.rtt.io).
// The spec has no "part-cancelled" flag: it shows only in each stop's displayAs (CANCELLED, DIVERTED, TERMINATES).

export interface Station {
  crs: string;
  name: string;
}

/** A row of the station board: a train the traveller might be catching. */
export interface BoardTrain {
  serviceId: string;
  runDate: string;
  /** Where the train is going, e.g. "Eastmere". */
  destination: string;
  scheduled: number;
  expected: number;
  platform: string | null;
  cancelled: boolean;
  /** "On time", "Exp 18:37", "Cancelled". */
  statusText: string;
}

/** A stop after the boarding station, where the traveller might get off. */
export interface CallingPoint extends Station {
  scheduled: number;
  expected: number;
  platform: string | null;
  cancelled: boolean;
}

/** The followed train, from the traveller's two stations. */
export interface RideProgress {
  toName: string;
  scheduledArrival: number;
  /** Actual once arrived; otherwise the best current estimate. */
  expectedArrival: number;
  departed: boolean;
  arrived: boolean;
  /** Arrival platform at the destination station. */
  platform: string | null;
  /** Set when the train won't get the traveller there: what to tell the household. */
  cancelledText: string | null;
}

const isCrs = (s: unknown): s is string => typeof s === "string" && /^[A-Z]{3}$/.test(s);

/** The spec types platforms as strings but its examples are numbers: take both. Actual beats planned. */
function platformOf(location: Obj): string | null {
  const p = obj(obj(location.locationMetadata).platform);
  const text = (v: unknown) => (typeof v === "number" ? String(v) : str(v));
  return text(p.actual) ?? text(p.planned) ?? null;
}

/** /data/stops → National Rail stations, one per CRS code, by name. */
export function parseStations(body: unknown): Station[] {
  const byCrs = new Map<string, Station>();
  for (const s of arr(obj(body).stops).map(obj)) {
    const name = str(s.description);
    if (s.namespace !== "gb-nr" || !isCrs(s.shortCode) || !name || byCrs.has(s.shortCode)) continue;
    byCrs.set(s.shortCode, { crs: s.shortCode, name });
  }
  return [...byCrs.values()].sort((a, b) => a.name.localeCompare(b.name, "en-GB"));
}

/** /gb-nr/location → trains still to leave, soonest first. Cancelled ones are listed, marked. */
export function parseBoard(body: unknown, now: number, limit = 25): BoardTrain[] {
  const rows: BoardTrain[] = [];
  for (const s of arr(obj(body).services).map(obj)) {
    const meta = obj(s.scheduleMetadata);
    const serviceId = str(meta.identity);
    const runDate = str(meta.departureDate);
    if (!serviceId || !runDate || meta.inPassengerService === false) continue;
    if (meta.modeType != null && meta.modeType !== "TRAIN") continue;
    const t = obj(s.temporalData);
    if (!["CALL", "STARTS", "CANCELLED", "DIVERTED"].includes(String(t.displayAs))) continue; // passing, or ends here
    if (t.scheduledCallType === "OPERATIONAL_ONLY" || t.scheduledCallType === "ADVERTISED_SET_DOWN") continue;
    const dep = times(t.departure);
    if (dep.scheduled == null || dep.expected == null || dep.actual != null) continue;
    if (dep.expected < now - 60) continue;
    const cancelled = isCallCancelled(t) || dep.cancelled;
    const destination = arr(s.destination).map((d) => str(obj(obj(d).location).description)).filter(Boolean).join(" & ");
    rows.push({
      serviceId,
      runDate,
      destination: destination || "Unknown",
      scheduled: dep.scheduled,
      expected: dep.expected,
      platform: platformOf(s),
      cancelled,
      statusText: cancelled ? "Cancelled" : dep.expected - dep.scheduled >= 60 ? `Exp ${formatTime(dep.expected)}` : "On time",
    });
  }
  return rows.sort((a, b) => a.expected - b.expected).slice(0, limit);
}

const locationsOf = (body: unknown): Obj[] => arr(obj(obj(body).service).locations).map(obj);
const nameOf = (l: Obj): string => str(obj(l.location).description) ?? shortCodes(l.location)[0] ?? "?";
const indexOf = (locations: Obj[], crs: string, after = -1): number =>
  locations.findIndex((l, i) => i > after && shortCodes(l.location).includes(crs));

/** /gb-nr/service → the public stops after `fromCrs`. null if the train doesn't call there. */
export function parseCalls(body: unknown, fromCrs: string): CallingPoint[] | null {
  const locations = locationsOf(body);
  const from = indexOf(locations, fromCrs);
  if (from < 0) return null;
  const stops: CallingPoint[] = [];
  for (const l of locations.slice(from + 1)) {
    const t = obj(l.temporalData);
    if (t.displayAs == null || t.displayAs === "PASS") continue;
    if (t.scheduledCallType === "OPERATIONAL_ONLY" || t.scheduledCallType === "ADVERTISED_PICK_UP") continue;
    const crs = shortCodes(l.location).find(isCrs);
    const a = times(t.arrival);
    if (!crs || a.scheduled == null || a.expected == null) continue;
    stops.push({
      crs, name: nameOf(l), scheduled: a.scheduled, expected: a.expected, platform: platformOf(l),
      cancelled: isCallCancelled(t) || a.cancelled,
    });
  }
  return stops;
}

const cancelledAt = (l: Obj): boolean => {
  const t = obj(l.temporalData);
  return isCallCancelled(t) || times(t.arrival).cancelled || times(t.departure).cancelled;
};
const callsAt = (l: Obj): boolean => ["CALL", "STARTS", "TERMINATES"].includes(String(obj(l.temporalData).displayAs));
const STANDING = ["AT_PLATFORM", "DEPART_PREPARING", "DEPART_READY", "DEPARTING"];
const reached = (l: Obj): boolean => {
  const t = obj(l.temporalData);
  return times(t.arrival).actual != null || times(t.departure).actual != null || STANDING.includes(String(t.status));
};

/** /gb-nr/service → where the traveller's train has got to. null if it doesn't call at both stations, in order. */
export function parseRide(body: unknown, fromCrs: string, toCrs: string): RideProgress | null {
  const locations = locationsOf(body);
  const fromIdx = indexOf(locations, fromCrs);
  const toIdx = fromIdx < 0 ? -1 : indexOf(locations, toCrs, fromIdx);
  if (toIdx < 0) return null;
  const from = locations[fromIdx];
  const to = locations[toIdx];
  const arrival = times(obj(to.temporalData).arrival);
  if (arrival.scheduled == null || arrival.expected == null) return null;

  const arrived = reached(to) || locations.slice(toIdx + 1).some(reached);
  const departed = arrived || times(obj(from.temporalData).departure).actual != null ||
    locations.slice(fromIdx + 1, toIdx).some(reached);

  return {
    toName: nameOf(to),
    scheduledArrival: arrival.scheduled,
    expectedArrival: expectedAt(to, locations.slice(fromIdx, toIdx)),
    departed,
    arrived,
    platform: platformOf(to),
    cancelledText: arrived ? null : cancelledText(locations, fromIdx, toIdx, departed),
  };
}

/** The live time at `to`. With no forecast there, the lateness last seen at an earlier stop carries forward. */
function expectedAt(to: Obj, before: Obj[]): number {
  const raw = obj(obj(to.temporalData).arrival);
  const arrival = times(raw);
  if (raw.realtimeActual ?? raw.realtimeForecast ?? raw.realtimeEstimate) return arrival.expected!;
  for (const l of [...before].reverse()) {
    const t = obj(l.temporalData);
    for (const call of [times(t.departure), times(t.arrival), times(t.pass)]) {
      if (call.actual != null && call.scheduled != null) return arrival.scheduled! + Math.max(0, call.actual - call.scheduled);
    }
  }
  return arrival.scheduled!;
}

function cancelledText(locations: Obj[], fromIdx: number, toIdx: number, departed: boolean): string | null {
  if (!departed && cancelledAt(locations[fromIdx])) {
    return cancelledAt(locations[toIdx]) ? "Cancelled" : `Not stopping at ${nameOf(locations[fromIdx])}`;
  }
  if (!cancelledAt(locations[toIdx])) return null;
  // Cut short: the last stop it still makes before the traveller's.
  const last = locations.slice(fromIdx, toIdx).filter((l) => callsAt(l) && !cancelledAt(l)).pop();
  if (!last || last === locations[fromIdx]) return departed ? `Cancelled at ${nameOf(locations[fromIdx])}` : "Cancelled";
  // It may still run past the traveller's stop (a skipped stop), rather than ending early.
  const carriesOn = locations.slice(toIdx + 1).some((l) => callsAt(l) && !cancelledAt(l));
  return carriesOn ? `Not stopping at ${nameOf(locations[toIdx])}` : `Train now ends at ${nameOf(last)}`;
}
