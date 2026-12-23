import type { Deps } from "../handlers";
import { errorResponse, HttpError, json, readJson } from "../http";
import type { Env } from "../types";
import { bad, MAX_TRAVEL_SECONDS, obj, parseMode, parseName } from "../validate";
import { AppleAuthError } from "./appleId";
import { inviteCode, normaliseInviteCode } from "./crypto";
import { replayBody, replayEnabled, replayOf, REPLAYS, replayTrain } from "./replay";
import { callingPoints, departureBoard, fetchService, followTrain, parseLastLegSeconds, parseTrainRef, stationList, trainTrip } from "./trains";
import { forgetActivities, logPushSkipped, notifyTrip, registerPush, sendTestStart, unregisterPush } from "./push";
import { INVITE_TTL, MAX_MEMBERS, TRAIN_TTL, TRIP_TTL, type Household, type User, type V2Store, type V2Trip } from "./store";
import { ARRIVED_VISIBLE, EXPIRE_AFTER_LATE, isGone, publicTrip } from "./tripView";

// v2 API: Sign in with Apple, per-person tokens, households. Every route except sign-in needs
// `Authorization: Bearer kt2_…` (a session token). The caller's household always comes from their own
// user record, never from the request body or URL, so no request can reach another household's data.

const MAX_STATUS_TEXT = 40;
const TOO_MANY_LOOKUPS = "Too many train look-ups. Wait a minute.";

type V2Handler = (request: Request, env: Env, deps: Deps, store: V2Store) => Promise<Response>;

async function requireUser(request: Request, store: V2Store) {
  const m = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "");
  const found = m ? await store.userForToken(m[1]) : null;
  if (!found) throw new HttpError(401, "Unauthorised");
  return found;
}

async function limited(limiter: Env["AUTH_LIMITER"], key: string): Promise<boolean> {
  if (!limiter) return false;
  const { success } = await limiter.limit({ key });
  return !success;
}

// ---- public shapes

interface PublicMember {
  id: string;
  displayName: string;
}

async function publicHousehold(store: V2Store, h: Household | null) {
  if (!h) return null;
  const members: PublicMember[] = [];
  for (const id of h.members) {
    const u = await store.user(id);
    if (u) members.push({ id: u.id, displayName: u.displayName });
  }
  return { id: h.id, name: h.name, members };
}

const publicUser = (u: User) => ({ id: u.id, displayName: u.displayName });

async function me(store: V2Store, user: User) {
  const household = user.householdId ? await store.household(user.householdId) : null;
  return { user: publicUser(user), household: await publicHousehold(store, household) };
}

// ---- auth

// POST /v2/auth/apple { identityToken, nonce, displayName? } → { token, user, household }
export const signInWithApple: V2Handler = async (request, env, deps, store) => {
  if (await limited(env.AUTH_LIMITER, `ip:${request.headers.get("cf-connecting-ip") ?? "unknown"}`)) {
    return errorResponse(429, "Too many requests");
  }
  const body = obj(await readJson(request), "body");
  if (typeof body.identityToken !== "string" || typeof body.nonce !== "string") bad("identityToken and nonce are required");
  if (!deps.identity) return errorResponse(503, "Sign in with Apple isn't configured");

  let identity;
  try {
    identity = await deps.identity.verify(body.identityToken, body.nonce);
  } catch (e) {
    if (e instanceof AppleAuthError) return json({ error: "Sign in with Apple failed", reason: e.reason }, 401);
    // Never log the token itself; the message says what failed (e.g. "Apple keys: HTTP 503").
    console.error("Sign in with Apple check failed:", e instanceof Error ? `${e.name}: ${e.message}` : "unknown");
    return errorResponse(503, "Couldn't check the sign-in with Apple right now. Try again in a moment.");
  }

  const now = deps.now();
  let user = await store.userForApple(identity.sub);
  // Apple gives the name to the app only on the very first sign-in, so a new account needs it now.
  const displayName = body.displayName === undefined ? undefined : parseName(body.displayName, "displayName");
  // reason "nameNeeded": the app asks for a name and retries with the same token and nonce.
  if (!user && !displayName) {
    return json({ error: "A new account needs a name.", reason: "nameNeeded" }, 400);
  }

  // Claim the nonce last, so a 400 above can be retried with the same token; a used nonce is a replay.
  if (!(await store.claimNonce(identity.nonceHash, identity.exp - now + 120))) {
    return json({ error: "Sign in with Apple failed", reason: "replayed" }, 401);
  }
  if (!user) user = await store.createUser(identity.sub, displayName!, now);
  const token = await store.createSession(user, now);
  return json({ token, ...(await me(store, user)) });
};

// POST /v2/auth/signout → { ok } (this device's token only)
export const signOut: V2Handler = async (request, _env, _deps, store) => {
  const { user, sessionHash } = await requireUser(request, store);
  await store.deleteSession(user, sessionHash);
  return json({ ok: true });
};

// ---- me

// GET /v2/me → { user, household }
export const getMe: V2Handler = async (request, _env, _deps, store) => {
  const { user } = await requireUser(request, store);
  return json(await me(store, user));
};

// POST /v2/me { displayName } → { user, household }
export const updateMe: V2Handler = async (request, _env, _deps, store) => {
  const { user } = await requireUser(request, store);
  const body = obj(await readJson(request), "body");
  user.displayName = parseName(body.displayName, "displayName");
  await store.saveUser(user);
  return json(await me(store, user));
};

// POST /v2/me/delete → { ok }: leaves the household, deletes the trip, push tokens, sessions and account.
export const deleteMe: V2Handler = async (request, _env, deps, store) => {
  const { user } = await requireUser(request, store);
  await leave(store, user, deps);
  await store.deletePushDevices(user.id);
  await store.deleteUser(user);
  return json({ ok: true });
};

// ---- households

// POST /v2/households { name } → { user, household }
export const createHousehold: V2Handler = async (request, _env, deps, store) => {
  const { user } = await requireUser(request, store);
  if (user.householdId) return errorResponse(409, "You're already in a household. Leave it first.");
  const name = parseName(obj(await readJson(request), "body").name, "name");
  const h = await store.createHousehold(name, user, deps.now());
  user.householdId = h.id;
  await store.saveUser(user);
  return json(await me(store, user));
};

// POST /v2/households/invites → { code, expiresAt }: any member can invite.
export const createInvite: V2Handler = async (request, _env, deps, store) => {
  const { user } = await requireUser(request, store);
  const h = user.householdId ? await store.household(user.householdId) : null;
  if (!h) return errorResponse(409, "Create or join a household first.");
  if (h.members.length >= MAX_MEMBERS) return errorResponse(409, `A household can have at most ${MAX_MEMBERS} people.`);
  const code = inviteCode();
  const expiresAt = deps.now() + INVITE_TTL;
  await store.saveInvite(code, { householdId: h.id, createdBy: user.id, expiresAt });
  return json({ code, expiresAt });
};

// POST /v2/households/join { code } → { user, household }. Codes are single-use.
export const joinHousehold: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  if (await limited(env.AUTH_LIMITER, `join:${user.id}`)) return errorResponse(429, "Too many attempts. Wait a minute.");
  if (user.householdId) return errorResponse(409, "You're already in a household. Leave it first.");
  const raw = obj(await readJson(request), "body").code;
  const code = typeof raw === "string" ? normaliseInviteCode(raw) : null;
  const NOT_VALID = "That invite code isn't valid. Ask for a new one.";
  if (!code) return errorResponse(404, NOT_VALID);
  const invite = await store.invite(code);
  const h = invite && invite.expiresAt > deps.now() ? await store.household(invite.householdId) : null;
  if (!h) return errorResponse(404, NOT_VALID);
  if (h.members.length >= MAX_MEMBERS) return errorResponse(409, `A household can have at most ${MAX_MEMBERS} people.`);
  await store.deleteInvite(code);
  if (!h.members.includes(user.id)) h.members.push(user.id);
  await store.saveHousehold(h);
  user.householdId = h.id;
  await store.saveUser(user);
  return json(await me(store, user));
};

async function leave(store: V2Store, user: User, deps: Deps): Promise<void> {
  if (!user.householdId) return;
  const h = await store.household(user.householdId);
  const members = h?.members ?? [];
  const trip = await store.trip(user.householdId, user.id);
  await store.deleteTrip(user.householdId, user.id);
  if (h) {
    h.members = h.members.filter((id) => id !== user.id);
    if (h.members.length) await store.saveHousehold(h);
    else await store.deleteHousehold(h.id);
    // The others' Live Activities for this person's trip end at once.
    if (trip?.status === "enRoute" && h.members.length) {
      const now = deps.now();
      await inBackground(deps, notifyTrip(store, deps.push, h, user, { ...trip, status: "cancelled", cancelledAt: now, updatedAt: now }, trip, now));
    }
  }
  // Activities on this person's phones showed the old household's trips: forget them.
  await forgetActivities(store, user, members, (await store.pushDevices(user.id)).devices);
  user.householdId = null;
  await store.saveUser(user);
}

/** After the response when the runtime allows (ctx.waitUntil); awaited otherwise (tests). */
async function inBackground(deps: Deps, task: Promise<void>): Promise<void> {
  const safe = task.catch((e) => console.error("Push failed:", e instanceof Error ? e.name : "unknown"));
  if (deps.background) deps.background(safe);
  else await safe;
}

/** Sends the trip as just saved to the rest of the household's phones. */
async function tellHousehold(store: V2Store, deps: Deps, user: User, trip: V2Trip, previous: V2Trip | null): Promise<void> {
  if (!deps.push) return logPushSkipped(deps.pushMissing, `trip ${trip.status}`);
  const h = await store.household(trip.householdId);
  if (h) await inBackground(deps, notifyTrip(store, deps.push, h, user, trip, previous, deps.now()));
}

// POST /v2/households/leave → { user, household: null }
export const leaveHousehold: V2Handler = async (request, _env, deps, store) => {
  const { user } = await requireUser(request, store);
  await leave(store, user, deps);
  return json(await me(store, user));
};

// ---- trips (household-scoped)

function inHousehold(user: User): string {
  if (!user.householdId) throw new HttpError(409, "Create or join a household first.");
  return user.householdId;
}

function parseTime(v: unknown, field: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) bad(`${field} must be a time in Unix seconds`);
  return Math.round(v);
}

// POST /v2/trip { destinationName, mode, etaEarly, etaLate, statusText? } → { trip }
//   or, to follow a live train: { destinationName, mode: "train", train: { serviceId, runDate, fromCrs, toCrs }, lastLegSeconds? }
// Starts or updates the caller's trip. The phone sends only times (computed with MapKit), never places. For a
// train it sends no times either: the Worker works them out, now and every minute.
export const putTrip: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  const householdId = inHousehold(user);
  const body = obj(await readJson(request), "body");
  const now = deps.now();
  const destinationName = parseName(body.destinationName, "destinationName");
  const mode = parseMode(body.mode);
  if (mode === "train" && body.train != null) {
    const train = parseTrainRef(obj(body.train, "train"));
    const lastLeg = parseLastLegSeconds(body.lastLegSeconds);
    if (await limited(env.TRAIN_LIMITER, `train:${user.id}`)) throw new HttpError(429, TOO_MANY_LOOKUPS);
    const service = await fetchService(deps, train);
    const existing = await store.trip(householdId, user.id);
    const leftAt = existing?.status === "enRoute" && !isGone(existing, now) ? existing.leftAt : now;
    const trip = trainTrip(user, householdId, destinationName, train, lastLeg, service, leftAt, now);
    await followTrain(store, trip, now);
    await tellHousehold(store, deps, user, trip, existing);
    return json({ trip: publicTrip(trip, user, now) });
  }
  const etaEarly = parseTime(body.etaEarly, "etaEarly");
  const etaLate = parseTime(body.etaLate, "etaLate");
  if (etaLate < etaEarly) bad("etaLate must not be before etaEarly");
  if (etaLate > now + MAX_TRAVEL_SECONDS) bad("That's more than 6 hours away");
  if (etaLate < now - 3600) bad("That arrival time has already passed");
  let statusText: string | undefined;
  if (body.statusText !== undefined) {
    if (typeof body.statusText !== "string" || [...body.statusText.trim()].length > MAX_STATUS_TEXT) {
      bad(`statusText must be at most ${MAX_STATUS_TEXT} characters`);
    }
    statusText = body.statusText.trim() || undefined;
  }
  const existing = await store.trip(householdId, user.id);
  const trip: V2Trip = {
    householdId,
    travellerId: user.id,
    destinationName,
    mode,
    status: "enRoute",
    // A trip that has already expired (but not yet left KV) doesn't carry its departure time over.
    leftAt: existing?.status === "enRoute" && !isGone(existing, now) ? existing.leftAt : now,
    updatedAt: now,
    etaEarly,
    etaLate,
    ...(statusText ? { statusText } : {}),
  };
  await store.saveTrip(trip, Math.max(TRIP_TTL, etaLate + EXPIRE_AFTER_LATE - now + 60));
  await tellHousehold(store, deps, user, trip, existing);
  return json({ trip: publicTrip(trip, user, now) });
};

// POST /v2/trip/cancel → { ok }. The others see "Cancelled" for 10 minutes, then the trip is gone.
export const cancelTrip: V2Handler = async (request, _env, deps, store) => {
  const { user } = await requireUser(request, store);
  const householdId = inHousehold(user);
  const trip = await store.trip(householdId, user.id);
  if (trip?.status === "enRoute") {
    const now = deps.now();
    const cancelled: V2Trip = { ...trip, status: "cancelled", cancelledAt: now, updatedAt: now };
    await store.saveTrip(cancelled, ARRIVED_VISIBLE + 60);
    await tellHousehold(store, deps, user, cancelled, trip);
  }
  return json({ ok: true });
};

// POST /v2/trip/arrived → { ok }
export const arrivedTrip: V2Handler = async (request, _env, deps, store) => {
  const { user } = await requireUser(request, store);
  const householdId = inHousehold(user);
  const trip = await store.trip(householdId, user.id);
  if (!trip || trip.status !== "enRoute") return errorResponse(404, "No trip to finish");
  const now = deps.now();
  const arrived: V2Trip = { ...trip, status: "arrived", arrivedAt: now, updatedAt: now };
  await store.saveTrip(arrived, ARRIVED_VISIBLE + 60);
  await tellHousehold(store, deps, user, arrived, trip);
  return json({ ok: true });
};

// GET /v2/trips → { now, trips }: trips under way in the caller's household (theirs included, marked `mine`).
export const listTrips: V2Handler = async (request, _env, deps, store) => {
  const { user } = await requireUser(request, store);
  const householdId = inHousehold(user);
  const h = await store.household(householdId);
  const now = deps.now();
  const trips = [];
  for (const memberId of h?.members ?? []) {
    const trip = await store.trip(householdId, memberId);
    if (!trip || isGone(trip, now)) continue;
    const traveller = memberId === user.id ? user : await store.user(memberId);
    // A train trip that has dropped off the cron's list (two people setting off at the same moment) goes back on.
    if (trip.train && trip.status === "enRoute" && !(await store.trackedTrains()).some((t) => t.userId === memberId)) {
      await store.trackTrain({ householdId, userId: memberId, until: now + TRAIN_TTL, ...(replayOf(trip.train.serviceId) ? { replay: true } : {}) }, now);
    }
    if (traveller) trips.push({ ...publicTrip(trip, traveller, now), mine: memberId === user.id });
  }
  return json({ now, trips }, 200, { "cache-control": "no-store" });
};

// ---- trains (see trains.ts)

/** A signed-in person's train look-up, limited per person to protect the shared Realtime Trains quota. */
const trainLookUp = (answer: (url: URL, deps: Deps, store: V2Store) => Promise<Response>): V2Handler =>
  async (request, env, deps, store) => {
    const { user } = await requireUser(request, store);
    if (await limited(env.TRAIN_LIMITER, `train:${user.id}`)) return errorResponse(429, TOO_MANY_LOOKUPS);
    return answer(new URL(request.url), deps, store);
  };

// POST /v2/debug/replay { scenario } → { trip }: a made-up train as the caller's trip. 404 unless TRAIN_REPLAY is on.
export const startReplay: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  if (!replayEnabled(env)) return errorResponse(404, "Train replay is off on this server.");
  const householdId = inHousehold(user);
  const { scenario } = obj(await readJson(request), "body");
  if (typeof scenario !== "string" || !Object.hasOwn(REPLAYS, scenario)) bad(`scenario must be one of ${Object.keys(REPLAYS).join(", ")}`);
  const now = deps.now();
  const existing = await store.trip(householdId, user.id);
  if (existing?.status === "enRoute" && !isGone(existing, now)) throw new HttpError(409, "Finish your trip first.");
  const train = replayTrain(scenario, now);
  const trip = trainTrip(user, householdId, REPLAYS[scenario].toName, train, 0, replayBody(replayOf(train.serviceId)!, now), now, now);
  await followTrain(store, trip, now, true);
  await tellHousehold(store, deps, user, trip, existing);
  return json({ trip: publicTrip(trip, user, now) });
};

// ---- Live Activity push tokens

// POST /v2/push/register: see push.ts
export const pushRegister: V2Handler = async (request, _env, deps, store) => {
  const { user } = await requireUser(request, store);
  return registerPush(user, store, deps.push, request, deps.now());
};

// POST /v2/push/test → a push-to-start to the caller's own phones (see push.ts). Rate-limited like sign-in.
export const pushTest: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  if (!deps.push) {
    logPushSkipped(deps.pushMissing, "test");
    const missing = deps.pushMissing?.length ? ` (missing ${deps.pushMissing.join(", ")})` : "";
    return errorResponse(503, `Live Activity pushes aren't set up on the server${missing}.`);
  }
  if (await limited(env.AUTH_LIMITER, `pushtest:${user.id}`)) return errorResponse(429, "Too many test pushes. Wait a minute.");
  return sendTestStart(user, store, deps.push, deps.now());
};

// POST /v2/push/unregister { deviceId }
export const pushUnregister: V2Handler = async (request, _env, _deps, store) => {
  const { user } = await requireUser(request, store);
  return unregisterPush(user, store, request);
};

export const v2Routes: Record<string, Partial<Record<string, V2Handler>>> = {
  "/v2/auth/apple": { POST: signInWithApple },
  "/v2/auth/signout": { POST: signOut },
  "/v2/me": { GET: getMe, POST: updateMe },
  "/v2/me/delete": { POST: deleteMe },
  "/v2/households": { POST: createHousehold },
  "/v2/households/invites": { POST: createInvite },
  "/v2/households/join": { POST: joinHousehold },
  "/v2/households/leave": { POST: leaveHousehold },
  "/v2/trip": { POST: putTrip },
  "/v2/trip/cancel": { POST: cancelTrip },
  "/v2/trip/arrived": { POST: arrivedTrip },
  "/v2/trips": { GET: listTrips },
  "/v2/trains/stations": { GET: trainLookUp((_url, deps, store) => stationList(deps, store)) },
  "/v2/trains/departures": { GET: trainLookUp(departureBoard) },
  "/v2/trains/calls": { GET: trainLookUp(callingPoints) },
  "/v2/debug/replay": { POST: startReplay },
  "/v2/push/register": { POST: pushRegister },
  "/v2/push/unregister": { POST: pushUnregister },
  "/v2/push/test": { POST: pushTest },
};
