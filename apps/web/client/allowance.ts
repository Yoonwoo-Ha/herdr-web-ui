import type { Limit } from "../../../packages/wire/v1.ts";
import type { PcView } from "./pc.ts";
import { ownOf } from "./pcs.ts";
import { recall, remember } from "./remember.ts";
import { notifySettings, saved } from "./settings.ts";

export type Window = Limit["windows"][number];

/** An account as the PC tells it that read it last. `pc`: that PC's name, where it is another one than this. `off`: it is not connected now. */
export interface Account extends Limit { pc: string | null; off: boolean }

/** What people know the service of an agent by. */
const NAMES: Readonly<Record<string, string>> = { claude: "Claude", codex: "Codex", cursor: "Cursor", copilot: "GitHub Copilot", grok: "Grok", agy: "Antigravity", opencode: "OpenCode", devin: "Devin", kimi: "Kimi" };
export const serviceOf = (agent: string): string => NAMES[agent] ?? agent;

export const SORTS = ["manual", "remaining", "used"] as const;
/** How a person wants to see it: what is left or what is used, in which order, and by which PC (`*`: by all, "": by this one). */
export interface Choice { count: "left" | "used"; sort: (typeof SORTS)[number]; source: string }

const CHOICE = "ovis:next-usage";
const oneOf = <T extends string>(words: readonly T[], ...given: unknown[]): T => given.map((one) => words.find((word) => word === one)).find((word) => word !== undefined) ?? words[0]!;
/** What the browser would not store, for as long as it has the same as then: it holds until the page is closed. */
let unstored: { over: string | null; here: Partial<Choice> } | undefined;
const chosenHere = (): Partial<Choice> => { const kept = saved(CHOICE); return unstored?.over === recall(CHOICE) ? unstored!.here : typeof kept === "object" && kept !== null ? kept : {}; };
/** The settings of the old client, but for what somebody chose here since. */
export function choice(): Choice {
  const record = (key: string): Record<string, unknown> => { const kept = saved(key); return typeof kept === "object" && kept !== null ? kept as Record<string, unknown> : {}; };
  const here = chosenHere(), before = record("ovis:settings"), source = [here["source"], saved("ovis:usage-source"), before["usageSource"]].find((one) => typeof one === "string") as string | undefined;
  return { count: oneOf(["left", "used"], here["count"], before["usageCount"]), sort: oneOf(SORTS, here["sort"], saved("ovis:usage-sort"), before["usageSort"]), source: source === "local" ? "" : source ?? "*" };
}
export function choose(change: Partial<Choice>): void {
  const here = { ...chosenHere(), ...change }, now = JSON.stringify(here);
  remember(CHOICE, now);
  unstored = recall(CHOICE) === now ? undefined : { over: recall(CHOICE), here };
  notifySettings();
}
/** The window that a small space shows: the session, or the week where somebody chose that. */
export const glanceAt = (): "session" | "week" => oneOf(["session", "week"], (saved("ovis:settings") as Record<string, unknown> | null)?.["usageGlance"]);

/** It has started anew since it was read: nobody knows yet what is used of it. */
export const isOver = ({ resets }: Window, now: number): boolean => resets !== null && resets <= now;

const RECENT_MS = 3_600_000;
/** Numbers are young enough that asking too often is nothing to complain of. */
export const isFreshSlow = ({ problem, read, windows, extra, spare }: Pick<Limit, "problem" | "read" | "windows" | "extra" | "spare">, now: number): boolean =>
  problem === "slow_down" && read !== null && (windows.length > 0 || extra !== null || !!spare?.count) && now - read < RECENT_MS;
/** Its numbers stand in full colour and rank beside the rest. */
export const isCurrent = (account: Pick<Limit, "problem" | "read" | "windows" | "extra" | "spare">, now: number): boolean =>
  account.problem === null || account.problem === "resting" || isFreshSlow(account, now);

/** What is `used`, from 0 to 1, as the percentage somebody wants to see. */
export const percentOf = (used: number, count: Choice["count"]): number => Math.min(100, Math.max(0, Math.round((count === "left" ? 1 - used : used) * 1000) / 10));

export type Tone = "high" | "warn" | "ok";
export const toneOf = (used: number): Tone => used >= .8 ? "high" : used >= .65 ? "warn" : "ok";

/** The one window an account is judged by at a glance; where it has none of that kind, the one that is used most. */
export const glanceOf = ({ windows }: Limit, glance: "session" | "week"): Window | undefined =>
  windows.find(({ span, of }) => span === glance && of === null) ?? [...windows].sort((a, b) => b.used - a.used)[0];

/** The windows for all of a plan stand open, with a model's that is nearly used up and Fable's; the other models' fold away. */
export function foldable(windows: readonly Window[], now: number): [open: Window[], folded: Window[]] {
  const isOpen = (window: Window): boolean => window.of === null || /^fable\b/i.test(window.of) || (!isOver(window, now) && toneOf(window.used) === "high");
  return windows.some(({ of }) => of === null) ? [windows.filter(isOpen), windows.filter((window) => !isOpen(window))] : [[...windows], []];
}

/** The old client knew a PC by its id alone, and before that with a word before it. */
const bare = (id: string): string => id.replace(/^(?:account|shell-pc)-(?=[0-9a-f]{32}$)/, "");

/** The PCs whose accounts are shown. In place of one that is not in the list any more it is this one. */
export function sourcesOf(pcs: readonly PcView[], source: string): readonly PcView[] {
  if (source === "*") return pcs;
  return [pcs.find(({ id }) => id !== null && bare(id) === bare(source)) ?? ownOf(pcs)];
}

/** Each account once, by its service, in the order somebody wants. */
export function accountsOf(pcs: readonly PcView[], sort: Choice["sort"], glance: "session" | "week", now: number): [agent: string, accounts: Account[]][] {
  const read = new Map<string, Account[]>();
  // a newer reading is better, and one that went wrong or has no numbers is worse than any other
  const worth = (account: Account): number => (account.read ?? 0) + (account.problem === null || account.problem === "resting" ? 2e15 : isFreshSlow(account, now) ? 1.5e15 : 0) + (account.windows.length > 0 || account.extra || account.spare?.count ? 1e15 : 0) + (account.off ? 0 : 1);
  // a change of the order comes as a change of each account: they stay where they were in what is known of the PC
  for (const pc of pcs) for (const entity of [...pc.entities.values()].filter((entity) => entity.kind === "limit").sort((a, b) => (a.place ?? 0) - (b.place ?? 0))) {
    read.set(entity.id, [...read.get(entity.id) ?? [], { ...entity, pc: pc.id === null ? null : pc.name, off: pc.connection !== "live" && !pc.brief }]);
  }
  const services = new Map<string, Account[]>();
  for (const readings of read.values()) {
    const [best, ...others] = [...readings].sort((a, b) => worth(b) - worth(a)) as [Account, ...Account[]], newest = best.windows.map((window) => ({ window, read: window.read ?? best.read ?? 0 }));
    // each window as it was read last, wherever that was; what only an older reading has, a week say, holds until it starts anew
    // of two that only a newer PC has a word for nobody knows whether they are one: they are all of one reading
    const strange = readings.length > 1 && [best, ...others].find(({ windows }) => windows.some(({ span }) => span === "other"));
    for (const reading of others) for (const window of reading.windows) {
      const { read: all } = reading;
      const read = window.read ?? all ?? 0;
      const same = newest.find(({ window: { span, of } }) => span === window.span && of === window.of);
      if (window.span === "other") { if (reading === strange && !isOver(window, now)) newest.push({ window, read }); } else if (!same) { if (!isOver(window, now)) newest.push({ window, read }); } else if (read > same.read) Object.assign(same, { window, read });
    }
    // none left is an answer too, and the last one counts
    const spare = readings.filter(({ spare }) => spare).sort((a, b) => (b.read ?? 0) - (a.read ?? 0))[0];
    const told = <Key extends "plan" | "extra">(key: Key): Account[Key] | undefined => [best, ...others].find((one) => one[key])?.[key];
    services.set(best.agent, [...services.get(best.agent) ?? [], { ...best, plan: told("plan") ?? null, extra: told("extra") ?? null, spare: spare?.spare, renew: readings.find(({ pc }) => pc === null)?.renew, windows: newest.map(({ window }) => window), pc: !best.off && readings.some(({ pc }) => pc === null) ? null : best.pc }]);
  }
  if (sort === "manual") return [...services];
  const usedOf = (window: Window | undefined): number => !window || isOver(window, now) ? 0 : window.used;
  // by the window that is shown at a glance, then by the fullest; what cannot be read now comes last
  const rank = (account: Account): number[] | null => !isCurrent(account, now) || account.windows.length === 0 ? null : [usedOf(glanceOf(account, glance)), Math.max(...account.windows.map(usedOf))];
  return [...services].map(([agent, accounts]) => [agent, accounts.map((account) => ({ account, by: rank(account) })).sort((a, b) =>
    !a.by || !b.by ? Number(!a.by) - Number(!b.by) : (a.by[0]! - b.by[0]! || a.by[1]! - b.by[1]!) * (sort === "remaining" ? 1 : -1)).map(({ account }) => account)]);
}
