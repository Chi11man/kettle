import { HttpError, json, readJson } from "../http";
import { formatWindow } from "../tripMath";
import { bad, obj } from "../validate";
import { tokenIsDead, type PushRequest, type PushResult, type PushSender } from "./apns";
import type { ActivityRecord, Household, PushDevice, PushDevices, User, V2Store, V2Trip } from "./store";
import { publicTrip } from "./tripView";

/**
 * Live Activities on the other members' phones (v2 decision 4).
 *
 * Each phone registers its push-to-start token, and each Live Activity's own token, under the signed-in person
 * (POST /v2/push/register). When someone's trip changes, every *other* member of their household gets:
 *   start:  the first time a trip (identified by its leftAt) is seen, by push-to-start, with an alert;
 *   update: when the window changes, to that activity's token;
 *   end:    on arrival (dismissed 5 minutes later) or cancel (dismissed at once).
 * Recipients always come from the traveller's household's member list, so a push never crosses households,
 * and never goes to the traveller themself. Tokens are never logged or returned.
 */

export const MAX_DEVICES = 10;
const MAX_ACTIVITIES = 10;
export const ARRIVED_DISMISS_AFTER = 5 * 60;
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
  return {
    destinationName: trip.destinationName,
    etaEarly: trip.etaEarly,
    etaLate: trip.etaLate,
    state: trip.status,
    statusText: publicTrip(trip, traveller, now).statusText,
    updatedAt: trip.updatedAt,
  };
}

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
        ...(trip.etaLate != null ? { "stale-date": trip.etaLate } : {}),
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
        ...(trip.etaLate != null ? { "stale-date": trip.etaLate } : {}),
      },
    },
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
        // Arrived stays on the Lock Screen for 5 minutes; anything else (cancelled, replaced) goes at once.
        "dismissal-date": trip.status === "arrived" ? now + ARRIVED_DISMISS_AFTER : now - 1,
      },
    },
  };
}

/** High priority for a start, an end, a new status line or a window move of 5 minutes or more. */
export function updatePriority(trip: V2Trip, previous: V2Trip | null): 5 | 10 {
  if (!previous || previous.leftAt !== trip.leftAt || previous.status !== trip.status) return 10;
  if (previous.statusText !== trip.statusText) return 10;
  const moved = (a: number | null, b: number | null) => a == null || b == null || Math.abs(a - b) >= BIG_CHANGE;
  return moved(previous.etaEarly, trip.etaEarly) || moved(previous.etaLate, trip.etaLate) ? 10 : 5;
}

/** A token as it may appear in logs: its last 4 characters only. */
export const tokenTail = (token: string) => `…${token.slice(-4)}`;
const deviceTag = (device: PushDevice) => `device ${device.id.slice(0, 8)}`;

/** Sends one push and logs the outcome: kind, token tail, APNs status, apns-id and Apple's reason. */
async function sendLogged(sender: PushSender, request: PushRequest, what: string, device: PushDevice): Promise<PushResult> {
  const result = await sender.send(request);
  const line =
    `APNs ${what} → ${deviceTag(device)} token ${tokenTail(request.token)} (${request.env}, priority ${request.priority}): ` +
    `${result.status}${result.reason ? ` ${result.reason}` : ""} apns-id=${result.apnsId ?? "none"}`;
  if (result.status === 200) console.log(line);
  else console.warn(line);
  return result;
}

async function deliver(sender: PushSender, request: PushRequest, what: string, device: PushDevice): Promise<boolean | "dead"> {
  const result = await sendLogged(sender, request, what, device);
  if (result.status === 200) return true;
  return tokenIsDead(result) ? "dead" : false;
}

/** Why no push went out: names the missing settings (never their values). */
export function logPushSkipped(missing: string[] | undefined, why: string): void {
  const names = missing?.length ? missing.join(", ") : "APNs settings";
  console.warn(`push skipped (${why}): APNs isn't configured on the Worker; missing ${names}`);
}

/**
 * Tells every other member's phones about `trip` (just saved). `previous` is the trip as it was before,
 * to choose the push priority. Failures are logged and never fail the traveller's request.
 */
export async function notifyTrip(
  store: V2Store,
  sender: PushSender | undefined,
  household: Household,
  traveller: User,
  trip: V2Trip,
  previous: V2Trip | null,
  now: number,
): Promise<void> {
  if (!sender) return;
  const others = household.members.filter((id) => id !== traveller.id);
  const records = await Promise.all(others.map((id) => store.pushDevices(id)));
  const devices = records.flatMap((r) => r.devices);
  const activityTokens = devices.filter((d) => d.activities.some((a) => a.travellerId === traveller.id && a.leftAt === trip.leftAt && a.token)).length;
  console.log(
    `push decision: trip ${trip.status} (leftAt ${trip.leftAt}): ${others.length} other member(s), ${devices.length} device(s), ` +
      `${devices.filter((d) => d.startToken).length} start token(s), ${activityTokens} update token(s) for this trip`,
  );
  for (const [i, memberId] of others.entries()) {
    const record = records[i];
    if (!record.devices.length) continue;
    const before = JSON.stringify(record);
    for (const device of record.devices) {
      await notifyDevice(sender, device, traveller, trip, previous, now);
    }
    // Most updates change nothing here (same activity, same tokens): write only when something did.
    if (JSON.stringify(record) !== before) await store.savePushDevices(memberId, record);
  }
}

async function notifyDevice(
  sender: PushSender,
  device: PushDevice,
  traveller: User,
  trip: V2Trip,
  previous: V2Trip | null,
  now: number,
): Promise<void> {
  const mine = (a: ActivityRecord) => a.travellerId === traveller.id;
  // An activity left over from this traveller's earlier trip (e.g. one that expired unseen): end it now.
  for (const old of device.activities.filter((a) => mine(a) && a.leftAt !== trip.leftAt)) {
    if (old.token) await deliver(sender, endRequest(old.token, device, { ...trip, status: "cancelled" }, traveller, now), "end (replaced)", device);
  }
  device.activities = device.activities.filter((a) => !mine(a) || a.leftAt === trip.leftAt);
  const activity = device.activities.find(mine);

  if (trip.status === "enRoute") {
    if (activity?.token) {
      const ok = await deliver(sender, updateRequest(activity.token, device, trip, traveller, now, updatePriority(trip, previous)), "update", device);
      if (ok === "dead") delete activity.token;
    } else if (!activity && device.startToken) {
      // Started once per trip: until the phone reports the activity's token, updates wait for it.
      const ok = await deliver(sender, startRequest(device, trip, traveller, now), "start", device);
      if (ok === true) device.activities.push({ travellerId: traveller.id, leftAt: trip.leftAt, startedAt: now });
      if (ok === "dead") delete device.startToken;
    } else if (activity) {
      console.log(`push: ${deviceTag(device)}: activity started, waiting for its update token; nothing sent`);
    } else {
      console.log(`push: ${deviceTag(device)}: no start token; nothing sent`);
    }
    return;
  }
  if (activity?.token) await deliver(sender, endRequest(activity.token, device, trip, traveller, now), "end", device);
  else console.log(`push: ${deviceTag(device)}: trip ${trip.status} but no update token for its activity; nothing sent`);
  device.activities = device.activities.filter((a) => a !== activity);
}

// ---- test push

/** The travellerId of a test Live Activity: the app keeps it for 10 minutes instead of matching it to a trip. */
export const TEST_TRAVELLER_ID = "test";

/**
 * POST /v2/push/test → { sent, results: [{ device, token, status, reason?, apnsId? }] }
 * A push-to-start to the caller's *own* phones, with a made-up 10–15 minute trip, so the Live Activity can be
 * checked without a real trip. Records nothing: the test activity gets no updates and ends on the phone.
 */
export async function sendTestStart(user: User, store: V2Store, sender: PushSender, now: number): Promise<Response> {
  const record = await store.pushDevices(user.id);
  const devices = record.devices.filter((d) => d.startToken);
  console.log(`push decision: test for one person: ${record.devices.length} device(s), ${devices.length} start token(s)`);
  const trip: V2Trip = {
    householdId: user.householdId ?? "",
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
    device = { id, env, activities: [], updatedAt: now };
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
 *   { deviceId, env: "production"|"development", kind: "start", token }
 *   { deviceId, env, kind: "activity", token, travellerId, leftAt }   (a Live Activity showing travellerId's trip)
 * → { ok }. Registers under the caller only; travellerId must be another member of the caller's household.
 */
export async function registerPush(user: User, store: V2Store, request: Request, now: number): Promise<Response> {
  const body = obj(await readJson(request), "body");
  const deviceId = parseDeviceId(body.deviceId);
  if (body.env !== "production" && body.env !== "development") bad('env must be "production" or "development"');
  const token = parseToken(body.token);
  const record = await store.pushDevices(user.id);

  if (body.kind === "start") {
    findOrAddDevice(record, deviceId, body.env, now).startToken = token;
  } else if (body.kind === "activity") {
    if (typeof body.travellerId !== "string") bad("travellerId is required");
    if (typeof body.leftAt !== "number" || !Number.isFinite(body.leftAt)) bad("leftAt must be a time in Unix seconds");
    const household = user.householdId ? await store.household(user.householdId) : null;
    if (!household?.members.includes(body.travellerId) || body.travellerId === user.id) {
      throw new HttpError(403, "That person isn't in your household");
    }
    const travellerId = body.travellerId;
    const leftAt = Math.round(body.leftAt);
    const device = findOrAddDevice(record, deviceId, body.env, now);
    const theirs = device.activities.filter((a) => a.travellerId === travellerId);
    // A token from an older trip than one already known is stale: ignore it.
    if (!theirs.some((a) => a.leftAt > leftAt)) {
      device.activities = device.activities.filter((a) => a.travellerId !== travellerId || a.leftAt === leftAt);
      const existing = device.activities.find((a) => a.travellerId === travellerId);
      if (existing) existing.token = token;
      else device.activities.push({ travellerId, leftAt, token });
      while (device.activities.length > MAX_ACTIVITIES) device.activities.shift();
    }
  } else {
    bad('kind must be "start" or "activity"');
  }
  await store.savePushDevices(user.id, record);
  // The token itself is never logged: only that one arrived, and which kind.
  console.log(`push register: ${body.kind} token, ${body.env}, device ${deviceId.slice(0, 8)}`);
  return json({ ok: true });
}

/** POST /v2/push/unregister { deviceId } → { ok }: this phone stops getting Live Activities (sign-out). */
export async function unregisterPush(user: User, store: V2Store, request: Request): Promise<Response> {
  const deviceId = parseDeviceId(obj(await readJson(request), "body").deviceId);
  const record = await store.pushDevices(user.id);
  record.devices = record.devices.filter((d) => d.id !== deviceId);
  await store.savePushDevices(user.id, record);
  return json({ ok: true });
}

