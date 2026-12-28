import type { KV, Mode, TrainRef } from "../types";
import type { Station } from "./trainParse";
import { MAX_TRIP } from "../tripMath";
import { base64urlEncode, randomBytes, sha256Hex } from "./crypto";

/**
 * v2 storage: accounts, sessions, households, invites and household-scoped trips.
 *
 * KV keys (all under "v2:", so they never collide with v1's `trip:<name>` and `places`):
 *   v2:apple:<sha256(apple sub)>       → user id          (Apple's id is never stored in the clear)
 *   v2:user:<userId>                   → User
 *   v2:session:<sha256(token)>         → Session          (tokens are never stored in the clear)
 *   v2:household:<householdId>         → Household
 *   v2:invite:<code>                   → Invite           (expires)
 *   v2:hh:<householdId>:trip:<userId>  → V2Trip           (expires)
 *   v2:nonce:<sha256(nonce)>           → "1"              (expires; Sign in with Apple replay guard)
 *   v2:push:<userId>                   → PushDevices      (this person's phones and their push-to-start tokens)
 *   v2:activity:<userId>:<deviceId>:<travellerId>        → StartedActivity  (written by the Worker; expires)
 *   v2:activity-token:<userId>:<deviceId>:<travellerId>  → ActivityToken    (written by the phone; expires)
 *   Those two are separate keys on purpose: the phone reports its token within moments of the Worker's start
 *   push, and KV has no transactions, so sharing one record would let either write erase the other.
 *   v2:hh:<householdId>:train:<userId> → V2TrainState     (written only by the cron; expires)
 *   v2:active                          → ActiveEntry[]    (whose trips the cron looks at: ids and an expiry only)
 *   v2:hh:<householdId>:late:<userId>  → number           (written only by the cron: the window end already announced
 *                                                          as "Running late" for a trip without a train; expires)
 *   v2:hh:<householdId>:ended:<userId> → number           (written only by the cron: the leftAt of an expired trip whose
 *                                                          end the others have been told; expires)
 *   v2:hh:<householdId>:sent:<userId>:<watcherId> → SentStatus (whether that watcher was sent this trip; deleted when it
 *                                                          ends). A key each, so saving one never needs the others read first.
 *   v2:stations                        → Station[]        (expires)
 *   The cron keeps the live train beside the trip, not in it: a poll that read the trip just before the
 *   traveller cancelled can't then write it back as under way.
 *
 * Separation rule: a trip key is always built from the *caller's own* household id (read from their user
 * record), never from anything in the request. Nothing lists keys, so one household can't enumerate another.
 */

export const SESSION_TTL = 365 * 24 * 3600;
export const MAX_SESSIONS_PER_USER = 10;
export const INVITE_TTL = 48 * 3600;
export const MAX_MEMBERS = 10;

export interface User {
  id: string;
  displayName: string;
  householdId: string | null;
  /** Hashes of this user's session tokens, newest last, so sign-out-everywhere and deletion can find them. */
  sessions: string[];
  appleKey: string;
  createdAt: number;
}

export interface Session {
  userId: string;
  createdAt: number;
}

export interface Household {
  id: string;
  name: string;
  /** User ids, in joining order. */
  members: string[];
  createdBy: string;
  createdAt: number;
}

export interface Invite {
  householdId: string;
  createdBy: string;
  expiresAt: number;
}

export type V2TripStatus = "enRoute" | "arrived" | "cancelled";

/** A v2 trip. The phone computes the ETA (MapKit) and sends only times: no coordinates ever reach the Worker. */
export interface V2Trip {
  householdId: string;
  travellerId: string;
  destinationName: string;
  mode: Mode;
  status: V2TripStatus;
  leftAt: number;
  updatedAt: number;
  etaEarly: number | null;
  etaLate: number | null;
  /** Optional ready-made status line from the phone, e.g. "Running late". */
  statusText?: string;
  /** The safety cap, fixed at the start from the first window. Absent for trains, which have a fixed one. */
  capAt?: number;
  /** "Yes, still going": the trip stays open until then, whatever its window says (never past the cap). */
  extendedUntil?: number;
  arrivedAt?: number;
  cancelledAt?: number;
  /** Train trips the Worker follows: which train, between which stations. */
  train?: TrainRef;
  /** Station → destination, seconds. 0 or absent: the trip ends with the train. */
  lastLegSeconds?: number;
  /** Live train fields, from V2TrainState. */
  late?: boolean;
  platform?: string;
  /** The train is in, and the traveller is on the final leg. */
  offTrain?: boolean;
  /** The `etaLate` the others were already told has passed ("Running late"), so they're told once per window. */
  lateToldFor?: number;
  /** Why a train trip ended early, e.g. "Train now ends at Weston Junction". */
  endText?: string;
}

/** The latest live train data for one trip: it applies only while the trip is still on this train. */
export type V2TrainState = Pick<TrainRef, "serviceId" | "runDate" | "toCrs"> &
  Pick<V2Trip, "leftAt" | "status" | "updatedAt" | "etaEarly" | "etaLate" | "statusText" | "arrivedAt" | "cancelledAt" |
    "late" | "platform" | "offTrain" | "lateToldFor" | "endText">;

/** One trip under way, for the cron. Ids and an expiry, nothing about the trip itself. */
export interface ActiveEntry {
  householdId: string;
  userId: string;
  until: number;
  replay?: boolean;
}

/** The Worker started a Live Activity on a phone for this trip (identified by the trip's leftAt). */
export interface StartedActivity {
  leftAt: number;
  startedAt: number;
}

/** That activity's own push token, for updates and the end, once the phone has reported it. */
export interface ActivityToken {
  leftAt: number;
  token: string;
}

/** What happened when the Worker sent someone a trip. "sent": Apple accepted it for a phone of theirs, no more than that. */
export type SendOutcome = "sent" | "noDevice" | "off" | "refused" | "unavailable";

/** Whether one watcher was sent one trip: only the outcome, no tokens or devices. */
export interface SentStatus {
  leftAt: number;
  outcome: SendOutcome;
}

/** Longer than any trip (6 h, plus 45 min late): iOS itself ends an activity after 8 hours. */
const ACTIVITY_TTL = 12 * 3600;

/** One phone of one person: its APNs environment and push-to-start token. */
export interface PushDevice {
  id: string;
  env: "production" | "development";
  startToken?: string;
  updatedAt: number;
}

export interface PushDevices {
  devices: PushDevice[];
}

/** Trains can run hours late, so their trips are kept longer. An hour past their hard end, so the cron can end them. */
export const TRAIN_TTL = MAX_TRIP + 3600;
/** An entry on the cron's list may end this much sooner than ideal before it's rewritten. */
const ACTIVE_SLACK = 30 * 60;
/** Entries outlive the trip's hard end by more than the slack, so the cron always sees it expire and says so. */
export const ACTIVE_GRACE = ACTIVE_SLACK + 15 * 60;

/** The trip with this live train data in place of what it had. */
export function withLive(trip: V2Trip, live: Partial<V2Trip>): V2Trip {
  return { ...trip, statusText: undefined, late: undefined, platform: undefined, ...live };
}

const newId = (prefix: string) => `${prefix}_${base64urlEncode(randomBytes(12))}`;

export class V2Store {
  constructor(private kv: KV) {}

  private async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.kv.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  }

  private put(key: string, value: unknown, ttl?: number): Promise<void> {
    return this.kv.put(key, JSON.stringify(value), ttl ? { expirationTtl: ttl } : undefined);
  }

  // ---- users

  appleKey(sub: string): Promise<string> {
    return sha256Hex(`apple:${sub}`);
  }

  async userForApple(sub: string): Promise<User | null> {
    const id = await this.kv.get(`v2:apple:${await this.appleKey(sub)}`);
    return id ? this.user(id) : null;
  }

  user(id: string): Promise<User | null> {
    return this.getJson<User>(`v2:user:${id}`);
  }

  saveUser(user: User): Promise<void> {
    return this.put(`v2:user:${user.id}`, user);
  }

  async createUser(sub: string, displayName: string, now: number): Promise<User> {
    const user: User = { id: newId("u"), displayName, householdId: null, sessions: [], appleKey: await this.appleKey(sub), createdAt: now };
    await this.saveUser(user);
    await this.kv.put(`v2:apple:${user.appleKey}`, user.id);
    return user;
  }

  async deleteUser(user: User): Promise<void> {
    for (const hash of user.sessions) await this.kv.delete(`v2:session:${hash}`);
    await this.kv.delete(`v2:apple:${user.appleKey}`);
    await this.kv.delete(`v2:user:${user.id}`);
  }

  // ---- sessions (per-person tokens)

  /** A new session token for this user. Returned once; only its hash is stored. */
  async createSession(user: User, now: number): Promise<string> {
    const token = `kt2_${base64urlEncode(randomBytes(32))}`;
    const hash = await sha256Hex(token);
    await this.put(`v2:session:${hash}`, { userId: user.id, createdAt: now } satisfies Session, SESSION_TTL);
    user.sessions.push(hash);
    while (user.sessions.length > MAX_SESSIONS_PER_USER) {
      await this.kv.delete(`v2:session:${user.sessions.shift()}`);
    }
    await this.saveUser(user);
    return token;
  }

  async userForToken(token: string): Promise<{ user: User; sessionHash: string } | null> {
    if (!token.startsWith("kt2_") || token.length > 100) return null;
    const hash = await sha256Hex(token);
    const session = await this.getJson<Session>(`v2:session:${hash}`);
    if (!session) return null;
    const user = await this.user(session.userId);
    // A session whose user record is gone, or no longer lists it, is dead.
    if (!user || !user.sessions.includes(hash)) return null;
    return { user, sessionHash: hash };
  }

  async deleteSession(user: User, hash: string): Promise<void> {
    await this.kv.delete(`v2:session:${hash}`);
    user.sessions = user.sessions.filter((h) => h !== hash);
    await this.saveUser(user);
  }

  // ---- Sign in with Apple replay guard

  /** True the first time a nonce is seen; false if it was already used. */
  async claimNonce(nonceHash: string, ttl: number): Promise<boolean> {
    const key = `v2:nonce:${nonceHash}`;
    if (await this.kv.get(key)) return false;
    await this.kv.put(key, "1", { expirationTtl: Math.max(60, ttl) });
    return true;
  }

  // ---- households

  household(id: string): Promise<Household | null> {
    return this.getJson<Household>(`v2:household:${id}`);
  }

  saveHousehold(h: Household): Promise<void> {
    return this.put(`v2:household:${h.id}`, h);
  }

  async createHousehold(name: string, creator: User, now: number): Promise<Household> {
    const h: Household = { id: newId("h"), name, members: [creator.id], createdBy: creator.id, createdAt: now };
    await this.saveHousehold(h);
    return h;
  }

  deleteHousehold(id: string): Promise<void> {
    return this.kv.delete(`v2:household:${id}`);
  }

  // ---- invites

  saveInvite(code: string, invite: Invite): Promise<void> {
    return this.put(`v2:invite:${code}`, invite, INVITE_TTL);
  }

  invite(code: string): Promise<Invite | null> {
    return this.getJson<Invite>(`v2:invite:${code}`);
  }

  deleteInvite(code: string): Promise<void> {
    return this.kv.delete(`v2:invite:${code}`);
  }

  // ---- push tokens (per person, per phone)

  async pushDevices(userId: string): Promise<PushDevices> {
    return (await this.getJson<PushDevices>(`v2:push:${userId}`)) ?? { devices: [] };
  }

  savePushDevices(userId: string, value: PushDevices): Promise<void> {
    return value.devices.length ? this.put(`v2:push:${userId}`, value) : this.kv.delete(`v2:push:${userId}`);
  }

  deletePushDevices(userId: string): Promise<void> {
    return this.kv.delete(`v2:push:${userId}`);
  }

  // ---- Live Activities (per phone, per traveller whose trip it shows)

  startedActivity(userId: string, deviceId: string, travellerId: string): Promise<StartedActivity | null> {
    return this.getJson<StartedActivity>(`v2:activity:${userId}:${deviceId}:${travellerId}`);
  }

  saveStartedActivity(userId: string, deviceId: string, travellerId: string, value: StartedActivity): Promise<void> {
    return this.put(`v2:activity:${userId}:${deviceId}:${travellerId}`, value, ACTIVITY_TTL);
  }

  activityToken(userId: string, deviceId: string, travellerId: string): Promise<ActivityToken | null> {
    return this.getJson<ActivityToken>(`v2:activity-token:${userId}:${deviceId}:${travellerId}`);
  }

  saveActivityToken(userId: string, deviceId: string, travellerId: string, value: ActivityToken, ttl = ACTIVITY_TTL): Promise<void> {
    return this.put(`v2:activity-token:${userId}:${deviceId}:${travellerId}`, value, ttl);
  }

  deleteActivityToken(userId: string, deviceId: string, travellerId: string): Promise<void> {
    return this.kv.delete(`v2:activity-token:${userId}:${deviceId}:${travellerId}`);
  }

  async forgetActivity(userId: string, deviceId: string, travellerId: string): Promise<void> {
    await this.kv.delete(`v2:activity:${userId}:${deviceId}:${travellerId}`);
    await this.deleteActivityToken(userId, deviceId, travellerId);
  }

  // ---- trips, always inside one household

  private tripKey(householdId: string, userId: string): string {
    return `v2:hh:${householdId}:trip:${userId}`;
  }

  private trainKey(householdId: string, userId: string): string {
    return `v2:hh:${householdId}:train:${userId}`;
  }

  /** The trip, with the latest live train data laid over it. */
  async trip(householdId: string, userId: string): Promise<V2Trip | null> {
    const trip = await this.getJson<V2Trip>(this.tripKey(householdId, userId));
    if (!trip?.train || trip.status !== "enRoute") return trip;
    const live = await this.getJson<V2TrainState>(this.trainKey(householdId, userId));
    const { serviceId, runDate, toCrs } = trip.train;
    if (!live || live.leftAt !== trip.leftAt || live.serviceId !== serviceId || live.runDate !== runDate || live.toCrs !== toCrs) return trip;
    const { serviceId: _s, runDate: _r, toCrs: _t, ...fields } = live;
    return withLive(trip, fields);
  }

  saveTrainState(householdId: string, userId: string, state: V2TrainState): Promise<void> {
    return this.put(this.trainKey(householdId, userId), state, TRAIN_TTL);
  }

  async activeTrips(): Promise<ActiveEntry[]> {
    return (await this.getJson<ActiveEntry[]>("v2:active")) ?? [];
  }

  /**
   * Puts a trip on the cron's list. Only this writes the list: the cron just skips what's finished. A trip whose
   * window drifts a little keeps the entry it has, so most updates write nothing here.
   */
  async trackTrip(entry: ActiveEntry, now: number): Promise<void> {
    const all = await this.activeTrips();
    const mine = all.find((t) => t.userId === entry.userId);
    if (mine && mine.householdId === entry.householdId && !!mine.replay === !!entry.replay && mine.until >= entry.until - ACTIVE_SLACK) return;
    await this.put("v2:active", [...all.filter((t) => t.until > now && t !== mine), entry], TRAIN_TTL);
  }

  private lateKey(householdId: string, userId: string): string {
    return `v2:hh:${householdId}:late:${userId}`;
  }

  /** The `etaLate` already announced as passed, for a trip without a train. */
  announcedLate(householdId: string, userId: string): Promise<number | null> {
    return this.getJson<number>(this.lateKey(householdId, userId));
  }

  /** `ttl`: as long as the trip could last, or an extended trip would be announced again. */
  saveAnnouncedLate(householdId: string, userId: string, etaLate: number, ttl: number): Promise<void> {
    return this.put(this.lateKey(householdId, userId), etaLate, Math.max(60, ttl));
  }

  private endedKey(householdId: string, userId: string): string {
    return `v2:hh:${householdId}:ended:${userId}`;
  }

  /** The `leftAt` of the last expired trip whose end was announced. */
  announcedEnd(householdId: string, userId: string): Promise<number | null> {
    return this.getJson<number>(this.endedKey(householdId, userId));
  }

  saveAnnouncedEnd(householdId: string, userId: string, leftAt: number): Promise<void> {
    return this.put(this.endedKey(householdId, userId), leftAt, 2 * ACTIVE_GRACE);
  }

  private sentKey(householdId: string, userId: string, watcherId: string): string {
    return `v2:hh:${householdId}:sent:${userId}:${watcherId}`;
  }

  /** What's known of who was sent this trip. KV can be up to a minute behind, so an absence proves nothing. */
  async sentStatuses(trip: V2Trip, watcherIds: string[]): Promise<Map<string, SendOutcome>> {
    const known = new Map<string, SendOutcome>();
    await Promise.all(watcherIds.map(async (id) => {
      const status = await this.getJson<SentStatus>(this.sentKey(trip.householdId, trip.travellerId, id));
      if (status?.leftAt === trip.leftAt) known.set(id, status.outcome);
    }));
    return known;
  }

  saveSentStatus(trip: V2Trip, watcherId: string, outcome: SendOutcome, ttl: number): Promise<void> {
    const status: SentStatus = { leftAt: trip.leftAt, outcome };
    return this.put(this.sentKey(trip.householdId, trip.travellerId, watcherId), status, Math.max(60, ttl));
  }

  async deleteSentStatuses(householdId: string, userId: string, watcherIds: string[]): Promise<void> {
    await Promise.all(watcherIds.map((id) => this.kv.delete(this.sentKey(householdId, userId, id))));
  }

  stations(): Promise<Station[] | null> {
    return this.getJson<Station[]>("v2:stations");
  }

  saveStations(stations: Station[]): Promise<void> {
    return this.put("v2:stations", stations, 7 * 24 * 3600);
  }

  /** Keeps a trip open until `until`. Rewrites the trip as stored, without the live train data that's laid over it. */
  async extendTrip(trip: V2Trip, until: number, ttl: number): Promise<void> {
    const stored = await this.getJson<V2Trip>(this.tripKey(trip.householdId, trip.travellerId));
    if (stored?.leftAt === trip.leftAt && stored.status === "enRoute") await this.saveTrip({ ...stored, extendedUntil: until }, ttl);
  }

  saveTrip(trip: V2Trip, ttl: number): Promise<void> {
    return this.put(this.tripKey(trip.householdId, trip.travellerId), trip, ttl);
  }

  async deleteTrip(householdId: string, userId: string, watcherIds: string[]): Promise<void> {
    await this.kv.delete(this.tripKey(householdId, userId));
    await this.kv.delete(this.trainKey(householdId, userId));
    await this.kv.delete(this.lateKey(householdId, userId));
    await this.kv.delete(this.endedKey(householdId, userId));
    await this.deleteSentStatuses(householdId, userId, watcherIds);
  }
}
