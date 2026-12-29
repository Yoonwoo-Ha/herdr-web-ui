/**
 * The new Ovis (next/) beside today's, as tables of the telemetry report, for the last 28 finished days: how many opened
 * the new screens, how many of them went back to today's and stayed there, what they used there that the new ones do not
 * have, and what is used in both. An install is read from the first day it is known to have an app with both (0.6 on).
 *
 * `phone` is a phone's screen or a window at most 640 pixels wide, `computer` any other, so a narrow window on a computer
 * is in both lines. Which screens were open is known from the day's active message and, where that came too late, from what
 * was counted on them.
 */
import { DONE, PRESSED, SHOWN } from "../packages/wire/counted.ts";
import { TELEMETRY_COUNTERS, TELEMETRY_HOST_COUNTERS, TELEMETRY_SHOWN } from "../packages/protocol/telemetry.ts";
import { FEATURES } from "./telemetry-features-report.ts";

type Row = Record<string, unknown>;

export const SCREENS_COLUMN = "Does the receiver keep the counts of the new screens yet";
const USED = "Days each install used each thing on the new and today's screens (read for the tables below, never printed)";
export const SCREENS_OPENED = "The new screens and today's, the last 28 finished days: installs of 0.6 on, those that ever opened the new ones, and what each opened on the last three days it was used: the new ones alone, both, today's alone after the new ones (went_back), or today's without ever opening the new ones. A day on which the new screens only led to today's settings is one of the new ones";
export const SCREENS_CHANGED = "Changes from one to the other in the same tab, the last 28 finished days: installs that changed at least once, those that did on two days or more, all their days with one, and those of these days on which Settings was pressed on the new screens, which opens today's";
export const SCREENS_MISSING = "What the new screens do not have or lead to today's for, and installs still used in today's from the day they first opened the new ones, the last 28 finished days; went_back_used are those that went back and used it after that. Settings counts where it was pressed on either";
export const SCREENS_USE = "Everything counted on the new screens and today's, the last 28 finished days: installs that opened each (could), saw it where it does not always stand there (saw) and used it (used), and of those that opened both, how many used it in both";

/** Asked first, as FEATURES_COLUMN_QUERY. */
export const SCREENS_COLUMN_QUERY = { title: SCREENS_COLUMN, hidden: true, sql: "SELECT COUNT(*) AS tables FROM sqlite_master WHERE type = 'table' AND name = 'counts' AND sql LIKE '%next_narrow TEXT%' AND sql LIKE '%next_wide TEXT%';" };

const PHONES = "('android-app', 'ios-app', 'mobile-browser', 'mobile-pwa')";
/** 1 for yesterday, 2 for the day before. */
const AGO = "CAST(julianday(date('now')) - julianday(day) AS INTEGER)";
const SIDES = [["phone", "new", "next_narrow"], ["computer", "new", "next_wide"], ["phone", "today", "narrow"], ["computer", "today", "wide"]] as const;

/**
 * Per install, side and client: `used`, of each counter, and of each thing shown with a + before it, the days as bits (1 for
 * yesterday, 2 for the day before), and under no name the days it was open; and `first`, how many days ago it was first open.
 */
export const SCREENS_QUERY = { title: USED, hidden: true, sql: `WITH
    k AS (SELECT install_id, MIN(day) AS begins FROM (SELECT install_id, day FROM active WHERE json_type(usage, '$.next_surfaces') = 'array' UNION ALL SELECT install_id, day FROM counts WHERE host IS NOT NULL OR next_narrow IS NOT NULL OR next_wide IS NOT NULL) GROUP BY install_id),
    d AS (${SIDES.map(([side, client, column]) => `SELECT '${side}' AS side, '${client}' AS client, day, install_id, ${column} AS told FROM counts WHERE ${column} IS NOT NULL`).join(" UNION ALL ")}),
    s AS (${[["new", "next_surfaces"], ["today", "surfaces"]].map(([client, key]) => `SELECT CASE WHEN item.value IN ${PHONES} THEN 'phone' ELSE 'computer' END AS side, '${client}' AS client, day, install_id FROM active CROSS JOIN json_each(active.usage, '$.${key}') AS item`).join(" UNION ALL ")}),
    n AS (SELECT side, client, day, install_id, '' AS name FROM d UNION ALL SELECT side, client, day, install_id, '' FROM s
      UNION ALL SELECT d.side, d.client, d.day, d.install_id, item.key FROM d CROSS JOIN json_each(d.told, '$.counts') AS item
      UNION ALL SELECT d.side, d.client, d.day, d.install_id, '+' || item.value FROM d CROSS JOIN json_each(d.told, '$.shown') AS item),
    u AS (SELECT DISTINCT n.side, n.client, n.install_id, n.name, ${AGO.replace("(day)", "(n.day)")} AS ago FROM n JOIN k ON k.install_id = n.install_id AND n.day >= k.begins WHERE n.day < date('now')),
    b AS (SELECT side, client, install_id, name, SUM(CASE WHEN ago <= 28 THEN 1 << (ago - 1) ELSE 0 END) AS days, MAX(ago) AS first FROM u GROUP BY side, client, install_id, name)
    SELECT side, client, install_id AS install, MAX(CASE WHEN name = '' THEN first END) AS first, group_concat(CASE WHEN days > 0 THEN name || ':' || days END) AS used FROM b GROUP BY side, client, install_id;`.replace(/\s+/g, " ") };

/** `there`: whether the new screens have it, or only a way to today's. */
interface Thing { feature: string; names: readonly string[]; shown: readonly string[]; there: "yes" | "no" | "leads to today's" }

const NEW: readonly string[] = [...DONE, ...PRESSED], CHANGES = ["to_next", "to_today"], SETTINGS = "settings_by_button";
/** `files_by_menu` and `files_by_button` are one thing, and so are all switches between chat and terminal; `inbox` is said where the inbox was shown. */
const thingOf = (name: string): string => /^view_(?:chat|terminal|switch)_/.test(name) ? "Chat and terminal: changed from one to the other" : name === "inbox" ? "inbox open" : name.replace(/_by_\w+$/, "").replaceAll("_", " ");
/** The features the report names, and by its own name every other thing that is counted. How a PC was opened (`open_by_…`) is nothing that somebody uses there. */
const THINGS: readonly Thing[] = (() => {
  const named = FEATURES.filter(({ host }) => !host), seen = new Set<string>(FEATURES.flatMap(({ shown = [] }) => shown)), known = new Set<string>([...named.flatMap(({ use = [] }) => use), ...TELEMETRY_HOST_COUNTERS, ...CHANGES]);
  const others = Map.groupBy(TELEMETRY_COUNTERS.filter((name) => !known.has(name) && !name.startsWith("open_by_")), thingOf);
  return [...named.map(({ feature, use = [], shown = [] }) => [feature, use, shown] as const), ...[...others].map(([feature, names]) => [feature, names, TELEMETRY_SHOWN.filter((name) => !seen.has(name) && thingOf(name) === feature)] as const)]
    .map(([feature, names, shown]) => ({ feature, names, shown: shown.map((name) => `+${name}`), there: names.some((name) => name === SETTINGS) ? "leads to today's" : names.some((name) => NEW.includes(name) || name.startsWith("view_")) ? "yes" : "no" }));
})();
const OTHERS = THINGS.filter(({ there }) => there !== "leads to today's").flatMap(({ names }) => names);

const ALL = 2 ** 28 - 1;
const count = (days: number): number => days.toString(2).replaceAll("0", "").length;
/** The last three days that are in `days`. */
function lastThree(days: number): number {
  let last = 0;
  for (let bit = 1; bit <= days && count(last) < 3; bit *= 2) if (days & bit) last |= bit;
  return last;
}
/** The days after the last one of `days`. */
const after = (days: number): number => days === 0 ? ALL : (days & -days) - 1;
type Stays = "new_alone" | "both" | "went_back" | "never_new";
function staysWith(ever: boolean, opened: number, today: number): Stays {
  const last = lastThree(opened | today);
  return (last & opened) === 0 ? ever ? "went_back" : "never_new" : (last & today) === 0 ? "new_alone" : "both";
}
const percent = (part: number, of: number): number | "-" => of === 0 ? "-" : Math.round(1000 * part / of) / 10;

/** What one install did with one client on one side: how many days ago it first opened it, and the days of each thing. */
interface Use { first: number; days: ReadonlyMap<string, number> }
const daysOf = (use: Use | undefined, names: readonly string[]): number => names.reduce((days, name) => days | (use?.days.get(name) ?? 0), 0);

/** The four tables, from what the query reads. */
export function screens(read: readonly Row[]): { title: string; rows: Row[] }[] {
  const both = (["phone", "computer"] as const).map((side) => {
    const of = (client: "new" | "today") => new Map(read.filter((row) => row["side"] === side && row["client"] === client).map((row): [string, Use] => [String(row["install"]), {
      first: Number(row["first"]), days: new Map((typeof row["used"] === "string" ? row["used"] : "").split(",").filter(Boolean).map((part): [string, number] => { const at = part.lastIndexOf(":"); return [part.slice(0, at), Number(part.slice(at + 1))]; })),
    }]));
    const news = of("new"), todays = of("today"), installs = new Map([...new Set([...news.keys(), ...todays.keys()])].map((install) => {
      const there = news.get(install), here = todays.get(install), opened = daysOf(there, [""]);
      // Settings is only in today's: a day with nothing else done there is no day of today's screens
      const errands = daysOf(there, [SETTINGS]) & ~daysOf(here, OTHERS), today = daysOf(here, [""]) & ~errands;
      return [install, { there, here, opened, today: daysOf(here, [""]), stays: staysWith(there !== undefined, opened, today) }] as const;
    }).filter(([, { opened, today }]) => (opened | today) !== 0));
    return { side, all: [...installs.values()] };
  });
  const sum = (days: readonly number[]): number => days.reduce((all, some) => all + count(some), 0), some = (days: readonly number[]): number[] => days.filter((each) => each !== 0);

  return [
    { title: SCREENS_OPENED, rows: both.map(({ side, all }) => {
      const as = (how: Stays): number => all.filter(({ stays }) => stays === how).length, did = all.length - as("never_new");
      return { side, installs: all.length, opened_new: did, percent: percent(did, all.length), new_alone: as("new_alone"), both: as("both"), went_back: as("went_back"), never_new: as("never_new") };
    }) },
    { title: SCREENS_CHANGED, rows: (["to_next", "to_today"] as const).flatMap((name) => both.map(({ side, all }) => {
      const each = all.map(({ there, here }) => ({ days: daysOf(name === "to_next" ? there : here, [name]), settings: daysOf(there, [SETTINGS]) })), did = some(each.map(({ days }) => days));
      return { change: name === "to_next" ? "to the new screens" : "to today's screens", side, of: all.length, installs: did.length, two_days_or_more: did.filter((days) => count(days) > 1).length, all_days: sum(did), with_settings: sum(each.map(({ days, settings }) => days & settings)) };
    })) },
    { title: SCREENS_MISSING, rows: both.flatMap(({ side, all }) => THINGS.filter(({ there, names }) => there !== "yes" && names.length > 0).map(({ feature, names, there: has }) => {
      const used = ({ there, here }: (typeof all)[number]): number => daysOf(here, names) | (has === "no" ? 0 : daysOf(there, names));
      const openers = all.filter(({ there }) => there), back = openers.filter(({ stays }) => stays === "went_back");
      const still = some(openers.map((each) => used(each) & (each.there!.first > 28 ? ALL : 2 ** each.there!.first - 1)));
      return { feature, side, opened_new: openers.length, used_in_todays: still.length, percent: percent(still.length, openers.length), all_days: sum(still), went_back: back.length, went_back_used: some(back.map((each) => used(each) & after(each.opened))).length };
    })).filter((row) => row.used_in_todays > 0).sort((a, b) => b.used_in_todays - a.used_in_todays || b.all_days - a.all_days || a.feature.localeCompare(b.feature)) },
    { title: SCREENS_USE, rows: THINGS.flatMap(({ feature, names, shown, there: has }) => both.map(({ side, all }) => {
      const news = all.filter(({ opened }) => opened !== 0), todays = all.filter(({ today }) => today !== 0), two = news.filter(({ today }) => today !== 0);
      const did = (use: Use | undefined, what: readonly string[]): boolean => daysOf(use, what) !== 0, cell = (known: boolean, number: number): number | "-" => known ? number : "-";
      const inNew = has !== "no" && names.length > 0;
      return {
        feature, side, new_has_it: has, new_could: news.length, new_saw: cell(shown.some((name) => SHOWN.some((other) => name === `+${other}`)), news.filter(({ there }) => did(there, shown)).length), new_used: cell(inNew, news.filter(({ there }) => did(there, names)).length),
        todays_could: todays.length, todays_saw: cell(shown.length > 0, todays.filter(({ here }) => did(here, shown)).length), todays_used: cell(names.length > 0, todays.filter(({ here }) => did(here, names)).length),
        opened_both: two.length, used_in_both: cell(inNew, two.filter(({ there, here }) => did(there, names) && did(here, names)).length),
      };
    })).filter((row) => row.new_has_it !== "no" || [row.todays_used, row.todays_saw, row.new_saw].some((number) => Number(number) > 0)) },
  ];
}
