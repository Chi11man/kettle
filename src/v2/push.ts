import { errorWord, HttpError, json, readJson } from "../http";
import { formatWindow, windowMiddle } from "../tripMath";
import { bad, obj } from "../validate";
import { tokenIsDead, type PushRequest, type PushResult, type PushSender } from "./apns";
import { canSee, type GroupStore, type Shared } from "./groups";
import type { SendOutcome, PushDevice, PushDevices, User, V2Store, V2Trip } from "./store";
import { capOf, currentTrip, publicTrip, TIMED_OUT } from "./tripView";

/**
 * Live Activities on the other members' phones.
 *
 * Each phone registers its push-to-start token, and each Live Activity's own token, under the signed-in person
 * (POST /v2/push/register). When someone's trip changes, everyone it's shared with gets:
 *   start:  the first time a trip (identified by its leftAt) is seen, by push-to-start, with an alert;
 *   update: when the window moves by a minute or the state changes, to that activity's token;
 *   end:    on arrival (dismissed 5 minutes later) or cancel (dismissed at once).
 * A phone that registers while a trip is under way is sent its start then (showUnderWay).
 * The phone reports an activity's token a moment after the start. If the trip changed or finished in between,
 * registering the token sends that update or end straight away (catchUp).
 * Recipients come from the groups database, asked just before (groups.ts): people in a group the trip is shared with,
 * never the traveller themself. Tokens are never logged or returned.
 */

export const MAX_DEVICES = 10;
/** How long an arrival, or a train's bad news, stays on the Lock Screen after the end push. */
export const DISMISS_AFTER = 5 * 60;
/** A window move this big is worth a high-priority (immediate) push; smaller ones go at priority 5. */
const BIG_CHANGE = 5 * 60;

const TOKEN = /^[0-9a-f]{64,512}$/;
const DEVICE_ID = /^[A-Za-z0-9-]{8,64}$/;

/** The phone's KettleTripAttributes: fixed for the activity's life. Must match the Swift struct exactly. */
export function attributes(trip: V2Trip, traveller: User) {
  return { travellerId: traveller.id, travellerName: traveller.displayName, mode: trip.mode, leftAt: trip.leftAt };
}

/** KettleTripAttributes.ContentState. Must match the Swift struct exactly (default JSON decoding, Unix seconds). */
export function contentState(trip: V2Trip, traveller: User, now: number) {
  const shown = publicTrip(trip, traveller, now);
  return {
    destinationName: trip.destinationName,
    etaEarly: trip.etaEarly,
    etaLate: trip.etaLate,
    state: trip.status,
    statusText: trip.endText === TIMED_OUT ? "No arrival recorded" : trip.status === "cancelled" ? "Trip ended" : shown.statusText,
    updatedAt: trip.updatedAt,
    ...(shown.status === "late" ? { late: true } : {}), // a late train, or past the window: amber
    ...(trip.status === "cancelled" ? { headline: endedHeadline(trip) } : {}), // in place of the window
  };
}

/** The main line of a trip that ended without arriving. The details (where a train now ends) are in the alert. */
function endedHeadline(trip: V2Trip): string {
  if (!trip.endText) return "Trip cancelled";
  if (trip.endText === TIMED_OUT) return TIMED_OUT;
  return trip.endText.startsWith("Cancelled") ? "Train cancelled" : "Train changed";
}

/**
 * The activity's stale date: the middle of the window, where the ring's countdown ends. iOS redraws the activity then, with no push, and that is what
 * turns the ring's last "1m" into "Now".
 */
const staleDate = (trip: V2Trip) => 
  (trip.etaEarly != null && trip.etaLate != null ? { "stale-date": windowMiddle({ etaEarly: trip.etaEarly, etaLate: trip.etaLate }) } : {});

/** "Sam's heading home" / "Sam's heading to Mum's". */
export function headingText(name: string, destination: string): string {
  return destination.trim().toLowerCase() === "home" ? `${name}'s heading home` : `${name}'s heading to ${destination}`;
}

function startRequest(device: PushDevice, trip: V2Trip, traveller: User, now: number): PushRequest {
  return {
    token: device.startToken!,
    env: device.env,
    priority: 10,
    expiration: now + 15 * 60,
    payload: {
      aps: {
        timestamp: now,
        event: "start",
        "input-push-token": 1, // iOS 18: give the new activity its own token for updates
        "attributes-type": "KettleTripAttributes",
        attributes: attributes(trip, traveller),
        "content-state": contentState(trip, traveller, now),
        ...staleDate(trip),
        alert: { title: headingText(traveller.displayName, trip.destinationName), body: formatWindow(trip) ?? "On the way" },
      },
    },
  };
}

function updateRequest(token: string, device: PushDevice, trip: V2Trip, traveller: User, now: number, priority: 5 | 10): PushRequest {
  return {
    token,
    env: device.env,
    priority,
    expiration: now + 15 * 60,
    payload: {
      aps: {
        timestamp: now,
        event: "update",
        "content-state": contentState(trip, traveller, now),
        ...staleDate(trip),
      },
    },
  };
}

/** The train itself was cancelled or cut short (not the traveller cancelling, or a trip timing out). */
const trainFailed = (trip: V2Trip): boolean => trip.status === "cancelled" && !!trip.endText && trip.endText !== TIMED_OUT;

/** For ending an older activity because of a newer trip: at once, and silently. */
const replaced = (trip: V2Trip): V2Trip => ({ ...trip, status: "cancelled", endText: undefined });

/** Lights up the watcher's phone, with the default sound. */
export function trainFailedAlert(trip: V2Trip, traveller: User) {
  const cancelled = trip.endText!.startsWith("Cancelled");
  const over = `The trip to ${trip.destinationName} has ended.`;
  return {
    title: cancelled ? `${traveller.displayName}'s train is cancelled` : `${traveller.displayName}'s train has changed`,
    body: trip.endText === "Cancelled" ? over : `${trip.endText}. ${over}`,
    sound: "default",
  };
}

function endRequest(token: string, device: PushDevice, trip: V2Trip, traveller: User, now: number): PushRequest {
  return {
    token,
    env: device.env,
    priority: 10,
    expiration: now + 3600,
    payload: {
      aps: {
        timestamp: now,
        event: "end",
        "content-state": contentState(trip, traveller, now),
        // Arrived, or ended by the train, stays on the Lock Screen for 5 minutes; anything else (cancelled by the
        // traveller, replaced) goes at once.
        "dismissal-date": trip.status === "arrived" || trip.endText ? trip.updatedAt + DISMISS_AFTER : now - 1,
        ...(trainFailed(trip) ? { alert: trainFailedAlert(trip, traveller) } : {}),
      },
    },
  };
}

/**
 * Whether an update is worth part of the phone's push budget: the window as shown (whole minutes) moved, or the
 * state, status line or destination changed, or the window has just been found to have passed with no arrival.
 * Compared with the trip as last saved.
 */
export function worthSending(trip: V2Trip, previous: V2Trip | null): boolean {
  if (!previous || previous.leftAt !== trip.leftAt || previous.status !== trip.status) return true;
  if (previous.statusText !== trip.statusText || previous.destinationName !== trip.destinationName) return true;
  if (trip.lateToldFor != null && previous.lateToldFor !== trip.lateToldFor) return true;
  const minute = (t: number | null) => (t == null ? null : Math.floor(t / 60));
  return minute(previous.etaEarly) !== minute(trip.etaEarly) || minute(previous.etaLate) !== minute(trip.etaLate);
}

/** High priority for an end, a new status line or destination, or a window move of 5 minutes or more. */
export function updatePriority(trip: V2Trip, previous: V2Trip | null): 5 | 10 {
  if (!previous || previous.leftAt !== trip.leftAt || previous.status !== trip.status) return 10;
  if (previous.destinationName !== trip.destinationName) return 10;
  if (trip.train) {
    // A train's status line changes with every minute of delay: only turning late (or recovering), a new
    // platform or leaving the train is big news.
    if (!!previous.late !== !!trip.late || previous.platform !== trip.platform || !!previous.offTrain !== !!trip.offTrain) return 10;
  } else if (previous.statusText !== trip.statusText) return 10;
  const moved = (a: number | null, b: number | null) => a == null || b == null || Math.abs(a - b) >= BIG_CHANGE;
  return moved(previous.etaEarly, trip.etaEarly) || moved(previous.etaLate, trip.etaLate) ? 10 : 5;
}

/** For the test push's answer to the phone itself, to tell its phones apart. Never logged. */
const tokenTail = (token: string) => `…${token.slice(-4)}`;
/** Logs hold only random ids, status codes and result words: never a name, place, time or any part of a token. */
const deviceTag = (device: { id: string }) => `device ${device.id.slice(0, 8)}`;
/** A trip from before trips had ids has none to log. */
const tripTag = (trip: V2Trip) => `trip ${trip.id ?? "without an id"}`;
/** Apple's reasons are single words, such as "Unregistered". Anything else isn't repeated. */
const reasonWord = (reason: string | undefined) => (reason === undefined ? "" : /^[A-Za-z]{1,40}$/.test(reason) ? ` ${reason}` : " unknown");

/** Sends one push and logs the outcome: kind, phone, APNs status, Apple's reason and its id for the push. */
async function sendLogged(sender: PushSender, request: PushRequest, what: string, device: PushDevice): Promise<PushResult> {
  const result = await sender.send(request);
  const line =
    `APNs ${what} → ${deviceTag(device)}: ${result.status}${reasonWord(result.reason)} ` +
    `apns-id=${/^[0-9A-Fa-f-]{1,40}$/.test(result.apnsId ?? "") ? result.apnsId : "none"}`;
  if (result.status === 200) console.log(line);
  else console.warn(line);
  return result;
}

async function deliver(sender: PushSender, request: PushRequest, what: string, device: PushDevice): Promise<boolean | "dead"> {
  const result = await sendLogged(sender, request, what, device);
  if (result.status === 200) return true;
  return tokenIsDead(result) ? "dead" : false;
}

/** An end is the last push an activity gets, so if Apple can't be reached it's tried once more. */
async function deliverEnd(sender: PushSender, request: PushRequest, what: string, device: PushDevice): Promise<boolean | "dead"> {
  const outcome = async (label: string) => {
    const result = await sendLogged(sender, request, label, device);
    return { status: result.status, ok: result.status === 200 || (tokenIsDead(result) ? ("dead" as const) : false) };
  };
  const first = await outcome(what);
  return first.status === 0 || first.status >= 500 ? (await outcome(`${what}, retry`)).ok : first.ok;
}

/** Why no push went out: names the missing settings (never their values). */
export function logPushSkipped(missing: string[] | undefined, why: string): void {
  const names = missing?.length ? missing.join(", ") : "APNs settings";
  console.warn(`push skipped (${why}): APNs isn't configured on the Worker; missing ${names}`);
}

/**
 * Tells the watchers' phones about `trip` (just saved). `watchers`: who it's shared with, just checked (groups.ts). `previous` is the trip as it was before,
 * to choose the push priority. Failures are logged and never fail the traveller's request. Answers with who has been
 * sent it, as far as is known; undefined from the cron and once the trip is over.
 */
export async function notifyTrip(
  store: V2Store,
  sender: PushSender | undefined,
  others: string[],
  traveller: User,
  trip: V2Trip,
  previous: V2Trip | null,
  now: number,
  /** false from the cron: only the traveller's own request starts an activity, so the two can't both start one. */
  canStart = true,
): Promise<SentTo[] | undefined> {
  if (!sender) return undefined;
  if (!worthSending(trip, previous)) {
    console.log(`push: ${tripTag(trip)}: ${trip.status}, unchanged; nothing sent`);
    return canStart && trip.status === "enRoute" ? sentToList(await store.sentStatuses(trip, others)) : undefined;
  }
  const phones = (
    await Promise.all(others.map(async (userId) => (await store.pushDevices(userId)).devices.map((device) => ({ userId, device }))))
  ).flat();
  console.log(`push: ${tripTag(trip)}: ${trip.status}, ${phones.length ? "sending" : "no phones to send to"}`);
  const outcomes = new Map<string, SendOutcome[]>(others.map((id) => [id, []]));
  for (const { userId, device } of phones) {
    if (trip.status === "enRoute" && (await store.isOver(trip))) { // ended while this was being sent: that end says the rest
      console.log(`push: ${tripTag(trip)}: ended meanwhile; nothing more sent`);
      await store.deleteSentStatuses(traveller.id, others);
      return undefined;
    }
    const outcome = await notifyDevice(store, sender, userId, device, traveller, trip, previous, now, canStart);
    if (outcome) outcomes.get(userId)!.push(outcome);
  }
  if (trip.status !== "enRoute") await store.deleteSentStatuses(traveller.id, others);
  else if (canStart) {
    const hasPhone = new Set(phones.map((p) => p.userId));
    return recordSent(store, trip, now, others.map((id) => [id, summary(outcomes.get(id)!, hasPhone.has(id))]));
  }
  return undefined;
}

/**
 * These people can't see the trip any more (its traveller left the group, or set off again sharing with other groups):
 * takes it off their phones at once. They get the trip as they last knew it, and nothing about what replaced it.
 */
export async function endForWatchers(store: V2Store, sender: PushSender | undefined, watchers: string[], traveller: User, trip: V2Trip, now: number): Promise<void> {
  await store.deleteSentStatuses(traveller.id, watchers);
  if (!sender) return;
  for (const userId of watchers) {
    for (const device of (await store.pushDevices(userId)).devices) {
      const known = await store.activityToken(userId, device.id, traveller.id);
      if (known) await deliverEnd(sender, endRequest(known.token, device, replaced(trip), traveller, now), "end (no longer shared)", device);
      const started = await store.startedActivity(userId, device.id, traveller.id);
      await store.forgetActivity(userId, device.id, traveller.id);
      // The phone hasn't reported a token yet: when it does, registerPush ends the activity.
      if (!known && started?.leftAt === trip.leftAt) await store.saveStartedActivity(userId, device.id, traveller.id, { ...started, over: true });
    }
  }
}

/** One of someone's phones is enough. */
function summary(outcomes: SendOutcome[], hasPhone: boolean): SendOutcome {
  if (!hasPhone) return "noDevice";
  return outcomes.includes("sent") ? "sent" : outcomes.includes("refused") ? "refused" : "off";
}

/**
 * Saves who has been sent the trip, for the traveller's screen, and answers with it (`sentTo`). At the start every
 * outcome is written without reading first: KV remembers a miss for up to a minute, so a read just before the first
 * write would hide it. After that the first answer stands until a later try gets through, so a refused token doesn't
 * turn into "off" once it has been forgotten; a stale read can then only repeat a "sent" that's true.
 */
export async function recordSent(store: V2Store, trip: V2Trip, now: number, results: [watcherId: string, outcome: SendOutcome][]): Promise<SentTo[]> {
  const starting = trip.updatedAt === trip.leftAt;
  const known = starting ? new Map<string, SendOutcome>() : await store.sentStatuses(trip, results.map(([id]) => id));
  // Deleted when the trip ends; if that's missed, it goes at the latest moment the trip could.
  const ttl = capOf(trip) - now;
  for (const [id, outcome] of results) {
    if (!starting && (outcome !== "sent" || known.get(id) === "sent")) continue;
    known.set(id, outcome);
    try {
      await store.saveSentStatus(trip, id, outcome, ttl);
      console.log(`sent status saved: ${id} ${outcome}`);
    } catch (e) {
      console.error(`sent status not saved: ${id} ${outcome}:`, errorWord(e));
    }
  }
  return sentToList(known);
}

/** One watcher's result, as the traveller's app gets it. */
export interface SentTo {
  id: string;
  sent: boolean;
  reason?: SendOutcome;
}

export const sentToList = (known: Map<string, SendOutcome>): SentTo[] =>
  [...known].map(([id, outcome]) => ({ id, sent: outcome === "sent", ...(outcome === "sent" ? {} : { reason: outcome }) }));

/** Tells one phone. Answers whether it has been sent the trip; null if this wasn't a try at that. */
async function notifyDevice(
  store: V2Store,
  sender: PushSender,
  userId: string,
  device: PushDevice,
  traveller: User,
  trip: V2Trip,
  previous: V2Trip | null,
  now: number,
  canStart: boolean,
): Promise<SendOutcome | null> {
  const [started, known] = await Promise.all([
    store.startedActivity(userId, device.id, traveller.id),
    store.activityToken(userId, device.id, traveller.id),
  ]);
  const token = known?.leftAt === trip.leftAt ? known.token : undefined;

  if (trip.status !== "enRoute") {
    let ended: boolean | "dead" = false;
    if (token) ended = await deliverEnd(sender, endRequest(token, device, trip, traveller, now), "end", device);
    else console.log(`push: ${deviceTag(device)}: trip ${trip.status} but no update token yet; it ends when the phone reports one`);
    const newest = Math.max(started?.leftAt ?? 0, known?.leftAt ?? 0);
    if (newest && newest <= trip.leftAt) await store.forgetActivity(userId, device.id, traveller.id); // never a newer trip's
    // Still showing for a while: remember it, so that setting off again clears it at once.
    if (token && ended !== "dead" && trip.endText) await store.saveActivityToken(userId, device.id, traveller.id, { leftAt: trip.leftAt, token }, 2 * DISMISS_AFTER);
    return null;
  }
  if (token) {
    const ok = await deliver(sender, updateRequest(token, device, trip, traveller, now, updatePriority(trip, previous)), "update", device);
    // The started mark stays: someone who swiped the activity away doesn't get it back for this trip.
    if (ok === "dead") await forgetActivityToken(store, userId, device, traveller.id, token);
    return "sent"; // it has the activity
  }
  if (started?.leftAt === trip.leftAt) {
    // Started once per trip: a second start would make a second activity.
    console.log(`push: ${deviceTag(device)}: activity started, no update token; nothing sent (a new token catches up)`);
    return "sent";
  }
  if (!canStart) return null;
  // An activity left over from this traveller's earlier trip (a cancelled train still showing, or one that expired
  // unseen): end it first.
  if (known) {
    await deliverEnd(sender, endRequest(known.token, device, replaced(trip), traveller, now), "end (replaced)", device);
    await store.deleteActivityToken(userId, device.id, traveller.id);
  }
  if (!device.startToken) {
    console.log(`push: ${deviceTag(device)}: no start token; nothing sent`);
    return "off";
  }
  const ok = await deliver(sender, startRequest(device, trip, traveller, now), "start", device);
  if (ok === true) await store.saveStartedActivity(userId, device.id, traveller.id, { leftAt: trip.leftAt, startedAt: now });
  if (ok === "dead") await forgetStartToken(store, userId, device);
  return ok === true ? "sent" : "refused";
}

/** Drops a start token Apple says is gone, unless the phone has registered a newer one meanwhile. */
async function forgetStartToken(store: V2Store, userId: string, dead: PushDevice): Promise<void> {
  const record = await store.pushDevices(userId);
  const device = record.devices.find((d) => d.id === dead.id);
  if (!device || device.startToken !== dead.startToken) return;
  delete device.startToken;
  await store.savePushDevices(userId, record);
}

/** Drops an activity's token Apple says is gone, unless the phone has registered a newer one meanwhile. */
async function forgetActivityToken(store: V2Store, userId: string, device: PushDevice, travellerId: string, dead: string): Promise<void> {
  const known = await store.activityToken(userId, device.id, travellerId);
  if (known?.token === dead) await store.deleteActivityToken(userId, device.id, travellerId);
}

/**
 * An activity's token has just arrived. The start push showed the trip as it was when it set off, so if the trip
 * has changed since, send the update now; if it's over, send the end (otherwise the activity would be stranded).
 */
async function catchUp(
  store: V2Store,
  sender: PushSender,
  user: User,
  device: PushDevice,
  travellerId: string,
  activity: { leftAt: number; token: string },
  /** The groups they share with others. */
  shared: Shared,
  now: number,
): Promise<void> {
  const trip = await currentTrip(store, travellerId, now);
  // No trip: KV may not have caught up with the start yet, so leave the activity alone. One that isn't shared with this
  // person is treated exactly the same, so that nobody can find out that it exists.
  if (!trip || trip.leftAt < activity.leftAt || !canSee(shared, user.id, trip)) return;
  const traveller = await store.user(travellerId);
  if (!traveller) return;
  const forget = () => forgetActivityToken(store, user.id, device, travellerId, activity.token);
  if (trip.leftAt > activity.leftAt) {
    const ended = await deliverEnd(sender, endRequest(activity.token, device, replaced(trip), traveller, now), "end (replaced)", device);
    if (ended === "dead") await forget();
  } else if (trip.status !== "enRoute") {
    const ended = await deliverEnd(sender, endRequest(activity.token, device, trip, traveller, now), "end (catch-up)", device);
    await store.forgetActivity(user.id, device.id, travellerId);
    if (ended !== "dead" && trip.endText) await store.saveActivityToken(user.id, device.id, travellerId, activity, 2 * DISMISS_AFTER);
  } else if (trip.updatedAt > trip.leftAt) {
    const ok = await deliver(sender, updateRequest(activity.token, device, trip, traveller, now, 10), "update (catch-up)", device);
    if (ok === "dead") await forget();
  }
}

/** Starts being sent, or just sent, by this isolate: KV can take a moment to show the mark that says so. Only in memory. */
const starting = new Set<string>();

/**
 * A phone has just given a start token it hadn't given before, such as a new phone: sends it, and only it, the trips under
 * way that its owner can see. Someone who joined after a trip started can't see it (canSee), so gets nothing. Once a trip:
 * a phone registering the same token again never gets here, and one that has been sent the trip already is left alone.
 */
async function showUnderWay(store: V2Store, sender: PushSender, groups: GroupStore, user: User, device: PushDevice, now: number): Promise<void> {
  const shared = await groups.shared(user.id);
  for (const travellerId of shared.keys()) {
    if (travellerId === user.id) continue;
    const trip = await currentTrip(store, travellerId, now);
    if (trip?.status !== "enRoute" || !canSee(shared, user.id, trip)) continue;
    const traveller = await store.user(travellerId);
    if (!traveller) continue;
    const [started, known] = await Promise.all([
      store.startedActivity(user.id, device.id, travellerId),
      store.activityToken(user.id, device.id, travellerId),
    ]);
    if (started?.leftAt === trip.leftAt || known?.leftAt === trip.leftAt) continue; // it has been sent this trip
    const once = `${device.id}:${travellerId}:${trip.leftAt}`;
    if (starting.has(once)) continue;
    if (starting.size > 1000) starting.clear();
    starting.add(once);
    const outcome = await notifyDevice(store, sender, user.id, device, traveller, trip, null, now, true);
    if (outcome !== "sent") {
      starting.delete(once);
      continue;
    }
    // They may have gone from the group while Apple was being asked, too late for that to find an activity to end.
    if (canSee(await groups.shared(user.id), user.id, trip)) await recordSent(store, trip, now, [[user.id, "sent"]]);
    else await endForWatchers(store, sender, [user.id], traveller, trip, now);
  }
}

/** Forgets the activities on these phones of `user` for the given travellers (sign-out, leaving). */
export async function forgetActivities(store: V2Store, user: User, travellerIds: string[], devices: PushDevice[]): Promise<void> {
  for (const device of devices) {
    for (const id of travellerIds) if (id !== user.id) await store.forgetActivity(user.id, device.id, id);
  }
}

// ---- test push

/** The travellerId of a test Live Activity: the app keeps it for 10 minutes instead of matching it to a trip. */
export const TEST_TRAVELLER_ID = "test";

/**
 * POST /v2/push/test → { sent, results: [{ device, token, status, reason?, apnsId? }] }
 * A push-to-start to the caller's *own* phones, with a made-up 10–15 minute trip, so the Live Activity can be
 * checked without a real trip. Records nothing (but forgets a token Apple says is gone): the test activity gets no
 * updates and ends on the phone.
 */
export async function sendTestStart(user: User, store: V2Store, sender: PushSender, now: number): Promise<Response> {
  const record = await store.pushDevices(user.id);
  const devices = record.devices.filter((d) => d.startToken);
  console.log(`push: test, ${devices.length ? "sending" : "no start token"}`);
  const trip: V2Trip = {
    groupIds: [],
    travellerId: TEST_TRAVELLER_ID,
    destinationName: "Test",
    mode: "walk",
    status: "enRoute",
    leftAt: now,
    updatedAt: now,
    etaEarly: Math.floor((now + 10 * 60) / 60) * 60,
    etaLate: Math.ceil((now + 15 * 60) / 60) * 60,
    statusText: "Test Live Activity",
  };
  const traveller: User = { ...user, id: TEST_TRAVELLER_ID };
  const results = [];
  for (const device of devices) {
    const result = await sendLogged(sender, startRequest(device, trip, traveller, now), "start (test)", device);
    if (tokenIsDead(result)) await forgetStartToken(store, user.id, device);
    results.push({ device: device.id.slice(0, 8), token: tokenTail(device.startToken!), env: device.env, ...result });
  }
  return json({ sent: results.length, results });
}

// ---- registration

function parseToken(v: unknown): string {
  if (typeof v !== "string" || !TOKEN.test(v.toLowerCase())) bad("token must be the push token in hex");
  return v.toLowerCase();
}

function parseDeviceId(v: unknown): string {
  if (typeof v !== "string" || !DEVICE_ID.test(v)) bad("deviceId must be 8–64 letters, digits or dashes");
  return v;
}

function findOrAddDevice(record: PushDevices, id: string, env: PushDevice["env"], now: number): PushDevice {
  let device = record.devices.find((d) => d.id === id);
  if (!device) {
    device = { id, env, updatedAt: now };
    record.devices.push(device);
    record.devices.sort((a, b) => a.updatedAt - b.updatedAt);
    while (record.devices.length > MAX_DEVICES) record.devices.shift();
  }
  device.env = env;
  device.updatedAt = now;
  return device;
}

/**
 * POST /v2/push/register
 *   { deviceId, env: "production"|"development", kind: "start", token }   (token null: Live Activities are off there)
 *   { deviceId, env, kind: "activity", token, travellerId, leftAt }   (a Live Activity showing travellerId's trip)
 * → { ok }. Registers under the caller only; travellerId must be someone who shares a group with the caller.
 */
export async function registerPush(user: User, store: V2Store, groups: GroupStore, sender: PushSender | undefined, request: Request, now: number): Promise<Response> {
  const body = obj(await readJson(request), "body");
  const deviceId = parseDeviceId(body.deviceId);
  if (body.env !== "production" && body.env !== "development") bad('env must be "production" or "development"');
  const record = await store.pushDevices(user.id);
  if (body.kind === "start" && body.token === null) {
    delete findOrAddDevice(record, deviceId, body.env, now).startToken;
    await store.savePushDevices(user.id, record);
    console.log(`push register: Live Activities off, ${deviceTag({ id: deviceId })}`);
    return json({ ok: true });
  }
  const token = parseToken(body.token);

  if (body.kind === "start") {
    const isNew = record.devices.find((d) => d.id === deviceId)?.startToken !== token;
    const device = findOrAddDevice(record, deviceId, body.env, now);
    device.startToken = token;
    // Saved before any trip is read, and a trip is saved before phones are read, so one side or the other sees it.
    await store.savePushDevices(user.id, record);
    if (sender && isNew) {
      await showUnderWay(store, sender, groups, user, device, now)
        .catch((e) => console.error("Trips under way not sent to a new phone:", errorWord(e)));
    }
  } else if (body.kind === "activity") {
    if (typeof body.travellerId !== "string") bad("travellerId is required");
    if (typeof body.leftAt !== "number" || !Number.isFinite(body.leftAt)) bad("leftAt must be a time in Unix seconds");
    const travellerId = body.travellerId;
    const shared = await groups.shared(user.id);
    const leftAt = Math.round(body.leftAt);
    const started = await store.startedActivity(user.id, deviceId, travellerId);
    if (sender && started?.over && started.leftAt === leftAt) {
      // They were sent this trip, and then it stopped being shared with them (endForWatchers): only its end goes out.
      const device: PushDevice = { id: deviceId, env: body.env, updatedAt: now };
      const blank: V2Trip = { groupIds: [], travellerId, destinationName: "", mode: "drive", status: "cancelled", leftAt, updatedAt: now, etaEarly: null, etaLate: null };
      await deliverEnd(sender, endRequest(token, device, blank, user, now), "end (no longer shared)", device);
      return json({ ok: true });
    }
    if (!shared.has(travellerId) || travellerId === user.id) throw new HttpError(403, "That person isn't in your groups");
    let device = record.devices.find((d) => d.id === deviceId);
    if (!device || device.env !== body.env) {
      device = findOrAddDevice(record, deviceId, body.env, now);
      await store.savePushDevices(user.id, record);
    }
    const known = await store.activityToken(user.id, deviceId, travellerId);
    // A token from an older trip than one already known never replaces it. The token is saved before the trip is
    // read (and a trip is saved before tokens are read), so one side or the other sees every change.
    if (!known || known.leftAt <= leftAt) await store.saveActivityToken(user.id, deviceId, travellerId, { leftAt, token });
    if (sender && known?.token !== token) {
      await catchUp(store, sender, user, device, travellerId, { leftAt, token }, shared, now)
        .catch((e) => console.error("Catch-up push failed:", errorWord(e)));
    }
  } else {
    bad('kind must be "start" or "activity"');
  }
  console.log(`push register: ${body.kind}, ${deviceTag({ id: deviceId })}`);
  return json({ ok: true });
}

/** POST /v2/push/unregister { deviceId } → { ok }: this phone stops getting Live Activities (sign-out). */
export async function unregisterPush(user: User, store: V2Store, groups: GroupStore, request: Request): Promise<Response> {
  const deviceId = parseDeviceId(obj(await readJson(request), "body").deviceId);
  const record = await store.pushDevices(user.id);
  const gone = record.devices.filter((d) => d.id === deviceId);
  record.devices = record.devices.filter((d) => d.id !== deviceId);
  await store.savePushDevices(user.id, record);
  // Best effort: these records expire by themselves, and signing out mustn't depend on the groups database.
  const people = await groups.shared(user.id).catch(() => new Map() as Shared);
  await forgetActivities(store, user, [...people.keys()], gone);
  return json({ ok: true });
}

