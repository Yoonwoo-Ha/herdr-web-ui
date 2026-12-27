import type { Ways } from "./ways.ts";
import { ACCESS_WAYS } from "./ways.access.ts";
import { ACCOUNT_WAYS } from "./ways.accounts.ts";
import { AGENT_WAYS } from "./ways.agents.ts";
import { BROWSER_WAYS } from "./ways.browser.ts";
import { KEY_BAR_WAYS } from "./ways.key-bar.ts";
import { MENU_WAYS } from "./ways.menus.ts";
import { NEW_WAYS } from "./ways.new.ts";
import { PAGE_WAYS } from "./ways.pages.ts";
import { RECORDED_WAYS } from "./ways.recorded.ts";
import { ROOM_WAYS } from "./ways.room.ts";
import { SETTINGS_DEVICES_WAYS } from "./ways.settings-devices.ts";
import { SETTINGS_WAYS } from "./ways.settings.ts";
import { TERMINAL_WAYS } from "./ways.terminal.ts";
import { THUMB_WAYS } from "./ways.thumb.ts";
import { WAYS } from "./ways.ts";
import { TYPING_WAYS } from "./ways.typing.ts";

export type Engine = "chromium" | "webkit";
const ALL = [WAYS, TERMINAL_WAYS, TYPING_WAYS, MENU_WAYS, NEW_WAYS, AGENT_WAYS, THUMB_WAYS, PAGE_WAYS, BROWSER_WAYS, RECORDED_WAYS, ROOM_WAYS, SETTINGS_WAYS, KEY_BAR_WAYS, SETTINGS_DEVICES_WAYS, ACCESS_WAYS, ACCOUNT_WAYS]
  .flatMap((ways) => Object.entries(ways)).flatMap(([name, way]) => [{ name, way, first: true }, ...way.both ? [{ name: `${name}, today's screens first`, way, first: false }] : []]);

interface One { name: string; way: Ways[string]; first: boolean }

/**
 * `part` is such as 1/2, the first of two. By name they take turns: ways that are about the same take about as long, so
 * each part has its share of the long ones. And only the names are alike on all machines that walk a part each: the
 * recordings come in the order in which a disk has them (ways.recorded.ts).
 */
export function partOf(ways: readonly One[], part: string): One[] {
  const [turn = 0, parts = 0] = /^[1-9]\/[1-9]$/.test(part) ? part.split("/").map(Number) : [];
  if (turn < 1 || turn > parts) throw new Error(`OVIS_WAYS_PART is 1/2, 2/2 or the like, not ${part}`);
  return [...ways].sort((one, other) => one.name < other.name ? -1 : 1).filter((_, i) => i % parts === turn - 1);
}

/** The ways of `engine` whose name has all `words`, or a part of them. */
export const waysOf = (engine: Engine, words: readonly string[] = [], part = "1/1"): One[] =>
  partOf(ALL.filter(({ name, way: { on } }) => (on ?? engine) === engine && words.every((word) => name.includes(word))), part);
