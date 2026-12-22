import { AppleMapsClient, appleMapsEngine } from "./appleMaps";
import { pollTrains } from "./cron";
import { goRoutes } from "./go/routes";
import {
  arrivedTrip, cancelTrip, deletePlace, listPlaces, owntracks, savePlace, startTrip, status, trains, type Deps,
} from "./handlers";
import { errorResponse, HttpError } from "./http";
import { noPlaces } from "./places";
import { rttSource } from "./rtt";
import type { Env } from "./types";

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
  if (!route) return errorResponse(404, "Not found");
  const handler = route[request.method];
  if (!handler) return errorResponse(405, "Method not allowed");
  try {
    return await handler(request, env, deps);
  } catch (e) {
    if (e instanceof HttpError) return errorResponse(e.status, e.message);
    // Never log request bodies: they can contain coordinates.
    console.error("Unhandled error", e instanceof Error ? e.name : "unknown");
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
  return deps;
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handle(request, env, depsFor(env));
  },
  scheduled(_controller: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): void {
    ctx.waitUntil(pollTrains(env, depsFor(env)));
  },
};
