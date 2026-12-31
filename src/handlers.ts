import { basicTraveller, hasBearer } from "./auth";
import type { AppleAccount } from "./v2/appleAccount";
import type { PushSender } from "./v2/apns";
import type { EtaEngine } from "./eta";
import type { IdentityVerifier } from "./v2/appleId";
import { errorResponse, HttpError, json, readJson } from "./http";
import { applyLocation } from "./locationReport";
import { estimateLastLeg, type PlaceFinder } from "./places";
import { publicTrip } from "./publicTrip";
import type { RailSource, TrainProgress } from "./rail";
import { RttError } from "./rtt";
import { isActive, markArrived, TripStore } from "./store";
import { applyTrainProgress } from "./trains";
import { formatWindow, startMessage, windowFor } from "./tripMath";
import { travellers } from "./travellers";
import type { Env, LastLegMode, LatLon, Trip } from "./types";
import { MAX_PLACES, PlaceStore, publicPlace, type SavedPlace } from "./savedPlaces";
import { isLatLon, MAX_TRAVEL_SECONDS, parseCrs, parsePlaceInput, parseTravellerBody, parseTripRequest, type TripRequest } from "./validate";

export interface Deps {
  engine: EtaEngine;
  places: PlaceFinder;
  rail: RailSource;
  now: () => number;
  /** v2: Sign in with Apple. Absent when APPLE_CLIENT_IDS isn't configured (sign-in then answers 503). */
  identity?: IdentityVerifier;
  /** v2: APNs for Live Activities. Absent when the APNs secrets aren't set (pushes are then skipped). */
  push?: PushSender;
  /** v2: names of the APNs settings that aren't set, for the "push skipped" log line. */
  pushMissing?: string[];
  /** v2: disconnects deleted accounts from Sign in with Apple. Absent when its key isn't set. */
  appleAccount?: AppleAccount;
  /** Runs work after the response (ctx.waitUntil). Absent in tests, where the work is awaited instead. */
  background?: (task: Promise<unknown>) => void;
}

function requireBearer(request: Request, env: Env): void {
  if (!hasBearer(request, env)) throw new HttpError(401, "Unauthorised");
}

// POST /trip
export async function startTrip(request: Request, env: Env, deps: Deps): Promise<Response> {
  requireBearer(request, env);
  const req = parseTripRequest(await readJson(request), travellers(env));
  const now = deps.now();
  const store = new TripStore(env.KETTLE);
  const dest = await resolveDestination(env, req);
  const lastLegMode: LastLegMode = req.lastLegMode ?? dest.lastLeg ?? "walk";

  // First estimate: Apple Maps from where the traveller is, else the client's own travel time.
  let seconds: number | null = null;
  if (req.origin) {
    seconds = await deps.engine.travelSeconds({
      origin: req.origin,
      destination: dest.point,
      mode: req.mode === "train" ? "transit" : req.mode,
      now,
    });
  }
  seconds ??= req.travelSeconds ?? null;

  // Trains: live train data and a last-leg estimate.
  const live = req.mode === "train" ? await startTrain(req, dest, lastLegMode, deps, now) : null;
  if (seconds == null && live?.progress) seconds = live.progress.expectedArrival + live.lastLegSeconds - now;
  if (seconds == null) throw new HttpError(503, "Couldn't get a travel time right now. Try again in a moment.");
  if (seconds > MAX_TRAVEL_SECONDS) throw new HttpError(400, "That's more than 6 hours away");
  seconds = Math.max(60, Math.round(seconds));

  // Changing an active trip keeps its departure time.
  const existing = await store.get(req.traveller, now);
  const leftAt = existing && existing.status !== "arrived" ? existing.leftAt : now;

  const w = windowFor(req.mode, now + seconds, seconds);
  let trip: Trip = {
    traveller: req.traveller,
    destinationName: dest.name,
    destination: dest.point,
    mode: req.mode,
    // Elapsed-time fallback measures from leftAt, so store travel time relative to it.
    travelSeconds: now - leftAt + seconds,
    leftAt,
    etaEarly: w.etaEarly,
    etaLate: w.etaLate,
    status: "enRoute",
    updatedAt: now,
  };
  if (req.origin && req.mode !== "train") {
    // The starting point is the trip's first (and so far only) location.
    trip = { ...trip, lastLocation: { ...req.origin, tst: now }, lastEtaAt: now, lastLiveAt: now };
  }
  if (live) {
    trip = { ...trip, train: req.train, lastLegMode, lastLegSeconds: live.lastLegSeconds };
    if (live.progress) trip = applyTrainProgress(trip, live.progress, now);
  }
  await store.put(trip);

  return json({
    window: formatWindow(trip),
    message: startMessage(trip.destinationName, trip.mode, trip),
    trip: publicTrip(trip, now),
  });
}

interface Destination {
  name: string;
  point: LatLon;
  lastLeg?: LastLegMode;
}

async function resolveDestination(env: Env, req: TripRequest): Promise<Destination> {
  if (!req.placeId) return { name: req.destinationName!, point: req.destination! };
  const place = await new PlaceStore(env.KETTLE).find(req.placeId);
  if (!place) throw new HttpError(400, "Unknown place");
  return { name: place.name, point: { lat: place.lat, lon: place.lon }, lastLeg: place.lastLeg };
}

/** Live train data (null if RTT is down: cron catches up) and a last-leg estimate. */
async function startTrain(
  req: TripRequest,
  dest: Destination,
  lastLegMode: LastLegMode,
  deps: Deps,
  now: number,
): Promise<{ progress: TrainProgress | null; lastLegSeconds: number }> {
  const train = req.train!;
  let progress: TrainProgress | null = null;
  let rttAnswered = false;
  try {
    progress = await deps.rail.progress(train);
    rttAnswered = true;
  } catch (e) {
    console.warn(e instanceof RttError ? e.message : "RTT failed");
  }
  if (rttAnswered && !progress) {
    throw new HttpError(400, `That train doesn't call at ${train.fromCrs} then ${train.toCrs} on ${train.runDate}`);
  }
  const lastLegSeconds = await estimateLastLeg(
    deps.places, deps.engine, progress?.toName ?? train.toCrs, dest.point, lastLegMode, now,
  );
  return { progress, lastLegSeconds };
}

// GET /places
export async function listPlaces(request: Request, env: Env): Promise<Response> {
  requireBearer(request, env);
  const places = await new PlaceStore(env.KETTLE).list();
  return json({ places: places.map(publicPlace) });
}

// POST /places — add (no id) or update (with id). The Worker geocodes the address.
export async function savePlace(request: Request, env: Env, deps: Deps): Promise<Response> {
  requireBearer(request, env);
  const input = parsePlaceInput(await readJson(request));
  const store = new PlaceStore(env.KETTLE);
  const places = await store.list();
  const existing = input.id ? places.find((p) => p.id === input.id) : undefined;
  if (input.id && !existing) throw new HttpError(400, "Unknown place");
  if (!existing && places.length >= MAX_PLACES) throw new HttpError(400, `At most ${MAX_PLACES} places`);

  let point = existing && existing.address === input.address ? { lat: existing.lat, lon: existing.lon } : null;
  if (!point) {
    const found = await deps.places.geocode(input.address);
    if (!found.ok) {
      throw found.reason === "notFound"
        ? new HttpError(400, "Couldn't find that address. Try adding the postcode.")
        : new HttpError(503, "Address lookup isn't available right now. Try again in a moment.");
    }
    point = found.point;
  }

  const place: SavedPlace = {
    id: existing?.id ?? crypto.randomUUID(),
    name: input.name,
    address: input.address,
    lat: point.lat,
    lon: point.lon,
    mode: input.mode,
    ...(input.station ? { station: input.station } : {}),
    ...(input.lastLeg ? { lastLeg: input.lastLeg } : {}),
  };
  await store.save(existing ? places.map((p) => (p.id === place.id ? place : p)) : [...places, place]);
  return json({ place: publicPlace(place) });
}

// POST /places/delete { id }
export async function deletePlace(request: Request, env: Env): Promise<Response> {
  requireBearer(request, env);
  const body = await readJson(request);
  const id = typeof body === "object" && body !== null ? (body as Record<string, unknown>).id : undefined;
  if (typeof id !== "string" || !id) throw new HttpError(400, "id is required");
  const store = new PlaceStore(env.KETTLE);
  const places = await store.list();
  await store.save(places.filter((p) => p.id !== id));
  return json({ ok: true });
}

// GET /trains?from=PAD&to=RDG
export async function trains(request: Request, env: Env, deps: Deps): Promise<Response> {
  requireBearer(request, env); // protects the RTT quota
  const q = new URL(request.url).searchParams;
  const from = parseCrs(q.get("from"), "from");
  const to = parseCrs(q.get("to"), "to");
  if (from === to) throw new HttpError(400, "from and to must differ");
  try {
    return json(await deps.rail.departures(from, to));
  } catch (e) {
    console.warn(e instanceof RttError ? e.message : "RTT departures failed");
    const status = e instanceof RttError && e.status === 503 ? 503 : 502;
    return errorResponse(status, status === 503 ? "Train data not configured" : "Train data unavailable, try again");
  }
}

// POST /trip/cancel
export async function cancelTrip(request: Request, env: Env): Promise<Response> {
  requireBearer(request, env);
  const traveller = parseTravellerBody(await readJson(request), travellers(env));
  await new TripStore(env.KETTLE).delete(traveller);
  return json({ ok: true, traveller });
}

// POST /trip/arrived
export async function arrivedTrip(request: Request, env: Env, deps: Deps): Promise<Response> {
  requireBearer(request, env);
  const traveller = parseTravellerBody(await readJson(request), travellers(env));
  const now = deps.now();
  const store = new TripStore(env.KETTLE);
  const trip = await store.get(traveller, now);
  if (!trip || !isActive(trip)) return json({ ok: true, traveller, trip: trip ? publicTrip(trip, now) : null });
  const done = markArrived(trip, now);
  await store.put(done);
  return json({ ok: true, traveller, trip: publicTrip(done, now) });
}

// POST /owntracks
export async function owntracks(request: Request, env: Env, deps: Deps): Promise<Response> {
  const traveller = basicTraveller(request, env);
  if (!traveller) return errorResponse(401, "Unauthorised");
  const ok = json([]);

  let body: unknown;
  try {
    body = await readJson(request);
  } catch {
    return ok; // malformed reports are dropped
  }
  if (typeof body !== "object" || body === null) return ok;
  const r = body as Record<string, unknown>;
  if (r._type !== "location" || !isLatLon(r.lat, r.lon)) return ok;

  const now = deps.now();
  const store = new TripStore(env.KETTLE);
  const trip = await store.get(traveller, now);
  if (!trip || !isActive(trip)) return ok; // no active trip → drop, store nothing

  const tst = typeof r.tst === "number" && Number.isFinite(r.tst) ? Math.floor(r.tst) : now;
  const acc = typeof r.acc === "number" && Number.isFinite(r.acc) ? r.acc : undefined;
  const next = await applyLocation(trip, { lat: r.lat as number, lon: r.lon as number, tst, acc }, deps.engine, now);
  if (next) await store.put(next);
  return ok;
}

// GET /status
export async function status(request: Request, env: Env, deps: Deps): Promise<Response> {
  const isPublic = (env.STATUS_PUBLIC ?? "true").toLowerCase() !== "false";
  if (!isPublic) {
    requireBearer(request, env);
  } else if (env.STATUS_LIMITER) {
    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
    const { success } = await env.STATUS_LIMITER.limit({ key: ip });
    if (!success) return errorResponse(429, "Too many requests");
  }

  const now = deps.now();
  const store = new TripStore(env.KETTLE);
  const trips = [];
  for (const t of travellers(env)) {
    const trip = await store.get(t, now);
    if (trip) trips.push(publicTrip(trip, now));
  }
  return json(
    { now, trips },
    200,
    { "cache-control": isPublic ? "public, max-age=60" : "private, no-store" },
  );
}
