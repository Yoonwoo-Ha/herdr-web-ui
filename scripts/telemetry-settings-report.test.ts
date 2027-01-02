import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIST } from "../packages/wire/counted.ts";
import { SETTING_NAMES } from "../apps/host/services/telemetry-settings.ts";
import {
  SETTING_STATES, SETTING_USE, settingChoices, settingOutcomes, settingSides, SETTINGS_QUERIES, SETTINGS_TABLE_QUERY, settingUses,
} from "./telemetry-settings-report.ts";

type Row = Record<string, unknown>;

/** the receiver's own tables in memory, and the report's queries against them */
function receiver() {
  const db = new Database(":memory:");
  db.exec(readFileSync(join(import.meta.dir, "../apps/telemetry/schema.sql"), "utf8"));
  const day = (back: number) => db.query<{ day: string }, [string]>("SELECT date('now', ?) AS day").get(`-${back} days`)!.day;
  const side = (list: number, opened: string, states: Row, values: Row = {}, before: string[] = []) => JSON.stringify({ list, opened, states, values, before });
  const settings = (install: string, phone: string | null, computer: string | null, back = 1) =>
    db.prepare("INSERT INTO setting_states (install_id, day, version, phone, computer) VALUES (?, ?, '0.6.0', ?, ?)").run(install, day(back), phone, computer);
  const counts = (install: string, narrow: Row | null, wide: Row | null, back = 1, version = "0.6.0") => {
    const json = (used: Row | null) => used === null ? null : JSON.stringify({ counts: used, shown: [] });
    db.prepare("INSERT INTO counts (day, install_id, version, next_narrow, next_wide) VALUES (?, ?, ?, ?, ?)").run(day(back), install, version, json(narrow), json(wide));
  };
  const rows = (title: string) => db.query(SETTINGS_QUERIES.find((query) => query.title === title)!.sql).all() as Row[];
  const outcome = (setting: string) => settingOutcomes(rows(SETTING_STATES)).find((line) => line["setting"] === setting)!;
  return { db, side, settings, counts, rows, outcome };
}

describe("what became of every setting", () => {
  it("says who told, by on how many days the app was opened there", () => {
    const { side, settings, rows } = receiver();
    settings("a", side(2, "7_or_more", { theme: "kept" }, { theme: "light" }), side(2, "under_3", {}));
    settings("b", side(2, "under_3", {}), null);
    settings("c", side(1, "3_to_6", {}), null);
    expect(new Set(settingSides(rows(SETTING_STATES)))).toEqual(new Set([
      { kind: "phone", list: 2, installs: 2, days_under_3: 1, days_3_to_6: 0, days_7_or_more: 1 },
      { kind: "phone", list: 1, installs: 1, days_under_3: 0, days_3_to_6: 1, days_7_or_more: 0 },
      { kind: "computer", list: 2, installs: 1, days_under_3: 1, days_3_to_6: 0, days_7_or_more: 0 },
    ]));
  });

  it("has one line per counted setting, and says not known where no install could have told", () => {
    const { rows, outcome } = receiver();
    const lines = settingOutcomes(rows(SETTING_STATES));
    expect(lines).toHaveLength(SETTING_NAMES.length);
    expect(new Set(lines.map((line) => line["setting"]))).toEqual(new Set(SETTING_NAMES));
    expect(outcome("theme")).toMatchObject({ phone_could: 0, phone_never: "not known", phone_kept: "not known", computer_could: 0, computer_tried: "not known" });
  });

  it("adds up the four states, phone and computer apart, over the installs whose list has the setting", () => {
    const { side, settings, outcome } = receiver();
    settings("a", side(1, "7_or_more", { theme: "kept", composerBtw: "tried" }, { theme: "light" }, ["theme"]), null);
    settings("b", side(1, "under_3", { theme: "new" }, { theme: "dark" }), side(1, "3_to_6", { sidebarPeek: "gave_up" }));
    settings("c", side(1, "7_or_more", {}), null, 28);
    settings("gone", side(1, "7_or_more", { theme: "kept" }, { theme: "light" }), null, 40);
    // an app of a list before the setting: neither it nor a 0 from it is counted
    settings("other", side(0, "7_or_more", { theme: "kept" }, { theme: "light" }), side(0, "7_or_more", {}));
    expect(outcome("theme")).toEqual({
      setting: "theme", default: "system", shared: "yes",
      phone_could: 3, phone_never: 1, phone_tried: 0, phone_gave_up: 0, phone_new: 1, phone_kept: 1, phone_already: 1,
      computer_could: 1, computer_never: 1, computer_tried: 0, computer_gave_up: 0, computer_new: 0, computer_kept: 0, computer_already: 0,
    });
    expect(outcome("composerBtw")).toMatchObject({ default: "off", shared: "", phone_could: 3, phone_never: 2, phone_tried: 1, computer_could: 1, computer_never: 1 });
    expect(outcome("sidebarPeek")).toMatchObject({ phone_could: 3, phone_never: 3, phone_gave_up: 0, computer_could: 1, computer_never: 0, computer_gave_up: 1 });
  });

  it("puts what nobody keeps first", () => {
    const { side, settings, rows } = receiver();
    const order = () => settingOutcomes(rows(SETTING_STATES)).map((line) => line["setting"]);
    expect(order()).toEqual([...SETTING_NAMES]);
    settings("a", side(LIST, "7_or_more", { alertSound: "kept" }), null);
    expect(order().at(-1)).toBe("alertSound");
  });

  it("splits the settings that have fixed words by the word", () => {
    const { side, settings, rows } = receiver();
    settings("a", side(1, "7_or_more", { theme: "kept", quickReplies: "kept" }, { theme: "light" }), side(1, "7_or_more", { theme: "new" }, { theme: "dark" }));
    settings("b", side(1, "7_or_more", { theme: "kept", terminalWheelSpeed: "tried" }, { theme: "light" }), null);
    expect(settingChoices(rows(SETTING_STATES))).toEqual([
      { setting: "terminalWheelSpeed", kind: "phone", word: "(another)", tried: 1, gave_up: 0, new: 0, kept: 0 },
      { setting: "theme", kind: "phone", word: "light", tried: 0, gave_up: 0, new: 0, kept: 2 },
      { setting: "theme", kind: "computer", word: "dark", tried: 0, gave_up: 0, new: 1, kept: 0 },
    ]);
  });

  it("counts the use of what a setting offers only among installs whose app has that counter", () => {
    const { side, settings, counts, rows } = receiver();
    settings("a", side(1, "7_or_more", { composerBtw: "kept" }), null);
    settings("b", side(1, "7_or_more", {}), null);
    counts("a", { chat_side_earlier: 2, usage_open: 1 }, null);
    counts("a", { chat_side_earlier: 1 }, null, 2);
    counts("b", { chat_send: 4 }, null);
    // its days before the update: that app had neither the counters nor the settings
    counts("b", null, { chat_send: 4 }, 2, "0.5.0");
    counts("older", { chat_send: 4 }, { chat_send: 1 });
    const uses = settingUses(rows(SETTING_USE));
    expect(uses.find((line) => line["setting"] === "composerBtw")).toEqual({ setting: "composerBtw", counter: "chat_side_earlier", narrow_could: 2, narrow_used: 1, wide_could: 0, wide_used: "not known" });
    expect(uses.find((line) => line["setting"] === "showUsage")).toMatchObject({ narrow_could: 2, narrow_used: 1 });
    expect(uses.find((line) => line["setting"] === "showThinking")).toMatchObject({ narrow_could: 2, narrow_used: 0 });
    // its row in the settings is counted since list 3, which neither of them has
    expect(uses.find((line) => line["counter"] === "preference_thinking")).toMatchObject({ setting: "showThinking", narrow_could: 0, narrow_used: "not known" });
  });

  it("leaves out pre-restoration installs from both the setting and its use", () => {
    const { settings, side, counts, rows, outcome } = receiver();
    settings("old", side(1, "7_or_more", {}), null);
    settings("new", side(LIST, "7_or_more", { chatKeyRow: "kept", markdownStyle: "kept" }, { markdownStyle: "colorful" }), null);
    counts("old", { chat_send: 8 }, null);
    counts("new", { composer_chat_key: 5, preference_markdown: 1 }, null);
    expect(outcome("chatKeyRow")).toMatchObject({ phone_could: 1, phone_kept: 1, phone_never: 0 });
    expect(settingUses(rows(SETTING_USE)).find((line) => line["counter"] === "composer_chat_key")).toMatchObject({ narrow_used: 1, narrow_could: 1 });
    expect(settingChoices(rows(SETTING_STATES))).toContainEqual({ setting: "markdownStyle", kind: "phone", word: "colorful", tried: 0, gave_up: 0, new: 0, kept: 1 });
  });

  it("knows whether the receiver keeps settings at all", () => {
    const { db } = receiver();
    expect(db.query(SETTINGS_TABLE_QUERY.sql).get()).toEqual({ tables: 1 });
    db.exec("DROP TABLE setting_states");
    expect(db.query(SETTINGS_TABLE_QUERY.sql).get()).toEqual({ tables: 0 });
  });
});
