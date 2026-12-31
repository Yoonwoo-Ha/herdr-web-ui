/**
 * How much of Ovis is used (the counts table, apps/telemetry/README.md) as tables of the telemetry report: every part of the
 * screens, every control in them, and what ran without a page. What the fewest installs use comes first, and among those what
 * the most of them saw: that is what could go. Only the screens of 0.6 on are read; the ones before them had other controls.
 *
 * A name is `<part>_<control>` (packages/wire/counted.ts), so its first word is its part. An install counts once in each line,
 * however many of its days or devices the line holds.
 */
import { CONTROL_NAMES, DONE, PRESSED, SHOWN, VIEWS } from "../packages/wire/counted.ts";
import { TELEMETRY_HOST_COUNTERS } from "../packages/protocol/telemetry.ts";
import { NOT_KNOWN } from "./telemetry-settings-report.ts";

type Row = Record<string, unknown>;

export const USE_COLUMNS = "Does the receiver keep the counts of the screens of 0.6 yet";
const USE_ROWS = "Installs per counted name (read for the tables below, never printed)";
const COLUMNS = "installs that used it (used) of those that opened the screens (of), that used it on three days or more (often) and that saw or used it (saw), and the same by phone and computer; an install with both is in both";
export const USE_PARTS = `Every part of the screens, the last 28 finished days: ${COLUMNS}. The least used first`;
export const USE_CONTROLS = `Every control and what it opens, the last 28 finished days: ${COLUMNS}. The least used first; what cannot be pressed has a - for its use and stands by how many saw it. A key and a gesture are seen by nobody who does not use them`;
export const USE_HOST = "What ran without a page, the last 28 finished days: installs that used it (used) of those that could have told of it (of), and on three days or more (often)";

/** Asked first: a receiver without these columns knows nothing of the screens of 0.6. */
export const USE_COLUMNS_QUERY = { title: USE_COLUMNS, hidden: true, sql: "SELECT COUNT(*) AS tables FROM sqlite_master WHERE type = 'table' AND name = 'counts' AND sql LIKE '%host TEXT%' AND sql LIKE '%next_narrow TEXT%' AND sql LIKE '%next_wide TEXT%';" };

const told = (side: string, column: string): string =>
  `SELECT '${side}' AS side, install_id, day, ${column} AS told FROM counts WHERE ${column} IS NOT NULL AND day >= date('now', '-28 days') AND day < date('now')`;
/** Under no name are the installs that told of that side at all; a name that ends with a _ is a part. */
export const USE_QUERY = { title: USE_ROWS, hidden: true, sql: `WITH
  d AS (${told("phone", "next_narrow")} UNION ALL ${told("computer", "next_wide")} UNION ALL ${told("host", "host")}),
  n AS (SELECT d.side, d.install_id, d.day, item.key AS name, 1 AS used FROM d CROSS JOIN json_each(d.told, '$.counts') AS item
    UNION ALL SELECT d.side, d.install_id, d.day, item.value, 0 FROM d CROSS JOIN json_each(d.told, '$.shown') AS item),
  a AS (SELECT side, install_id, day, '' AS name, 1 AS used FROM d UNION ALL SELECT * FROM n
    UNION ALL SELECT side, install_id, day, substr(name || '_', 1, instr(name || '_', '_')), used FROM n),
  p AS (SELECT side = 'host' AS host, name, install_id, COUNT(DISTINCT CASE WHEN used THEN day END) AS days,
    MAX(side = 'phone') AS phone_saw, MAX(side = 'phone' AND used) AS phone_used, MAX(side = 'computer') AS computer_saw, MAX(side = 'computer' AND used) AS computer_used
    FROM a GROUP BY host, name, install_id)
  SELECT host, name, SUM(days > 0) AS used, SUM(days > 2) AS often, COUNT(*) AS saw, SUM(phone_used) AS phone_used, SUM(phone_saw) AS phone_saw, SUM(computer_used) AS computer_used, SUM(computer_saw) AS computer_saw
  FROM p GROUP BY host, name;`.replace(/\s+/g, " ") };

const USED: readonly string[] = [...DONE, ...PRESSED, ...CONTROL_NAMES, ...VIEWS];
const PAGE: readonly string[] = [...new Set<string>([...USED, ...SHOWN])], partOf = (name: string): string => `${name.split("_")[0]}_`, PARTS: readonly string[] = [...new Set(PAGE.map(partOf))];
// that an MCP client asked for anything at all is seen, and not used
const HOST: readonly string[] = [...TELEMETRY_HOST_COUNTERS, "mcp"];
const PRESSABLE: ReadonlySet<string> = new Set([...USED, ...USED.map(partOf), ...TELEMETRY_HOST_COUNTERS]);

/** The three tables, from what the query reads. */
export function use(read: readonly Row[]): { title: string; rows: Row[] }[] {
  const table = (names: readonly string[], host: boolean): Row[] => {
    const found = new Map(read.filter((row) => (Number(row["host"]) === 1) === host).map((row) => [String(row["name"]), row]));
    const all = (name: string, column: string): number => Number(found.get(name)?.[column] ?? 0), of = all("", "used");
    return names.map((name) => {
      const known = (column: string): number | string => of === 0 ? NOT_KNOWN : all(name, column), uses = (column: string): number | string => PRESSABLE.has(name) ? known(column) : "-";
      const used = all(name, "used"), saw = all(name, "saw"), sides = host ? [] : ["phone", "computer"].flatMap((side) => [[`${side}_used`, uses(`${side}_used`)], [`${side}_saw`, known(`${side}_saw`)]]);
      const line: Row = { name: name.replace(/_$/, ""), of, used: uses("used"), percent: of === 0 || !PRESSABLE.has(name) ? "-" : Math.round(1000 * used / of) / 10, often: uses("often"), saw: known("saw"), ...Object.fromEntries(sides) as Row };
      return { name, line, by: PRESSABLE.has(name) ? used : saw, saw };
    }).sort((a, b) => a.by - b.by || b.saw - a.saw || a.name.localeCompare(b.name)).map(({ line }) => line);
  };
  return [{ title: USE_PARTS, rows: table(PARTS, false) }, { title: USE_CONTROLS, rows: table(PAGE, false) }, { title: USE_HOST, rows: table(HOST, true) }];
}
