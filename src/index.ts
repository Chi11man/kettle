import { AppleMapsClient, appleMapsEngine } from "./appleMaps";
import { pollTrains } from "./cron";
import { goRoutes } from "./go/routes";
import {
  arrivedTrip, cancelTrip, deletePlace, listPlaces, owntracks, savePlace, startTrip, status, trains, type Deps,
} from "./handlers";
import { errorResponse, errorWord, HttpError } from "./http";
import { noPlaces } from "./places";
import { rttSource } from "./rtt";
import type { Env } from "./types";
import { apnsFromEnv, apnsMissing } from "./v2/apns";
import { appleAccountFromEnv } from "./v2/appleAccount";
import { AppleIdVerifier, appleKeysFromNetwork } from "./v2/appleId";
import { replayEnabled } from "./v2/replay";
import { GroupStore } from "./v2/groups";
import { TripLedger } from "./v2/ledger";
import { pollV2Trips } from "./v2/tripCron";
import { v2Routes } from "./v2/handlers";
import { joinPage } from "./v2/joinPage";
import { V2Store } from "./v2/store";

type Handler = (request: Request, env: Env, deps: Deps) => Promise<Response>;

const routes: Record<string, Partial<Record<string, Handler>>> = {
  "/trip": { POST: startTrip },
  "/trip/cancel": { POST: cancelTrip },
  "/trip/arrived": { POST: arrivedTrip },
  "/owntracks": { POST: owntracks },
  "/status": { GET: status },
  "/trains": { GET: trains },
  "/places": { GET: listPlaces, POST: savePlace },
  "/places/delete": { POST: deletePlace },
};

export async function handle(request: Request, env: Env, deps: Deps): Promise<Response> {
  const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
  const invite = /^\/join\/([^/]+)$/.exec(path);
  if (invite) {
    if (request.method !== "GET" && request.method !== "HEAD") return errorResponse(405, "Method not allowed");
    return joinPage(invite[1], env);
  }
  const page = goRoutes[path];
  if (page) {
    if (request.method !== "GET" && request.method !== "HEAD") return errorResponse(405, "Method not allowed");
    try {
      return page(env);
    } catch (e) {
      if (e instanceof HttpError) return errorResponse(e.status, e.message);
      throw e;
    }
  }
  const route = routes[path];
  const v2Route = v2Routes[path];
  if (!route && !v2Route) return errorResponse(404, "Not found");
  const handler = route?.[request.method];
  const v2Handler = v2Route?.[request.method];
  if (!handler && !v2Handler) return errorResponse(405, "Method not allowed");
  try {
    if (v2Handler) return await v2Handler(request, env, deps, new V2Store(env.KETTLE, env.GROUPS));
    return await handler!(request, env, deps);
  } catch (e) {
    if (e instanceof HttpError) return errorResponse(e.status, e.message);
    // Never log request bodies: they can contain coordinates.
    console.error("Unhandled error:", errorWord(e));
    return errorResponse(500, "Internal error");
  }
}

/** One set of clients per isolate, so access tokens and the RTT cache are reused. */
let deps: Deps | undefined;
function depsFor(env: Env): Deps {
  if (deps) return deps;
  const engine = appleMapsEngine(env);
  deps = {
    engine,
    places: engine instanceof AppleMapsClient ? engine : noPlaces,
    rail: rttSource(env),
    now: () => Math.floor(Date.now() / 1000),
  };
  const audiences = (env.APPLE_CLIENT_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (audiences.length) deps.identity = new AppleIdVerifier(audiences, appleKeysFromNetwork(), deps.now);
  deps.push = apnsFromEnv(env);
  deps.appleAccount = appleAccountFromEnv(env);
  deps.pushMissing = apnsMissing(env);
  return deps;
}

const TIDY_MINUTES = 15;

/** Four times an hour: deletes what has expired from the database, which KV does by itself. If it fails, the next one does it. */
async function tidy(env: Env, now: number): Promise<void> {
  if (!env.GROUPS || Math.floor(now / 60) % TIDY_MINUTES) return;
  await new TripLedger(env.GROUPS).tidy(now);
  await new GroupStore(env.GROUPS).deleteExpiredInvites(now);
}

/** Caught here, or Cloudflare would log the error whole. */
const pollFailed = (e: unknown): void => console.error("Trip poll failed:", errorWord(e));

export async function everyMinute(env: Env, deps: Deps, wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<void> {
  // One after the other: a train followed by both versions is then asked about once (the client's cache).
  await pollTrains(env, deps).catch((e) => console.error("v1 train poll failed:", e instanceof Error ? e.name : "unknown"));
  await pollV2Trips(env, deps).catch(pollFailed);
  await tidy(env, deps.now()).catch((e) => console.error("Tidying up failed:", errorWord(e)));
  if (!replayEnabled(env)) return;
  // A replay runs 6 times faster than the clock, so it's looked at every 20 seconds.
  for (let i = 0; i < 2; i++) {
    await wait(20_000);
    await pollV2Trips(env, deps, true).catch(pollFailed);
  }
}

export default {
  fetch(request: Request, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    // Updates to the other phones carry on after the traveller's request has been answered.
    return handle(request, env, { ...depsFor(env), background: (task) => ctx.waitUntil(task) });
  },
  scheduled(_controller: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): void {
    ctx.waitUntil(everyMinute(env, depsFor(env)));
  },
};
