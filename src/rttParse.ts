import type { TrainOption, TrainProgress } from "./rail";
import { formatTime, TIME_ZONE } from "./tripMath";

/**
 * Pure parsers for Realtime Trains next-generation API (data.rtt.io) responses.
 * Spec: realtimetrains.github.io/api-specification (specification/main.yml).
 */

export type Obj = Record<string, unknown>;
export const obj = (v: unknown): Obj => (typeof v === "object" && v !== null ? (v as Obj) : {});
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

const offsetFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, timeZoneName: "shortOffset" });

/** Seconds Europe/London is ahead of UTC at instant t (0 or 3600). */
function londonOffset(t: number): number {
  const tz = offsetFmt.formatToParts(new Date(t * 1000)).find((p) => p.type === "timeZoneName")?.value ?? "";
  const m = /GMT([+-]\d+)/.exec(tz);
  return m ? Number(m[1]) * 3600 : 0;
}

/** RTT datetime → unix seconds. Offset-less times are Europe/London local. */
export function parseRttTime(v: unknown): number | null {
  const s = str(v);
  if (!s) return null;
  if (/(Z|[+-]\d\d:?\d\d)$/.test(s)) {
    const ms = Date.parse(s);
    return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
  }
  const asUtc = Date.parse(`${s}Z`);
  if (Number.isNaN(asUtc)) return null;
  const t = Math.floor(asUtc / 1000);
  return t - londonOffset(t - londonOffset(t));
}

export interface Times {
  scheduled: number | null;
  expected: number | null;
  actual: number | null;
  cancelled: boolean;
}

/** IndividualTemporalData → times. */
export function times(v: unknown): Times {
  const t = obj(v);
  const scheduled = parseRttTime(t.scheduleAdvertised) ?? parseRttTime(t.scheduleInternal);
  const actual = parseRttTime(t.realtimeActual);
  const expected = actual ?? parseRttTime(t.realtimeForecast) ?? parseRttTime(t.realtimeEstimate) ?? scheduled;
  return { scheduled, expected, actual, cancelled: t.isCancelled === true };
}

export const shortCodes = (location: unknown): string[] =>
  arr(obj(location).shortCodes).filter((c): c is string => typeof c === "string").map((c) => c.toUpperCase());

export const isCallCancelled = (temporal: Obj) => temporal.displayAs === "CANCELLED" || temporal.displayAs === "DIVERTED";

/** /gb-nr/service response → progress between fromCrs and toCrs, or null if it doesn't call at both in order. */
export function parseService(body: unknown, fromCrs: string, toCrs: string): TrainProgress | null {
  const locations = arr(obj(obj(body).service).locations).map(obj);
  const fromIdx = locations.findIndex((l) => shortCodes(l.location).includes(fromCrs));
  if (fromIdx < 0) return null;
  const toOff = locations.slice(fromIdx + 1).findIndex((l) => shortCodes(l.location).includes(toCrs));
  if (toOff < 0) return null;
  const from = locations[fromIdx];
  const to = locations[fromIdx + 1 + toOff];

  const fromT = obj(from.temporalData);
  const toT = obj(to.temporalData);
  const dep = times(fromT.departure);
  const arrv = times(toT.arrival);
  if (arrv.scheduled == null || arrv.expected == null) return null;

  const status = toT.status;
  const arrived = arrv.actual != null || status === "AT_PLATFORM" || status === "DEPART_PREPARING" ||
    status === "DEPART_READY" || status === "DEPARTING" || times(toT.departure).actual != null;

  return {
    toName: str(obj(to.location).description) ?? toCrs,
    scheduledDeparture: dep.scheduled,
    expectedDeparture: dep.expected,
    departed: dep.actual != null || arrived,
    scheduledArrival: arrv.scheduled,
    expectedArrival: arrv.expected,
    arrived,
    cancelled: isCallCancelled(fromT) || isCallCancelled(toT) || dep.cancelled || arrv.cancelled,
  };
}

const serviceKey = (s: Obj) => {
  const m = obj(s.scheduleMetadata);
  return `${str(m.identity) ?? ""}:${str(m.departureDate) ?? ""}`;
};

/**
 * /gb-nr/location?code=FROM&filterTo=TO (departures) joined with
 * /gb-nr/location?code=TO&filterFrom=FROM (arrivals, optional) → up to `limit` options.
 */
export function parseDepartures(depBody: unknown, arrBody: unknown, fromCrs: string, toCrs: string, limit = 6): TrainOption[] {
  const arrivals = new Map<string, Obj>();
  for (const s of arr(obj(arrBody).services).map(obj)) arrivals.set(serviceKey(s), s);

  const rows: { dep: number; option: TrainOption }[] = [];
  for (const s of arr(obj(depBody).services).map(obj)) {
    const meta = obj(s.scheduleMetadata);
    const serviceId = str(meta.identity);
    const runDate = str(meta.departureDate);
    if (!serviceId || !runDate) continue;
    if (meta.inPassengerService === false) continue;
    if (meta.modeType != null && meta.modeType !== "TRAIN") continue; // trains only, no buses

    const t = obj(s.temporalData);
    if (t.displayAs !== "CALL" && t.displayAs !== "STARTS") continue; // passes and cancellations
    const dep = times(t.departure);
    if (dep.cancelled || dep.scheduled == null) continue;

    const a = arrivals.get(serviceKey(s));
    const aT = a ? obj(a.temporalData) : undefined;
    if (aT && isCallCancelled(aT)) continue; // no longer reaches the destination
    const arrival = aT ? times(aT.arrival) : undefined;

    const platform = obj(obj(s.locationMetadata).platform);
    const plat = str(platform.actual) ?? str(platform.planned);
    const late = dep.expected != null && dep.expected - dep.scheduled >= 60;

    const parts = [
      arrival?.expected != null ? `${formatTime(dep.scheduled)} → ${formatTime(arrival.expected)}` : formatTime(dep.scheduled),
      ...(plat ? [`Plat ${plat}`] : []),
      late ? `Exp ${formatTime(dep.expected!)}` : "On time",
    ];
    rows.push({ dep: dep.scheduled, option: { label: parts.join(" · "), serviceId, runDate, fromCrs, toCrs } });
  }
  return rows.sort((x, y) => x.dep - y.dep).slice(0, limit).map((r) => r.option);
}
