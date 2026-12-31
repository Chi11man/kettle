import type { Deps } from "../handlers";
import { HttpError, json } from "../http";
import { RttError } from "../rtt";
import { MAX_TRIP } from "../tripMath";
import type { TrainRef } from "../types";
import { bad, MAX_TRAVEL_SECONDS, parseCrs } from "../validate";
import { replayOf } from "./replay";
import { ACTIVE_GRACE } from "./ledger";
import { TRAIN_TTL, type User, type V2Store, type V2Trip } from "./store";
import { parseBoard, parseCalls, parseRide, parseStations } from "./trainParse";
import { rideState } from "./trainRide";
import { capOf, expiresAt } from "./tripView";

// The app's train screens (stations → departures → calling points) and starting a trip on the chosen train.
// After that the cron follows it (tripCron.ts). The phone sends station codes and a buffer, never a location.

const MAX_LAST_LEG = 2 * 3600;

/** Runs a Realtime Trains look-up, turning its failures into answers fit to show. */
async function lookUp<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (e) {
    console.warn(e instanceof RttError ? e.message : "RTT look-up failed");
    const status = e instanceof RttError ? e.status : 502;
    if (status === 503) throw new HttpError(503, "Train times aren't set up on the server.");
    if (status === 429) throw new HttpError(503, "Too many train look-ups just now. Try again in a minute.");
    throw new HttpError(502, "Train times aren't available right now. Try again.");
  }
}

// GET /v2/trains/stations → { stations: [{ crs, name }] }: every National Rail station (kept 7 days).
export async function stationList(deps: Deps, store: V2Store): Promise<Response> {
  let stations = await store.stations();
  if (!stations) {
    stations = parseStations(await lookUp(deps.rail.stops()));
    if (!stations.length) throw new HttpError(502, "The station list isn't available right now. Try again.");
    await store.saveStations(stations);
  }
  return json({ stations });
}

// GET /v2/trains/departures?from=XXX → { departures: [{ serviceId, runDate, destination, scheduled, expected, platform, cancelled, statusText }] }
export async function departureBoard(url: URL, deps: Deps): Promise<Response> {
  const from = parseCrs(url.searchParams.get("from"), "from");
  return json({ departures: parseBoard(await lookUp(deps.rail.board(from)), deps.now()) });
}

export function parseServiceRef(o: Record<string, unknown>): { serviceId: string; runDate: string } {
  const { serviceId, runDate } = o;
  if (typeof serviceId !== "string" || !/^[A-Za-z0-9]{1,20}$/.test(serviceId)) bad("serviceId is required");
  if (typeof runDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(runDate)) bad("runDate must be YYYY-MM-DD");
  return { serviceId, runDate };
}

// GET /v2/trains/calls?serviceId=…&runDate=…&from=XXX → { calls: [{ crs, name, scheduled, expected, platform, cancelled }] }
export async function callingPoints(url: URL, deps: Deps): Promise<Response> {
  const q = url.searchParams;
  const { serviceId, runDate } = parseServiceRef({ serviceId: q.get("serviceId"), runDate: q.get("runDate") });
  const from = parseCrs(q.get("from"), "from");
  const body = await lookUp(deps.rail.service(serviceId, runDate));
  const calls = body == null ? null : parseCalls(body, from);
  if (!calls) throw new HttpError(404, "Couldn't find that train. Pick it again.");
  return json({ calls });
}

export function parseTrainRef(o: Record<string, unknown>): TrainRef {
  const ref = { ...parseServiceRef(o), fromCrs: parseCrs(o.fromCrs, "train.fromCrs"), toCrs: parseCrs(o.toCrs, "train.toCrs") };
  if (ref.fromCrs === ref.toCrs) bad("train.fromCrs and train.toCrs must differ");
  return ref;
}

export function parseLastLegSeconds(v: unknown): number {
  if (v == null) return 0;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > MAX_LAST_LEG) bad(`lastLegSeconds must be between 0 and ${MAX_LAST_LEG}`);
  return Math.round(v);
}

export const fetchService = (deps: Deps, train: TrainRef) => lookUp(deps.rail.service(train.serviceId, train.runDate));

/** Builds a trip on this train from its live state, or says why it can't start. `base` identifies the traveller. */
export function trainTrip(
  user: User,
  groupIds: string[],
  destinationName: string,
  train: TrainRef,
  lastLegSeconds: number,
  body: unknown,
  leftAt: number,
  now: number,
): V2Trip {
  if (body == null) throw new HttpError(404, "Couldn't find that train. Pick it again.");
  const progress = parseRide(body, train.fromCrs, train.toCrs);
  if (!progress) throw new HttpError(400, "That train doesn't stop at both stations.");
  const live = rideState(progress, lastLegSeconds, now);
  if (live.status === "cancelled") throw new HttpError(409, `You can't follow that train. ${live.endText}.`);
  if (live.status === "arrived" || live.offTrain) throw new HttpError(409, "That train has already arrived.");
  if (live.etaLate! > now + MAX_TRAVEL_SECONDS) bad("That's more than 6 hours away");
  return { groupIds, travellerId: user.id, destinationName, mode: "train", leftAt, train, lastLegSeconds, ...live };
}

/** Puts the trip on the cron's list and saves it. False: it has ended meanwhile. */
export async function followTrain(store: V2Store, trip: V2Trip, previous: V2Trip | null, now: number): Promise<boolean> {
  await track(store, trip, now, trip.id !== previous?.id);
  return store.saveUnderWay(trip, TRAIN_TTL, previous);
}

/**
 * Puts a trip under way on the cron's list, until a while after its hard end (a train's window moves without the phone).
 * `isNew`: also notes whose it is, for as long as it could last, and ends the one before it.
 */
export async function track(store: V2Store, trip: V2Trip, now: number, isNew: boolean): Promise<void> {
  const replay = !!trip.train && !!replayOf(trip.train.serviceId);
  if (isNew && trip.id) {
    await store.begin(trip, { userId: trip.travellerId, ...(replay ? { replay } : {}) }, now, Math.max(60, capOf(trip) - now + 3600));
  }
  await store.track(trip, (trip.train ? trip.leftAt + MAX_TRIP : expiresAt(trip)) + ACTIVE_GRACE);
}
