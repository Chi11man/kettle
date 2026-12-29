import type { Db, DbStatement } from "../types";
import { base64urlEncode, randomBytes } from "./crypto";
import { Database } from "./db";
import type { V2Trip } from "./store";

/**
 * Who is in which group: a D1 database (migrations/), the only truth about membership (see db.ts).
 * If the database can't be reached everything here throws a 503, before anything has been changed or shared: callers
 * must never take that to mean that someone isn't in a group.
 */

export const MAX_MEMBERS = 10;
export const MAX_GROUPS = 5;
export const INVITE_TTL = 48 * 3600;

export interface Group {
  id: string;
  name: string;
  isMain: boolean;
  /** Whether this person is its creator, who can remove people. */
  isCreator: boolean;
  /** Person ids, in joining order. */
  members: string[];
}

export interface OpenInvite {
  code: string;
  createdBy: string;
  expiresAt: number;
}

export interface Mine {
  /** False: not in this database. Someone with an old household in KV then hasn't been moved over yet. */
  known: boolean;
  original: string | null;
  groups: Group[];
}

/**
 * Everyone who shares a group with someone (themselves included): which groups those are, and each person's place in the
 * order of joining (`memberships.seq`: one sequence for all groups, never reused, so joining again gives a later one).
 */
export type Shared = Map<string, Map<string, number>>;

/** What decides who a trip is for. */
export type Audience = Pick<V2Trip, "travellerId" | "groupIds" | "audience">;

/** Kept in a trip when it starts: whoever joined after this isn't among those it's for. */
export const latestJoined = (shared: Shared, groupIds: string[]): number =>
  Math.max(0, ...[...shared.values()].flatMap((theirs) => groupIds.map((g) => theirs.get(g) ?? 0)));

/**
 * Whether someone is to see a trip: they and the traveller are both, now, in one of its groups, and they were already in it
 * when the trip started. So its audience can shrink but never grow. A trip from before that was kept: just the groups.
 */
export const canSee = (shared: Shared, personId: string, trip: Audience): boolean =>
  trip.groupIds.some((g) => {
    const joined = shared.get(personId)?.get(g);
    return joined !== undefined && !!shared.get(trip.travellerId)?.has(g) && (trip.audience === undefined || joined <= trip.audience);
  });

/** Everyone who is to see a trip, each of them once. */
export const watchersOf = (shared: Shared, trip: Audience): string[] =>
  [...shared.keys()].filter((id) => id !== trip.travellerId && canSee(shared, id, trip));

export type JoinResult = "joined" | "invalid" | "already" | "full" | "tooMany";

export class GroupStore extends Database {
  protected override expected(e: unknown): boolean {
    return REFUSALS.some((why) => refused(e, why));
  }

  // ---- reading

  async mine(personId: string): Promise<Mine> {
    const [person, rows] = await this.read((db) => [
      db.prepare("SELECT original_group_id FROM people WHERE id = ?").bind(personId),
      db.prepare(
        `SELECT g.id, g.name, g.creator_id, my.is_main, m.person_id FROM memberships my
         JOIN groups g ON g.id = my.group_id JOIN memberships m ON m.group_id = g.id
         WHERE my.person_id = ? ORDER BY my.seq, m.seq`,
      ).bind(personId),
    ]);
    const groups = new Map<string, Group>();
    for (const r of rows) {
      const id = r.id as string;
      const group = groups.get(id) ?? { id, name: r.name as string, isMain: r.is_main === 1, isCreator: r.creator_id === personId, members: [] };
      group.members.push(r.person_id as string);
      groups.set(id, group);
    }
    return { known: person.length > 0, original: (person[0]?.original_group_id as string | null) ?? null, groups: [...groups.values()] };
  }

  async shared(personId: string): Promise<Shared> {
    const [rows] = await this.read((db) => [
      db.prepare(
        `SELECT o.person_id, o.group_id, o.seq FROM memberships my JOIN memberships o ON o.group_id = my.group_id
         WHERE my.person_id = ? ORDER BY o.seq`,
      ).bind(personId),
    ]);
    const shared: Shared = new Map();
    for (const r of rows) {
      const theirs = shared.get(r.person_id as string) ?? new Map<string, number>();
      shared.set(r.person_id as string, theirs.set(r.group_id as string, r.seq as number));
    }
    return shared;
  }

  // ---- changing. `original`: also makes it the person's original household (app builds from before groups).

  async create(personId: string, name: string, original = false): Promise<"created" | "tooMany"> {
    const id = `h_${base64urlEncode(randomBytes(12))}`;
    try {
      await this.write((db) => [
        db.prepare("INSERT INTO groups (id, name, creator_id) VALUES (?, ?, ?)").bind(id, name, personId),
        db.prepare(
          "INSERT INTO memberships (group_id, person_id, is_main) SELECT ?, ?, NOT EXISTS (SELECT 1 FROM memberships WHERE person_id = ?)",
        ).bind(id, personId, personId),
        db.prepare(`INSERT INTO people (id, original_group_id) VALUES (?, ?) ON CONFLICT (id) DO ${original ? SET_ORIGINAL : "NOTHING"}`)
          .bind(personId, original ? id : null),
      ]);
      return "created";
    } catch (e) {
      if (refused(e, "too_many_groups")) return "tooMany";
      throw e;
    }
  }

  /** Any member can rename it. False: they aren't in it. */
  async rename(personId: string, groupId: string, name: string): Promise<boolean> {
    const [rows] = await this.write((db) => [
      db.prepare(`UPDATE groups SET name = ? WHERE id = ? AND ${IS_MEMBER} RETURNING id`).bind(name, groupId, groupId, personId),
    ]);
    return rows.length > 0;
  }

  /** False: they aren't in the group. */
  async invite(personId: string, groupId: string, code: string, now: number): Promise<boolean> {
    const [rows] = await this.write((db) => [
      db.prepare(`INSERT INTO invites (code, group_id, created_by, expires_at) SELECT ?, ?, ?, ? WHERE ${IS_MEMBER} RETURNING code`)
        .bind(code, groupId, personId, now + INVITE_TTL, groupId, personId),
    ]);
    return rows.length > 0;
  }

  /** The unused codes this person can cancel: their own, or all of them if they created the group. */
  async invites(personId: string, groupId: string, now: number): Promise<OpenInvite[]> {
    const [rows] = await this.read((db) => [
      db.prepare(`SELECT code, created_by, expires_at FROM invites WHERE group_id = ? AND expires_at > ? AND ${CAN_CANCEL} ORDER BY expires_at, code`)
        .bind(groupId, now, ...canCancel(personId, groupId)),
    ]);
    return rows.map((r) => ({ code: r.code as string, createdBy: r.created_by as string, expiresAt: r.expires_at as number }));
  }

  /** False: there's no such code, or it isn't theirs to cancel. */
  async cancelInvite(personId: string, groupId: string, code: string): Promise<boolean> {
    const [rows] = await this.write((db) => [
      db.prepare(`DELETE FROM invites WHERE code = ? AND group_id = ? AND ${CAN_CANCEL} RETURNING code`)
        .bind(code, groupId, ...canCancel(personId, groupId)),
    ]);
    return rows.length > 0;
  }

  /** From the cron. An expired code already lets nobody in: this is so that nothing is kept of it. */
  async deleteExpiredInvites(now: number): Promise<void> {
    await this.write((db) => [db.prepare("DELETE FROM invites WHERE expires_at <= ?").bind(now)]);
  }

  /** Uses up the code only if the person gets in. A code stops working when whoever made it leaves. */
  async join(personId: string, code: string, now: number, original = false): Promise<JoinResult> {
    try {
      const [rows] = await this.write((db) => [
        db.prepare(
          `INSERT INTO memberships (group_id, person_id, is_main)
           SELECT i.group_id, ?, NOT EXISTS (SELECT 1 FROM memberships WHERE person_id = ?) FROM invites i
           WHERE i.code = ? AND i.expires_at > ?
             AND EXISTS (SELECT 1 FROM memberships WHERE group_id = i.group_id AND person_id = i.created_by)
           RETURNING group_id`,
        ).bind(personId, personId, code, now),
        db.prepare(
          `INSERT INTO people (id, original_group_id) SELECT ?, ${original ? "i.group_id" : "NULL"} FROM invites i
           WHERE i.code = ? AND EXISTS (SELECT 1 FROM memberships WHERE group_id = i.group_id AND person_id = ?)
           ON CONFLICT (id) DO ${original ? SET_ORIGINAL : "NOTHING"}`,
        ).bind(personId, code, personId),
        db.prepare("DELETE FROM invites WHERE code = ?").bind(code),
      ]);
      return rows.length ? "joined" : "invalid";
    } catch (e) {
      if (refused(e, "already_member")) return "already";
      if (refused(e, "group_full")) return "full";
      if (refused(e, "too_many_groups")) return "tooMany";
      throw e;
    }
  }

  /** `newMain`: which group to make their main one, if this was it. False: they weren't in it. */
  async leave(personId: string, groupId: string, newMain?: string): Promise<boolean> {
    const [rows] = await this.write((db) => [
      db.prepare("DELETE FROM memberships WHERE group_id = ? AND person_id = ? RETURNING seq").bind(groupId, personId),
      db.prepare("DELETE FROM invites WHERE group_id = ? AND created_by = ?").bind(groupId, personId),
      db.prepare("DELETE FROM groups WHERE id = ? AND NOT EXISTS (SELECT 1 FROM memberships WHERE group_id = ?)").bind(groupId, groupId),
      db.prepare(`UPDATE groups SET creator_id = ${LONGEST_STANDING} WHERE id = ? AND creator_id = ?`).bind(groupId, personId),
      ...(newMain ? makeMain(db, personId, newMain) : []),
    ]);
    return rows.length > 0;
  }

  /**
   * Takes someone out of a group for good, and cancels every unused code for it, whoever made it: they may have been given
   * one. Only its creator can, and that's checked in the same transaction. Their main group, if this was it, is the one they've been in longest until they choose.
   */
  async remove(creatorId: string, groupId: string, personId: string): Promise<boolean> {
    if (personId === creatorId) return false;
    const isCreator = "EXISTS (SELECT 1 FROM groups WHERE id = ? AND creator_id = ?)";
    const [, rows] = await this.write((db) => [
      // First, while they're still in it: a removal that's refused cancels nothing.
      db.prepare(`DELETE FROM invites WHERE group_id = ? AND ${IS_MEMBER} AND ${isCreator}`)
        .bind(groupId, groupId, personId, groupId, creatorId),
      db.prepare(`DELETE FROM memberships WHERE group_id = ? AND person_id = ? AND ${isCreator} RETURNING seq`)
        .bind(groupId, personId, groupId, creatorId),
    ]);
    return rows.length > 0;
  }

  /** False: they aren't in it, and nothing changes. */
  async setMain(personId: string, groupId: string): Promise<boolean> {
    const [, rows] = await this.write((db) => makeMain(db, personId, groupId));
    return rows.length > 0;
  }

  /** Account deletion: out of every group. The person's own row stays until `forget`. */
  async leaveAll(personId: string): Promise<void> {
    await this.write((db) => [
      db.prepare("DELETE FROM invites WHERE created_by = ?").bind(personId),
      db.prepare("UPDATE memberships SET is_main = 0 WHERE person_id = ?").bind(personId),
      db.prepare("DELETE FROM memberships WHERE person_id = ?").bind(personId),
      db.prepare("DELETE FROM groups WHERE creator_id = ? AND NOT EXISTS (SELECT 1 FROM memberships WHERE group_id = groups.id)").bind(personId),
      db.prepare(`UPDATE groups SET creator_id = ${LONGEST_STANDING} WHERE creator_id = ?`).bind(personId),
    ]);
  }

  /** Last, once the account is gone from KV: without this row, an account still there would look as if it hadn't been moved. */
  async forget(personId: string): Promise<void> {
    await this.write((db) => [
      db.prepare("DELETE FROM under_way WHERE person_id = ?").bind(personId),
      db.prepare("DELETE FROM people WHERE id = ?").bind(personId),
    ]);
  }
}

const IS_MEMBER = "EXISTS (SELECT 1 FROM memberships WHERE group_id = ? AND person_id = ?)";
const CAN_CANCEL = `${IS_MEMBER} AND (created_by = ? OR EXISTS (SELECT 1 FROM groups WHERE id = ? AND creator_id = ?))`;
const canCancel = (personId: string, groupId: string) => [groupId, personId, personId, groupId, personId];
const LONGEST_STANDING = "(SELECT person_id FROM memberships WHERE group_id = groups.id ORDER BY seq LIMIT 1)";
const SET_ORIGINAL = "UPDATE SET original_group_id = excluded.original_group_id";

const makeMain = (db: Db, personId: string, groupId: string): DbStatement[] => [
  db.prepare(`UPDATE memberships SET is_main = 0 WHERE person_id = ? AND is_main = 1 AND ${IS_MEMBER}`).bind(personId, groupId, personId),
  db.prepare("UPDATE memberships SET is_main = 1 WHERE person_id = ? AND group_id = ? RETURNING seq").bind(personId, groupId),
];

/** What the database's triggers say no with (migrations/0001_groups.sql). */
const REFUSALS = ["already_member", "group_full", "too_many_groups"] as const;
const refused = (e: unknown, why: (typeof REFUSALS)[number]) => e instanceof Error && e.message.includes(why);
