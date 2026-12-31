import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { emptyUsage, TELEMETRY_COUNTERS, TELEMETRY_HOST_COUNTERS, TELEMETRY_SHOWN } from "../packages/protocol/telemetry.ts";
import { SCREENS_CHANGED, SCREENS_COLUMN_QUERY, SCREENS_MISSING, SCREENS_OPENED, SCREENS_QUERY, SCREENS_USE, screens } from "./telemetry-screens-report.ts";

type Row = Record<string, unknown>;
type Used = readonly string[] | null;
type Kind = "phone" | "computer";

/** The receiver's own tables in memory, and the report's queries against them. */
function receiver() {
  const db = new Database(":memory:");
  db.exec(readFileSync(join(import.meta.dir, "../apps/telemetry/schema.sql"), "utf8"));
  /** What was used, and with a + before it what was shown; nothing told where there is nothing. */
  const json = (used: Used) => used?.length ? JSON.stringify({ counts: Object.fromEntries(used.filter((name) => !name.startsWith("+")).map((name) => [name, 1])), shown: used.filter((name) => name.startsWith("+")).map((name) => name.slice(1)) }) : null;
  /** One day of an install on a phone: what it used in today's and on the new screens; null where it did not open them. An older app says nothing of the new ones, and of a day told late only the counts are taken. */
  const phone = (install: string, back: number, today: Used, next: Used, odd?: "older" | "late") => {
    const { next_surfaces: _, ...usage } = { ...emptyUsage(), surfaces: today ? ["ios-app", "mobile-pwa"] : [] };
    if (odd !== "late") db.prepare("INSERT INTO active (day, install_id, version, os, arch, install_method, harnesses, usage) VALUES (date('now', ?), ?, '0.6.0', 'linux', 'x64', 'source', '[]', ?)").run(`-${back} days`, install, JSON.stringify(odd ? usage : { ...usage, next_surfaces: next ? ["mobile-browser"] : [] }));
    if (json(today) ?? json(next)) db.prepare("INSERT INTO counts (day, install_id, version, narrow, next_narrow) VALUES (date('now', ?), ?, '0.6.0', ?, ?)").run(`-${back} days`, install, json(today), json(next));
  };
  const read = () => {
    expect(db.query(SCREENS_COLUMN_QUERY.sql).get()).toEqual({ tables: 1 });
    const tables = screens(db.query(SCREENS_QUERY.sql).all() as Row[]);
    return (title: string, some: Row = {}, side: Kind = "phone"): Row | undefined => tables.find((table) => table.title === title)!.rows.find((row) => Object.entries({ side, ...some }).every(([key, value]) => row[key] === value));
  };
  return { phone, read };
}

test("tells who stayed on the new screens, who went back, and what those who opened them still used in today's", () => {
  const { phone, read } = receiver();
  // stays on the new ones; a visit to today's for its settings is no going back
  for (const back of [2, 3]) phone("stays", back, null, ["chat_send"]);
  phone("stays", 1, ["to_today"], ["settings_by_button", "chat_send"]);
  phone("stays", 9, ["chat_send"], null);
  // uses both, and changes over on two days
  for (const back of [2, 3]) phone("both", back, ["to_today", "setup_guide_done", "chat_send"], ["to_next", "chat_send"]);
  phone("both", 1, ["to_today"], null, "late");
  // tried them once, using nothing, and went back; what was used only before that is no reason
  phone("back", 25, ["worktree_create"], null);
  phone("back", 20, null, []);
  for (const back of [1, 2, 3]) phone("back", back, ["composer_voice", "setup_guide_done"], null);
  // tried them on the day of the release, more than 28 days ago
  phone("early", 40, null, ["chat_send"]);
  phone("early", 2, ["setup_guide_done"], null);
  phone("never", 1, ["setup_guide_done", "composer_voice"], null);
  // an app that knows of no new screens says nothing about them, and who was not there in the 28 days is not read
  phone("older", 1, ["setup_guide_done"], null, "older");
  phone("long ago", 29, null, ["chat_send"]);
  const row = read();
  expect(row(SCREENS_OPENED)).toEqual({ side: "phone", installs: 5, opened_new: 4, percent: 80, new_alone: 1, both: 1, went_back: 2, never_new: 1 });
  expect(row(SCREENS_OPENED, {}, "computer")).toMatchObject({ installs: 0, opened_new: 0, percent: "-" });
  expect(row(SCREENS_CHANGED, { change: "to today's screens" })).toMatchObject({ of: 5, installs: 2, two_days_or_more: 1, all_days: 4, with_settings: 1 });
  expect(row(SCREENS_MISSING, { feature: "First-run guide: finished" })).toEqual({ feature: "First-run guide: finished", side: "phone", opened_new: 4, used_in_todays: 3, percent: 75, all_days: 6, went_back: 2, went_back_used: 2 });
  expect(row(SCREENS_MISSING, { feature: "composer voice" })).toMatchObject({ used_in_todays: 1, went_back_used: 1 });
  expect(row(SCREENS_MISSING, { feature: "settings" })).toMatchObject({ used_in_todays: 1, went_back_used: 0 });
  expect(row(SCREENS_MISSING, { feature: "chat send" })).toBeUndefined();
  expect(row(SCREENS_MISSING, { feature: "Worktrees: created, opened or removed" })).toBeUndefined();
  expect(row(SCREENS_USE, { feature: "chat send" })).toEqual({ feature: "chat send", side: "phone", new_has_it: "yes", new_could: 3, new_saw: "-", new_used: 2, todays_could: 5, todays_saw: "-", todays_used: 2, opened_both: 3, used_in_both: 2 });
});

test("leaves out nothing that is counted on a page, except the ways in", () => {
  const names = TELEMETRY_COUNTERS.filter((name) => !(TELEMETRY_HOST_COUNTERS as readonly string[]).includes(name) && !["to_next", "to_today"].includes(name) && !name.startsWith("open_by_"));
  const shown = TELEMETRY_SHOWN.filter((name) => name !== "mcp"); // the PC's own
  for (const name of [...names, ...shown.map((name) => `+${name}`)]) {
    const line = Object.values(screens([{ side: "phone", client: "today", install: "one", first: 1, used: `:1,${name}:1` }]).at(-1)!.rows).filter((row) => Number(row["todays_used"]) > 0 || Number(row["todays_saw"]) > 0);
    expect([name, line.length > 0]).toEqual([name, true]);
  }
  // a mark that was seen in the new ones, and not pressed
  const row = screens([{ side: "phone", client: "new", install: "one", first: 1, used: ":1,+pr_badge:1" }]).at(-1)!.rows.find(({ feature }) => feature === "Pull requests: opened");
  expect(row).toMatchObject({ new_has_it: "yes", new_saw: 1, new_used: 0 });
});
