import type { Deps } from "../handlers";
import { RttError } from "../rtt";
import type { Env } from "../types";
import { GroupStore, watchersOf } from "./groups";
import { logPushSkipped, notifyTrip } from "./push";
import { replayBody, replayClock, replayEnabled, replayOf } from "./replay";
import { ACTIVE_GRACE } from "./ledger";
import { V2Store, withLive, type ActiveEntry, type V2TrainState, type V2Trip } from "./store";
import { parseRide } from "./trainParse";
import { rideChanged, rideState } from "./trainRide";
import { capOf, endedIfExpired, isGone, TIMED_OUT } from "./tripView";

/**
 * Most services asked about in one minute: 10 × 60 = 600 an hour, which leaves 150 of the 750 for boards. With
 * more trains than that, they take turns.
 */
export const MAX_SERVICES_PER_POLL = 10;

interface Followed {
  entry: ActiveEntry;
  trip: V2Trip;
}

/**
 * Every minute: follows each v2 train trip, with one request per *service* however many people are on it or
 * watching. Other trips are kept fresh by the phone, so they're only checked for lateness. Any trip past the end of
 * its window with no arrival gets one "Running late" update, and no more unless the window changes. Any trip past its
 * hard end is ended on the others' phones, silently. If the groups database can't be reached, nothing is saved or sent,
 * so the next minute tries again. `replaysOnly`: the extra polls between minutes that keep a replay moving; they make no requests.
 */
export async function pollV2Trips(env: Env, deps: Deps, replaysOnly = false): Promise<void> {
  const now = deps.now();
  const store = new V2Store(env.KETTLE, env.GROUPS);
  const listed = await store.activeTrips(now).catch(() => []); // already logged: the next minute tries again
  const tracked = listed.filter((t) => !replaysOnly || t.replay);

  const services = new Map<string, Followed[]>();
  const underWay = new Set<Followed>();
  for (const entry of tracked) {
    const trip = await store.trip(entry.userId);
    if (!trip || trip.id !== entry.tripId || trip.status !== "enRoute") continue;
    if (!trip.train) {
      if (isGone(trip, now)) await announceEnd(env, store, deps, entry, trip, now);
      else if (pastWindow(trip, now)) await announceLate(env, store, deps, entry, trip);
      continue;
    }
    if (isGone(trip, now)) {
      await update(env, store, deps, { entry, trip }, { status: "cancelled", etaEarly: null, etaLate: null, endText: TIMED_OUT, cancelledAt: now, updatedAt: now });
      continue;
    }
    const followed = { entry, trip };
    underWay.add(followed);
    if (trip.offTrain) continue; // the final leg isn't followed
    const key = `${trip.train.serviceId}:${trip.train.runDate}`;
    services.set(key, [...(services.get(key) ?? []), followed]);
  }

  for (const followed of thisMinutesTurn([...services.values()], now)) {
    const { serviceId, runDate } = followed[0].trip.train!;
    const replay = replayOf(serviceId);
    let body: unknown;
    try {
      body = replay ? (replayEnabled(env) ? replayBody(replay, now) : null) : await deps.rail.service(serviceId, runDate);
    } catch (e) {
      console.warn(e instanceof RttError ? e.message : `Train poll failed: ${e instanceof Error ? e.name : "unknown"}`);
      if (e instanceof RttError && e.status === 429) break; // told to slow down: leave the rest for later too
      continue;
    }
    if (body == null) continue; // vanished from RTT: keep the last known window
    for (const f of followed) {
      const progress = parseRide(body, f.trip.train!.fromCrs, f.trip.train!.toCrs);
      if (!progress) continue;
      const live = rideState(progress, f.trip.lastLegSeconds ?? 0, now, replay ? replayClock(replay, now) : now);
      if (!rideChanged(f.trip, live)) continue;
      underWay.delete(f);
      await update(env, store, deps, f, live);
    }
  }

  // The rest have no news. That includes trips on the final leg, and trains Realtime Trains couldn't tell us about.
  for (const f of underWay) {
    if (pastWindow(f.trip, now) && f.trip.lateToldFor !== f.trip.etaLate) await update(env, store, deps, f, { ...liveFields(f.trip), updatedAt: now });
  }
}

/** Past the end of its window, by the train's clock (a replay's runs ahead of ours). */
function pastWindow(trip: Pick<V2Trip, "train" | "etaLate">, now: number): boolean {
  const replay = trip.train && replayOf(trip.train.serviceId);
  return trip.etaLate != null && (replay ? replayClock(replay, now) : now) > trip.etaLate;
}

const liveFields = ({ status, etaEarly, etaLate, statusText, late, platform, offTrain, updatedAt }: V2Trip): Live =>
  ({ status, etaEarly, etaLate, statusText, late, platform, offTrain, updatedAt });

function thisMinutesTurn(services: Followed[][], now: number): Followed[][] {
  if (services.length <= MAX_SERVICES_PER_POLL) return services;
  const first = (Math.floor(now / 60) * MAX_SERVICES_PER_POLL) % services.length;
  return [...services.slice(first), ...services.slice(0, first)].slice(0, MAX_SERVICES_PER_POLL);
}

type Live = Omit<V2TrainState, "leftAt" | "serviceId" | "runDate" | "toCrs">;

/** Saves the live state, then tells the others' phones. One trip's failure doesn't stop the rest. */
async function update(env: Env, store: V2Store, deps: Deps, { entry, trip }: Followed, change: Live): Promise<void> {
  try {
    const watchers = await watching(env, trip);
    const late = change.status === "enRoute" && pastWindow({ train: trip.train, etaLate: change.etaLate }, deps.now());
    const live: Live = late ? { ...change, lateToldFor: change.etaLate! } : change;
    const { serviceId, runDate, toCrs } = trip.train!;
    const ends = live.status !== "enRoute";
    if (ends && !(await store.markEnded(trip, capOf(trip)))) return; // first; if it can't be, the next minute tries again
    await store.saveTrainState(entry.userId, { ...live, leftAt: trip.leftAt, serviceId, runDate, toCrs });
    // Read again, so a trip the traveller cancelled or restarted in the meantime isn't pushed as under way.
    const latest = await (ends ? store.recordedTrip(entry.userId) : store.trip(entry.userId));
    if (!latest || latest.leftAt !== trip.leftAt || (latest.status !== "enRoute" && latest.status !== live.status)) return;
    const after = withLive(trip, live);
    console.log(`train ${serviceId}: ${after.status}, ${after.endText ?? after.statusText ?? "arrived"}`);
    await tell(store, deps, watchers, after, trip);
  } catch (e) {
    console.error("Train update failed:", e instanceof Error ? e.name : "unknown");
  }
}

/**
 * A drive, walk or transit trip has passed its window with no arrival: says so, once per window. The marker is kept
 * beside the trip, not in it, so this can't undo an update or a cancel that the phone sends meanwhile.
 */
async function announceLate(env: Env, store: V2Store, deps: Deps, entry: ActiveEntry, trip: V2Trip): Promise<void> {
  try {
    const { userId } = entry;
    if ((await store.announcedLate(userId)) === trip.etaLate) return;
    const watchers = await watching(env, trip);
    await store.saveAnnouncedLate(userId, trip.etaLate!, capOf(trip) - deps.now());
    const latest = await store.trip(userId);
    if (latest?.status !== "enRoute" || latest.leftAt !== trip.leftAt || latest.etaLate !== trip.etaLate) return;
    console.log(`trip (leftAt ${trip.leftAt}): past its window, running late`);
    await tell(store, deps, watchers, { ...trip, lateToldFor: trip.etaLate! }, trip);
  } catch (e) {
    console.error("Late update failed:", e instanceof Error ? e.name : "unknown");
  }
}

/**
 * A drive, walk or transit trip nobody ended has reached its hard end: takes it off the others' phones, once. Marked as
 * over first, for longer than it stays on the cron's list, so the next minute has nothing to say about it.
 */
async function announceEnd(env: Env, store: V2Store, deps: Deps, entry: ActiveEntry, trip: V2Trip, now: number): Promise<void> {
  try {
    const { userId } = entry;
    const watchers = await watching(env, trip);
    const latest = await store.trip(userId);
    if (latest?.status !== "enRoute" || latest.leftAt !== trip.leftAt) return; // ended, or a new trip, meanwhile
    if (!(await store.markEnded(trip, now + 2 * ACTIVE_GRACE))) return;
    console.log(`trip (leftAt ${trip.leftAt}): expired, ended`);
    await tell(store, deps, watchers, { ...endedIfExpired(trip, now), updatedAt: now }, trip);
  } catch (e) {
    console.error("Expiry update failed:", e instanceof Error ? e.name : "unknown");
  }
}

/** Who the trip is shared with, as of now. Throws if that can't be checked. */
const watching = async (env: Env, trip: V2Trip): Promise<string[]> =>
  watchersOf(await new GroupStore(env.GROUPS).shared(trip.travellerId), trip);

async function tell(store: V2Store, deps: Deps, watchers: string[], trip: V2Trip, previous: V2Trip): Promise<void> {
  if (!deps.push) return logPushSkipped(deps.pushMissing, `trip ${trip.status}`);
  const traveller = await store.user(trip.travellerId);
  if (traveller) await notifyTrip(store, deps.push, watchers, traveller, trip, previous, deps.now(), false);
}
