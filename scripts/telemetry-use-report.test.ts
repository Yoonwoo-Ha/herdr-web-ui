import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONTROL_NAMES, DONE, PRESSED, SHOWN, VIEWS } from "../packages/wire/counted.ts";
import { USE_COLUMNS_QUERY, USE_CONTROLS, USE_HOST, USE_PARTS, USE_QUERY, use } from "./telemetry-use-report.ts";

type Row = Record<string, unknown>;
/** What was used, and with a + before it what was only seen; null where it was not opened there. */
type Told = readonly string[] | null;

/** The receiver's own table in memory, and the report's query against it. */
function receiver() {
  const db = new Database(":memory:");
  db.exec(readFileSync(join(import.meta.dir, "../apps/telemetry/schema.sql"), "utf8"));
  const json = (told: Told) => told && JSON.stringify({ counts: Object.fromEntries(told.filter((name) => !name.startsWith("+")).map((name) => [name, 1])), shown: told.filter((name) => name.startsWith("+")).map((name) => name.slice(1)) });
  const day = (install: string, back: number, { phone = null, computer = null, host = [] as Told }: { phone?: Told; computer?: Told; host?: Told }) =>
    db.prepare("INSERT INTO counts (day, install_id, version, next_narrow, next_wide, host) VALUES (date('now', ?), ?, '0.6.0', ?, ?, ?)").run(`-${back} days`, install, json(phone), json(computer), json(host));
  const read = () => {
    expect(db.query(USE_COLUMNS_QUERY.sql).get()).toEqual({ tables: 1 });
    const tables = use(db.query(USE_QUERY.sql).all() as Row[]);
    return (title: string) => tables.find((table) => table.title === title)!.rows;
  };
  return { day, read };
}
const line = (rows: readonly Row[], name: string): Row | undefined => rows.find((row) => row["name"] === name);

test("an install counts once for a control and once for its part, by the days it used them and where", () => {
  const { day, read } = receiver();
  for (const back of [1, 2, 3]) day("a", back, { phone: ["collie_open", "+collie_save"], computer: ["collie_open"] });
  day("b", 1, { computer: ["collie_save", "+tab_new"] });
  day("c", 28, { phone: ["+collie_open", "+file_pdf"] });
  // neither today, which goes on, nor what is older, nor a day nobody opened Ovis
  day("a", 0, { phone: ["collie_agent"] });
  day("d", 29, { phone: ["collie_agent"] });
  day("e", 1, { host: ["sdk_call"] });
  const controls = read()(USE_CONTROLS), parts = read()(USE_PARTS);
  expect(line(controls, "collie_open")).toEqual({ name: "collie_open", of: 3, used: 1, percent: 33.3, often: 1, saw: 2, phone_used: 1, phone_saw: 2, computer_used: 1, computer_saw: 1 });
  expect(line(controls, "collie_save")).toEqual({ name: "collie_save", of: 3, used: 1, percent: 33.3, often: 0, saw: 2, phone_used: 0, phone_saw: 1, computer_used: 1, computer_saw: 1 });
  expect(line(controls, "collie_agent")).toMatchObject({ used: 0, saw: 0 });
  expect(line(controls, "file_pdf")).toEqual({ name: "file_pdf", of: 3, used: "-", percent: "-", often: "-", saw: 1, phone_used: "-", phone_saw: 1, computer_used: "-", computer_saw: 0 });
  expect(line(parts, "collie")).toEqual({ name: "collie", of: 3, used: 2, percent: 66.7, often: 1, saw: 3, phone_used: 1, phone_saw: 2, computer_used: 2, computer_saw: 2 });
  expect(line(parts, "file")).toMatchObject({ used: 0, saw: 1 });
  expect(line(read()(USE_HOST), "sdk_call")).toEqual({ name: "sdk_call", of: 4, used: 1, percent: 25, often: 0, saw: 1 });
});

test("what the fewest use stands first, and of those what the most saw", () => {
  const { day, read } = receiver();
  day("a", 1, { phone: ["tab_new", "+tab_close", "+list_new"] });
  day("b", 1, { phone: ["tab_new", "list_new", "+tab_close", "+list_fold"] });
  const names = read()(USE_CONTROLS).map((row) => row["name"]), at = (name: string) => names.indexOf(name);
  expect(names[0]).toBe("tab_close");
  expect(names.at(-1)).toBe("tab_new");
  expect([at("list_fold") < at("list_new"), at("list_new") < at("tab_new")]).toEqual([true, true]);
});

test("with no install that could have told, nothing is known: that is not a 0", () => {
  const { day, read } = receiver();
  expect(line(read()(USE_CONTROLS), "tab_new")).toMatchObject({ of: 0, used: "not known", percent: "-", saw: "not known" });
  day("a", 1, { phone: [] });
  expect(line(read()(USE_CONTROLS), "tab_new")).toMatchObject({ of: 1, used: 0, percent: 0, saw: 0 });
});

test("every name that the screens of 0.6 count has one line", () => {
  const names = receiver().read()(USE_CONTROLS).map((row) => String(row["name"]));
  expect(new Set(names).size).toBe(names.length);
  expect(new Set(names)).toEqual(new Set([...DONE, ...PRESSED, ...CONTROL_NAMES, ...VIEWS, ...SHOWN]));
});
