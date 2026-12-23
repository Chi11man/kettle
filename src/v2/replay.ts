import cancelled from "../../fixtures/rtt/cancelled.json";
import delayed from "../../fixtures/rtt/delayed.json";
import onTime from "../../fixtures/rtt/on-time.json";
import overdue from "../../fixtures/rtt/overdue.json";
import partCancelled from "../../fixtures/rtt/part-cancelled.json";
import platformChange from "../../fixtures/rtt/platform-change.json";
import type { Env, TrainRef } from "../types";

/**
 * Testing only: plays a recorded-style Realtime Trains answer (fixtures/rtt) through a real trip, so delays and
 * cancellations can be seen on both phones without a train. Off unless the TRAIN_REPLAY var is "true".
 *
 * The replay's clock starts at the real time and runs REPLAY_SPEED times faster. The times shown are the replay's
 * (a 12:30 arrival is announced within a few real minutes); how long messages stay is in real time.
 */

export const REPLAY_SPEED = 6; // one minute of train time every 10 seconds

export interface ReplayFixture {
  /** The instant the fixture's times are relative to. */
  base: string;
  train: { fromCrs: string; toCrs: string };
  toName: string;
  /** The service's answer from `minute` (train time) onwards. */
  frames: { minute: number; body: unknown }[];
}

export const REPLAYS: Record<string, ReplayFixture> = {
  "on-time": onTime, delayed, "platform-change": platformChange, cancelled, "part-cancelled": partCancelled, overdue,
};

export interface Replay {
  scenario: string;
  startedAt: number;
}

export const replayEnabled = (env: Env): boolean => env.TRAIN_REPLAY === "true";

/** The made-up service id carries everything a poll needs. Real ids never contain a colon, and POST /v2/trip refuses one. */
export function replayTrain(scenario: string, startedAt: number): TrainRef {
  return { serviceId: `replay:${scenario}:${startedAt}`, runDate: new Date(startedAt * 1000).toISOString().slice(0, 10), ...REPLAYS[scenario].train };
}

export function replayOf(serviceId: string): Replay | null {
  const m = /^replay:([a-z-]+):(\d+)$/.exec(serviceId);
  return m && Object.hasOwn(REPLAYS, m[1]) ? { scenario: m[1], startedAt: Number(m[2]) } : null;
}

/** The replay's own time. */
export function replayClock(r: Replay, now: number): number {
  return r.startedAt + Math.max(0, now - r.startedAt) * REPLAY_SPEED;
}

/** The answer Realtime Trains "gives" at this moment, its times moved to when the replay began. */
export function replayBody(r: Replay, now: number): unknown {
  const { base, frames } = REPLAYS[r.scenario];
  const minute = (replayClock(r, now) - r.startedAt) / 60;
  const frame = frames.filter((f) => f.minute <= minute).pop() ?? frames[0];
  const shift = Math.floor(r.startedAt / 60) * 60 * 1000 - Date.parse(base);
  return JSON.parse(JSON.stringify(frame.body), (_key, v) =>
    typeof v === "string" && /^\d{4}-\d\d-\d\dT[\d:]+Z$/.test(v) ? new Date(Date.parse(v) + shift).toISOString() : v);
}
