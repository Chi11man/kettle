import type { Db, KV, Mode, TrainRef } from "../types";
import type { Station } from "./trainParse";
import { MAX_TRIP } from "../tripMath";
import { base64urlEncode, randomBytes, sha256Hex } from "./crypto";
import { TripLedger, type ActiveEntry } from "./ledger";

/**
 * v2 storage: accounts, sessions, push tokens and trips. In D1: groups (groups.ts), and which trips are under way and
 * which are over (ledger.ts), because KV can be a minute behind and loses one of two writes to the same key.
 *
 * KV keys (all under "v2:", so they never collide with v1's `trip:<name>` and `places`):
 *   v2:apple:<sha256(apple sub)>       → user id          (Apple's id is never stored in the clear)
 *   v2:user:<userId>                   → User
 *   v2:session:<sha256(token)>         → Session          (tokens are never stored in the clear)
 *   v2:trip:<userId>                   → V2Trip           (one per person, with the groups it's shared with; expires)
 *   v2:nonce:<sha256(nonce)>           → "1"              (expires; Sign in with Apple replay guard)
 *   v2:push:<userId>                   → PushDevices      (this person's phones and their push-to-start tokens)
 *   v2:activity:<userId>:<deviceId>:<travellerId>        → StartedActivity  (written by the Worker; expires)
 *   v2:activity-token:<userId>:<deviceId>:<travellerId>  → ActivityToken    (written by the phone; expires)
 *   Those two are separate keys on purpose: the phone reports its token within moments of the Worker's start
 *   push, and KV has no transactions, so sharing one record would let either write erase the other.
 *   v2:train:<userId>                  → V2TrainState     (written only by the cron; expires)
 *   v2:late:<userId>                   → number           (written only by the cron: the window end already announced
 *                                                          as "Running late" for a trip without a train; expires)
 *   v2:sent:<userId>:<watcherId>       → SentStatus (whether that watcher was sent this trip; deleted when it
 *                                                          ends). A key each, so saving one never needs the others read first.
 *   v2:stations                        → Station[]        (expires)
 *   The cron keeps the live train beside the trip, not in it: a poll that read the trip just before the
 *   traveller cancelled can't then write it back as under way.
 *
 * Separation rule: a trip is shown or pushed to someone only if D1 says, there and then, that they and the traveller
 * are both in a group the trip is shared with, and that they were in it when the trip started. Nothing lists keys, so nobody can enumerate anyone else's data.
 *
 * Left from before groups, and never read or written now (kept so that the move can be undone): `v2:household:<id>`,
 * `v2:invite:<code>`, `v2:hh:…`, `v2:active`, and `householdId` in a User, which only says who still has to be moved.
 */

export const SESSION_TTL = 365 * 24 * 3600;
export const MAX_SESSIONS_PER_USER = 10;

export interface User {
  id: string;
  displayName: string;
  /** From before groups. Not a membership: see above. */
  householdId?: string | null;
  /** Hashes of this user's session tokens, newest last, so sign-out-everywhere and deletion can find them. */
  sessions: string[];
  appleKey: string;
  createdAt: number;
}

export interface Session {
  userId: string;
  createdAt: number;
}

export type V2TripStatus = "enRoute" | "arrived" | "cancelled";

/** A v2 trip. The phone computes the ETA (MapKit) and sends only times: no coordinates ever reach the Worker. */
export interface V2Trip {
  /** The groups the traveller chose. Told to nobody but the traveller. */
  groupIds: string[];
  /** The latest `memberships.seq` in those groups when it started: later joiners don't see it. Fixed. Told to nobody. */
  audience?: number;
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

/** The Worker started a Live Activity on a phone for this trip (identified by the trip's leftAt). */
export interface StartedActivity {
  leftAt: number;
  startedAt: number;
  /** The trip stopped being shared with this person before their phone reported a token: end the activity when it does. */
  over?: true;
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
/** The trip with this live train data in place of what it had. */
export function withLive(trip: V2Trip, live: Partial<V2Trip>): V2Trip {
  return { ...trip, statusText: undefined, late: undefined, platform: undefined, ...live };
}

const newId = (prefix: string) => `${prefix}_${base64urlEncode(randomBytes(12))}`;

export class V2Store {
  private ledger: TripLedger;

  /** `db`: where it's kept which trips are under way and which are over. Without it, every trip that says it's under way is refused. */
  constructor(private kv: KV, db: Db | undefined) {
    this.ledger = new TripLedger(db);
  }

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
    const user: User = { id: newId("u"), displayName, sessions: [], appleKey: await this.appleKey(sub), createdAt: now };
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

  // ---- trips

  private tripKey(userId: string): string {
    return `v2:trip:${userId}`;
  }

  private trainKey(userId: string): string {
    return `v2:train:${userId}`;
  }

  /** The trip, never one that's over as under way. */
  async trip(userId: string): Promise<V2Trip | null> {
    const trip = await this.recordedTrip(userId);
    return trip && this.unlessOver(trip);
  }

  /**
   * Whatever KV says, a trip that has ended (`markEnded`) is never under way again. It's then `cancelled` long ago, so
   * nobody is shown it; how it really ended is in the record that ending it saves.
   */
  async unlessOver(trip: V2Trip): Promise<V2Trip> {
    return trip.status === "enRoute" && (await this.isOver(trip)) ? { ...trip, status: "cancelled", cancelledAt: 0, updatedAt: 0 } : trip;
  }

  /** The trip as KV has it, with the latest live train data laid over it, over or not. Everything but ending it uses `trip`. */
  async recordedTrip(userId: string): Promise<V2Trip | null> {
    const trip = await this.getJson<V2Trip>(this.tripKey(userId));
    if (!trip?.train || trip.status !== "enRoute") return trip;
    const live = await this.getJson<V2TrainState>(this.trainKey(userId));
    const { serviceId, runDate, toCrs } = trip.train;
    if (!live || live.leftAt !== trip.leftAt || live.serviceId !== serviceId || live.runDate !== runDate || live.toCrs !== toCrs) return trip;
    const { serviceId: _s, runDate: _r, toCrs: _t, ...fields } = live;
    return withLive(trip, fields);
  }

  saveTrainState(userId: string, state: V2TrainState): Promise<void> {
    return this.put(this.trainKey(userId), state, TRAIN_TTL);
  }

  activeTrips(): Promise<ActiveEntry[]> {
    return this.ledger.underWay();
  }

  /** Puts a trip on the cron's list. Only this adds to it: the cron just skips what's finished. */
  trackTrip(entry: ActiveEntry): Promise<void> {
    return this.ledger.track(entry);
  }

  /** The `leftAt` of this person's latest ended trip. 0: none that matters any more. */
  endedUpTo(userId: string): Promise<number> {
    return this.ledger.endedUpTo(userId);
  }

  async isOver(trip: Pick<V2Trip, "travellerId" | "leftAt">): Promise<boolean> {
    return trip.leftAt <= (await this.endedUpTo(trip.travellerId));
  }

  /** First, before anything else about ending a trip: from here on nothing can bring it back. False: it was already over. */
  markEnded(trip: Pick<V2Trip, "travellerId" | "leftAt">, until: number): Promise<boolean> {
    return this.ledger.markEnded(trip.travellerId, trip.leftAt, until);
  }

  private lateKey(userId: string): string {
    return `v2:late:${userId}`;
  }

  /** The `etaLate` already announced as passed, for a trip without a train. */
  announcedLate(userId: string): Promise<number | null> {
    return this.getJson<number>(this.lateKey(userId));
  }

  /** `ttl`: as long as the trip could last, or an extended trip would be announced again. */
  saveAnnouncedLate(userId: string, etaLate: number, ttl: number): Promise<void> {
    return this.put(this.lateKey(userId), etaLate, Math.max(60, ttl));
  }

  private sentKey(userId: string, watcherId: string): string {
    return `v2:sent:${userId}:${watcherId}`;
  }

  /** What's known of who was sent this trip. KV can be up to a minute behind, so an absence proves nothing. */
  async sentStatuses(trip: V2Trip, watcherIds: string[]): Promise<Map<string, SendOutcome>> {
    const known = new Map<string, SendOutcome>();
    await Promise.all(watcherIds.map(async (id) => {
      const status = await this.getJson<SentStatus>(this.sentKey(trip.travellerId, id));
      if (status?.leftAt === trip.leftAt) known.set(id, status.outcome);
    }));
    return known;
  }

  saveSentStatus(trip: V2Trip, watcherId: string, outcome: SendOutcome, ttl: number): Promise<void> {
    const status: SentStatus = { leftAt: trip.leftAt, outcome };
    return this.put(this.sentKey(trip.travellerId, watcherId), status, Math.max(60, ttl));
  }

  async deleteSentStatuses(userId: string, watcherIds: string[]): Promise<void> {
    await Promise.all(watcherIds.map((id) => this.kv.delete(this.sentKey(userId, id))));
  }

  stations(): Promise<Station[] | null> {
    return this.getJson<Station[]>("v2:stations");
  }

  saveStations(stations: Station[]): Promise<void> {
    return this.put("v2:stations", stations, 7 * 24 * 3600);
  }

  /** Keeps a trip open until `until`. Rewrites the trip as stored, without the live train data that's laid over it. */
  async extendTrip(trip: V2Trip, until: number, ttl: number): Promise<void> {
    const stored = await this.getJson<V2Trip>(this.tripKey(trip.travellerId));
    if (stored?.leftAt === trip.leftAt && stored.status === "enRoute") await this.saveUnderWay({ ...stored, extendedUntil: until }, ttl);
  }

  /** The traveller has left a group mid-trip: it's shared with these now. */
  async narrowTrip(trip: V2Trip, groupIds: string[], ttl: number): Promise<void> {
    const stored = await this.getJson<V2Trip>(this.tripKey(trip.travellerId));
    if (stored?.leftAt === trip.leftAt && stored.status === "enRoute") await this.saveUnderWay({ ...stored, groupIds }, ttl);
  }

  /**
   * Saves a trip that's under way. False: it has ended, perhaps while this was being saved, and stays ended. Ending a trip
   * marks it before saving its end, so whichever way round the two land, one of these checks sees it.
   */
  async saveUnderWay(trip: V2Trip, ttl: number): Promise<boolean> {
    if (await this.isOver(trip)) return false;
    await this.saveTrip(trip, ttl);
    // It was fine a moment ago, so a check that can't be made now doesn't undo that.
    if (!(await this.isOver(trip).catch(() => false))) return true;
    await this.dropUnderWay(trip);
    return false;
  }

  /** Takes back a trip saved as under way when it no longer is. Its end, if that's what's there now, is left alone. */
  async dropUnderWay(trip: V2Trip): Promise<void> {
    const stored = await this.getJson<V2Trip>(this.tripKey(trip.travellerId));
    if (stored?.leftAt === trip.leftAt && stored.status === "enRoute") await this.kv.delete(this.tripKey(trip.travellerId));
  }

  saveTrip(trip: V2Trip, ttl: number): Promise<void> {
    return this.put(this.tripKey(trip.travellerId), trip, ttl);
  }

  async deleteTrip(userId: string, watcherIds: string[]): Promise<void> {
    await this.kv.delete(this.tripKey(userId));
    await this.kv.delete(this.trainKey(userId));
    await this.kv.delete(this.lateKey(userId));
    await this.deleteSentStatuses(userId, watcherIds);
  }
}
