import type { Deps } from "../handlers";
import { errorResponse, errorWord, HttpError, json, parseJson, readJson } from "../http";
import type { Env } from "../types";
import { bad, MAX_TRAVEL_SECONDS, obj, parseName, parseV2Mode } from "../validate";
import { tripCap, windowMiddle } from "../tripMath";
import { isAuthorizationCode } from "./appleAccount";
import { AppleAuthError, AppleKeysError } from "./appleId";
import { inviteCode, normaliseInviteCode } from "./crypto";
import { replayBody, replayEnabled, replayOf, REPLAYS, replayTrain } from "./replay";
import { callingPoints, departureBoard, fetchService, followTrain, parseLastLegSeconds, parseTrainRef, stationList, track, trainTrip } from "./trains";
import { endForWatchers, forgetActivities, logPushSkipped, notifyTrip, recordSent, registerPush, sendTestStart, sentToList, unregisterPush, type SentTo } from "./push";
import { groupsUnavailable } from "./db";
import { GroupStore, INVITE_TTL, MAX_GROUPS, MAX_MEMBERS, canSee, latestJoined, watchersOf, type Group, type Mine, type Shared } from "./groups";
import { newTripId, type User, type V2Store, type V2Trip } from "./store";
import { ARRIVED_VISIBLE, capOf, currentTrip, endedIfExpired, expiresAt, isGone, publicTrip } from "./tripView";

// v2 API: Sign in with Apple, per-person tokens, groups. Every route except sign-in needs
// `Authorization: Bearer kt2_…` (a session token). A group id in a request counts only if the caller is in that group,
// and a trip reaches only people who share one of its groups with the traveller: both checked in D1 every time.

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

const publicUser = (u: User) => ({ id: u.id, displayName: u.displayName });

/**
 * { user, household, groups }. `groups`: [{ id, name, isMain, isCreator, members }], in the order the person joined them.
 * `household` is their original one, for app builds from before groups.
 */
async function me(store: V2Store, user: User, mine: Mine) {
  const ids = [...new Set(mine.groups.flatMap((g) => g.members))];
  const people = new Map(await Promise.all(ids.map(async (id) => [id, id === user.id ? user : await store.user(id)] as const)));
  const groups = mine.groups.map(({ members, ...g }) => ({
    ...g,
    members: members.flatMap((id): PublicMember[] => { const u = people.get(id); return u ? [publicUser(u)] : []; }),
  }));
  const original = groups.find((g) => g.id === mine.original);
  return { user: publicUser(user), household: original ? { id: original.id, name: original.name, members: original.members } : null, groups };
}

const groupsOf = (env: Env) => new GroupStore(env.GROUPS);

/** The caller's groups. Someone whose old household hasn't been moved over yet is never treated as having none. */
async function groupsFor(env: Env, user: User): Promise<Mine> {
  const mine = await groupsOf(env).mine(user.id);
  if (!mine.known && user.householdId) {
    console.error(`not moved to the groups database yet: ${user.id}`);
    throw groupsUnavailable();
  }
  return mine;
}

// ---- auth

// POST /v2/auth/apple { identityToken, nonce, displayName? } → { token, user, household, groups }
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
    // Never the token, or a message that could hold some of it.
    console.error("Sign in with Apple check failed:", e instanceof AppleKeysError ? `Apple keys HTTP ${e.status}` : errorWord(e));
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

  const mine = user ? await groupsFor(env, user) : { known: false, original: null, groups: [] };

  // Claim the nonce last, so a 400 above can be retried with the same token; a used nonce is a replay.
  if (!(await store.claimNonce(identity.nonceHash, identity.exp - now + 120))) {
    return json({ error: "Sign in with Apple failed", reason: "replayed" }, 401);
  }
  if (!user) user = await store.createUser(identity.sub, displayName!, now);
  const token = await store.createSession(user, now);
  return json({ token, ...(await me(store, user, mine)) });
};

// POST /v2/auth/signout → { ok } (this device's token only)
export const signOut: V2Handler = async (request, _env, _deps, store) => {
  const { user, sessionHash } = await requireUser(request, store);
  await store.deleteSession(user, sessionHash);
  return json({ ok: true });
};

// ---- me

// GET /v2/me → { user, household, groups }
export const getMe: V2Handler = async (request, env, _deps, store) => {
  const { user } = await requireUser(request, store);
  return json(await me(store, user, await groupsFor(env, user)));
};

// POST /v2/me { displayName } → as GET /v2/me
export const updateMe: V2Handler = async (request, env, _deps, store) => {
  const { user } = await requireUser(request, store);
  const body = obj(await readJson(request), "body");
  const displayName = parseName(body.displayName, "displayName");
  const mine = await groupsFor(env, user);
  user.displayName = displayName;
  await store.saveUser(user);
  return json(await me(store, user, mine));
};

// POST /v2/me/delete { authorizationCode? } → { ok, appleDisconnected }: leaves every group, deletes the trip, push tokens,
// sessions and account, then disconnects Sign in with Apple with the one-time code from Apple's confirmation. Our own data
// goes first and whatever Apple says: `appleDisconnected: false` means the person has to remove the app from their Apple
// Account settings themselves. Builds from before this send no body.
export const deleteMe: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  const text = await request.text();
  const { authorizationCode: code } = text ? obj(parseJson(text), "body") : {};
  if (code !== undefined && !isAuthorizationCode(code)) bad("authorizationCode isn't valid");
  await groupsFor(env, user);
  const groups = groupsOf(env);
  const shared = await groups.shared(user.id);
  await groups.leaveAll(user.id);
  await stopSharing(store, deps, user, shared, []);
  await store.forgetLatestTrip(user.id, deps.now());
  await forgetActivities(store, user, [...shared.keys()], (await store.pushDevices(user.id)).devices);
  for (const id of shared.keys()) await store.deleteSentStatuses(id, [user.id]); // whether they were sent someone's trip
  await store.deletePushDevices(user.id);
  await store.deleteUser(user);
  await groups.forget(user.id);
  if (!code || !deps.appleAccount) return json({ ok: true, appleDisconnected: false });
  const disconnecting = deps.appleAccount.disconnect(code, async (sub) => (await store.appleKey(sub)) === user.appleKey).catch(() => false);
  deps.background?.(disconnecting); // carries on if the phone hangs up
  return json({ ok: true, appleDisconnected: await disconnecting });
};

// ---- groups

// A group id in a request counts only if the caller is in that group: checked in the database, inside the change itself.
const NOT_IN_GROUP = "You're not in that group.";
const FULL = `A group can have at most ${MAX_MEMBERS} people.`;
const TOO_MANY = `You can be in at most ${MAX_GROUPS} groups. Leave one first.`;
const NOT_VALID = "That invite code isn't valid. Ask for a new one.";

const parseGroupId = (v: unknown, field = "groupId"): string => {
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) bad(`${field} is required`);
  return v;
};

const answerMe = async (store: V2Store, env: Env, user: User) => json(await me(store, user, await groupsFor(env, user)));

async function create(store: V2Store, env: Env, user: User, name: string, original: boolean): Promise<Response> {
  if ((await groupsOf(env).create(user.id, name, original)) === "tooMany") return errorResponse(409, TOO_MANY);
  return answerMe(store, env, user);
}

async function invite(env: Env, deps: Deps, user: User, group: Group | undefined): Promise<Response> {
  if (!group) return errorResponse(403, NOT_IN_GROUP);
  if (group.members.length >= MAX_MEMBERS) return errorResponse(409, FULL);
  const code = inviteCode();
  const now = deps.now();
  if (!(await groupsOf(env).invite(user.id, group.id, code, now))) return errorResponse(403, NOT_IN_GROUP);
  return json({ code, expiresAt: now + INVITE_TTL });
}

async function join(store: V2Store, env: Env, deps: Deps, user: User, raw: unknown, original: boolean): Promise<Response> {
  if (await limited(env.AUTH_LIMITER, `join:${user.id}`)) return errorResponse(429, "Too many attempts. Wait a minute.");
  const code = typeof raw === "string" ? normaliseInviteCode(raw) : null;
  const result = code ? await groupsOf(env).join(user.id, code, deps.now(), original) : "invalid";
  switch (result) {
    case "invalid": return errorResponse(404, NOT_VALID);
    case "already": return errorResponse(409, "You're already in that group.");
    case "full": return errorResponse(409, FULL);
    case "tooMany": return errorResponse(409, TOO_MANY);
    case "joined": return answerMe(store, env, user);
  }
}

/**
 * Someone goes from a group, by leaving or by being removed (`change` does it in the database; false: nothing changed).
 * Trips stop being shared between them and that group, both ways, and go from the phones on both sides.
 */
async function takeOut(store: V2Store, env: Env, deps: Deps, user: User, groupId: string, change: (groups: GroupStore) => Promise<boolean>): Promise<boolean> {
  const groups = groupsOf(env);
  const before = await groups.shared(user.id);
  if (!(await change(groups))) return false;
  const after: Shared = new Map([...before].map(([id, theirs]) => [id, new Map([...theirs].filter(([g]) => g !== groupId))] as const).filter(([, theirs]) => theirs.size));
  const mine = [...(after.get(user.id)?.keys() ?? [])];
  await stopSharing(store, deps, user, before, mine);
  // The other way round: trips this person could see only through that group go from their own phones.
  const now = deps.now();
  await inBackground(deps, (async () => {
    for (const [id, theirs] of before) {
      if (id === user.id || !theirs.has(groupId)) continue;
      const trip = await currentTrip(store, id, now);
      if (trip?.status !== "enRoute" || !canSee(before, user.id, trip) || canSee(after, user.id, trip)) continue;
      const traveller = await store.user(id);
      if (traveller) await endForWatchers(store, deps.push, [user.id], traveller, trip, now);
    }
  })());
  const lost = [...before.keys()].filter((id) => !after.has(id));
  await forgetActivities(store, user, lost, (await store.pushDevices(user.id)).devices);
  return true;
}

/**
 * The traveller is now only in `groupIds`: their trip carries on for those it's shared with, and goes from everyone
 * else's phones. Shared with none of them, it ends. `before`: who they shared groups with until now.
 */
async function stopSharing(store: V2Store, deps: Deps, user: User, before: Shared, groupIds: string[]): Promise<void> {
  const now = deps.now();
  const trip = await currentTrip(store, user.id, now);
  if (!trip) return;
  const left = trip.groupIds.filter((id) => groupIds.includes(id));
  if (left.length === trip.groupIds.length) return;
  const watchers = watchersOf(before, trip);
  if (trip.status === "enRoute" && left.length) await store.narrowTrip(trip, left, keptFor(trip, now));
  else if (!left.length) {
    if (trip.status === "enRoute") await store.markEnded(trip, capOf(trip)); // first: an update may be on its way
    await store.deleteTrip(trip, watchers);
  }
  if (trip.status !== "enRoute") return;
  const still = watchersOf(before, { ...trip, groupIds: left });
  await inBackground(deps, endForWatchers(store, deps.push, watchers.filter((id) => !still.includes(id)), user, trip, now));
}

// POST /v2/groups { name } → as GET /v2/me
export const createGroup: V2Handler = async (request, env, _deps, store) => {
  const { user } = await requireUser(request, store);
  const name = parseName(obj(await readJson(request), "body").name, "name");
  await groupsFor(env, user);
  return create(store, env, user, name, false);
};

// POST /v2/groups/rename { groupId, name } → as GET /v2/me. Any member can; everyone in it sees the new name.
export const renameGroup: V2Handler = async (request, env, _deps, store) => {
  const { user } = await requireUser(request, store);
  const body = obj(await readJson(request), "body");
  if (!(await groupsOf(env).rename(user.id, parseGroupId(body.groupId), parseName(body.name, "name")))) return errorResponse(403, NOT_IN_GROUP);
  return answerMe(store, env, user);
};

// POST /v2/groups/invites { groupId } → { code, expiresAt }: any member can invite. Stops working if they leave.
export const createInvite: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  const groupId = parseGroupId(obj(await readJson(request), "body").groupId);
  return invite(env, deps, user, (await groupsFor(env, user)).groups.find((g) => g.id === groupId));
};

// GET /v2/groups/invites?groupId=… → { invites: [{ code, createdBy, expiresAt }] }: the unused codes the caller can cancel
export const listInvites: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  const groupId = parseGroupId(new URL(request.url).searchParams.get("groupId"));
  if (!(await groupsFor(env, user)).groups.some((g) => g.id === groupId)) return errorResponse(403, NOT_IN_GROUP);
  return json({ invites: await groupsOf(env).invites(user.id, groupId, deps.now()) });
};

// POST /v2/groups/invites/cancel { groupId, code } → { ok }: for whoever made the code, or the group's creator. Everyone
// else gets the same answer as for a code that doesn't exist.
export const cancelInvite: V2Handler = async (request, env, _deps, store) => {
  const { user } = await requireUser(request, store);
  const body = obj(await readJson(request), "body");
  const groupId = parseGroupId(body.groupId);
  if (!(await groupsFor(env, user)).groups.some((g) => g.id === groupId)) return errorResponse(403, NOT_IN_GROUP);
  const code = typeof body.code === "string" ? normaliseInviteCode(body.code) : null;
  if (!code || !(await groupsOf(env).cancelInvite(user.id, groupId, code))) {
    return errorResponse(404, "That code has already been used or cancelled, or has run out.");
  }
  return json({ ok: true });
};

// POST /v2/groups/join { code } → as GET /v2/me. Codes are single-use.
export const joinGroup: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  const { code } = obj(await readJson(request), "body");
  await groupsFor(env, user);
  return join(store, env, deps, user, code, false);
};

// POST /v2/groups/leave { groupId, newMainId? } → as GET /v2/me. Leaving the main group with several left needs newMainId.
export const leaveGroup: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  const body = obj(await readJson(request), "body");
  const groupId = parseGroupId(body.groupId);
  const newMain = body.newMainId == null ? undefined : parseGroupId(body.newMainId, "newMainId");
  const { groups } = await groupsFor(env, user);
  const group = groups.find((g) => g.id === groupId);
  if (!group) return errorResponse(403, NOT_IN_GROUP);
  const others = groups.filter((g) => g !== group);
  if (newMain && !others.some((g) => g.id === newMain)) return errorResponse(403, NOT_IN_GROUP);
  if (group.isMain && others.length > 1 && !newMain) return errorResponse(409, "Choose which group is your main one first.");
  if (!(await takeOut(store, env, deps, user, groupId, (g) => g.leave(user.id, groupId, group.isMain ? newMain : undefined)))) return errorResponse(403, NOT_IN_GROUP);
  return answerMe(store, env, user);
};

// POST /v2/groups/remove { groupId, personId } → as GET /v2/me. Only the group's creator can. It does what leaving does, for
// that group only. Every refusal is the same, so it says nothing about who is where.
export const removeMember: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  const body = obj(await readJson(request), "body");
  const groupId = parseGroupId(body.groupId);
  const personId = parseGroupId(body.personId, "personId");
  const group = (await groupsFor(env, user)).groups.find((g) => g.id === groupId);
  const refusal = () => errorResponse(403, "Only the person who created a group can remove someone from it.");
  if (!group?.isCreator || personId === user.id || !group.members.includes(personId)) return refusal();
  // Their account may be gone: they still have to be taken out.
  const person = (await store.user(personId)) ?? { id: personId, displayName: "", sessions: [], appleKey: "", createdAt: 0 };
  if (!(await takeOut(store, env, deps, person, groupId, (g) => g.remove(user.id, groupId, personId)))) return refusal();
  return answerMe(store, env, user);
};

// POST /v2/groups/main { groupId } → as GET /v2/me
export const setMainGroup: V2Handler = async (request, env, _deps, store) => {
  const { user } = await requireUser(request, store);
  if (!(await groupsOf(env).setMain(user.id, parseGroupId(obj(await readJson(request), "body").groupId)))) return errorResponse(403, NOT_IN_GROUP);
  return answerMe(store, env, user);
};

// ---- /v2/households…: app builds from before groups. They only ever act on the caller's original household.

const originalOf = (mine: Mine) => mine.groups.find((g) => g.id === mine.original);
const IN_ONE = "You're already in a household. Leave it first.";

export const createHousehold: V2Handler = async (request, env, _deps, store) => {
  const { user } = await requireUser(request, store);
  const name = parseName(obj(await readJson(request), "body").name, "name");
  if (originalOf(await groupsFor(env, user))) return errorResponse(409, IN_ONE);
  return create(store, env, user, name, true);
};

export const inviteToHousehold: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  const group = originalOf(await groupsFor(env, user));
  return group ? invite(env, deps, user, group) : errorResponse(409, "Create or join a household first.");
};

export const joinHousehold: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  const { code } = obj(await readJson(request), "body");
  if (originalOf(await groupsFor(env, user))) return errorResponse(409, IN_ONE);
  return join(store, env, deps, user, code, true);
};

export const leaveHousehold: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  const group = originalOf(await groupsFor(env, user));
  if (group) await takeOut(store, env, deps, user, group.id, (g) => g.leave(user.id, group.id));
  return answerMe(store, env, user);
};

// ---- telling the watchers

/** After the response when the runtime allows (ctx.waitUntil); awaited otherwise (tests). */
async function inBackground(deps: Deps, task: Promise<unknown>): Promise<void> {
  const safe = task.catch(pushFailed);
  if (deps.background) deps.background(safe);
  else await safe;
}

const pushFailed = (e: unknown): undefined => void console.error("Push failed:", errorWord(e));

/** Who the caller's trip is shared with, checked now. Asked before a trip is saved: if it can't be, nothing changes. */
const watchersFor = async (env: Env, trip: V2Trip): Promise<string[]> =>
  watchersOf(await groupsOf(env).shared(trip.travellerId), trip);

/** Sends the trip as just saved to the watchers' phones, and notes who was sent it. */
async function tellWatchers(store: V2Store, env: Env, deps: Deps, user: User, trip: V2Trip, previous: V2Trip | null, watchers: string[]): Promise<SentTo[] | undefined> {
  if (deps.push) {
    const sentTo = await notifyTrip(store, deps.push, watchers, user, trip, previous, deps.now());
    if (trip.status !== "enRoute" || !watchers.length) return sentTo;
    // Someone may have gone from the group while Apple was being asked, too late for that to find an activity to end.
    const still = await watchersFor(env, trip);
    const gone = watchers.filter((id) => !still.includes(id));
    if (gone.length) await endForWatchers(store, deps.push, gone, user, trip, deps.now());
    return sentTo?.filter((s) => still.includes(s.id));
  }
  logPushSkipped(deps.pushMissing, `trip ${trip.status}`);
  if (trip.status === "enRoute") return recordSent(store, trip, deps.now(), watchers.map((id) => [id, "unavailable"]));
  await store.deleteSentStatuses(user.id, watchers);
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
async function answerTrip(store: V2Store, env: Env, deps: Deps, user: User, trip: V2Trip, previous: V2Trip | null, watchers: string[], isStart: boolean): Promise<Response> {
  const telling = tellWatchers(store, env, deps, user, trip, previous, watchers);
  const answer = { ...publicTrip(trip, user, deps.now()), groupIds: trip.groupIds, watchers }; // the traveller's own trip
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

// ---- trips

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
function departure(body: Record<string, unknown>, existing: V2Trip | null, destinationName: string, mode: string, groupIds: string[] | null, now: number): number {
  const underWay = existing?.status === "enRoute" ? existing : null;
  if (body.start === true) {
    const repeated = underWay && underWay.destinationName === destinationName && underWay.mode === mode &&
      groupIds && sameGroups(underWay.groupIds, groupIds) && now - underWay.leftAt < REPEATED_START;
    return repeated ? underWay.leftAt : Math.max(now, (existing?.leftAt ?? 0) + 1); // the phone names trips by this, so never the same twice
  }
  const leftAt = parseTime(body.leftAt, "leftAt");
  if (underWay?.leftAt === leftAt) return leftAt;
  const notSeenYet = (!existing || existing.leftAt < leftAt) && leftAt <= now && now - leftAt < KV_LAG;
  if (notSeenYet) return leftAt;
  throw tripEnded();
}

/** How long KV keeps a trip under way: an hour past its hard end, so the cron can tell the others it has ended. */
const keptFor = (trip: V2Trip, now: number): number => Math.max(60, (trip.train ? capOf(trip) : expiresAt(trip)) - now + 3600);

const tripEnded = () => new HttpError(410, "That trip has ended.");

/**
 * Who a trip just saved goes to. The groups are checked again after saving it: the traveller may have left one, been taken
 * out of it or deleted their account while this request was under way. Each of those changes the database before it looks
 * for a trip to stop, so one of the two always sees the other, and nothing is brought back.
 */
async function stillShared(store: V2Store, env: Env, user: User, saved: boolean, trip: V2Trip, previous: V2Trip | null): Promise<[V2Trip, string[]]> {
  let shared: Shared;
  try {
    shared = await groupsOf(env).shared(user.id);
  } catch (e) { // the phone tries again, so leave things as they were: then it's sent as if for the first time
    if (saved) await store.putBack(trip, previous, keptFor(trip, trip.updatedAt));
    throw e;
  }
  const groupIds = trip.groupIds.filter((id) => shared.get(user.id)?.has(id));
  if (!groupIds.length) {
    await store.markEnded(trip, capOf(trip));
    await store.dropTrip(trip);
  }
  if (!saved || !groupIds.length) throw tripEnded();
  const kept = groupIds.length < trip.groupIds.length ? { ...trip, groupIds } : trip;
  if (kept !== trip) await store.narrowTrip(trip, groupIds, keptFor(kept, trip.updatedAt));
  return [kept, watchersOf(shared, kept)];
}

const sameGroups = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

function parseGroupIds(v: unknown): string[] {
  if (!Array.isArray(v) || !v.length || v.length > MAX_GROUPS) bad(`groupIds must list 1 to ${MAX_GROUPS} groups`);
  return [...new Set(v.map((id) => parseGroupId(id, "groupIds")))];
}

const UPDATE_APP = "Please update the app";

/**
 * The groups a new trip is for. Only a start names them, so nothing sent later can change who sees a trip. They must all
 * be the traveller's own, or it's refused, never quietly trimmed. App builds from before groups (POST /v2/trip) name none:
 * theirs is for the original household and nothing else. null: an update, which keeps the trip's own.
 */
function chosenGroups(body: Record<string, unknown>, mine: Mine, old: boolean): string[] | null {
  if (old) {
    const original = originalOf(mine);
    if (!original) throw new HttpError(410, UPDATE_APP);
    return [original.id];
  }
  if (body.start !== true) return null;
  const asked = parseGroupIds(body.groupIds);
  if (asked.some((id) => !mine.groups.some((g) => g.id === id))) throw new HttpError(403, NOT_IN_GROUP);
  return asked;
}

// POST /v2/groups/trip { start: true, groupIds, … } or { leftAt, … }, with { destinationName, mode, etaEarly, etaLate, statusText? } → { trip }
//   410 if that trip has ended. A start's `trip` also has `sentTo`: who has been sent it.
//   or, to follow a live train: { groupIds, destinationName, mode: "train", train: { serviceId, runDate, fromCrs, toCrs }, lastLegSeconds?, start }
// POST /v2/trip: the same without groupIds, from app builds from before groups. 410 with neither start nor leftAt.
// Starts or updates the caller's trip. The phone sends only times (computed with MapKit), never places. For a
// train it sends no times either: the Worker works them out, now and every minute.
const putTripFrom = (old: boolean): V2Handler => async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  const mine = await groupsFor(env, user);
  if (old && !mine.groups.length) throw new HttpError(409, "Create or join a household first.");
  const body = obj(await readJson(request), "body");
  if (body.start !== true && body.leftAt === undefined) throw new HttpError(410, UPDATE_APP);
  const now = deps.now();
  const destinationName = parseName(body.destinationName, "destinationName");
  const mode = parseV2Mode(body.mode);
  const asked = chosenGroups(body, mine, old);
  // Read once the train has been looked up, if there is one, so that it's as fresh as can be.
  const plan = async () => {
    const existing = await currentTrip(store, user.id, now);
    const leftAt = departure(body, existing, destinationName, mode, asked, now);
    const sameTrip = existing?.status === "enRoute" && existing.leftAt === leftAt ? existing : null;
    // An update never adds a group, and drops one the traveller has left since, so that rejoining doesn't bring it back.
    const groupIds = sameTrip ? sameTrip.groupIds.filter((id) => mine.groups.some((g) => g.id === id)) : asked;
    // Too new for this KV location to have seen its start, which said who it's for and gave it its id. An update never
    // makes a trip: it might be one that's over. The next update will do.
    if (!groupIds || (body.start !== true && !sameTrip)) throw new HttpError(503, "Try again in a moment.");
    if (!groupIds.length) throw tripEnded();
    const shared = await groupsOf(env).shared(user.id);
    // Fixed when it starts. An update never changes it: joining a group mid-trip means waiting for the next one.
    const audience = sameTrip ? sameTrip.audience : latestJoined(shared, groupIds);
    const watchers = watchersOf(shared, { travellerId: user.id, groupIds, audience });
    // A new trip in place of one under way: whoever saw that one but isn't to see this one.
    const dropped = existing?.status === "enRoute" && !sameTrip
      ? watchersOf(shared, existing).filter((id) => !watchers.includes(id)) : [];
    // The one it replaces is over: an update to it that's still on its way can't take this one's place.
    if (existing?.status === "enRoute" && !sameTrip) await store.markEnded(existing, capOf(existing));
    const finish = async (saved: boolean, asSaved: V2Trip) => {
      const [trip, watchers] = await stillShared(store, env, user, saved, asSaved, sameTrip);
      if (dropped.length) await inBackground(deps, endForWatchers(store, deps.push, dropped, user, existing!, now));
      return answerTrip(store, env, deps, user, trip, existing, watchers, body.start === true || leftAt === now);
    };
    return { id: sameTrip?.id ?? newTripId(), leftAt, sameTrip, groupIds, audience, finish };
  };

  if (mode === "train" && body.train != null) {
    const train = parseTrainRef(obj(body.train, "train"));
    const lastLeg = parseLastLegSeconds(body.lastLegSeconds);
    if (await limited(env.TRAIN_LIMITER, `train:${user.id}`)) throw new HttpError(429, TOO_MANY_LOOKUPS);
    const service = await fetchService(deps, train);
    const { id, leftAt, sameTrip, groupIds, audience, finish } = await plan();
    const trip: V2Trip = { ...trainTrip(user, groupIds, destinationName, train, lastLeg, service, leftAt, now), id, audience };
    return finish(await followTrain(store, trip, sameTrip, now), trip);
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
  const { id, leftAt, sameTrip, groupIds, audience, finish } = await plan();
  const trip: V2Trip = {
    id,
    groupIds,
    audience,
    travellerId: user.id,
    destinationName,
    mode,
    capAt: sameTrip ? capOf(sameTrip) : tripCap(mode, leftAt, windowMiddle({ etaEarly, etaLate })),
    ...(sameTrip?.extendedUntil ? { extendedUntil: sameTrip.extendedUntil } : {}),
    status: "enRoute",
    leftAt,
    updatedAt: Math.max(now, leftAt),
    etaEarly,
    etaLate,
    ...(statusText ? { statusText } : {}),
  };
  await track(store, trip, now, trip.id !== sameTrip?.id);
  return finish(await store.saveUnderWay(trip, keptFor(trip, now), sameTrip), trip);
};
export const putTrip = putTripFrom(false);
export const putOldTrip = putTripFrom(true);

// POST /v2/trip/extend { leftAt, until } → { ok } · 410 if that trip has ended. "Yes, still going": keeps the trip open
// until then, or its cap. The window is untouched, so the others see no change.
export const extendTrip: V2Handler = async (request, _env, deps, store) => {
  const { user } = await requireUser(request, store);
  const body = obj(await readJson(request), "body");
  const now = deps.now();
  const leftAt = parseTime(body.leftAt, "leftAt");
  const until = parseTime(body.until, "until");
  const trip = await currentTrip(store, user.id, now);
  if (trip?.status !== "enRoute" || trip.leftAt !== leftAt) throw tripEnded();
  // Never shortens it.
  const extended: V2Trip = { ...trip, extendedUntil: Math.min(capOf(trip), Math.max(until, trip.extendedUntil ?? 0)) };
  await track(store, extended, now, false);
  await store.extendTrip(trip, extended.extendedUntil!, keptFor(extended, now));
  return json({ ok: true });
};

/**
 * The trip a "cancel" or "arrived" is for: the one under way, if it's the one the app names (`leftAt`; app builds from
 * before groups name none). Null: that trip is over, so there's nothing to do. 503: a trip this new may not have reached
 * this KV location yet, so the app should try again.
 */
async function tripToFinish(request: Request, store: V2Store, user: User, now: number): Promise<V2Trip | null> {
  const text = await request.text();
  const body = text ? obj(parseJson(text), "body") : {};
  // As recorded, over or not: one marked as over whose end wasn't sent is ended again if the app tries again.
  const recorded = await store.recordedTrip(user.id);
  const trip = recorded && endedIfExpired(recorded, now);
  if (body.leftAt !== undefined) {
    const leftAt = parseTime(body.leftAt, "leftAt");
    if (trip?.leftAt !== leftAt) {
      if ((!trip || trip.leftAt < leftAt) && leftAt <= now && now - leftAt < KV_LAG) throw new HttpError(503, "Try again in a moment.");
      return null;
    }
  }
  return trip?.status === "enRoute" ? trip : null;
}

/**
 * The watchers are checked first: if that fails nothing changes, and the app tries again. Then the trip is marked as over,
 * before its end is saved or sent, so that an update still on its way can't bring it back.
 */
async function finishTrip(store: V2Store, env: Env, deps: Deps, user: User, trip: V2Trip, end: Partial<V2Trip>): Promise<void> {
  const watchers = await watchersFor(env, trip);
  const ended: V2Trip = { ...trip, ...end };
  // Already over: this is a second try, or KV is behind and a newer trip has replaced it, whose record is left alone.
  if (await store.markEnded(trip, capOf(trip))) {
    // It's over either way, so a record that can't be saved only means the list doesn't say how. The others are still told.
    await store.saveTrip(ended, ARRIVED_VISIBLE + 60).catch((e) => console.error("Trip's end not saved:", errorWord(e)));
    await store.forgetOwner(trip).catch(() => {}); // expires by itself if not
  }
  await inBackground(deps, tellWatchers(store, env, deps, user, ended, trip, watchers));
}

// POST /v2/trip/cancel { leftAt? } → { ok }. The others see "Cancelled" for 10 minutes, then the trip is gone.
export const cancelTrip: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  const now = deps.now();
  const trip = await tripToFinish(request, store, user, now);
  if (trip) await finishTrip(store, env, deps, user, trip, { status: "cancelled", cancelledAt: now, updatedAt: now });
  return json({ ok: true });
};

// POST /v2/trip/arrived { leftAt? } → { ok } · 404 if that trip isn't under way
export const arrivedTrip: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  const now = deps.now();
  const trip = await tripToFinish(request, store, user, now);
  if (!trip) return errorResponse(404, "No trip to finish");
  await finishTrip(store, env, deps, user, trip, { status: "arrived", arrivedAt: now, updatedAt: now });
  return json({ ok: true });
};

/**
 * Who has been sent the caller's own trip: [{ id, sent, reason? }]. Someone not in it: not known yet. Someone with no
 * status and no phone can't be sent anything, so that's said at once, and not saved.
 */
async function sentTo(store: V2Store, trip: V2Trip, others: string[]): Promise<SentTo[] | undefined> {
  if (trip.status !== "enRoute") return undefined;
  const known = await store.sentStatuses(trip, others);
  await Promise.all(others.filter((id) => !known.has(id)).map(async (id) => {
    if (!(await store.pushDevices(id)).devices.length) known.set(id, "noDevice");
  }));
  const list = sentToList(known);
  return list.length ? list : undefined;
}

// GET /v2/trips → { now, trips }: the caller's own trip (`mine`, with `groupIds`, `watchers` (who it's for) and
// `sentTo`), and those shared with a group they were already in when the trip started. Those say nothing about groups. 503, not an empty list, if membership can't be checked.
export const listTrips: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  if (!(await groupsFor(env, user)).groups.length) throw new HttpError(409, "Create or join a group first.");
  const shared = await groupsOf(env).shared(user.id);
  const now = deps.now();
  const trips = [];
  for (const memberId of shared.keys()) {
    const trip = await currentTrip(store, memberId, now);
    if (!trip || isGone(trip, now)) continue;
    const mine = memberId === user.id;
    if (!mine && !canSee(shared, user.id, trip)) continue;
    const traveller = mine ? user : await store.user(memberId);
    if (!traveller) continue;
    const watchers = mine ? watchersOf(shared, trip) : [];
    trips.push({
      ...publicTrip(trip, traveller, now), mine,
      ...(mine ? { groupIds: trip.groupIds, watchers, sentTo: await sentTo(store, trip, watchers) } : {}),
    });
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
  const mine = await groupsFor(env, user);
  const { scenario } = obj(await readJson(request), "body");
  if (typeof scenario !== "string" || !Object.hasOwn(REPLAYS, scenario)) bad(`scenario must be one of ${Object.keys(REPLAYS).join(", ")}`);
  const now = deps.now();
  const existing = await currentTrip(store, user.id, now);
  if (existing?.status === "enRoute") throw new HttpError(409, "Finish your trip first.");
  const groupIds = mine.groups.filter((g) => g.isMain).map((g) => g.id); // testing: always the main group
  if (!groupIds.length) throw new HttpError(409, "Create or join a group first.");
  const shared = await groupsOf(env).shared(user.id);
  const train = replayTrain(scenario, now);
  const trip: V2Trip = {
    ...trainTrip(user, groupIds, REPLAYS[scenario].toName, train, 0, replayBody(replayOf(train.serviceId)!, now), now, now),
    id: newTripId(),
    audience: latestJoined(shared, groupIds),
  };
  const watchers = watchersOf(shared, trip);
  if (!(await followTrain(store, trip, null, now))) throw tripEnded();
  return answerTrip(store, env, deps, user, trip, existing, watchers, true);
};

// ---- Live Activity push tokens

// POST /v2/push/register: see push.ts
export const pushRegister: V2Handler = async (request, env, deps, store) => {
  const { user } = await requireUser(request, store);
  return registerPush(user, store, groupsOf(env), deps.push, request, deps.now());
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
export const pushUnregister: V2Handler = async (request, env, _deps, store) => {
  const { user } = await requireUser(request, store);
  return unregisterPush(user, store, groupsOf(env), request);
};

export const v2Routes: Record<string, Partial<Record<string, V2Handler>>> = {
  "/v2/auth/apple": { POST: signInWithApple },
  "/v2/auth/signout": { POST: signOut },
  "/v2/me": { GET: getMe, POST: updateMe },
  "/v2/me/delete": { POST: deleteMe },
  "/v2/groups": { POST: createGroup },
  "/v2/groups/rename": { POST: renameGroup },
  "/v2/groups/invites": { GET: listInvites, POST: createInvite },
  "/v2/groups/invites/cancel": { POST: cancelInvite },
  "/v2/groups/join": { POST: joinGroup },
  "/v2/groups/leave": { POST: leaveGroup },
  "/v2/groups/remove": { POST: removeMember },
  "/v2/groups/main": { POST: setMainGroup },
  "/v2/groups/trip": { POST: putTrip },
  // App builds from before groups: these four and /v2/trip go once every phone is updated (see the roadmap).
  "/v2/households": { POST: createHousehold },
  "/v2/households/invites": { POST: inviteToHousehold },
  "/v2/households/join": { POST: joinHousehold },
  "/v2/households/leave": { POST: leaveHousehold },
  "/v2/trip": { POST: putOldTrip },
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
