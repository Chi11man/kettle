// What to write to the groups database for the households kept in KV before groups. Pure, so it's tested
// (test/moveGroups.test.ts). Safe to run again: someone already in `people` is never touched, whatever they've done since.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const text = (s) => `'${String(s).replaceAll("'", "''")}'`;
function id(s) {
  if (typeof s !== "string" || !ID.test(s)) throw new Error("A record in KV has an unexpected id. Nothing has been moved.");
  return text(s);
}

/** Who has to be in the database: everyone whose account names a household. */
export const peopleToMove = (users) => users.filter((u) => u.householdId);

/** `users`, `households`: the records in KV. An account's own householdId is the truth, not the household's list. */
export function moveSql(users, households) {
  const byId = new Map(households.map((h) => [h.id, h]));
  const people = peopleToMove(users);
  const sql = [];
  for (const h of households) {
    const members = people.filter((u) => u.householdId === h.id);
    if (!members.length) continue;
    // In the order they joined, so the longest-standing member stays that.
    const place = (u) => (h.members.includes(u.id) ? h.members.indexOf(u.id) : h.members.length);
    members.sort((a, b) => place(a) - place(b));
    const creator = members.find((u) => u.id === h.createdBy) ?? members[0];
    const unmoved = `(${members.map((u) => id(u.id)).join(", ")})`;
    sql.push(
      `INSERT INTO groups (id, name, creator_id) SELECT ${id(h.id)}, ${text(h.name)}, ${id(creator.id)} ` +
        `WHERE NOT EXISTS (SELECT 1 FROM groups WHERE id = ${id(h.id)}) ` +
        `AND (SELECT COUNT(*) FROM people WHERE id IN ${unmoved}) < ${members.length};`,
    );
    for (const u of members) {
      sql.push(
        `INSERT INTO memberships (group_id, person_id, is_main) SELECT ${id(h.id)}, ${id(u.id)}, 1 ` +
          `WHERE NOT EXISTS (SELECT 1 FROM people WHERE id = ${id(u.id)}) ` +
          `AND NOT EXISTS (SELECT 1 FROM memberships WHERE person_id = ${id(u.id)});`,
      );
    }
  }
  // Last: this row is what says that someone has been moved.
  for (const u of people) {
    sql.push(`INSERT INTO people (id, original_group_id) VALUES (${id(u.id)}, ${byId.has(u.householdId) ? id(u.householdId) : "NULL"}) ON CONFLICT (id) DO NOTHING;`);
  }
  return sql.join("\n");
}
