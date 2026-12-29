import { describe, expect, it, vi } from "vitest";
import { everyMinute } from "../src/index";
import { INVITE_TTL } from "../src/v2/groups";
import { T0 } from "./helpers";
import { MIN, world } from "./world";

describe("what has expired is deleted, not only ignored", () => {
  /** The cron, every minute from `from` for `minutes`. */
  async function run(s: Awaited<ReturnType<typeof world>>["s"], from: number, minutes: number, each: (t: number) => void) {
    for (let i = 0; i < minutes; i++) {
      s.clock.t = from + i * MIN;
      await everyMinute(s.env, s.deps);
      each(s.clock.t);
    }
  }

  it("an unused invite goes within the hour after it expires, and never before; a newer one stays", async () => {
    const { w, s, home } = await world();
    const code = await w.invite("Sam", home);
    s.clock.t = T0 + 3600;
    const later = await w.invite("Sam", home);
    const codes = () => s.db.rows("SELECT code FROM invites").map((r) => r.code);
    let goneAt = 0;
    await run(s, T0 + INVITE_TTL - 30 * MIN + 7, 70, (t) => {
      if (!goneAt && !codes().includes(code)) goneAt = t;
      expect(codes()).toContain(later);
    });
    expect(goneAt).toBeGreaterThanOrEqual(T0 + INVITE_TTL);
    expect(goneAt).toBeLessThanOrEqual(T0 + INVITE_TTL + 3600);
  });

  it("if the database can't be reached, the minute goes on, and the next look does it", async () => {
    const { w, s, home } = await world();
    await w.invite("Sam", home);
    vi.spyOn(console, "error").mockImplementation(() => {});
    s.db.down = true;
    s.clock.t = T0 + INVITE_TTL;
    await expect(everyMinute(s.env, s.deps)).resolves.toBeUndefined();
    s.db.down = false;
    expect(s.db.rows("SELECT * FROM invites")).toHaveLength(1);
    await run(s, T0 + INVITE_TTL + MIN, 15, () => {});
    expect(s.db.rows("SELECT * FROM invites")).toEqual([]);
    vi.restoreAllMocks();
  });
});
