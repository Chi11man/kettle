import type { Deps } from "../handlers";
import { errorResponse, HttpError, json, readJson } from "../http";
import type { Env } from "../types";
import { bad, MAX_TRAVEL_SECONDS, obj, parseMode, parseName } from "../validate";
import { tripCap, windowMiddle } from "../tripMath";
import { AppleAuthError } from "./appleId";
import { inviteCode, normaliseInviteCode } from "./crypto";
import { replayBody, replayEnabled, replayOf, REPLAYS, replayTrain } from "./replay";
import { callingPoints, departureBoard, fetchService, followTrain, parseLastLegSeconds, parseTrainRef, stationList, track, trainTrip } from "./trains";
import { forgetActivities, logPushSkipped, notifyTrip, recordSent, registerPush, sendTestStart, sentToList, unregisterPush, type SentTo } from "./push";
import { INVITE_TTL, MAX_MEMBERS, type Household, type User, type V2Store, type V2Trip } from "./store";
import { ARRIVED_VISIBLE, capOf, currentTrip, expiresAt, isGone, publicTrip } from "./tripView";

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
  const trip = await currentTrip(store, user.householdId, user.id, deps.now());
  await store.deleteTrip(user.householdId, user.id, members.filter((id) => id !== user.id));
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
async function inBackground(deps: Deps, task: Promise<unknown>): Promise<void> {
  const safe = task.catch(pushFailed);
  if (deps.background) deps.background(safe);
  else await safe;
}

const pushFailed = (e: unknown): undefined => void console.error("Push failed:", e instanceof Error ? e.name : "unknown");

/** Sends the trip as just saved to the rest of the household's phones, and notes who was sent it. */
async function tellHousehold(store: V2Store, deps: Deps, user: User, trip: V2Trip, previous: V2Trip | null): Promise<SentTo[] | undefined> {
  const h = await store.household(trip.householdId);
  if (!h) return undefined;
  if (deps.push) return notifyTrip(store, deps.push, h, user, trip, previous, deps.now());
  logPushSkipped(deps.pushMissing, `trip ${trip.status}`);
  const others = h.members.filter((id) => id !== user.id);
  if (trip.status === "enRoute") return recordSent(store, trip, deps.now(), others.map((id) => [id, "unavailable"]));
  await store.deleteSentStatuses(h.id, user.id, others);
  return undefined;
}

/**
 * How long a start waits for Apple before it's answered anyway (each push gives up after 5 s). Well inside the
 * app's 20 s timeout, or a trip that did start would look as if it hadn't.
 */
export const START_WAIT_MS = 12_000;

/**
 * The answer to a POST /v2/trip. A start is sent to the others first, so that the answer can say who was sent it
 * (`trip.sentTo`). If Apple is very slow, that's left out and the sending carries on. Updates are sent after the answer.
 */
async function answerTrip(store: V2Store, deps: Deps, user: User, trip: V2Trip, previous: V2Trip | null, isStart: boolean): Promise<Response> {
  const telling = tellHousehold(store, deps, user, trip, previous);
  const answer = publicTrip(trip, user, deps.now());
  if (!isStart) {
    await inBackground(deps, telling);
    return json({ trip: answer });
  }
  const safe = telling.catch(pushFailed);
  deps.background?.(safe); // carries on if this wait runs out, or the phone hangs up
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), START_WAIT_MS); });
  const sentTo = await Promise.race([safe, tooLong]);
  clearTimeout(timer);
  return json({ trip: { ...answer, ...(sentTo ? { sentTo } : {}) } });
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

/** An update can reach a KV location that hasn't seen the trip's start yet; a trip this new gets the benefit of the doubt. */
const KV_LAG = 5 * 60;
/** A start repeated this soon is the same tap again (its answer got lost), not a second trip. */
const REPEATED_START = 2 * 60;

/**
 * The departure time (which identifies the trip) for a POST /v2/trip. Trips start only when someone chooses:
 * the app says `start: true` when they tap Go, and gives the trip's `leftAt` in every update. An update to a trip
 * that has ended is refused (410), so a phone still following an old trip can never bring it back.
 * With neither (app builds from before this rule), it's refused: that's how a trip nobody started got in.
 */
function departure(body: Record<string, unknown>, existing: V2Trip | null, destinationName: string, mode: string, now: number): number {
  const underWay = existing?.status === "enRoute" ? existing : null;
  if (body.start === true) {
    const repeated = underWay && underWay.destinationName === destinationName && underWay.mode === mode && now - underWay.leftAt < REPEATED_START;
    return repeated ? underWay.leftAt : now;
  }
  const leftAt = parseTime(body.leftAt, "leftAt");
  if (underWay?.leftAt === leftAt) return leftAt;
  const notSeenYet = (!existing || existing.leftAt < leftAt) && leftAt <= now && now - leftAt < KV_LAG;
  if (notSeenYet) return leftAt;
  throw new HttpError(410, "That trip has ended.");
}

// POST /v2/trip { destinationName, mode, etaEarly, etaLate, statusText?, start: true | leftAt } → { trip } · 410 if that trip has ended,
//   or with neither start nor leftAt. A start's `trip` also has `sentTo`: who has been sent it.
//   or, to follow a live train: { destinationName, mode: "train", train: { serviceId, runDate, fromCrs, toCrs }, lastLegSeconds? }
// Starts or updates the caller's trip. The phone sends only times (computed with MapKit), never places. For a
// train it sends no times either: the Worker works them out, now and every minute.
export const putTrip: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  const householdId = inHousehold(user);
  const body = obj(await readJson(request), "body");
  if (body.start !== true && body.leftAt === undefined) throw new HttpError(410, "Please update the app");
  const now = deps.now();
  const destinationName = parseName(body.destinationName, "destinationName");
  const mode = parseMode(body.mode);
  if (mode === "train" && body.train != null) {
    const train = parseTrainRef(obj(body.train, "train"));
    const lastLeg = parseLastLegSeconds(body.lastLegSeconds);
    if (await limited(env.TRAIN_LIMITER, `train:${user.id}`)) throw new HttpError(429, TOO_MANY_LOOKUPS);
    const service = await fetchService(deps, train);
    const existing = await currentTrip(store, householdId, user.id, now);
    const leftAt = departure(body, existing, destinationName, mode, now);
    const trip = trainTrip(user, householdId, destinationName, train, lastLeg, service, leftAt, now);
    await followTrain(store, trip, now);
    return answerTrip(store, deps, user, trip, existing, body.start === true || leftAt === now);
  }
  const etaEarly = parseTime(body.etaEarly, "etaEarly");
  const etaLate = parseTime(body.etaLate, "etaLate");
  if (etaLate < etaEarly) bad("etaLate must not be before etaEarly");
  if (etaLate > now + MAX_TRAVEL_SECONDS) bad("That's more than 6 hours away");
  // An extended trip can still be on its way long after its window, so this is only for new ones.
  if (body.leftAt === undefined && etaLate < now - 3600) bad("That arrival time has already passed");
  let statusText: string | undefined;
  if (body.statusText !== undefined) {
    if (typeof body.statusText !== "string" || [...body.statusText.trim()].length > MAX_STATUS_TEXT) {
      bad(`statusText must be at most ${MAX_STATUS_TEXT} characters`);
    }
    statusText = body.statusText.trim() || undefined;
  }
  const existing = await currentTrip(store, householdId, user.id, now);
  const leftAt = departure(body, existing, destinationName, mode, now);
  const sameTrip = existing?.status === "enRoute" && existing.leftAt === leftAt ? existing : null;
  const trip: V2Trip = {
    householdId,
    travellerId: user.id,
    destinationName,
    mode,
    capAt: sameTrip ? capOf(sameTrip) : tripCap(mode, leftAt, windowMiddle({ etaEarly, etaLate })),
    ...(sameTrip?.extendedUntil ? { extendedUntil: sameTrip.extendedUntil } : {}),
    status: "enRoute",
    leftAt,
    updatedAt: now,
    etaEarly,
    etaLate,
    ...(statusText ? { statusText } : {}),
  };
  // Kept an hour past its hard end, so the cron can tell the others it has ended.
  await store.saveTrip(trip, Math.max(60, expiresAt(trip) - now + 3600));
  await track(store, trip, now);
  return answerTrip(store, deps, user, trip, existing, body.start === true || leftAt === now);
};

// POST /v2/trip/extend { leftAt, until } → { ok } · 410 if that trip has ended. "Yes, still going": keeps the trip open
// until then, or its cap. The window is untouched, so the others see no change.
export const extendTrip: V2Handler = async (request, _env, deps, store) => {
  const { user } = await requireUser(request, store);
  const householdId = inHousehold(user);
  const body = obj(await readJson(request), "body");
  const now = deps.now();
  const leftAt = parseTime(body.leftAt, "leftAt");
  const until = parseTime(body.until, "until");
  const trip = await currentTrip(store, householdId, user.id, now);
  if (trip?.status !== "enRoute" || trip.leftAt !== leftAt) throw new HttpError(410, "That trip has ended.");
  // Never shortens it.
  const extended: V2Trip = { ...trip, extendedUntil: Math.min(capOf(trip), Math.max(until, trip.extendedUntil ?? 0)) };
  await store.extendTrip(trip, extended.extendedUntil!, Math.max(60, (trip.train ? capOf(trip) : expiresAt(extended)) - now + 3600));
  await track(store, extended, now);
  return json({ ok: true });
};

// POST /v2/trip/cancel → { ok }. The others see "Cancelled" for 10 minutes, then the trip is gone.
export const cancelTrip: V2Handler = async (request, _env, deps, store) => {
  const { user } = await requireUser(request, store);
  const householdId = inHousehold(user);
  const now = deps.now();
  const trip = await currentTrip(store, householdId, user.id, now);
  if (trip?.status === "enRoute") {
    const cancelled: V2Trip = { ...trip, status: "cancelled", cancelledAt: now, updatedAt: now };
    await store.saveTrip(cancelled, ARRIVED_VISIBLE + 60);
    await inBackground(deps, tellHousehold(store, deps, user, cancelled, trip));
  }
  return json({ ok: true });
};

// POST /v2/trip/arrived → { ok }
export const arrivedTrip: V2Handler = async (request, _env, deps, store) => {
  const { user } = await requireUser(request, store);
  const householdId = inHousehold(user);
  const now = deps.now();
  const trip = await currentTrip(store, householdId, user.id, now);
  if (!trip || trip.status !== "enRoute") return errorResponse(404, "No trip to finish");
  const arrived: V2Trip = { ...trip, status: "arrived", arrivedAt: now, updatedAt: now };
  await store.saveTrip(arrived, ARRIVED_VISIBLE + 60);
  await inBackground(deps, tellHousehold(store, deps, user, arrived, trip));
  return json({ ok: true });
};

/**
 * Who has been sent the caller's own trip: [{ id, sent, reason? }]. Someone not in it: not known yet. Someone with no
 * status and no phone (they joined mid-trip, say) can't be sent anything, so that's said at once, and not saved.
 */
async function sentTo(store: V2Store, trip: V2Trip, members: string[]): Promise<SentTo[] | undefined> {
  if (trip.status !== "enRoute") return undefined;
  const others = members.filter((id) => id !== trip.travellerId);
  const known = await store.sentStatuses(trip, others);
  await Promise.all(others.filter((id) => !known.has(id)).map(async (id) => {
    if (!(await store.pushDevices(id)).devices.length) known.set(id, "noDevice");
  }));
  const list = sentToList(known);
  return list.length ? list : undefined;
}

// GET /v2/trips → { now, trips }: trips under way in the caller's household (theirs included, marked `mine`, with `sentTo`).
export const listTrips: V2Handler = async (request, _env, deps, store) => {
  const { user } = await requireUser(request, store);
  const householdId = inHousehold(user);
  const h = await store.household(householdId);
  const now = deps.now();
  const active = await store.activeTrips();
  const trips = [];
  for (const memberId of h?.members ?? []) {
    const trip = await currentTrip(store, householdId, memberId, now);
    if (!trip || isGone(trip, now)) continue;
    const traveller = memberId === user.id ? user : await store.user(memberId);
    // A trip that has dropped off the cron's list (two people setting off at the same moment) goes back on.
    if (trip.status === "enRoute" && !active.some((t) => t.userId === memberId)) await track(store, trip, now);
    if (!traveller) continue;
    const mine = memberId === user.id;
    trips.push({ ...publicTrip(trip, traveller, now), mine, ...(mine ? { sentTo: await sentTo(store, trip, h!.members) } : {}) });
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
  const existing = await currentTrip(store, householdId, user.id, now);
  if (existing?.status === "enRoute") throw new HttpError(409, "Finish your trip first.");
  const train = replayTrain(scenario, now);
  const trip = trainTrip(user, householdId, REPLAYS[scenario].toName, train, 0, replayBody(replayOf(train.serviceId)!, now), now, now);
  await followTrain(store, trip, now);
  return answerTrip(store, deps, user, trip, existing, true);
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
  "/v2/trip/extend": { POST: extendTrip },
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
