import type { PushRequest, PushResult, PushSender } from "../src/v2/apns";
import { setup } from "./helpers";
import { signIn, trip, v2, type Setup } from "./v2helpers";

export const MIN = 60;
export type Named = { id: string; name: string; isMain: boolean; members: { id: string; displayName: string }[] };

export class FakePush implements PushSender {
  sent: PushRequest[] = [];
  async send(request: PushRequest): Promise<PushResult> {
    this.sent.push(request);
    return { status: 200 };
  }
  /** What's been sent since the last look: "event token's first letter". */
  take() {
    const out = this.sent;
    this.sent = [];
    return out.map((r) => ({ to: r.token[0], event: (r.payload.aps as { event: string }).event, payload: r.payload }));
  }
}

/** Letters stand for phones: Alex's start token is aaaa…, and the activity it shows gets the token AAAA → "1111…". */
export const START: Record<string, string> = { Alex: "a", Sam: "b", Robin: "c", Kim: "d" };
export const ACTIVITY: Record<string, string> = { Alex: "1", Sam: "2", Robin: "3", Kim: "4" };

export class World {
  s: Setup = setup();
  push = new FakePush();
  tokens: Record<string, string> = {};
  ids: Record<string, string> = {};

  async person(name: string) {
    const { token, body } = await signIn(this.s, `apple-${name}`, name);
    this.tokens[name] = token;
    this.ids[name] = body.user.id;
    if (START[name]) await this.register(name, { kind: "start", token: START[name].repeat(64) });
  }
  post(who: string, path: string, body: unknown = {}) {
    return v2(this.s, this.tokens[who], path, body);
  }
  get(who: string, path: string) {
    return v2(this.s, this.tokens[who], path);
  }
  register(who: string, body: Record<string, unknown>) {
    return this.post(who, "/v2/push/register", { deviceId: `${who.toLowerCase()}-phone-1`, env: "production", ...body });
  }
  /** `who`'s phone reports the token of the activity showing `traveller`'s trip. */
  showing(who: string, traveller: string, leftAt = this.s.clock.t) {
    return this.register(who, { kind: "activity", token: ACTIVITY[who].repeat(64), travellerId: this.ids[traveller], leftAt });
  }
  async groups(who: string): Promise<Named[]> {
    return (await this.get(who, "/v2/me")).body.groups;
  }
  async group(name: string, [first, ...rest]: string[]): Promise<string> {
    const { body } = await this.post(first, "/v2/groups", { name });
    const id = (body.groups as Named[]).find((g) => g.name === name)!.id;
    for (const who of rest) await this.join(who, first, id);
    return id;
  }
  async invite(from: string, groupId: string): Promise<string> {
    return (await this.post(from, "/v2/groups/invites", { groupId })).body.code;
  }
  async join(who: string, from: string, groupId: string) {
    return this.post(who, "/v2/groups/join", { code: await this.invite(from, groupId) });
  }
  go(who: string, groupIds: string[], o: Record<string, unknown> = {}) {
    const t = this.s.clock.t;
    return this.post(who, "/v2/groups/trip", trip({ groupIds, etaEarly: t + 20 * MIN, etaLate: t + 25 * MIN, ...o }));
  }
  async sees(who: string): Promise<string[]> {
    return (await this.get(who, "/v2/trips")).body.trips.map((t: { traveller: string }) => t.traveller);
  }
}

/** Sam is in Home (their main one, with Alex) and Work (with Robin). Kim is in both. */
export async function world() {
  const w = new World();
  w.s.deps.push = w.push;
  for (const name of ["Alex", "Sam", "Robin", "Kim"]) await w.person(name);
  const home = await w.group("Home", ["Sam", "Alex", "Kim"]);
  const work = await w.group("Work", ["Robin", "Sam", "Kim"]);
  return { w, s: w.s, push: w.push, home, work };
}
