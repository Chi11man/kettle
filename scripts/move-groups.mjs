#!/usr/bin/env node
// Copies the households kept in KV before groups into the groups database, once. Safe to run again. It only reads KV,
// so the old records stay as they were. Uses your own wrangler login, and prints counts, never names or ids.
//   npm run groups:move -- --check   says what it would do, and changes nothing
//   npm run groups:move
// Anything else on the line is passed to wrangler (for a trial run: --local --config <file> --persist-to <folder>).
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { moveSql, peopleToMove } from "./moveSql.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const check = args.includes("--check");
const extra = args.filter((a) => a !== "--check");
if (!extra.includes("--local")) extra.push("--remote");

function wrangler(...command) {
  try {
    return execFileSync(process.execPath, [join(root, "node_modules/wrangler/bin/wrangler.js"), ...command, ...extra], {
      cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024,
    });
  } catch (e) {
    // Never the whole error: it can quote the command, which has people's names in it.
    const lines = `${e.stdout ?? ""}\n${e.stderr ?? ""}`.split("\n").filter((l) => !/INSERT/i.test(l));
    const why = lines.find((l) => /"text":/.test(l)) ?? lines.find((l) => /error/i.test(l)) ?? "no reason given";
    console.error(`move: wrangler ${command.slice(0, 3).join(" ")} failed: ${why.trim()}`);
    if (/no such table/.test(why)) console.error("move: run `npm run groups:schema` first.");
    console.error("move: nothing in KV has changed, and it's safe to run this again.");
    process.exit(1);
  }
}

const records = (prefix) =>
  JSON.parse(wrangler("kv", "key", "list", "--binding", "KETTLE", "--prefix", prefix)).map(({ name }) =>
    JSON.parse(wrangler("kv", "key", "get", name, "--binding", "KETTLE", "--text")));
const query = (sql) => JSON.parse(wrangler("d1", "execute", "GROUPS", "--json", "--yes", "--command", sql));

const movedIds = () => new Set(query("SELECT id FROM people")[0].results.map((r) => r.id));

const before = movedIds(); // first, so that a missing database or table is found before anything else
const users = records("v2:user:");
const households = records("v2:household:");
const people = peopleToMove(users);
const waiting = people.filter((u) => !before.has(u.id)).length;
console.log(`In KV: ${people.length} people in ${new Set(people.map((u) => u.householdId)).size} household(s).`);
console.log(`Already in the groups database: ${people.length - waiting}. Still to move: ${waiting}.`);
if (check || !waiting) process.exit(0);

query(moveSql(users, households));
const after = movedIds();
const missing = people.filter((u) => !after.has(u.id)).length;
if (missing) {
  console.error(`move: ${missing} people still aren't there. Run it again before deploying.`);
  process.exit(1);
}
console.log(`Moved ${waiting}. Everyone is in the groups database; the KV records are untouched.`);
